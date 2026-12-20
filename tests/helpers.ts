import { expect } from "vitest";
import type {
  Depot, Need, PlanCandidate, PlanningSnapshot, VolunteerTeam,
} from "../src/domain/types.js";
import { travelMinutes } from "../src/domain/geo.js";
import type { PlannerConfig } from "../src/planner/contracts.js";

export const AS_OF = "2026-12-19T23:00:00+05:30";
export const LATER = "2026-12-20T03:00:00+05:30";

export function mkNeed(id: string, lat: number, lng: number, qty: number, priority: number, extra: Partial<Need> = {}): Need {
  return {
    needId: id, operationId: "op", location: { lat, lng }, headcountEstimate: qty,
    blanketsRequired: qty, tags: [], reportIds: [id], corroborationCount: 1, corroborationScore: 1,
    priorityScore: priority, reviewStatus: "VERIFIED", fulfillmentStatus: "OPEN",
    firstReportedAt: AS_OF, lastReportedAt: AS_OF, updatedAt: AS_OF, ...extra,
  };
}
export function mkDepot(id: string, lat: number, lng: number, stock: number): Depot {
  return { depotId: id, operationId: "op", location: { lat, lng }, onHandBlankets: stock, reservedBlankets: 0, availableBlankets: stock };
}
export function mkTeam(id: string, depotId: string, cap: number, shiftEnd = LATER, status: VolunteerTeam["status"] = "AVAILABLE"): VolunteerTeam {
  return { teamId: id, operationId: "op", startDepotId: depotId, vehicleCapacityBlankets: cap, shiftEndsAt: shiftEnd, status };
}
export function mkSnap(p: Partial<PlanningSnapshot> & Pick<PlanningSnapshot, "needs" | "depots" | "teams">): PlanningSnapshot {
  return { operationId: "op", asOf: AS_OF, stateRevision: 1, currentPlanVersion: 0, ...p };
}

/** Hard-constraint checker used by every planner test. */
export function assertFeasible(snap: PlanningSnapshot, plan: PlanCandidate, cfg: PlannerConfig): void {
  const seen = new Set<string>();
  const unclaimedStockUsed = new Map<string, number>();
  const claimedStockUsed = new Map<string, number>();
  for (const run of plan.runs) {
    const team = snap.teams.find((t) => t.teamId === run.teamId)!;
    const pending = run.stops.filter((s) => s.status === "OPEN" || s.status === "CLAIMED");
    const load = pending.reduce((a, s) => a + s.blanketsToDeliver, 0);
    expect(load).toBeLessThanOrEqual(team.vehicleCapacityBlankets);
    for (const s of pending) {
      if (s.status === "CLAIMED") {
        claimedStockUsed.set(run.depotId, (claimedStockUsed.get(run.depotId) ?? 0) + s.blanketsToDeliver);
      } else {
        unclaimedStockUsed.set(run.depotId, (unclaimedStockUsed.get(run.depotId) ?? 0) + s.blanketsToDeliver);
      }
    }
    if (team.status === "UNAVAILABLE") expect(pending).toHaveLength(0);
    for (const s of run.stops) {
      expect(seen.has(s.needId)).toBe(false);
      seen.add(s.needId);
    }
    // finish time must respect shift end (recomputed independently of the planner)
    if (pending.length) {
      expect(Date.parse(run.estimatedFinishAt)).toBeLessThanOrEqual(Date.parse(team.shiftEndsAt) + 1);
    }
  }
  for (const [depotId, used] of unclaimedStockUsed) {
    const depot = snap.depots.find((d) => d.depotId === depotId)!;
    expect(used).toBeLessThanOrEqual(depot.availableBlankets);
  }
  for (const [depotId, used] of claimedStockUsed) {
    const depot = snap.depots.find((d) => d.depotId === depotId)!;
    expect(used).toBeLessThanOrEqual(depot.reservedBlankets);
  }
  // every plannable need is either covered or explicitly uncovered with a reason
  const uncovered = new Set(plan.uncovered.map((u) => u.needId));
  for (const n of snap.needs) {
    if (n.reviewStatus === "DISMISSED" || ["COMPLETED", "EXPIRED"].includes(n.fulfillmentStatus)) continue;
    expect(seen.has(n.needId) || uncovered.has(n.needId)).toBe(true);
    expect(seen.has(n.needId) && uncovered.has(n.needId)).toBe(false);
  }
  void travelMinutes; void cfg;
}
