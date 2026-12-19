import { describe, expect, it } from "vitest";
import { applyEventToSnapshot } from "../src/events/apply.js";
import type { DomainEvent } from "../src/events/contracts.js";
import { DEFAULT_PLANNER_CONFIG as CFG, planDispatch } from "../src/planner/plan.js";
import { buildSeedSnapshot, OPERATION_ID } from "../src/sim/seed.js";
import { assertFeasible } from "./helpers.js";

const ev = (id: string, type: DomainEvent["type"], payload: Record<string, unknown>): DomainEvent => ({
  eventId: id, operationId: OPERATION_ID, type, occurredAt: "x", payload,
});

function planned() {
  const { snapshot } = buildSeedSnapshot();
  const r = planDispatch(snapshot, CFG);
  return { ...snapshot, previousPlan: r.candidate, currentPlanVersion: r.candidate.planVersion };
}

describe("repair", () => {
  it("completed stops stay fixed and on the same team", () => {
    const snap = planned();
    const run = snap.previousPlan!.runs.find((r) => r.stops.length > 1)!;
    const stopId = run.stops[0]!.stopId;
    applyEventToSnapshot(snap, ev("e1", "STOP_DONE", { stopId }));
    const { candidate, diff } = planDispatch(snap, CFG);
    assertFeasible(snap, candidate, CFG);
    const newRun = candidate.runs.find((r) => r.teamId === run.teamId)!;
    expect(newRun.stops[0]).toMatchObject({ stopId, status: "DONE" });
    expect(diff.movedStopIds).not.toContain(stopId);
    expect(diff.metrics.completedStopsPreserved).toBe(1);
  });

  it("a volunteer dropout reassigns their pending work or gives an explicit reason", () => {
    const snap = planned();
    const dropped = snap.previousPlan!.runs.find((r) => r.stops.length >= 2)!;
    applyEventToSnapshot(snap, ev("e2", "VOLUNTEER_UNAVAILABLE", { teamId: dropped.teamId }));
    const { candidate } = planDispatch(snap, CFG);
    assertFeasible(snap, candidate, CFG);
    expect(candidate.runs.find((r) => r.teamId === dropped.teamId)!.stops).toHaveLength(0);
    for (const s of dropped.stops) {
      const covered = candidate.runs.some((r) => r.stops.some((x) => x.needId === s.needId));
      const reason = candidate.uncovered.find((u) => u.needId === s.needId);
      expect(covered || !!reason).toBe(true);
    }
  });

  it("the disruption penalty keeps unaffected stops from moving when capacity is not binding", () => {
    // Capacity and stock are generous here so priority-driven displacement cannot occur;
    // what remains is the pure stability-vs-travel trade-off the penalty controls.
    const { snapshot } = buildSeedSnapshot();
    snapshot.teams.forEach((t) => (t.vehicleCapacityBlankets = 30));
    snapshot.depots.forEach((d) => (d.availableBlankets = 60));
    const r = planDispatch(snapshot, CFG);
    const snap = { ...snapshot, previousPlan: r.candidate, currentPlanVersion: 1 };
    const dropped = snap.previousPlan!.runs.find((x) => x.stops.length >= 2)!;
    applyEventToSnapshot(snap, ev("e3", "VOLUNTEER_UNAVAILABLE", { teamId: dropped.teamId }));
    const sticky = planDispatch(snap, { ...CFG, disruptionWeight: 100 });
    const loose = planDispatch(snap, { ...CFG, disruptionWeight: 0 });
    const droppedIds = new Set(dropped.stops.map((s) => s.needId));
    for (const id of sticky.diff.movedStopIds) expect(droppedIds.has(id)).toBe(true);
    expect(sticky.diff.movedStopIds.length).toBeLessThanOrEqual(loose.diff.movedStopIds.length);
    expect(sticky.candidate.uncovered).toHaveLength(0);
  });

  it("when capacity is scarce, higher-priority orphaned needs may displace lower-priority stops (priority dominates disruption)", () => {
    const snap = planned();
    const dropped = snap.previousPlan!.runs.find((x) => x.stops.length >= 2)!;
    applyEventToSnapshot(snap, ev("e3b", "VOLUNTEER_UNAVAILABLE", { teamId: dropped.teamId }));
    const { candidate } = planDispatch(snap, { ...CFG, disruptionWeight: 100 });
    assertFeasible(snap, candidate, CFG);
    const priority = new Map(snap.needs.map((n) => [n.needId, n.priorityScore]));
    const coveredMin = Math.min(...candidate.runs.flatMap((r) => r.stops.map((s) => priority.get(s.needId)!)));
    // no uncovered need outranks a covered, non-frozen need that could have been swapped for it
    // (greedy-by-priority guarantee, checked loosely): uncovered needs are all low priority
    for (const u of candidate.uncovered) expect(priority.get(u.needId)!).toBeLessThanOrEqual(coveredMin + 1.5);
  });

  it("the stop currently being driven to is frozen for available teams", () => {
    const snap = planned();
    const droppedTeam = snap.previousPlan!.runs.find((r) => r.stops.length >= 2)!.teamId;
    applyEventToSnapshot(snap, ev("e4", "VOLUNTEER_UNAVAILABLE", { teamId: droppedTeam }));
    const { candidate } = planDispatch(snap, CFG);
    for (const prev of snap.previousPlan!.runs) {
      if (prev.teamId === droppedTeam || prev.stops.length === 0) continue;
      const now = candidate.runs.find((r) => r.teamId === prev.teamId)!;
      expect(now.stops[0]!.needId).toBe(prev.stops[0]!.needId);
    }
  });

  it("reduced stock turns pending stops into INSUFFICIENT_DEPOT_STOCK uncovered needs", () => {
    const snap = planned();
    applyEventToSnapshot(snap, ev("e5", "STOCK_CHANGED", { depotId: "depot_central", availableBlankets: 4 }));
    const { candidate } = planDispatch(snap, CFG);
    assertFeasible(snap, candidate, CFG);
    expect(candidate.uncovered.some((u) => u.reason === "INSUFFICIENT_DEPOT_STOCK")).toBe(true);
  });

  it("repair is deterministic", () => {
    const snap = planned();
    applyEventToSnapshot(snap, ev("e6", "VOLUNTEER_UNAVAILABLE", { teamId: "team_2" }));
    expect(planDispatch(snap, CFG)).toEqual(planDispatch(structuredClone(snap), CFG));
  });
});
