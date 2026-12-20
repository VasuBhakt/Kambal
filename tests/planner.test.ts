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

  it("swaps geographically mismatched stops across full teams instead of crossing the city", () => {
    // North depot/team starts holding a deep-South stop; South depot/team holds a North stop.
    // Both vans are at full 2/2 capacity, so only a cross-team swap can fix the routes.
    const northDepot = mkDepot("d_north", 22.62, 88.36, 10);
    const southDepot = mkDepot("d_south", 22.47, 88.36, 10);
    const northTeam = mkTeam("t_north", "d_north", 2);
    const southTeam = mkTeam("t_south", "d_south", 2);
    const nAnchor = mkNeed("n_anchor", 22.619, 88.361, 1, 9);
    const sAnchor = mkNeed("s_anchor", 22.471, 88.361, 1, 9);
    const nStop = mkNeed("n_stop", 22.618, 88.362, 1, 5);
    const sStop = mkNeed("s_stop", 22.472, 88.362, 1, 5);

    const prevSnap = mkSnap({
      depots: [northDepot, southDepot],
      teams: [northTeam, southTeam],
      needs: [nAnchor, sAnchor, nStop, sStop],
    });
    const basePlan = planDispatch(prevSnap, CFG).candidate;
    // Deliberately misassign stop #2 on both full teams
    basePlan.runs.find((r) => r.teamId === "t_north")!.stops[1] = {
      stopId: "s_stop",
      needId: "s_stop",
      sequence: 2,
      blanketsToDeliver: 1,
      status: "OPEN",
    };
    basePlan.runs.find((r) => r.teamId === "t_south")!.stops[1] = {
      stopId: "n_stop",
      needId: "n_stop",
      sequence: 2,
      blanketsToDeliver: 1,
      status: "OPEN",
    };

    const repaired = planDispatch(
      { ...prevSnap, previousPlan: basePlan, currentPlanVersion: 1 },
      CFG,
    ).candidate;

    assertFeasible(prevSnap, repaired, CFG);
    const northStops = repaired.runs.find((r) => r.teamId === "t_north")!.stops.map((s) => s.needId);
    const southStops = repaired.runs.find((r) => r.teamId === "t_south")!.stops.map((s) => s.needId);
    expect(northStops).toEqual(["n_anchor", "n_stop"]);
    expect(southStops).toEqual(["s_anchor", "s_stop"]);
  });
});
