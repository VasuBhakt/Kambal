import type { Need, PlanCandidate } from "../domain/types.js";
import type { PlanDiff } from "./contracts.js";

interface Entry {
  teamId: string;
  status: string;
}

function index(plan: PlanCandidate | undefined): Map<string, Entry> {
  const m = new Map<string, Entry>();
  for (const run of plan?.runs ?? []) {
    for (const s of run.stops) m.set(s.stopId, { teamId: run.teamId, status: s.status });
  }
  return m;
}

function teamOrder(plan: PlanCandidate | undefined, teamId: string): string[] {
  return plan?.runs.find((r) => r.teamId === teamId)?.stops.map((s) => s.stopId) ?? [];
}

export function diffPlans(
  prev: PlanCandidate | undefined,
  next: PlanCandidate,
  needs: Need[],
): PlanDiff {
  const p = index(prev);
  const n = index(next);
  const prio = new Map(needs.map((x) => [x.needId, x.priorityScore]));

  const added: string[] = [];
  const removed: string[] = [];
  const moved: string[] = [];
  const reordered: string[] = [];
  const unchanged: string[] = [];

  for (const [id, e] of n) {
    const before = p.get(id);
    if (!before) added.push(id);
    else if (before.teamId !== e.teamId && before.status !== "DONE" && before.status !== "NOT_FOUND") {
      moved.push(id);
    }
  }
  for (const [id, e] of p) {
    if (!n.has(id) && e.status !== "DONE" && e.status !== "NOT_FOUND") removed.push(id);
  }

  // Reordered: same team before and after, but relative order among common stops changed.
  const teamIds = new Set(next.runs.map((r) => r.teamId));
  for (const teamId of teamIds) {
    const prevList = teamOrder(prev, teamId);
    const nextList = teamOrder(next, teamId);
    const common = new Set(
      nextList.filter((id) => prevList.includes(id) && p.get(id)?.teamId === teamId),
    );
    const a = prevList.filter((id) => common.has(id));
    const b = nextList.filter((id) => common.has(id));
    for (const id of common) {
      if (a.indexOf(id) !== b.indexOf(id)) reordered.push(id);
    }
  }

  const movedSet = new Set(moved);
  const reorderedSet = new Set(reordered);
  for (const [id] of n) {
    if (p.has(id) && !movedSet.has(id) && !reorderedSet.has(id)) unchanged.push(id);
  }

  const sumPrio = (m: Map<string, Entry>) =>
    [...m.keys()].reduce((acc, id) => acc + (prio.get(id) ?? 0), 0);
  const travel = (pl?: PlanCandidate) =>
    (pl?.runs ?? []).reduce((acc, r) => acc + r.estimatedTravelMinutes, 0);
  const doneNow = [...n.values()].filter((e) => e.status === "DONE").length;

  return {
    addedStopIds: added.sort(),
    removedStopIds: removed.sort(),
    movedStopIds: moved.sort(),
    reorderedStopIds: reordered.sort(),
    unchangedStopIds: unchanged.sort(),
    metrics: {
      coveredPriorityBefore: sumPrio(p),
      coveredPriorityAfter: sumPrio(n),
      travelMinutesBefore: travel(prev),
      travelMinutesAfter: travel(next),
      completedStopsPreserved: doneNow,
      uncoveredBefore: prev?.uncovered.length ?? 0,
      uncoveredAfter: next.uncovered.length,
    },
  };
}
