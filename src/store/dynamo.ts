import {
  CreateTableCommand,
  DescribeTableCommand,
  DynamoDBClient,
  ResourceNotFoundException,
  TransactionCanceledException,
  type CancellationReason,
} from "@aws-sdk/client-dynamodb";
import {
  BatchWriteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import { consolidateReports, DEFAULT_CONSOLIDATION_CONFIG } from "../domain/consolidate.js";
import { DEFAULT_PRIORITY_CONFIG } from "../domain/priority.js";
import type {
  Depot,
  Need,
  NeedReviewStatus,
  PlanCandidate,
  PlanningSnapshot,
  Report,
  VolunteerTeam,
} from "../domain/types.js";
import { applyEventToSnapshot } from "../events/apply.js";
import type { DomainEvent, EventApplyResult } from "../events/contracts.js";
import type {
  AddDepotInput,
  AddTeamInput,
  ClaimRunInput,
  ClaimRunResult,
  CommitResult,
  LogEntry,
  OperationStore,
  OperationSummary,
  ReviewNeedResult,
  SubmitReportInput,
  SubmitReportResult,
} from "./contracts.js";

const MAX_SNAPSHOT_ATTEMPTS = 5;
const MAX_TX_CONFLICT_RETRIES = 8;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const pk = (operationId: string) => `OP#${operationId}`;
const logPk = (operationId: string) => `OPLOG#${operationId}`;
const planSk = (version: number) => `PLAN#${String(version).padStart(6, "0")}`;
const logSk = (seq: number) => `LOG#${String(seq).padStart(8, "0")}`;

interface MetaItem {
  PK: string;
  SK: string;
  operationId: string;
  operationName?: string;
  city?: string;
  isDemo?: boolean;
  asOf: string;
  stateRevision: number;
  currentPlanVersion: number;
}

interface EventItem {
  PK: string;
  SK: string;
  eventId: string;
  operationId: string;
  type: string;
  occurredAt: string;
  payload: Record<string, unknown>;
  outcome: "APPLIED" | "IGNORED_STALE";
  stateRevision: number;
  reason?: string;
  appliedAt: string;
}

interface ClaimItem {
  PK: string;
  SK: string;
  claimId: string;
  runId: string;
  expectedPlanVersion: number;
  reservedBlankets: number;
  stateRevision: number;
  claimedAt: string;
}

function getCancellationReasons(err: unknown): CancellationReason[] | undefined {
  if (err instanceof TransactionCanceledException) {
    return err.CancellationReasons;
  }
  if (
    typeof err === "object" &&
    err !== null &&
    "name" in err &&
    (err as { name?: string }).name === "TransactionCanceledException" &&
    "CancellationReasons" in err
  ) {
    return (err as { CancellationReasons?: CancellationReason[] }).CancellationReasons;
  }
  return undefined;
}

function isConditionalCheckFailed(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "name" in err &&
    (err as { name?: string }).name === "ConditionalCheckFailedException"
  );
}

function isResourceNotFound(err: unknown): boolean {
  if (err instanceof ResourceNotFoundException) return true;
  return (
    typeof err === "object" &&
    err !== null &&
    "name" in err &&
    (err as { name?: string }).name === "ResourceNotFoundException"
  );
}

function backoffMs(attempt: number): number {
  const base = Math.min(250, 15 * 2 ** (attempt - 1));
  return base + Math.floor(Math.random() * 20);
}

export function createDynamoClients(opts?: { endpoint?: string; region?: string }) {
  const endpoint =
    opts?.endpoint ??
    (process.env.KAMBAL_DYNAMODB_ENDPOINT || process.env.DYNAMODB_ENDPOINT || undefined);
  const region = opts?.region ?? (process.env.AWS_REGION || "ap-south-1");

  const client = new DynamoDBClient({
    region,
    ...(endpoint
      ? {
          endpoint,
          credentials: {
            accessKeyId: process.env.AWS_ACCESS_KEY_ID || "test",
            secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY || "test",
          },
        }
      : {}),
  });

  const doc = DynamoDBDocumentClient.from(client, {
    marshallOptions: { removeUndefinedValues: true },
  });

  return { client, doc };
}

export async function ensureOperationsTable(
  client: DynamoDBClient,
  tableName: string,
): Promise<void> {
  try {
    const desc = await client.send(new DescribeTableCommand({ TableName: tableName }));
    if (desc.Table?.TableStatus === "ACTIVE") return;
  } catch (err) {
    if (!isResourceNotFound(err)) throw err;
    await client.send(
      new CreateTableCommand({
        TableName: tableName,
        BillingMode: "PAY_PER_REQUEST",
        AttributeDefinitions: [
          { AttributeName: "PK", AttributeType: "S" },
          { AttributeName: "SK", AttributeType: "S" },
        ],
        KeySchema: [
          { AttributeName: "PK", KeyType: "HASH" },
          { AttributeName: "SK", KeyType: "RANGE" },
        ],
      }),
    );
  }

  for (let i = 0; i < 30; i++) {
    const desc = await client.send(new DescribeTableCommand({ TableName: tableName }));
    if (desc.Table?.TableStatus === "ACTIVE") return;
    await sleep(100);
  }
  throw new Error(`Table ${tableName} did not become ACTIVE in time`);
}

async function deletePartition(
  doc: DynamoDBDocumentClient,
  tableName: string,
  partitionKey: string,
): Promise<void> {
  const keys: Array<{ PK: string; SK: string }> = [];
  let exclusiveStartKey: Record<string, unknown> | undefined;
  do {
    const res = await doc.send(
      new QueryCommand({
        TableName: tableName,
        KeyConditionExpression: "PK = :pk",
        ExpressionAttributeValues: { ":pk": partitionKey },
        ProjectionExpression: "PK, SK",
        ConsistentRead: true,
        ExclusiveStartKey: exclusiveStartKey,
      }),
    );
    for (const item of res.Items ?? []) {
      keys.push({ PK: String(item.PK), SK: String(item.SK) });
    }
    exclusiveStartKey = res.LastEvaluatedKey;
  } while (exclusiveStartKey);

  for (let i = 0; i < keys.length; i += 25) {
    let unprocessed = keys.slice(i, i + 25).map((Key) => ({ DeleteRequest: { Key } }));
    while (unprocessed.length > 0) {
      const res = await doc.send(
        new BatchWriteCommand({ RequestItems: { [tableName]: unprocessed } }),
      );
      unprocessed = (res.UnprocessedItems?.[tableName] ?? []) as typeof unprocessed;
      if (unprocessed.length > 0) await sleep(20);
    }
  }
}

export async function seedOperationInDynamo(
  doc: DynamoDBDocumentClient,
  tableName: string,
  snapshot: PlanningSnapshot,
  reports: Report[] = [],
): Promise<void> {
  const opPk = pk(snapshot.operationId);
  const opLogPk = logPk(snapshot.operationId);
  await Promise.all([
    deletePartition(doc, tableName, opPk),
    deletePartition(doc, tableName, opLogPk),
  ]);

  const items: Record<string, unknown>[] = [
    {
      PK: "OPS",
      SK: `OP#${snapshot.operationId}`,
      operationId: snapshot.operationId,
      operationName: snapshot.operationName ?? snapshot.operationId,
      city: snapshot.city ?? "Custom",
      isDemo: snapshot.isDemo ?? false,
      createdAt: new Date().toISOString(),
    },
    {
      PK: opPk,
      SK: "META",
      operationId: snapshot.operationId,
      ...(snapshot.operationName ? { operationName: snapshot.operationName } : {}),
      ...(snapshot.city ? { city: snapshot.city } : {}),
      ...(snapshot.isDemo !== undefined ? { isDemo: snapshot.isDemo } : {}),
      asOf: snapshot.asOf,
      stateRevision: snapshot.stateRevision,
      currentPlanVersion: snapshot.currentPlanVersion,
    } satisfies MetaItem,
    {
      PK: opLogPk,
      SK: "LOG_META",
      logSeq: 0,
    },
    ...snapshot.needs.map((n) => ({ PK: opPk, SK: `NEED#${n.needId}`, ...n })),
    ...snapshot.depots.map((d) => ({ PK: opPk, SK: `DEPOT#${d.depotId}`, ...d })),
    ...snapshot.teams.map((t) => ({ PK: opPk, SK: `TEAM#${t.teamId}`, ...t })),
    ...reports.map((r) => ({ PK: opPk, SK: `REPORT#${r.reportId}`, ...r })),
    ...reports.map((r) => {
      const need = snapshot.needs.find((n) => n.reportIds.includes(r.reportId));
      return {
        PK: opPk,
        SK: `SUBKEY#${r.submissionKey}`,
        submissionKey: r.submissionKey,
        reportId: r.reportId,
        needId: need?.needId ?? "",
      };
    }),
  ];

  if (snapshot.previousPlan) {
    items.push({
      PK: opPk,
      SK: planSk(snapshot.previousPlan.planVersion),
      ...snapshot.previousPlan,
    });
  }

  for (let i = 0; i < items.length; i += 25) {
    let unprocessed = items.slice(i, i + 25).map((Item) => ({ PutRequest: { Item } }));
    while (unprocessed.length > 0) {
      const res = await doc.send(
        new BatchWriteCommand({ RequestItems: { [tableName]: unprocessed } }),
      );
      unprocessed = (res.UnprocessedItems?.[tableName] ?? []) as typeof unprocessed;
      if (unprocessed.length > 0) await sleep(20);
    }
  }
}

function stripKeys<T>(item: Record<string, unknown>): T {
  const { PK: _pk, SK: _sk, ...rest } = item;
  return rest as T;
}

export class DynamoOperationStore implements OperationStore {
  constructor(
    private readonly doc: DynamoDBDocumentClient,
    private readonly tableName: string,
    private readonly operationId: string,
  ) {}

  private async readMeta(): Promise<MetaItem> {
    const res = await this.doc.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { PK: pk(this.operationId), SK: "META" },
        ConsistentRead: true,
      }),
    );
    if (!res.Item) {
      throw new Error(`Operation ${this.operationId} not seeded (missing META)`);
    }
    return res.Item as MetaItem;
  }

  private async readEvent(eventId: string): Promise<EventItem | undefined> {
    const res = await this.doc.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { PK: pk(this.operationId), SK: `EVENT#${eventId}` },
        ConsistentRead: true,
      }),
    );
    return res.Item as EventItem | undefined;
  }

  async readSnapshot(): Promise<PlanningSnapshot> {
    for (let attempt = 1; attempt <= MAX_SNAPSHOT_ATTEMPTS; attempt++) {
      const meta0 = await this.readMeta();
      const r0 = meta0.stateRevision;

      const items: Record<string, unknown>[] = [];
      let exclusiveStartKey: Record<string, unknown> | undefined;
      do {
        const res = await this.doc.send(
          new QueryCommand({
            TableName: this.tableName,
            KeyConditionExpression: "PK = :pk",
            ExpressionAttributeValues: { ":pk": pk(this.operationId) },
            ConsistentRead: true,
            ExclusiveStartKey: exclusiveStartKey,
          }),
        );
        items.push(...(res.Items ?? []));
        exclusiveStartKey = res.LastEvaluatedKey;
      } while (exclusiveStartKey);

      const meta1 = await this.readMeta();
      const r1 = meta1.stateRevision;
      if (r0 !== r1) continue;

      const needs: Need[] = [];
      const depots: Depot[] = [];
      const teams: VolunteerTeam[] = [];
      let previousPlan: PlanCandidate | undefined;
      const activePlanSk =
        meta1.currentPlanVersion > 0 ? planSk(meta1.currentPlanVersion) : undefined;

      for (const item of items) {
        const sk = String(item.SK);
        if (sk.startsWith("NEED#")) needs.push(stripKeys<Need>(item));
        else if (sk.startsWith("DEPOT#")) depots.push(stripKeys<Depot>(item));
        else if (sk.startsWith("TEAM#")) teams.push(stripKeys<VolunteerTeam>(item));
        else if (activePlanSk && sk === activePlanSk) {
          previousPlan = stripKeys<PlanCandidate>(item);
        }
      }

      return {
        operationId: meta1.operationId,
        ...(meta1.operationName ? { operationName: meta1.operationName } : {}),
        ...(meta1.city ? { city: meta1.city } : {}),
        ...(meta1.isDemo !== undefined ? { isDemo: meta1.isDemo } : {}),
        asOf: meta1.isDemo === false ? new Date().toISOString() : meta1.asOf,
        stateRevision: r1,
        currentPlanVersion: meta1.currentPlanVersion,
        needs,
        depots,
        teams,
        ...(previousPlan ? { previousPlan } : {}),
      };
    }

    throw new Error("SNAPSHOT_REVISION_UNSTABLE");
  }

  async applyEvent(event: DomainEvent): Promise<EventApplyResult> {
    const existing = await this.readEvent(event.eventId);
    if (existing) {
      await this.appendLog(
        "EVENT_DUPLICATE",
        `${event.eventId} ${event.type} already ${existing.outcome}`,
      );
      return { status: "ALREADY_APPLIED", priorStateRevision: existing.stateRevision };
    }

    for (let attempt = 1; attempt <= MAX_TX_CONFLICT_RETRIES; attempt++) {
      const snap = await this.readSnapshot();
      const draft = structuredClone(snap);
      const result = applyEventToSnapshot(draft, event);

      if (result.status === "IGNORED_STALE") {
        try {
          await this.doc.send(
            new PutCommand({
              TableName: this.tableName,
              Item: {
                PK: pk(this.operationId),
                SK: `EVENT#${event.eventId}`,
                eventId: event.eventId,
                operationId: event.operationId,
                type: event.type,
                occurredAt: event.occurredAt,
                payload: event.payload,
                outcome: "IGNORED_STALE",
                stateRevision: snap.stateRevision,
                reason: result.reason,
                appliedAt: new Date().toISOString(),
              } satisfies EventItem,
              ConditionExpression: "attribute_not_exists(PK)",
            }),
          );
          await this.appendLog("EVENT_IGNORED", `${event.eventId} ${event.type}: ${result.reason}`);
          return { status: "IGNORED_STALE", reason: result.reason };
        } catch (err) {
          if (isConditionalCheckFailed(err)) {
            const dup = await this.readEvent(event.eventId);
            await this.appendLog(
              "EVENT_DUPLICATE",
              `${event.eventId} ${event.type} already ${dup?.outcome ?? "RECORDED"}`,
            );
            return { status: "ALREADY_APPLIED", priorStateRevision: dup?.stateRevision };
          }
          throw err;
        }
      }

      const eventPut = {
        Put: {
          TableName: this.tableName,
          Item: {
            PK: pk(this.operationId),
            SK: `EVENT#${event.eventId}`,
            eventId: event.eventId,
            operationId: event.operationId,
            type: event.type,
            occurredAt: event.occurredAt,
            payload: event.payload,
            outcome: "APPLIED",
            stateRevision: snap.stateRevision + 1,
            appliedAt: new Date().toISOString(),
          } satisfies EventItem,
          ConditionExpression: "attribute_not_exists(PK)",
        },
      };

      let releasedClaimedRun = false;
      let releasedOldDepotId: string | undefined;
      if (
        event.type === "VOLUNTEER_UNAVAILABLE" &&
        snap.previousPlan &&
        draft.previousPlan
      ) {
        const targetTeamId = String(event.payload["teamId"]);
        const oldRun = snap.previousPlan.runs.find((r) => r.teamId === targetTeamId);
        const newRun = draft.previousPlan.runs.find((r) => r.teamId === targetTeamId);
        if (
          oldRun &&
          newRun &&
          (oldRun.claimStatus === "CLAIMED" || oldRun.stops.some((s) => s.status === "CLAIMED"))
        ) {
          releasedClaimedRun = true;
          releasedOldDepotId = oldRun.depotId;
        }
      }

      // Ordinary mutations increment stateRevision UNCONDITIONALLY (ADD), never with expected-revision.
      const metaUpdate =
        event.type === "STOP_DONE" || event.type === "STOP_NOT_FOUND" || releasedClaimedRun
          ? {
              Update: {
                TableName: this.tableName,
                Key: { PK: pk(this.operationId), SK: "META" },
                ConditionExpression: "currentPlanVersion = :pv",
                UpdateExpression: "ADD stateRevision :one",
                ExpressionAttributeValues: { ":one": 1, ":pv": snap.currentPlanVersion },
              },
            }
          : {
              Update: {
                TableName: this.tableName,
                Key: { PK: pk(this.operationId), SK: "META" },
                UpdateExpression: "ADD stateRevision :one",
                ExpressionAttributeValues: { ":one": 1 },
              },
            };

      const domainUpdates: NonNullable<
        ConstructorParameters<typeof TransactWriteCommand>[0]["TransactItems"]
      > = [];

      if (event.type === "VOLUNTEER_UNAVAILABLE" || event.type === "VOLUNTEER_AVAILABLE") {
        const teamId = String(event.payload["teamId"]);
        const nextStatus = event.type === "VOLUNTEER_UNAVAILABLE" ? "UNAVAILABLE" : "AVAILABLE";
        domainUpdates.push({
          Update: {
            TableName: this.tableName,
            Key: { PK: pk(this.operationId), SK: `TEAM#${teamId}` },
            UpdateExpression: "SET #st = :st",
            ExpressionAttributeNames: { "#st": "status" },
            ExpressionAttributeValues: { ":st": nextStatus },
          },
        });
        if (releasedClaimedRun && draft.previousPlan) {
          domainUpdates.push({
            Update: {
              TableName: this.tableName,
              Key: { PK: pk(this.operationId), SK: planSk(snap.currentPlanVersion) },
              UpdateExpression: "SET runs = :runs",
              ExpressionAttributeValues: { ":runs": draft.previousPlan.runs },
            },
          });
          const releasedDepot = draft.depots.find((d) => d.depotId === releasedOldDepotId);
          if (releasedDepot) {
            domainUpdates.push({
              Update: {
                TableName: this.tableName,
                Key: { PK: pk(this.operationId), SK: `DEPOT#${releasedDepot.depotId}` },
                UpdateExpression:
                  "SET availableBlankets = :avail, reservedBlankets = :res",
                ExpressionAttributeValues: {
                  ":avail": releasedDepot.availableBlankets,
                  ":res": releasedDepot.reservedBlankets,
                },
              },
            });
          }
        }
      } else if (event.type === "STOCK_CHANGED") {
        const depotId = String(event.payload["depotId"]);
        const qty = Number(event.payload["availableBlankets"]);
        domainUpdates.push({
          Update: {
            TableName: this.tableName,
            Key: { PK: pk(this.operationId), SK: `DEPOT#${depotId}` },
            UpdateExpression: "SET availableBlankets = :qty",
            ExpressionAttributeValues: { ":qty": qty },
          },
        });
      } else if (event.type === "STOP_DONE") {
        const updatedPlan = draft.previousPlan!;
        const oldPlan = snap.previousPlan!;
        domainUpdates.push({
          Update: {
            TableName: this.tableName,
            Key: { PK: pk(this.operationId), SK: planSk(snap.currentPlanVersion) },
            UpdateExpression: "SET runs = :runs",
            ExpressionAttributeValues: { ":runs": updatedPlan.runs },
          },
        });

        const stopId = event.payload["stopId"];
        const runIdx = updatedPlan.runs.findIndex((r) =>
          r.stops.some((s) => s.stopId === stopId),
        );
        const newRun = updatedPlan.runs[runIdx]!;
        const oldRun = oldPlan.runs[runIdx]!;

        for (let i = 0; i < newRun.stops.length; i++) {
          const ns = newRun.stops[i]!;
          const os = oldRun.stops[i]!;
          if (ns.status === "DONE" && os.status !== "DONE") {
            domainUpdates.push({
              Update: {
                TableName: this.tableName,
                Key: { PK: pk(this.operationId), SK: `NEED#${ns.needId}` },
                UpdateExpression: "SET fulfillmentStatus = :completed",
                ExpressionAttributeValues: { ":completed": "COMPLETED" },
              },
            });
          }
        }

        const updatedDepot = draft.depots.find((d) => d.depotId === newRun.depotId);
        if (updatedDepot) {
          domainUpdates.push({
            Update: {
              TableName: this.tableName,
              Key: { PK: pk(this.operationId), SK: `DEPOT#${updatedDepot.depotId}` },
              UpdateExpression:
                "SET onHandBlankets = :onHand, reservedBlankets = :res, availableBlankets = :avail",
              ExpressionAttributeValues: {
                ":onHand": updatedDepot.onHandBlankets,
                ":res": updatedDepot.reservedBlankets,
                ":avail": updatedDepot.availableBlankets,
              },
            },
          });
        }
      } else if (event.type === "STOP_NOT_FOUND") {
        const updatedPlan = draft.previousPlan!;
        const oldPlan = snap.previousPlan!;
        domainUpdates.push({
          Update: {
            TableName: this.tableName,
            Key: { PK: pk(this.operationId), SK: planSk(snap.currentPlanVersion) },
            UpdateExpression: "SET runs = :runs",
            ExpressionAttributeValues: { ":runs": updatedPlan.runs },
          },
        });

        const stopId = event.payload["stopId"];
        const runIdx = updatedPlan.runs.findIndex((r) =>
          r.stops.some((s) => s.stopId === stopId),
        );
        const newRun = updatedPlan.runs[runIdx]!;
        const oldRun = oldPlan.runs[runIdx]!;
        const newStop = newRun.stops.find((s) => s.stopId === stopId)!;
        const oldStop = oldRun.stops.find((s) => s.stopId === stopId)!;

        domainUpdates.push({
          Update: {
            TableName: this.tableName,
            Key: { PK: pk(this.operationId), SK: `NEED#${newStop.needId}` },
            UpdateExpression: "SET fulfillmentStatus = :expired",
            ExpressionAttributeValues: { ":expired": "EXPIRED" },
          },
        });

        if (oldStop.status === "CLAIMED") {
          const updatedDepot = draft.depots.find((d) => d.depotId === newRun.depotId);
          if (updatedDepot) {
            domainUpdates.push({
              Update: {
                TableName: this.tableName,
                Key: { PK: pk(this.operationId), SK: `DEPOT#${updatedDepot.depotId}` },
                UpdateExpression: "SET availableBlankets = :avail, reservedBlankets = :res",
                ExpressionAttributeValues: {
                  ":avail": updatedDepot.availableBlankets,
                  ":res": updatedDepot.reservedBlankets,
                },
              },
            });
          }
        }
      }

      try {
        await this.doc.send(
          new TransactWriteCommand({
            TransactItems: [eventPut, metaUpdate, ...domainUpdates],
          }),
        );
        const metaAfter = await this.readMeta();
        await this.appendLog(
          "EVENT_APPLIED",
          `${event.eventId} ${event.type} -> state revision ${metaAfter.stateRevision}`,
        );
        return { status: "APPLIED", newStateRevision: metaAfter.stateRevision };
      } catch (err) {
        const reasons = getCancellationReasons(err);
        if (reasons) {
          // Index 0 is eventPut idempotency condition -> duplicate, never retry.
          if (reasons[0]?.Code === "ConditionalCheckFailed") {
            const dup = await this.readEvent(event.eventId);
            await this.appendLog(
              "EVENT_DUPLICATE",
              `${event.eventId} ${event.type} already ${dup?.outcome ?? "RECORDED"}`,
            );
            return { status: "ALREADY_APPLIED", priorStateRevision: dup?.stateRevision };
          }
          const hasTxConflict = reasons.some((r) => r.Code === "TransactionConflict");
          const planMovedUnderMutation =
            (event.type === "STOP_DONE" || event.type === "STOP_NOT_FOUND" || releasedClaimedRun) &&
            reasons[1]?.Code === "ConditionalCheckFailed";
          if ((hasTxConflict || planMovedUnderMutation) && attempt < MAX_TX_CONFLICT_RETRIES) {
            await sleep(backoffMs(attempt));
            continue;
          }
        }
        throw err;
      }
    }

    throw new Error(`APPLY_EVENT_CONFLICTS_EXHAUSTED for ${event.eventId}`);
  }

  async commitPlan(
    candidate: PlanCandidate,
    expected: { stateRevision: number; parentVersion: number },
  ): Promise<CommitResult> {
    for (let attempt = 1; attempt <= MAX_TX_CONFLICT_RETRIES; attempt++) {
      try {
        await this.doc.send(
          new TransactWriteCommand({
            TransactItems: [
              {
                Update: {
                  TableName: this.tableName,
                  Key: { PK: pk(this.operationId), SK: "META" },
                  ConditionExpression:
                    "stateRevision = :expRev AND currentPlanVersion = :expParent",
                  UpdateExpression: "SET currentPlanVersion = :newVer ADD stateRevision :one",
                  ExpressionAttributeValues: {
                    ":expRev": expected.stateRevision,
                    ":expParent": expected.parentVersion,
                    ":newVer": candidate.planVersion,
                    ":one": 1,
                  },
                },
              },
              {
                Put: {
                  TableName: this.tableName,
                  Item: {
                    PK: pk(this.operationId),
                    SK: planSk(candidate.planVersion),
                    ...candidate,
                  },
                  ConditionExpression: "attribute_not_exists(PK)",
                },
              },
            ],
          }),
        );
        return { status: "COMMITTED", newStateRevision: expected.stateRevision + 1 };
      } catch (err) {
        const reasons = getCancellationReasons(err);
        if (reasons) {
          // Only retry transient TransactionConflict; ConditionalCheckFailed IS the stale signal.
          const hasConditionalFailure = reasons.some((r) => r.Code === "ConditionalCheckFailed");
          if (hasConditionalFailure) {
            const actual = await this.readMeta();
            return {
              status: "STALE",
              actualStateRevision: actual.stateRevision,
              actualPlanVersion: actual.currentPlanVersion,
            };
          }
          const hasTxConflict = reasons.some((r) => r.Code === "TransactionConflict");
          if (hasTxConflict && attempt < MAX_TX_CONFLICT_RETRIES) {
            await sleep(backoffMs(attempt));
            continue;
          }
        }
        throw err;
      }
    }

    throw new Error(`COMMIT_PLAN_CONFLICTS_EXHAUSTED for v${candidate.planVersion}`);
  }

  async appendLog(type: LogEntry["type"], message: string): Promise<void> {
    const res = await this.doc.send(
      new UpdateCommand({
        TableName: this.tableName,
        Key: { PK: logPk(this.operationId), SK: "LOG_META" },
        UpdateExpression: "ADD logSeq :one",
        ExpressionAttributeValues: { ":one": 1 },
        ReturnValues: "UPDATED_NEW",
      }),
    );
    const seq = Number(res.Attributes?.logSeq ?? 1);
    await this.doc.send(
      new PutCommand({
        TableName: this.tableName,
        Item: {
          PK: logPk(this.operationId),
          SK: logSk(seq),
          seq,
          type,
          message,
          createdAt: new Date().toISOString(),
        },
      }),
    );
  }

  async getLog(): Promise<LogEntry[]> {
    const entries: LogEntry[] = [];
    let exclusiveStartKey: Record<string, unknown> | undefined;
    do {
      const res = await this.doc.send(
        new QueryCommand({
          TableName: this.tableName,
          KeyConditionExpression: "PK = :pk AND begins_with(SK, :prefix)",
          ExpressionAttributeValues: {
            ":pk": logPk(this.operationId),
            ":prefix": "LOG#",
          },
          ConsistentRead: true,
          ExclusiveStartKey: exclusiveStartKey,
        }),
      );
      for (const item of res.Items ?? []) {
        entries.push({
          seq: Number(item.seq),
          type: item.type as LogEntry["type"],
          message: String(item.message),
        });
      }
      exclusiveStartKey = res.LastEvaluatedKey;
    } while (exclusiveStartKey);
    return entries.sort((a, b) => a.seq - b.seq);
  }

  async exists(): Promise<boolean> {
    const res = await this.doc.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { PK: pk(this.operationId), SK: "META" },
        ConsistentRead: true,
      }),
    );
    return Boolean(res.Item);
  }

  async getPlan(version: number): Promise<PlanCandidate | undefined> {
    if (version <= 0) return undefined;
    const res = await this.doc.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { PK: pk(this.operationId), SK: planSk(version) },
        ConsistentRead: true,
      }),
    );
    return res.Item ? stripKeys<PlanCandidate>(res.Item as Record<string, unknown>) : undefined;
  }

  async submitReport(input: SubmitReportInput): Promise<SubmitReportResult> {
    const subRes = await this.doc.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { PK: pk(this.operationId), SK: `SUBKEY#${input.submissionKey}` },
        ConsistentRead: true,
      }),
    );
    if (subRes.Item) {
      const meta = await this.readMeta();
      return {
        status: "DUPLICATE",
        reportId: String(subRes.Item.reportId),
        needId: String(subRes.Item.needId),
        newStateRevision: meta.stateRevision,
      };
    }

    for (let attempt = 1; attempt <= MAX_TX_CONFLICT_RETRIES; attempt++) {
      const snap = await this.readSnapshot();
      const existingReports: Report[] = [];
      let esk: Record<string, unknown> | undefined;
      do {
        const q = await this.doc.send(
          new QueryCommand({
            TableName: this.tableName,
            KeyConditionExpression: "PK = :pk AND begins_with(SK, :prefix)",
            ExpressionAttributeValues: { ":pk": pk(this.operationId), ":prefix": "REPORT#" },
            ConsistentRead: true,
            ExclusiveStartKey: esk,
          }),
        );
        for (const item of q.Items ?? []) {
          existingReports.push(stripKeys<Report>(item as Record<string, unknown>));
        }
        esk = q.LastEvaluatedKey;
      } while (esk);

      const reportId = `rpt_${String(existingReports.length + 1).padStart(3, "0")}`;
      const createdAt = input.urgent
        ? new Date(Date.parse(snap.asOf) - 120 * 60_000).toISOString()
        : snap.asOf;
      const newReport: Report = {
        reportId,
        operationId: this.operationId,
        location: input.location,
        ...(input.areaName?.trim() ? { areaName: input.areaName.trim() } : {}),
        headcountEstimate: input.headcountEstimate,
        tags: input.tags,
        createdAt,
        status: "NEW",
        submissionKey: input.submissionKey,
        reporterKeyHash: `sub_${input.submissionKey}`,
      };
      const allReports = [...existingReports, newReport];
      const prevById = new Map(snap.needs.map((n) => [n.needId, n]));
      const consolidated = consolidateReports(
        allReports,
        this.operationId,
        new Date(snap.asOf),
        DEFAULT_CONSOLIDATION_CONFIG,
        DEFAULT_PRIORITY_CONFIG,
      );
      for (const need of consolidated) {
        const prev = prevById.get(need.needId);
        if (prev) {
          need.reviewStatus = prev.reviewStatus;
          need.fulfillmentStatus = prev.fulfillmentStatus;
          need.priorityScore = Math.max(need.priorityScore, prev.priorityScore);
        }
      }
      const targetNeed = consolidated.find((n) => n.reportIds.includes(reportId))!;

      try {
        await this.doc.send(
          new TransactWriteCommand({
            TransactItems: [
              {
                Put: {
                  TableName: this.tableName,
                  Item: {
                    PK: pk(this.operationId),
                    SK: `SUBKEY#${input.submissionKey}`,
                    submissionKey: input.submissionKey,
                    reportId,
                    needId: targetNeed.needId,
                  },
                  ConditionExpression: "attribute_not_exists(PK)",
                },
              },
              {
                Put: {
                  TableName: this.tableName,
                  Item: { PK: pk(this.operationId), SK: `REPORT#${reportId}`, ...newReport },
                  ConditionExpression: "attribute_not_exists(PK)",
                },
              },
              {
                Put: {
                  TableName: this.tableName,
                  Item: {
                    PK: pk(this.operationId),
                    SK: `NEED#${targetNeed.needId}`,
                    ...targetNeed,
                  },
                },
              },
              {
                Update: {
                  TableName: this.tableName,
                  Key: { PK: pk(this.operationId), SK: "META" },
                  UpdateExpression: "ADD stateRevision :one",
                  ExpressionAttributeValues: { ":one": 1 },
                },
              },
            ],
          }),
        );
        const metaAfter = await this.readMeta();
        await this.appendLog(
          "EVENT_APPLIED",
          `REPORT_SUBMITTED ${reportId} -> ${targetNeed.needId} (state revision ${metaAfter.stateRevision})`,
        );
        return {
          status: "CREATED",
          reportId,
          needId: targetNeed.needId,
          newStateRevision: metaAfter.stateRevision,
        };
      } catch (err) {
        const reasons = getCancellationReasons(err);
        if (reasons?.[0]?.Code === "ConditionalCheckFailed") {
          const dup = await this.doc.send(
            new GetCommand({
              TableName: this.tableName,
              Key: { PK: pk(this.operationId), SK: `SUBKEY#${input.submissionKey}` },
              ConsistentRead: true,
            }),
          );
          const meta = await this.readMeta();
          return {
            status: "DUPLICATE",
            reportId: String(dup.Item?.reportId ?? reportId),
            needId: String(dup.Item?.needId ?? targetNeed.needId),
            newStateRevision: meta.stateRevision,
          };
        }
        if (
          reasons?.some((r) => r.Code === "TransactionConflict") &&
          attempt < MAX_TX_CONFLICT_RETRIES
        ) {
          await sleep(backoffMs(attempt));
          continue;
        }
        throw err;
      }
    }
    throw new Error(`SUBMIT_REPORT_CONFLICTS_EXHAUSTED for ${input.submissionKey}`);
  }

  async reviewNeed(
    needId: string,
    decision: "VERIFY" | "DISMISS" | "KEEP_PENDING" | "PRIORITIZE",
  ): Promise<ReviewNeedResult> {
    const statusMap: Record<typeof decision, NeedReviewStatus> = {
      VERIFY: "VERIFIED",
      PRIORITIZE: "VERIFIED",
      DISMISS: "DISMISSED",
      KEEP_PENDING: "PENDING",
    };
    const reviewStatus = statusMap[decision];

    for (let attempt = 1; attempt <= MAX_TX_CONFLICT_RETRIES; attempt++) {
      try {
        await this.doc.send(
          new TransactWriteCommand({
            TransactItems: [
              {
                Update: {
                  TableName: this.tableName,
                  Key: { PK: pk(this.operationId), SK: `NEED#${needId}` },
                  ConditionExpression: "attribute_exists(PK)",
                  UpdateExpression:
                    decision === "PRIORITIZE"
                      ? "SET reviewStatus = :rs, priorityScore = :ps"
                      : "SET reviewStatus = :rs",
                  ExpressionAttributeValues:
                    decision === "PRIORITIZE"
                      ? { ":rs": reviewStatus, ":ps": 9.5 }
                      : { ":rs": reviewStatus },
                },
              },
              {
                Update: {
                  TableName: this.tableName,
                  Key: { PK: pk(this.operationId), SK: "META" },
                  UpdateExpression: "ADD stateRevision :one",
                  ExpressionAttributeValues: { ":one": 1 },
                },
              },
            ],
          }),
        );
        const metaAfter = await this.readMeta();
        await this.appendLog(
          "EVENT_APPLIED",
          `NEED_REVIEWED ${needId} -> ${reviewStatus} (state revision ${metaAfter.stateRevision})`,
        );
        return { needId, reviewStatus, newStateRevision: metaAfter.stateRevision };
      } catch (err) {
        const reasons = getCancellationReasons(err);
        if (reasons?.[0]?.Code === "ConditionalCheckFailed") {
          throw new Error(`Unknown need ${needId}`);
        }
        if (
          reasons?.some((r) => r.Code === "TransactionConflict") &&
          attempt < MAX_TX_CONFLICT_RETRIES
        ) {
          await sleep(backoffMs(attempt));
          continue;
        }
        throw err;
      }
    }
    throw new Error(`REVIEW_NEED_CONFLICTS_EXHAUSTED for ${needId}`);
  }

  async addDepot(input: AddDepotInput): Promise<{ depotId: string; newStateRevision: number }> {
    const snap = await this.readSnapshot();
    const depotId =
      input.depotId?.trim() || `depot_${snap.depots.length + 1}_${Date.now().toString(36)}`;
    const depot: Depot = {
      depotId,
      operationId: this.operationId,
      name: input.name.trim(),
      location: input.location,
      onHandBlankets: input.availableBlankets,
      reservedBlankets: 0,
      availableBlankets: input.availableBlankets,
    };

    for (let attempt = 1; attempt <= MAX_TX_CONFLICT_RETRIES; attempt++) {
      try {
        await this.doc.send(
          new TransactWriteCommand({
            TransactItems: [
              {
                Put: {
                  TableName: this.tableName,
                  Item: { PK: pk(this.operationId), SK: `DEPOT#${depotId}`, ...depot },
                  ConditionExpression: "attribute_not_exists(PK)",
                },
              },
              {
                Update: {
                  TableName: this.tableName,
                  Key: { PK: pk(this.operationId), SK: "META" },
                  UpdateExpression: "ADD stateRevision :one",
                  ExpressionAttributeValues: { ":one": 1 },
                },
              },
            ],
          }),
        );
        const metaAfter = await this.readMeta();
        await this.appendLog(
          "EVENT_APPLIED",
          `DEPOT_ADDED ${depot.name} (${depot.availableBlankets} blankets)`,
        );
        return { depotId, newStateRevision: metaAfter.stateRevision };
      } catch (err) {
        const reasons = getCancellationReasons(err);
        if (
          reasons?.some((r) => r.Code === "TransactionConflict") &&
          attempt < MAX_TX_CONFLICT_RETRIES
        ) {
          await sleep(backoffMs(attempt));
          continue;
        }
        throw err;
      }
    }
    throw new Error(`ADD_DEPOT_CONFLICTS_EXHAUSTED for ${depotId}`);
  }

  async addTeam(input: AddTeamInput): Promise<{ teamId: string; newStateRevision: number }> {
    const snap = await this.readSnapshot();
    const teamId =
      input.teamId?.trim() || `team_${snap.teams.length + 1}_${Date.now().toString(36)}`;
    const team: VolunteerTeam = {
      teamId,
      operationId: this.operationId,
      name: input.name.trim(),
      startDepotId: input.startDepotId,
      vehicleCapacityBlankets: input.vehicleCapacityBlankets,
      shiftEndsAt: input.shiftEndsAt,
      status: "AVAILABLE",
    };

    for (let attempt = 1; attempt <= MAX_TX_CONFLICT_RETRIES; attempt++) {
      try {
        await this.doc.send(
          new TransactWriteCommand({
            TransactItems: [
              {
                Put: {
                  TableName: this.tableName,
                  Item: { PK: pk(this.operationId), SK: `TEAM#${teamId}`, ...team },
                  ConditionExpression: "attribute_not_exists(PK)",
                },
              },
              {
                Update: {
                  TableName: this.tableName,
                  Key: { PK: pk(this.operationId), SK: "META" },
                  UpdateExpression: "ADD stateRevision :one",
                  ExpressionAttributeValues: { ":one": 1 },
                },
              },
            ],
          }),
        );
        const metaAfter = await this.readMeta();
        await this.appendLog("EVENT_APPLIED", `TEAM_ADDED ${team.name}`);
        return { teamId, newStateRevision: metaAfter.stateRevision };
      } catch (err) {
        const reasons = getCancellationReasons(err);
        if (
          reasons?.some((r) => r.Code === "TransactionConflict") &&
          attempt < MAX_TX_CONFLICT_RETRIES
        ) {
          await sleep(backoffMs(attempt));
          continue;
        }
        throw err;
      }
    }
    throw new Error(`ADD_TEAM_CONFLICTS_EXHAUSTED for ${teamId}`);
  }

  private async readClaim(claimId: string): Promise<ClaimItem | undefined> {
    const res = await this.doc.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { PK: pk(this.operationId), SK: `CLAIM#${claimId}` },
        ConsistentRead: true,
      }),
    );
    return res.Item as ClaimItem | undefined;
  }

  async claimRun(input: ClaimRunInput): Promise<ClaimRunResult> {
    const prior = await this.readClaim(input.claimId);
    if (prior) {
      await this.appendLog(
        "EVENT_DUPLICATE",
        `CLAIM ${input.claimId} already claimed run ${prior.runId} (${prior.reservedBlankets} blankets)`,
      );
      return {
        status: "CLAIMED",
        runId: prior.runId,
        claimId: input.claimId,
        reservedBlankets: prior.reservedBlankets,
        newStateRevision: prior.stateRevision,
        idempotentReplay: true,
      };
    }

    for (let attempt = 1; attempt <= MAX_TX_CONFLICT_RETRIES; attempt++) {
      const snap = await this.readSnapshot();
      if (!snap.previousPlan || snap.currentPlanVersion !== input.expectedPlanVersion) {
        return {
          status: "CONFLICT",
          code: "STALE_PLAN",
          message: `Plan v${snap.currentPlanVersion} is active; expected v${input.expectedPlanVersion}.`,
        };
      }

      const runIndex = snap.previousPlan.runs.findIndex((r) => r.runId === input.runId);
      if (runIndex < 0) {
        return {
          status: "CONFLICT",
          code: "RUN_NOT_FOUND",
          message: `Run ${input.runId} not found in plan v${input.expectedPlanVersion}.`,
        };
      }

      const run = snap.previousPlan.runs[runIndex]!;
      const team = snap.teams.find((t) => t.teamId === run.teamId);
      if (!team || team.status === "UNAVAILABLE") {
        return {
          status: "CONFLICT",
          code: "TEAM_UNAVAILABLE",
          message: `Team ${run.teamId} is unavailable.`,
        };
      }

      const openStops = run.stops.filter((s) => s.status === "OPEN");
      if (
        run.claimStatus === "CLAIMED" ||
        (openStops.length === 0 && run.stops.some((s) => s.status === "CLAIMED"))
      ) {
        return {
          status: "CONFLICT",
          code: "ALREADY_CLAIMED",
          message: `Run ${input.runId} has already been claimed on plan v${input.expectedPlanVersion}.`,
        };
      }

      const qty = openStops.reduce((sum, s) => sum + s.blanketsToDeliver, 0);
      const depot = snap.depots.find((d) => d.depotId === run.depotId);
      if (!depot || depot.availableBlankets < qty) {
        return {
          status: "CONFLICT",
          code: "INSUFFICIENT_STOCK",
          message: `Depot ${run.depotId} has ${depot?.availableBlankets ?? 0} available blanket(s); run requires ${qty}.`,
        };
      }

      const updatedRuns = structuredClone(snap.previousPlan.runs);
      const nextRun = updatedRuns[runIndex]!;
      for (const s of nextRun.stops) {
        if (s.status === "OPEN") s.status = "CLAIMED";
      }
      nextRun.claimStatus = "CLAIMED";
      nextRun.claimId = input.claimId;
      const nextRevision = snap.stateRevision + 1;

      try {
        await this.doc.send(
          new TransactWriteCommand({
            TransactItems: [
              // Index 0: Claim idempotency marker
              {
                Put: {
                  TableName: this.tableName,
                  Item: {
                    PK: pk(this.operationId),
                    SK: `CLAIM#${input.claimId}`,
                    claimId: input.claimId,
                    runId: input.runId,
                    expectedPlanVersion: input.expectedPlanVersion,
                    reservedBlankets: qty,
                    stateRevision: nextRevision,
                    claimedAt: new Date().toISOString(),
                  } satisfies ClaimItem,
                  ConditionExpression: "attribute_not_exists(PK)",
                },
              },
              // Index 1: Unique reservation marker for (runId, planVersion)
              {
                Put: {
                  TableName: this.tableName,
                  Item: {
                    PK: pk(this.operationId),
                    SK: `RESERVATION#${input.runId}#v${input.expectedPlanVersion}`,
                    runId: input.runId,
                    planVersion: input.expectedPlanVersion,
                    claimId: input.claimId,
                    depotId: depot.depotId,
                    reservedBlankets: qty,
                  },
                  ConditionExpression: "attribute_not_exists(PK)",
                },
              },
              // Index 2: Conditional depot stock reservation
              {
                Update: {
                  TableName: this.tableName,
                  Key: { PK: pk(this.operationId), SK: `DEPOT#${depot.depotId}` },
                  ConditionExpression: "availableBlankets >= :qty",
                  UpdateExpression:
                    "SET availableBlankets = availableBlankets - :qty, reservedBlankets = reservedBlankets + :qty",
                  ExpressionAttributeValues: { ":qty": qty },
                },
              },
              // Index 3: Transition run stops to CLAIMED on the active plan
              {
                Update: {
                  TableName: this.tableName,
                  Key: { PK: pk(this.operationId), SK: planSk(input.expectedPlanVersion) },
                  UpdateExpression: "SET runs = :runs",
                  ExpressionAttributeValues: { ":runs": updatedRuns },
                },
              },
              // Index 4: Optimistic concurrency guard on META plan version & state revision
              {
                Update: {
                  TableName: this.tableName,
                  Key: { PK: pk(this.operationId), SK: "META" },
                  ConditionExpression: "currentPlanVersion = :expVer AND stateRevision = :expRev",
                  UpdateExpression: "ADD stateRevision :one",
                  ExpressionAttributeValues: {
                    ":expVer": input.expectedPlanVersion,
                    ":expRev": snap.stateRevision,
                    ":one": 1,
                  },
                },
              },
            ],
          }),
        );

        await this.appendLog(
          "EVENT_APPLIED",
          `RUN_CLAIMED ${input.runId} (${qty} blankets reserved at ${depot.depotId}) -> state revision ${nextRevision}`,
        );
        return {
          status: "CLAIMED",
          runId: input.runId,
          claimId: input.claimId,
          reservedBlankets: qty,
          newStateRevision: nextRevision,
          idempotentReplay: false,
        };
      } catch (err) {
        const reasons = getCancellationReasons(err);
        if (reasons) {
          if (reasons[0]?.Code === "ConditionalCheckFailed") {
            const dup = await this.readClaim(input.claimId);
            if (dup) {
              await this.appendLog(
                "EVENT_DUPLICATE",
                `CLAIM ${input.claimId} already claimed run ${dup.runId} (${dup.reservedBlankets} blankets)`,
              );
              return {
                status: "CLAIMED",
                runId: dup.runId,
                claimId: input.claimId,
                reservedBlankets: dup.reservedBlankets,
                newStateRevision: dup.stateRevision,
                idempotentReplay: true,
              };
            }
          }
          if (reasons[1]?.Code === "ConditionalCheckFailed") {
            return {
              status: "CONFLICT",
              code: "ALREADY_CLAIMED",
              message: `Run ${input.runId} has already been claimed on plan v${input.expectedPlanVersion}.`,
            };
          }
          if (reasons[2]?.Code === "ConditionalCheckFailed") {
            return {
              status: "CONFLICT",
              code: "INSUFFICIENT_STOCK",
              message: `Depot ${depot.depotId} has insufficient available stock for run ${input.runId} (needs ${qty}).`,
            };
          }
          if (reasons[4]?.Code === "ConditionalCheckFailed") {
            const metaNow = await this.readMeta();
            if (metaNow.currentPlanVersion !== input.expectedPlanVersion) {
              return {
                status: "CONFLICT",
                code: "STALE_PLAN",
                message: `Plan v${metaNow.currentPlanVersion} is active; expected v${input.expectedPlanVersion}.`,
              };
            }
            if (attempt < MAX_TX_CONFLICT_RETRIES) {
              await sleep(backoffMs(attempt));
              continue;
            }
          }
          if (
            reasons.some((r) => r.Code === "TransactionConflict") &&
            attempt < MAX_TX_CONFLICT_RETRIES
          ) {
            await sleep(backoffMs(attempt));
            continue;
          }
        }
        throw err;
      }
    }
    throw new Error(`CLAIM_RUN_CONFLICTS_EXHAUSTED for ${input.runId}`);
  }
}

export async function listOperationsInDynamo(
  doc: DynamoDBDocumentClient,
  tableName: string,
): Promise<OperationSummary[]> {
  const out: OperationSummary[] = [];
  let esk: Record<string, unknown> | undefined;
  do {
    const res = await doc.send(
      new QueryCommand({
        TableName: tableName,
        KeyConditionExpression: "PK = :pk",
        ExpressionAttributeValues: { ":pk": "OPS" },
        ConsistentRead: true,
        ExclusiveStartKey: esk,
      }),
    );
    for (const item of res.Items ?? []) {
      out.push({
        operationId: String(item.operationId),
        operationName: String(item.operationName ?? item.operationId),
        city: String(item.city ?? "Custom"),
        isDemo: Boolean(item.isDemo),
        createdAt: String(item.createdAt ?? ""),
      });
    }
    esk = res.LastEvaluatedKey;
  } while (esk);
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
