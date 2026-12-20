import { PutRuleCommand } from "@aws-sdk/client-eventbridge";
import { beforeAll, describe, expect, it } from "vitest";
import type { DomainEvent } from "../src/events/contracts.js";
import {
  createEventBridgeClient,
  EVENT_SOURCE,
  OUTREACH_STATE_CHANGED,
  publishOutreachStateChanged,
} from "../src/events/eventbridge.js";
import { handler as repairHandler } from "../src/handlers/repair.js";
import { DEFAULT_PLANNER_CONFIG as CFG, planDispatch } from "../src/planner/plan.js";
import { replan, StalePlanRetriesExhausted } from "../src/service/replan.js";
import { buildSeedSnapshot, OPERATION_ID } from "../src/sim/seed.js";
import {
  createDynamoClients,
  DynamoOperationStore,
  ensureOperationsTable,
  seedOperationInDynamo,
} from "../src/store/dynamo.js";

const ENDPOINT =
  process.env.KAMBAL_DYNAMODB_ENDPOINT ||
  process.env.DYNAMODB_ENDPOINT ||
  "http://localhost:4566";
const TABLE = process.env.KAMBAL_TABLE_NAME || "KambalOperations";

const requireDynamo = process.env.KAMBAL_REQUIRE_DYNAMO === "1";

const ev = (
  id: string,
  type: DomainEvent["type"],
  payload: Record<string, unknown>,
  opId = OPERATION_ID,
): DomainEvent => ({
  eventId: id,
  operationId: opId,
  type,
  occurredAt: "2026-12-19T23:05:00+05:30",
  payload,
});

describe.runIf(requireDynamo)(
  "DynamoOperationStore against LocalStack",
  () => {
    const { client, doc } = createDynamoClients({ endpoint: ENDPOINT, region: "ap-south-1" });

    beforeAll(async () => {
      await ensureOperationsTable(client, TABLE);
    });

    async function freshStore(opSuffix: string) {
      const { snapshot } = buildSeedSnapshot();
      const opId = `${OPERATION_ID}_${opSuffix}_${Date.now()}`;
      snapshot.operationId = opId;
      snapshot.needs.forEach((n) => {
        n.operationId = opId;
      });
      snapshot.depots.forEach((d) => {
        d.operationId = opId;
      });
      snapshot.teams.forEach((t) => {
        t.operationId = opId;
      });
      await seedOperationInDynamo(doc, TABLE, snapshot);
      return { store: new DynamoOperationStore(doc, TABLE, opId), opId };
    }

    it("commits first plan and preserves stateRevision + snapshot roundtrip", async () => {
      const { store } = await freshStore("initial");
      const out = await replan(store, planDispatch, CFG);
      expect(out.attempts).toBe(1);
      expect(out.committed.planVersion).toBe(1);

      const snap = await store.readSnapshot();
      expect(snap.currentPlanVersion).toBe(1);
      expect(snap.stateRevision).toBe(2);
      expect(snap.previousPlan?.planVersion).toBe(1);
      expect(snap.previousPlan?.runs).toHaveLength(3);
    });

    it("rejects stale candidate when an event lands mid-calculation, then recomputes and commits", async () => {
      const { store, opId } = await freshStore("stale");
      await replan(store, planDispatch, CFG); // v1

      const out = await replan(store, planDispatch, CFG, {
        hooks: {
          betweenSnapshotAndCommit: async ({ attempt }) => {
            if (attempt === 1) {
              await store.applyEvent(
                ev("evt_drop_team2", "VOLUNTEER_UNAVAILABLE", { teamId: "team_2" }, opId),
              );
            }
          },
        },
      });

      expect(out.attempts).toBe(2);
      expect(out.rejected).toHaveLength(1);
      expect(out.rejected[0]!.planVersion).toBe(2);
      expect(out.rejected[0]!.actualStateRevision).toBe(
        out.rejected[0]!.inputStateRevision + 1,
      );
      expect(out.committed.planVersion).toBe(3);
      expect(out.committed.runs.find((r) => r.teamId === "team_2")!.stops).toHaveLength(0);

      const types = (await store.getLog()).map((l) => l.type);
      const idx = types.indexOf("PLAN_REJECTED_STALE");
      expect(idx).toBeGreaterThan(-1);
      expect(types.slice(idx)).toContain("PLAN_COMMITTED");
    });

    it("two planners racing: loser is rejected on plan version and retries", async () => {
      const { store } = await freshStore("race");
      const out = await replan(store, planDispatch, CFG, {
        hooks: {
          betweenSnapshotAndCommit: async ({ attempt }) => {
            if (attempt === 1) await replan(store, planDispatch, CFG);
          },
        },
      });
      expect(out.attempts).toBe(2);
      expect(out.rejected).toHaveLength(1);
    });

    it("enforces idempotency for duplicate events and terminal IGNORED_STALE", async () => {
      const { store, opId } = await freshStore("idem");
      const firstPlan = await replan(store, planDispatch, CFG);
      const doneStop = firstPlan.committed.runs[0]!.stops[0]!;

      const before = (await store.readSnapshot()).stateRevision;
      const doneEv = ev("evt_done_1", "STOP_DONE", { stopId: doneStop.stopId }, opId);
      expect((await store.applyEvent(doneEv)).status).toBe("APPLIED");
      const mid = (await store.readSnapshot()).stateRevision;
      expect(mid).toBe(before + 1);
      expect((await store.applyEvent(doneEv)).status).toBe("ALREADY_APPLIED");
      expect((await store.readSnapshot()).stateRevision).toBe(mid);

      // Verify STOP_DONE actually persisted on the active plan, need, and depot
      const afterDone = await store.readSnapshot();
      const persistedStop = afterDone.previousPlan!.runs
        .flatMap((r) => r.stops)
        .find((s) => s.stopId === doneStop.stopId);
      expect(persistedStop?.status).toBe("DONE");
      expect(afterDone.needs.find((n) => n.needId === doneStop.needId)?.fulfillmentStatus).toBe(
        "COMPLETED",
      );

      // Invalid event gets IGNORED_STALE without bumping revision
      const badEv = ev("evt_bad_1", "STOP_DONE", { stopId: "missing_stop" }, opId);
      expect((await store.applyEvent(badEv)).status).toBe("IGNORED_STALE");
      expect((await store.applyEvent(badEv)).status).toBe("ALREADY_APPLIED");
      expect((await store.readSnapshot()).stateRevision).toBe(mid);
    });

    it("ordinary concurrent mutations never fail each other", async () => {
      const { store, opId } = await freshStore("parallel");
      const before = (await store.readSnapshot()).stateRevision;
      const results = await Promise.all([
        store.applyEvent(ev("p1", "STOCK_CHANGED", { depotId: "depot_central", availableBlankets: 9 }, opId)),
        store.applyEvent(ev("p2", "STOCK_CHANGED", { depotId: "depot_south", availableBlankets: 5 }, opId)),
        store.applyEvent(ev("p3", "VOLUNTEER_UNAVAILABLE", { teamId: "team_3" }, opId)),
      ]);
      expect(results.every((r) => r.status === "APPLIED")).toBe(true);
      const after = await store.readSnapshot();
      expect(after.stateRevision).toBe(before + 3);
      expect(after.depots.find((d) => d.depotId === "depot_central")?.availableBlankets).toBe(9);
      expect(after.depots.find((d) => d.depotId === "depot_south")?.availableBlankets).toBe(5);
      expect(after.teams.find((t) => t.teamId === "team_3")?.status).toBe("UNAVAILABLE");
    });

    it("gives up after bounded retries when events keep landing", async () => {
      const { store, opId } = await freshStore("exhaust");
      let n = 0;
      await expect(
        replan(store, planDispatch, CFG, {
          maxAttempts: 3,
          hooks: {
            betweenSnapshotAndCommit: async () => {
              await store.applyEvent(
                ev(`evt_${n++}`, "STOCK_CHANGED", { depotId: "depot_south", availableBlankets: 8 - n }, opId),
              );
            },
          },
        }),
      ).rejects.toBeInstanceOf(StalePlanRetriesExhausted);
    });

    it("enforces atomic run-level stock reservation across competing concurrent claims", async () => {
      const { store, opId } = await freshStore("claim_race");
      const planned = await replan(store, planDispatch, CFG);
      const run = planned.committed.runs.find((r) => r.stops.length > 0)!;
      const runQty = run.stops.reduce((a, s) => a + s.blanketsToDeliver, 0);
      const snapBefore = await store.readSnapshot();
      const depotBefore = snapBefore.depots.find((d) => d.depotId === run.depotId)!;

      // Two workers race to claim the exact same run simultaneously
      const [r1, r2] = await Promise.all([
        store.claimRun({
          runId: run.runId,
          claimId: `claim_race_a_${Date.now()}`,
          expectedPlanVersion: planned.committed.planVersion,
        }),
        store.claimRun({
          runId: run.runId,
          claimId: `claim_race_b_${Date.now()}`,
          expectedPlanVersion: planned.committed.planVersion,
        }),
      ]);

      const winners = [r1, r2].filter((r) => r.status === "CLAIMED");
      const losers = [r1, r2].filter((r) => r.status === "CONFLICT");
      expect(winners).toHaveLength(1);
      expect(losers).toHaveLength(1);
      expect(losers[0]).toMatchObject({ status: "CONFLICT", code: "ALREADY_CLAIMED" });

      const winner = winners[0] as Extract<typeof r1, { status: "CLAIMED" }>;
      expect(winner.reservedBlankets).toBe(runQty);

      // Replay with the winning claimId is idempotent
      const replay = await store.claimRun({
        runId: run.runId,
        claimId: winner.claimId,
        expectedPlanVersion: planned.committed.planVersion,
      });
      expect(replay).toMatchObject({
        status: "CLAIMED",
        idempotentReplay: true,
        reservedBlankets: runQty,
      });

      // Verify DynamoDB depot balances & persisted run state
      const snapAfter = await store.readSnapshot();
      const depotAfter = snapAfter.depots.find((d) => d.depotId === run.depotId)!;
      expect(depotAfter.availableBlankets).toBe(depotBefore.availableBlankets - runQty);
      expect(depotAfter.reservedBlankets).toBe(depotBefore.reservedBlankets + runQty);

      // Mark one claimed stop DONE -> decrements reserved & onHand without changing available
      const firstStop = run.stops[0]!;
      await store.applyEvent(
        ev(`evt_done_claimed_${Date.now()}`, "STOP_DONE", { stopId: firstStop.stopId }, opId),
      );
      const snapDone = await store.readSnapshot();
      const depotDone = snapDone.depots.find((d) => d.depotId === run.depotId)!;
      expect(depotDone.reservedBlankets).toBe(runQty - firstStop.blanketsToDeliver);
      expect(depotDone.onHandBlankets).toBe(depotBefore.onHandBlankets - firstStop.blanketsToDeliver);
      expect(depotDone.availableBlankets).toBe(depotBefore.availableBlankets - runQty);

      // If team goes unavailable, any remaining CLAIMED stock is returned to availableBlankets
      await store.applyEvent(
        ev(`evt_unavail_claimed_${Date.now()}`, "VOLUNTEER_UNAVAILABLE", { teamId: run.teamId }, opId),
      );
      const snapUnavail = await store.readSnapshot();
      const depotUnavail = snapUnavail.depots.find((d) => d.depotId === run.depotId)!;
      expect(depotUnavail.reservedBlankets).toBe(0);
      expect(depotUnavail.availableBlankets).toBe(depotUnavail.onHandBlankets);
    });

    it("handles STOP_NOT_FOUND and publishes OutreachStateChanged to LocalStack EventBridge + repair handler", async () => {
      process.env.KAMBAL_DYNAMODB_ENDPOINT = ENDPOINT;
      process.env.KAMBAL_TABLE_NAME = TABLE;

      const { store, opId } = await freshStore("eb_nf");
      const planned = await replan(store, planDispatch, CFG);
      const run = planned.committed.runs.find((r) => r.stops.length > 0)!;
      const stop0 = run.stops[0]!;
      const runQty = run.stops.reduce((a, s) => a + s.blanketsToDeliver, 0);
      const snap0 = await store.readSnapshot();
      const depot0 = snap0.depots.find((d) => d.depotId === run.depotId)!;

      // Claim run first, then mark stop0 NOT_FOUND
      await store.claimRun({
        runId: run.runId,
        claimId: `claim_nf_${Date.now()}`,
        expectedPlanVersion: planned.committed.planVersion,
      });

      const nfEvent = ev(`evt_nf_${Date.now()}`, "STOP_NOT_FOUND", { stopId: stop0.stopId }, opId);
      const applied = await store.applyEvent(nfEvent);
      expect(applied.status).toBe("APPLIED");

      const snapNf = await store.readSnapshot();
      const depotNf = snapNf.depots.find((d) => d.depotId === run.depotId)!;
      expect(depotNf.onHandBlankets).toBe(depot0.onHandBlankets);
      expect(depotNf.reservedBlankets).toBe(runQty - stop0.blanketsToDeliver);
      expect(depotNf.availableBlankets).toBe(
        depot0.availableBlankets - runQty + stop0.blanketsToDeliver,
      );
      expect(snapNf.needs.find((n) => n.needId === stop0.needId)?.fulfillmentStatus).toBe(
        "EXPIRED",
      );

      // Register EventBridge rule & publish OutreachStateChanged to LocalStack EventBridge
      const eb = createEventBridgeClient({ endpoint: ENDPOINT });
      await eb.send(
        new PutRuleCommand({
          Name: "kambal-outreach-repair-test",
          EventBusName: "default",
          EventPattern: JSON.stringify({
            source: [EVENT_SOURCE],
            "detail-type": [OUTREACH_STATE_CHANGED],
          }),
          State: "ENABLED",
        }),
      );

      const repairEv = ev(
        `evt_eb_repair_${Date.now()}`,
        "VOLUNTEER_UNAVAILABLE",
        { teamId: "team_2" },
        opId,
      );
      const pub = await publishOutreachStateChanged(eb, repairEv, "default");
      expect(pub.busName).toBe("default");
      expect(pub.eventId).toBeTruthy();

      const verBefore = (await store.readSnapshot()).currentPlanVersion;
      await repairHandler({ detail: repairEv });
      const snapAfter = await store.readSnapshot();
      expect(snapAfter.teams.find((t) => t.teamId === "team_2")?.status).toBe("UNAVAILABLE");
      expect(snapAfter.currentPlanVersion).toBeGreaterThan(verBefore);

      // Replaying the same EventBridge event is idempotent and does not bump planVersion again
      await repairHandler({ detail: repairEv });
      const snapReplay = await store.readSnapshot();
      expect(snapReplay.currentPlanVersion).toBe(snapAfter.currentPlanVersion);
    });
  },
);
