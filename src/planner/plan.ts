import type {
  Depot,
  GeoPoint,
  Need,
  PlanCandidate,
  PlannedRun,
  PlanningSnapshot,
  PlanningStop,
  UncoveredNeed,
  UncoveredReason,
  VolunteerTeam,
} from "../domain/types.js";
import { travelMinutes } from "../domain/geo.js";
import type { Planner, PlannerConfig, PlannerResult } from "./contracts.js";
import { diffPlans } from "./diff.js";

export const DEFAULT_PLANNER_CONFIG: PlannerConfig = {
  averageSpeedKph: 20,
  detourFactor: 1.4,
  minutesPerStop: 5,
  depotLoadingMinutes: 10,
  priorityWeight: 10,
  travelTimeWeight: 0.05,
  disruptionWeight: 0.4,
  maxLocalSearchPasses: 10,
  freezeNextStop: true,
};

interface WorkRun {
  team: VolunteerTeam;
  depot: Depot;
  done: PlanningStop[];
  /** Not-yet-delivered stops. The first `frozen` of them may not move or be removed. */
  stops: PlanningStop[];
  frozen: number;
  origin: GeoPoint;
}

interface Ctx {
  cfg: PlannerConfig;
  needById: Map<string, Need>;
  prevAssign: Map<string, string>;
  asOfMs: number;
}

type Insertion =
  | { ok: true; ri: number; pos: number; cost: number }
  | { ok: false; reason: UncoveredReason };

const EPS = 1e-9;

function newStop(need: Need): PlanningStop {
  return {
    stopId: need.needId,
    needId: need.needId,
    sequence: 0,
    blanketsToDeliver: need.blanketsRequired,
    status: "OPEN",
  };
}

function load(stops: PlanningStop[]): number {
  return stops.reduce((a, s) => a + s.blanketsToDeliver, 0);
}

function routeMinutes(ctx: Ctx, run: WorkRun, stops: PlanningStop[]): number {
  if (stops.length === 0) return 0;
  let t = run.done.length === 0 ? ctx.cfg.depotLoadingMinutes : 0;
  let pos = run.origin;
  for (const s of stops) {
    const need = ctx.needById.get(s.needId)!;
    t += travelMinutes(pos, need.location, ctx.cfg.averageSpeedKph, ctx.cfg.detourFactor);
    t += ctx.cfg.minutesPerStop;
    pos = need.location;
  }
  return t;
}

function withinShift(ctx: Ctx, team: VolunteerTeam, minutes: number): boolean {
  return ctx.asOfMs + minutes * 60_000 <= Date.parse(team.shiftEndsAt);
}

function unclaimedLoad(stops: PlanningStop[]): number {
  return stops.reduce((a, s) => (s.status === "OPEN" ? a + s.blanketsToDeliver : a), 0);
}

function committedByDepot(runs: WorkRun[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const r of runs) {
    m.set(r.depot.depotId, (m.get(r.depot.depotId) ?? 0) + unclaimedLoad(r.stops));
  }
  return m;
}

function bestInsertion(ctx: Ctx, runs: WorkRun[], need: Need): Insertion {
  const committed = committedByDepot(runs);
  let anyTeam = false;
  let capFail = false;
  let stockFail = false;
  let timeFail = false;
  let best: { ri: number; pos: number; cost: number } | null = null;

  for (let ri = 0; ri < runs.length; ri++) {
    const run = runs[ri]!;
    if (run.team.status === "UNAVAILABLE") continue;
    anyTeam = true;
    if (load(run.stops) + need.blanketsRequired > run.team.vehicleCapacityBlankets) {
      capFail = true;
      continue;
    }
    if (
      (committed.get(run.depot.depotId) ?? 0) + need.blanketsRequired >
      run.depot.availableBlankets
    ) {
      stockFail = true;
      continue;
    }
    const base = routeMinutes(ctx, run, run.stops);
    const movePenalty =
      ctx.prevAssign.has(need.needId) && ctx.prevAssign.get(need.needId) !== run.team.teamId
        ? ctx.cfg.disruptionWeight
        : 0;
    for (let pos = run.frozen; pos <= run.stops.length; pos++) {
      const stops = [...run.stops.slice(0, pos), newStop(need), ...run.stops.slice(pos)];
      const t = routeMinutes(ctx, run, stops);
      if (!withinShift(ctx, run.team, t)) {
        timeFail = true;
        continue;
      }
      const cost = (t - base) * ctx.cfg.travelTimeWeight + movePenalty;
      if (best === null || cost < best.cost - EPS) best = { ri, pos, cost };
    }
  }

  if (best) return { ok: true, ...best };
  if (!anyTeam) return { ok: false, reason: "NO_AVAILABLE_TEAM" };
  if (timeFail) return { ok: false, reason: "SHIFT_END_CONSTRAINT" };
  if (stockFail) return { ok: false, reason: "INSUFFICIENT_DEPOT_STOCK" };
  if (capFail) return { ok: false, reason: "TEAM_CAPACITY_EXCEEDED" };
  return { ok: false, reason: "NO_FEASIBLE_INSERTION" };
}

function insertAt(runs: WorkRun[], ri: number, pos: number, need: Need): WorkRun[] {
  return runs.map((r, i) =>
    i === ri
      ? { ...r, stops: [...r.stops.slice(0, pos), newStop(need), ...r.stops.slice(pos)] }
      : r,
  );
}

function removeAt(runs: WorkRun[], ri: number, si: number): WorkRun[] {
  return runs.map((r, i) =>
    i === ri ? { ...r, stops: r.stops.filter((_, k) => k !== si) } : r,
  );
}

function canAccept(ctx: Ctx, runs: WorkRun[], ri: number, extraBlankets: number): boolean {
  const run = runs[ri]!;
  if (run.team.status === "UNAVAILABLE") return false;
  if (load(run.stops) + extraBlankets > run.team.vehicleCapacityBlankets) return false;
  const committed = committedByDepot(runs);
  if ((committed.get(run.depot.depotId) ?? 0) + extraBlankets > run.depot.availableBlankets) {
    return false;
  }
  return true;
}

function bestPositionFor(
  ctx: Ctx,
  run: WorkRun,
  need: Need,
): { pos: number; deltaMinutes: number } | null {
  const base = routeMinutes(ctx, run, run.stops);
  let best: { pos: number; deltaMinutes: number } | null = null;
  for (let pos = run.frozen; pos <= run.stops.length; pos++) {
    const stops = [...run.stops.slice(0, pos), newStop(need), ...run.stops.slice(pos)];
    const t = routeMinutes(ctx, run, stops);
    if (!withinShift(ctx, run.team, t)) continue;
    const deltaMinutes = t - base;
    if (best === null || deltaMinutes < best.deltaMinutes - EPS) {
      best = { pos, deltaMinutes };
    }
  }
  return best;
}

function totalCost(ctx: Ctx, runs: WorkRun[]): number {
  let c = 0;
  for (const r of runs) {
    c += routeMinutes(ctx, r, r.stops) * ctx.cfg.travelTimeWeight;
    for (const s of r.stops) {
      const prev = ctx.prevAssign.get(s.needId);
      if (prev !== undefined && prev !== r.team.teamId) c += ctx.cfg.disruptionWeight;
    }
  }
  return c;
}

function improve(
  ctx: Ctx,
  start: WorkRun[],
  leftover: Need[],
): { runs: WorkRun[]; leftover: Need[] } {
  let runs = start;
  let pending = [...leftover];
  let moves = 0;
  const maxMoves = ctx.cfg.maxLocalSearchPasses * 15;

  while (moves < maxMoves) {
    let changed = false;

    // 1. Insert any feasible leftover needs (sorted highest priority first).
    pending.sort((a, b) => b.priorityScore - a.priorityScore || a.needId.localeCompare(b.needId));
    for (const n of [...pending]) {
      const ins = bestInsertion(ctx, runs, n);
      if (ins.ok) {
        runs = insertAt(runs, ins.ri, ins.pos, n);
        pending = pending.filter((x) => x.needId !== n.needId);
        changed = true;
      }
    }

    // 2. Priority-driven replacement: if an uncovered need outranks an unfrozen stop, swap them.
    if (pending.length > 0) {
      let bestReplace: {
        pendingIdx: number;
        ri: number;
        si: number;
        pos: number;
        gain: number;
      } | null = null;

      for (let pi = 0; pi < pending.length; pi++) {
        const high = pending[pi]!;
        for (let ri = 0; ri < runs.length; ri++) {
          const run = runs[ri]!;
          if (run.team.status === "UNAVAILABLE") continue;
          for (let si = run.frozen; si < run.stops.length; si++) {
            const low = ctx.needById.get(run.stops[si]!.needId)!;
            if (high.priorityScore <= low.priorityScore + EPS) continue;
            const reduced = removeAt(runs, ri, si);
            if (!canAccept(ctx, reduced, ri, high.blanketsRequired)) continue;
            const posChoice = bestPositionFor(ctx, reduced[ri]!, high);
            if (!posChoice) continue;
            const prioGain = (high.priorityScore - low.priorityScore) * ctx.cfg.priorityWeight;
            const travelDiff =
              (routeMinutes(ctx, reduced[ri]!, insertAt(reduced, ri, posChoice.pos, high)[ri]!.stops) -
                routeMinutes(ctx, run, run.stops)) *
              ctx.cfg.travelTimeWeight;
            const gain = prioGain - travelDiff;
            if (gain > EPS && (bestReplace === null || gain > bestReplace.gain + EPS)) {
              bestReplace = { pendingIdx: pi, ri, si, pos: posChoice.pos, gain };
            }
          }
        }
      }

      if (bestReplace) {
        const high = pending[bestReplace.pendingIdx]!;
        const low = ctx.needById.get(runs[bestReplace.ri]!.stops[bestReplace.si]!.needId)!;
        const reduced = removeAt(runs, bestReplace.ri, bestReplace.si);
        runs = insertAt(reduced, bestReplace.ri, bestReplace.pos, high);
        pending.splice(bestReplace.pendingIdx, 1, low);
        moves++;
        changed = true;
        continue;
      }
    }

    const current = totalCost(ctx, runs);

    // 3. Relocate: move one unfrozen stop to a better position or team.
    let didRelocate = false;
    outerRelocate: for (let ri = 0; ri < runs.length; ri++) {
      const run = runs[ri]!;
      for (let si = run.frozen; si < run.stops.length; si++) {
        const need = ctx.needById.get(run.stops[si]!.needId)!;
        const reduced = removeAt(runs, ri, si);
        const ins = bestInsertion(ctx, reduced, need);
        if (!ins.ok) continue;
        const candidate = insertAt(reduced, ins.ri, ins.pos, need);
        if (totalCost(ctx, candidate) < current - EPS) {
          runs = candidate;
          moves++;
          changed = true;
          didRelocate = true;
          break outerRelocate;
        }
      }
    }
    if (didRelocate) continue;

    // 4. Cross-team swap: exchange two unfrozen stops across teams (breaks capacity deadlocks).
    let didSwap = false;
    outerSwap: for (let r1 = 0; r1 < runs.length; r1++) {
      const run1 = runs[r1]!;
      if (run1.team.status === "UNAVAILABLE") continue;
      for (let s1 = run1.frozen; s1 < run1.stops.length; s1++) {
        const n1 = ctx.needById.get(run1.stops[s1]!.needId)!;
        for (let r2 = r1 + 1; r2 < runs.length; r2++) {
          const run2 = runs[r2]!;
          if (run2.team.status === "UNAVAILABLE") continue;
          for (let s2 = run2.frozen; s2 < run2.stops.length; s2++) {
            const n2 = ctx.needById.get(run2.stops[s2]!.needId)!;
            const stripped = removeAt(removeAt(runs, r1, s1), r2, s2);
            if (!canAccept(ctx, stripped, r1, n2.blanketsRequired)) continue;
            const p1 = bestPositionFor(ctx, stripped[r1]!, n2);
            if (!p1) continue;
            const after1 = insertAt(stripped, r1, p1.pos, n2);
            if (!canAccept(ctx, after1, r2, n1.blanketsRequired)) continue;
            const p2 = bestPositionFor(ctx, after1[r2]!, n1);
            if (!p2) continue;
            const candidate = insertAt(after1, r2, p2.pos, n1);
            if (totalCost(ctx, candidate) < current - EPS) {
              runs = candidate;
              moves++;
              changed = true;
              didSwap = true;
              break outerSwap;
            }
          }
        }
      }
    }
    if (didSwap) continue;

    // 5. Intra-route 2-opt: reverse unfrozen sub-segments to untangle crossed paths.
    outerTwoOpt: for (let ri = 0; ri < runs.length; ri++) {
      const run = runs[ri]!;
      const baseCost = routeMinutes(ctx, run, run.stops);
      for (let i = run.frozen; i < run.stops.length - 1; i++) {
        for (let j = i + 1; j < run.stops.length; j++) {
          const reversed = [
            ...run.stops.slice(0, i),
            ...run.stops.slice(i, j + 1).reverse(),
            ...run.stops.slice(j + 1),
          ];
          const t = routeMinutes(ctx, run, reversed);
          if (withinShift(ctx, run.team, t) && t < baseCost - EPS) {
            runs = runs.map((r, k) => (k === ri ? { ...r, stops: reversed } : r));
            moves++;
            changed = true;
            break outerTwoOpt;
          }
        }
      }
    }

    if (!changed) break;
  }
  return { runs, leftover: pending };
}

const PLANNABLE = new Set(["OPEN", "ASSIGNED", "PARTIAL"]);

export const planDispatch: Planner = (
  snapshot: PlanningSnapshot,
  cfg: PlannerConfig,
): PlannerResult => {
  const needById = new Map(snapshot.needs.map((n) => [n.needId, n]));
  const depotById = new Map(snapshot.depots.map((d) => [d.depotId, d]));
  const prevRuns = new Map((snapshot.previousPlan?.runs ?? []).map((r) => [r.teamId, r]));

  const prevAssign = new Map<string, string>();
  for (const r of snapshot.previousPlan?.runs ?? []) {
    for (const s of r.stops) {
      if (s.status === "OPEN" || s.status === "CLAIMED") prevAssign.set(s.needId, r.teamId);
    }
  }

  const ctx: Ctx = { cfg, needById, prevAssign, asOfMs: Date.parse(snapshot.asOf) };
  const taken = new Set<string>();

  let runs: WorkRun[] = snapshot.teams.map((team) => {
    const depot = depotById.get(team.startDepotId);
    if (!depot) throw new Error(`Team ${team.teamId} references unknown depot ${team.startDepotId}`);
    const prev = prevRuns.get(team.teamId);
    const done = (prev?.stops ?? [])
      .filter((s) => s.status === "DONE" || s.status === "NOT_FOUND")
      .map((s) => ({ ...s }));
    done.forEach((s) => taken.add(s.needId));

    let frozen: PlanningStop[] = [];
    if (prev && team.status !== "UNAVAILABLE") {
      const pending = prev.stops.filter((s) => s.status === "OPEN" || s.status === "CLAIMED");
      const claimed: PlanningStop[] = [];
      for (const s of pending) {
        if (s.status !== "CLAIMED") break;
        claimed.push(s);
      }
      frozen = claimed.length
        ? claimed
        : cfg.freezeNextStop && pending.length > 0
          ? [pending[0]!]
          : [];
      frozen = frozen.filter((s) => {
        const n = needById.get(s.needId);
        return n && PLANNABLE.has(n.fulfillmentStatus) && n.reviewStatus === "VERIFIED";
      });
    }
    frozen.forEach((s) => taken.add(s.needId));

    const lastDone = done[done.length - 1];
    const origin = lastDone
      ? (needById.get(lastDone.needId)?.location ?? depot.location)
      : depot.location;
    return {
      team,
      depot,
      done,
      stops: frozen.map((s) => ({ ...s })),
      frozen: frozen.length,
      origin,
    };
  });

  // Hard constraints beat the freeze rule: blankets that no longer exist cannot be delivered.
  // If a depot's stock fell below what committed (frozen) stops need, release the lowest
  // priority committed stops from that depot until it fits; they re-enter the pool below.
  let released = 0;
  for (const depot of snapshot.depots) {
    const sameDepot = runs.filter((r) => r.depot.depotId === depot.depotId);
    for (;;) {
      const committed = sameDepot.reduce((a, r) => a + unclaimedLoad(r.stops), 0);
      if (committed <= depot.availableBlankets) break;
      let victim: { run: WorkRun; idx: number; prio: number } | null = null;
      for (const r of sameDepot) {
        for (let i = 0; i < r.frozen; i++) {
          if (r.stops[i]!.status !== "OPEN") continue;
          const prio = needById.get(r.stops[i]!.needId)?.priorityScore ?? 0;
          if (!victim || prio < victim.prio) victim = { run: r, idx: i, prio };
        }
      }
      if (!victim) break;
      const [gone] = victim.run.stops.splice(victim.idx, 1);
      victim.run.frozen -= 1;
      taken.delete(gone!.needId);
      released += 1;
    }
    for (;;) {
      const claimedCommitted = sameDepot.reduce(
        (a, r) =>
          a + r.stops.reduce((sA, s) => (s.status === "CLAIMED" ? sA + s.blanketsToDeliver : sA), 0),
        0,
      );
      if (claimedCommitted <= depot.reservedBlankets) break;
      let victim: { run: WorkRun; idx: number; prio: number } | null = null;
      for (const r of sameDepot) {
        for (let i = 0; i < r.frozen; i++) {
          if (r.stops[i]!.status !== "CLAIMED") continue;
          const prio = needById.get(r.stops[i]!.needId)?.priorityScore ?? 0;
          if (!victim || prio < victim.prio) victim = { run: r, idx: i, prio };
        }
      }
      if (!victim) break;
      const [gone] = victim.run.stops.splice(victim.idx, 1);
      victim.run.frozen -= 1;
      taken.delete(gone!.needId);
      released += 1;
    }
  }

  const uncoveredPending: UncoveredNeed[] = [];
  const pool: Need[] = [];
  for (const n of snapshot.needs) {
    if (taken.has(n.needId)) continue;
    if (n.reviewStatus === "DISMISSED") continue;
    if (!PLANNABLE.has(n.fulfillmentStatus)) continue;
    if (n.reviewStatus === "PENDING") {
      uncoveredPending.push({ needId: n.needId, reason: "NEEDS_COORDINATOR_REVIEW" });
      continue;
    }
    pool.push(n);
  }
  pool.sort((a, b) => b.priorityScore - a.priorityScore || a.needId.localeCompare(b.needId));

  // 1. greedy insertion in priority order
  let leftover: Need[] = [];
  for (const need of pool) {
    const ins = bestInsertion(ctx, runs, need);
    if (ins.ok) runs = insertAt(runs, ins.ri, ins.pos, need);
    else leftover.push(need);
  }

  // 2. bounded local search (relocate moves + retry placing leftovers)
  const improved = improve(ctx, runs, leftover);
  runs = improved.runs;
  leftover = improved.leftover;

  const uncovered: UncoveredNeed[] = [
    ...leftover.map((n) => {
      const r = bestInsertion(ctx, runs, n);
      return {
        needId: n.needId,
        reason: r.ok ? ("NO_FEASIBLE_INSERTION" as const) : r.reason,
      };
    }),
    ...uncoveredPending,
  ].sort((a, b) => a.needId.localeCompare(b.needId));

  const plannedRuns: PlannedRun[] = runs.map((r) => {
    const minutes = routeMinutes(ctx, r, r.stops);
    const stops = [...r.done, ...r.stops].map((s, i) => ({ ...s, sequence: i + 1 }));
    const hasPending = r.stops.length > 0;
    const allClaimed = hasPending && r.stops.every((s) => s.status === "CLAIMED");
    const prev = prevRuns.get(r.team.teamId);
    return {
      runId: `run_${r.team.teamId}`,
      teamId: r.team.teamId,
      depotId: r.depot.depotId,
      claimStatus: allClaimed ? "CLAIMED" : "OPEN",
      ...(allClaimed && prev?.claimId ? { claimId: prev.claimId } : {}),
      stops,
      estimatedTravelMinutes: Math.round(minutes * 10) / 10,
      estimatedFinishAt: new Date(ctx.asOfMs + minutes * 60_000).toISOString(),
    };
  });

  const version = snapshot.nextPlanVersion ?? snapshot.currentPlanVersion + 1;
  const draft: PlanCandidate = {
    planVersion: version,
    parentVersion: snapshot.currentPlanVersion,
    inputStateRevision: snapshot.stateRevision,
    createdAt: snapshot.asOf,
    runs: plannedRuns,
    uncovered,
    objectiveBreakdown: {
      coveredPriority: 0,
      estimatedTravelMinutes: 0,
      disruptionCost: 0,
      totalScore: 0,
    },
  };

  const diff = diffPlans(snapshot.previousPlan, draft, snapshot.needs);
  const coveredPriority = plannedRuns
    .flatMap((r) => r.stops)
    .reduce((a, s) => a + (needById.get(s.needId)?.priorityScore ?? 0), 0);
  const travel = plannedRuns.reduce((a, r) => a + r.estimatedTravelMinutes, 0);
  const disruption = diff.movedStopIds.length * cfg.disruptionWeight;
  draft.objectiveBreakdown = {
    coveredPriority: Math.round(coveredPriority * 100) / 100,
    estimatedTravelMinutes: Math.round(travel * 10) / 10,
    disruptionCost: disruption,
    totalScore:
      Math.round(
        (cfg.priorityWeight * coveredPriority - cfg.travelTimeWeight * travel - disruption) * 100,
      ) / 100,
  };

  return {
    candidate: draft,
    diff,
    diagnostics: [
      `placed ${pool.length - uncovered.filter((u) => u.reason !== "NEEDS_COORDINATOR_REVIEW").length}/${pool.length} plannable needs`,
      `frozen stops kept: ${runs.reduce((a, r) => a + r.frozen, 0)}`,
      ...(released ? [`released ${released} committed stop(s): depot stock fell below committed work`] : []),
    ],
  };
};
