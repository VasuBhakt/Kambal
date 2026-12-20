import { describe, expect, it } from "vitest";
import type { DomainEvent } from "../src/events/contracts.js";
import { DEFAULT_PLANNER_CONFIG as CFG, planDispatch } from "../src/planner/plan.js";
import { replan, StalePlanRetriesExhausted } from "../src/service/replan.js";
import { buildSeedSnapshot, OPERATION_ID } from "../src/sim/seed.js";
import { InMemoryOperationStore } from "../src/store/memory.js";
import { assertFeasible } from "./helpers.js";

const ev = (id: string, type: DomainEvent["type"], payload: Record<string, unknown>): DomainEvent => ({
  eventId: id, operationId: OPERATION_ID, type, occurredAt: "x", payload,
});
const fresh = () => new InMemoryOperationStore(buildSeedSnapshot().snapshot);

describe("stale-plan rejection (the headline behaviour)", () => {
  it("commits first try when nothing changes", async () => {
    const store = fresh();
    const out = await replan(store, planDispatch, CFG);
    expect(out.attempts).toBe(1);
    expect(out.rejected).toHaveLength(0);
  });

  it("rejects a candidate when an event lands mid-calculation, then recomputes and commits", async () => {
    const store = fresh();
    await replan(store, planDispatch, CFG); // v1
    const out = await replan(store, planDispatch, CFG, {
      hooks: {
        betweenSnapshotAndCommit: async ({ attempt }) => {
          if (attempt === 1) await store.applyEvent(ev("evt_drop", "VOLUNTEER_UNAVAILABLE", { teamId: "team_2" }));
        },
      },
    });
    expect(out.attempts).toBe(2);
    expect(out.rejected).toHaveLength(1);
    expect(out.rejected[0]!.actualStateRevision).toBe(out.rejected[0]!.inputStateRevision + 1);
    expect(out.committed.planVersion).toBeGreaterThan(out.rejected[0]!.planVersion);
    // the replacement was computed from the NEW state: team_2 has no work
    expect(out.committed.runs.find((r) => r.teamId === "team_2")!.stops).toHaveLength(0);

    const types = (await store.getLog()).map((l) => l.type);
    const i = types.indexOf("PLAN_REJECTED_STALE");
    expect(i).toBeGreaterThan(-1);
    expect(types.slice(i)).toContain("PLAN_COMMITTED");
  });

  it("two planners racing: the loser is rejected on plan version and retries", async () => {
    const store = fresh();
    const out = await replan(store, planDispatch, CFG, {
      hooks: {
        betweenSnapshotAndCommit: async ({ attempt }) => {
          if (attempt === 1) await replan(store, planDispatch, CFG); // a second planner commits first
        },
      },
    });
    expect(out.attempts).toBe(2);
    expect(out.rejected).toHaveLength(1);
  });

  it("gives up after bounded retries instead of looping forever", async () => {
    const store = fresh();
    let n = 0;
    await expect(
      replan(store, planDispatch, CFG, {
        maxAttempts: 3,
        hooks: {
          betweenSnapshotAndCommit: async () => {
            await store.applyEvent(ev(`evt_${n++}`, "STOCK_CHANGED", { depotId: "depot_south", availableBlankets: 8 - n }));
          },
        },
      }),
    ).rejects.toBeInstanceOf(StalePlanRetriesExhausted);
  });
});

describe("idempotent events", () => {
  it("a duplicate eventId is not applied twice and does not bump the revision", async () => {
    const store = fresh();
    await replan(store, planDispatch, CFG);
    const before = (await store.readSnapshot()).stateRevision;
    const e = ev("evt_dup", "VOLUNTEER_UNAVAILABLE", { teamId: "team_1" });
    expect((await store.applyEvent(e)).status).toBe("APPLIED");
    const mid = (await store.readSnapshot()).stateRevision;
    expect(mid).toBe(before + 1);
    expect((await store.applyEvent(e)).status).toBe("ALREADY_APPLIED");
    expect((await store.readSnapshot()).stateRevision).toBe(mid);
  });

  it("an invalid event gets a terminal IGNORED_STALE outcome and no revision bump", async () => {
    const store = fresh();
    await replan(store, planDispatch, CFG);
    const before = (await store.readSnapshot()).stateRevision;
    const bad = ev("evt_bad", "STOP_DONE", { stopId: "does-not-exist" });
    expect((await store.applyEvent(bad)).status).toBe("IGNORED_STALE");
    expect((await store.applyEvent(bad)).status).toBe("ALREADY_APPLIED");
    expect((await store.readSnapshot()).stateRevision).toBe(before);
  });

  it("ordinary mutations never fail each other (no expected-revision condition)", async () => {
    const store = fresh();
    const results = await Promise.all([
      store.applyEvent(ev("p1", "STOCK_CHANGED", { depotId: "depot_central", availableBlankets: 9 })),
      store.applyEvent(ev("p2", "STOCK_CHANGED", { depotId: "depot_south", availableBlankets: 5 })),
      store.applyEvent(ev("p3", "VOLUNTEER_UNAVAILABLE", { teamId: "team_3" })),
    ]);
    expect(results.every((r) => r.status === "APPLIED")).toBe(true);
  });

  it("reserves stock atomically on claimRun, handles conflicts, STOP_DONE, and VOLUNTEER_UNAVAILABLE", async () => {
    const store = fresh();
    const { committed } = await replan(store, planDispatch, CFG);
    const run = committed.runs.find((r) => r.stops.length > 0)!;
    const runQty = run.stops.reduce((a, s) => a + s.blanketsToDeliver, 0);
    const snap0 = await store.readSnapshot();
    const depot0 = snap0.depots.find((d) => d.depotId === run.depotId)!;

    // Wrong plan version fails with STALE_PLAN
    const stale = await store.claimRun({
      runId: run.runId,
      claimId: "c_stale",
      expectedPlanVersion: committed.planVersion + 1,
    });
    expect(stale).toMatchObject({ status: "CONFLICT", code: "STALE_PLAN" });

    // Competing claims on same run: only one succeeds
    const [a, b] = await Promise.all([
      store.claimRun({
        runId: run.runId,
        claimId: "c_race_1",
        expectedPlanVersion: committed.planVersion,
      }),
      store.claimRun({
        runId: run.runId,
        claimId: "c_race_2",
        expectedPlanVersion: committed.planVersion,
      }),
    ]);
    const won = [a, b].filter((r) => r.status === "CLAIMED");
    const lost = [a, b].filter((r) => r.status === "CONFLICT");
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(1);
    expect(lost[0]).toMatchObject({ status: "CONFLICT", code: "ALREADY_CLAIMED" });

    const winner = won[0] as Extract<typeof a, { status: "CLAIMED" }>;
    expect(winner.reservedBlankets).toBe(runQty);

    // Same claimId replays idempotently
    const replay = await store.claimRun({
      runId: run.runId,
      claimId: winner.claimId,
      expectedPlanVersion: committed.planVersion,
    });
    expect(replay).toMatchObject({ status: "CLAIMED", idempotentReplay: true });

    // Replan while claimed preserves feasibility and claimed stop status
    const replanned = await replan(store, planDispatch, CFG);
    const snapReplan = await store.readSnapshot();
    assertFeasible(snapReplan, replanned.committed, CFG);
    const depotAfterClaim = snapReplan.depots.find((d) => d.depotId === run.depotId)!;
    expect(depotAfterClaim.availableBlankets).toBe(depot0.availableBlankets - runQty);
    expect(depotAfterClaim.reservedBlankets).toBe(depot0.reservedBlankets + runQty);

    // Mark first claimed stop DONE -> consumes reservedBlankets and onHandBlankets
    const stop0 = run.stops[0]!;
    await store.applyEvent(ev("done_claimed_1", "STOP_DONE", { stopId: stop0.stopId }));
    const snapDone = await store.readSnapshot();
    const depotDone = snapDone.depots.find((d) => d.depotId === run.depotId)!;
    expect(depotDone.reservedBlankets).toBe(runQty - stop0.blanketsToDeliver);
    expect(depotDone.onHandBlankets).toBe(depot0.onHandBlankets - stop0.blanketsToDeliver);
    expect(depotDone.availableBlankets).toBe(depot0.availableBlankets - runQty);

    // Team goes UNAVAILABLE -> releases remaining reserved blankets back to available
    await store.applyEvent(ev("unavail_claimed_1", "VOLUNTEER_UNAVAILABLE", { teamId: run.teamId }));
    const snapRel = await store.readSnapshot();
    const depotRel = snapRel.depots.find((d) => d.depotId === run.depotId)!;
    expect(depotRel.reservedBlankets).toBe(0);
    expect(depotRel.availableBlankets).toBe(depotRel.onHandBlankets);
  });

  it("rejects claimRun with INSUFFICIENT_STOCK when depot stock drops below run need", async () => {
    const store = fresh();
    const { committed } = await replan(store, planDispatch, CFG);
    const run = committed.runs.find((r) => r.stops.length > 0)!;
    await store.applyEvent(
      ev("drop_stock", "STOCK_CHANGED", { depotId: run.depotId, availableBlankets: 1 }),
    );
    const res = await store.claimRun({
      runId: run.runId,
      claimId: "c_low_stock",
      expectedPlanVersion: committed.planVersion,
    });
    expect(res).toMatchObject({ status: "CONFLICT", code: "INSUFFICIENT_STOCK" });
  });

  it("handles STOP_NOT_FOUND on a claimed stop by releasing stock without reducing on-hand inventory", async () => {
    const store = fresh();
    const { committed } = await replan(store, planDispatch, CFG);
    const run = committed.runs.find((r) => r.stops.length > 0)!;
    const stop0 = run.stops[0]!;
    const runQty = run.stops.reduce((a, s) => a + s.blanketsToDeliver, 0);
    const snap0 = await store.readSnapshot();
    const depot0 = snap0.depots.find((d) => d.depotId === run.depotId)!;

    await store.claimRun({
      runId: run.runId,
      claimId: "c_notfound_test",
      expectedPlanVersion: committed.planVersion,
    });

    const applied = await store.applyEvent(ev("nf_1", "STOP_NOT_FOUND", { stopId: stop0.stopId }));
    expect(applied.status).toBe("APPLIED");

    // Duplicate STOP_NOT_FOUND is ignored cleanly by event idempotency
    const dup = await store.applyEvent(ev("nf_1", "STOP_NOT_FOUND", { stopId: stop0.stopId }));
    expect(dup.status).toBe("ALREADY_APPLIED");

    const snapAfter = await store.readSnapshot();
    const depotAfter = snapAfter.depots.find((d) => d.depotId === run.depotId)!;
    expect(depotAfter.onHandBlankets).toBe(depot0.onHandBlankets);
    expect(depotAfter.reservedBlankets).toBe(runQty - stop0.blanketsToDeliver);
    expect(depotAfter.availableBlankets).toBe(
      depot0.availableBlankets - runQty + stop0.blanketsToDeliver,
    );
    expect(snapAfter.needs.find((n) => n.needId === stop0.needId)?.fulfillmentStatus).toBe(
      "EXPIRED",
    );

    const next = await replan(store, planDispatch, CFG);
    const snapReplan = await store.readSnapshot();
    assertFeasible(snapReplan, next.committed, CFG);
    const keptStop = next.committed.runs
      .find((r) => r.teamId === run.teamId)
      ?.stops.find((s) => s.stopId === stop0.stopId);
    expect(keptStop?.status).toBe("NOT_FOUND");
  });
});
