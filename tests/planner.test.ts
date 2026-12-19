import { describe, expect, it } from "vitest";
import { DEFAULT_PLANNER_CONFIG as CFG, planDispatch } from "../src/planner/plan.js";
import { buildSeedSnapshot } from "../src/sim/seed.js";
import { assertFeasible, mkDepot, mkNeed, mkSnap, mkTeam } from "./helpers.js";

describe("planDispatch: hard constraints", () => {
  it("produces a feasible plan on the seeded night, with a reason for every uncovered need", () => {
    const { snapshot } = buildSeedSnapshot();
    const { candidate } = planDispatch(snapshot, CFG);
    assertFeasible(snapshot, candidate, CFG);
    expect(candidate.uncovered.length).toBeGreaterThan(0); // stock is deliberately tight
    for (const u of candidate.uncovered) expect(u.reason).toBeTruthy();
  });

  it("is deterministic: identical input gives identical output", () => {
    const { snapshot } = buildSeedSnapshot();
    expect(planDispatch(snapshot, CFG)).toEqual(planDispatch(structuredClone(snapshot), CFG));
  });

  it("never exceeds vehicle capacity", () => {
    const snap = mkSnap({
      depots: [mkDepot("d", 22.5, 88.3, 100)],
      teams: [mkTeam("t", "d", 2)],
      needs: [mkNeed("A", 22.501, 88.3, 2, 5), mkNeed("B", 22.502, 88.3, 2, 1)],
    });
    const { candidate } = planDispatch(snap, CFG);
    assertFeasible(snap, candidate, CFG);
    expect(candidate.uncovered).toEqual([{ needId: "B", reason: "TEAM_CAPACITY_EXCEEDED" }]);
  });

  it("allocates scarce shared depot stock to the higher priority need first", () => {
    const snap = mkSnap({
      depots: [mkDepot("d", 22.5, 88.3, 3)],
      teams: [mkTeam("t1", "d", 10), mkTeam("t2", "d", 10)], // two teams share ONE depot's stock
      needs: [mkNeed("low", 22.501, 88.3, 2, 1), mkNeed("high", 22.502, 88.3, 2, 9), mkNeed("tiny", 22.503, 88.3, 1, 0.5)],
    });
    const { candidate } = planDispatch(snap, CFG);
    assertFeasible(snap, candidate, CFG);
    const covered = candidate.runs.flatMap((r) => r.stops.map((s) => s.needId));
    expect(covered).toContain("high");
    expect(candidate.uncovered.find((u) => u.needId === "low")?.reason).toBe("INSUFFICIENT_DEPOT_STOCK");
  });

  it("respects shift end", () => {
    const snap = mkSnap({
      depots: [mkDepot("d", 22.5, 88.3, 10)],
      teams: [mkTeam("t", "d", 10, "2026-12-19T23:10:00+05:30")],
      needs: [mkNeed("far", 22.8, 88.6, 1, 5)], // tens of km away
    });
    const { candidate } = planDispatch(snap, CFG);
    expect(candidate.uncovered).toEqual([{ needId: "far", reason: "SHIFT_END_CONSTRAINT" }]);
  });

  it("reports NO_AVAILABLE_TEAM and NEEDS_COORDINATOR_REVIEW explicitly", () => {
    const none = mkSnap({
      depots: [mkDepot("d", 22.5, 88.3, 10)],
      teams: [mkTeam("t", "d", 10, undefined, "UNAVAILABLE")],
      needs: [mkNeed("A", 22.501, 88.3, 1, 5), mkNeed("P", 22.502, 88.3, 1, 5, { reviewStatus: "PENDING" })],
    });
    const { candidate } = planDispatch(none, CFG);
    expect(candidate.uncovered).toEqual([
      { needId: "A", reason: "NO_AVAILABLE_TEAM" },
      { needId: "P", reason: "NEEDS_COORDINATOR_REVIEW" },
    ]);
  });
});
