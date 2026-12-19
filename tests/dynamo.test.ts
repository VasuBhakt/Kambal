import { describe, expect, it, vi } from "vitest";
import { TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import type { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { DEFAULT_PLANNER_CONFIG as CFG, planDispatch } from "../src/planner/plan.js";
import { buildSeedSnapshot, OPERATION_ID } from "../src/sim/seed.js";
import { DynamoOperationStore } from "../src/store/dynamo.js";

describe("DynamoOperationStore cancellation handling (unit)", () => {
  it("retries TransactionConflict on commitPlan and succeeds without treating it as STALE", async () => {
    const { snapshot } = buildSeedSnapshot();
    const plan = planDispatch(snapshot, CFG).candidate;
    let txCalls = 0;

    const fakeDoc = {
      send: vi.fn(async (cmd: { constructor: { name: string } }) => {
        if (cmd.constructor.name === "TransactWriteCommand") {
          txCalls += 1;
          if (txCalls === 1) {
            throw new TransactionCanceledException({
              $metadata: {},
              message: "Transaction cancelled",
              CancellationReasons: [{ Code: "TransactionConflict" }, { Code: "None" }],
            });
          }
          return {};
        }
        return {};
      }),
    } as unknown as DynamoDBDocumentClient;

    const store = new DynamoOperationStore(fakeDoc, "KambalOperations", OPERATION_ID);
    const res = await store.commitPlan(plan, { stateRevision: 1, parentVersion: 0 });
    expect(txCalls).toBe(2);
    expect(res).toEqual({ status: "COMMITTED", newStateRevision: 2 });
  });

  it("never retries ConditionalCheckFailed on commitPlan and returns STALE with actual META", async () => {
    const { snapshot } = buildSeedSnapshot();
    const plan = planDispatch(snapshot, CFG).candidate;
    let txCalls = 0;

    const fakeDoc = {
      send: vi.fn(async (cmd: { constructor: { name: string } }) => {
        if (cmd.constructor.name === "TransactWriteCommand") {
          txCalls += 1;
          throw new TransactionCanceledException({
            $metadata: {},
            message: "Transaction cancelled",
            CancellationReasons: [{ Code: "ConditionalCheckFailed" }, { Code: "None" }],
          });
        }
        if (cmd.constructor.name === "GetCommand") {
          return {
            Item: {
              operationId: OPERATION_ID,
              asOf: snapshot.asOf,
              stateRevision: 7,
              currentPlanVersion: 3,
            },
          };
        }
        return {};
      }),
    } as unknown as DynamoDBDocumentClient;

    const store = new DynamoOperationStore(fakeDoc, "KambalOperations", OPERATION_ID);
    const res = await store.commitPlan(plan, { stateRevision: 5, parentVersion: 2 });
    expect(txCalls).toBe(1);
    expect(res).toEqual({
      status: "STALE",
      actualStateRevision: 7,
      actualPlanVersion: 3,
    });
  });
});
