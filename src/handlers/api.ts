import type { APIGatewayProxyEvent, APIGatewayProxyResult } from "aws-lambda";
import type { PlanningSnapshot } from "../domain/types.js";
import {
  createEventBridgeClient,
  publishOutreachStateChanged,
  type PublishOutreachEvent,
} from "../events/eventbridge.js";
import { DEFAULT_PLANNER_CONFIG, planDispatch } from "../planner/plan.js";
import { routeApiRequest, type ResolveStore } from "../service/board.js";
import { replan } from "../service/replan.js";
import { buildSeedSnapshot, OPERATION_ID } from "../sim/seed.js";
import {
  createDynamoClients,
  DynamoOperationStore,
  ensureOperationsTable,
  listOperationsInDynamo,
  seedOperationInDynamo,
} from "../store/dynamo.js";

const TABLE_NAME = process.env.KAMBAL_TABLE_NAME || "KambalOperations";

const CORS_HEADERS = {
  "content-type": "application/json",
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "content-type",
  "access-control-allow-methods": "GET,POST,OPTIONS",
};

let cachedClients: ReturnType<typeof createDynamoClients> | null = null;
function getClients() {
  if (!cachedClients) {
    const endpoint =
      process.env.KAMBAL_DYNAMODB_ENDPOINT || process.env.DYNAMODB_ENDPOINT || undefined;
    cachedClients = createDynamoClients({ endpoint });
  }
  return cachedClients;
}

function getEndpointConfigured(): boolean {
  return Boolean(process.env.KAMBAL_DYNAMODB_ENDPOINT || process.env.DYNAMODB_ENDPOINT);
}

let cachedEbClient: ReturnType<typeof createEventBridgeClient> | null = null;
function getEventBusPublisher(): PublishOutreachEvent | undefined {
  const configured = Boolean(
    process.env.KAMBAL_EVENT_BUS_NAME || process.env.KAMBAL_EVENTBRIDGE_ENDPOINT,
  );
  if (!configured) return undefined;
  return async (event) => {
    if (!cachedEbClient) cachedEbClient = createEventBridgeClient();
    return publishOutreachStateChanged(cachedEbClient, event, process.env.KAMBAL_EVENT_BUS_NAME || "default");
  };
}

let tableReadyPromise: Promise<void> | null = null;

function ensureTableOnce(): Promise<void> {
  if (!tableReadyPromise) {
    tableReadyPromise = ensureOperationsTable(getClients().client, TABLE_NAME).catch((err) => {
      tableReadyPromise = null;
      throw err;
    });
  }
  return tableReadyPromise;
}

const resolveDynamoStore: ResolveStore = async (operationId, opts) => {
  await ensureTableOnce();
  const { doc } = getClients();
  const store = new DynamoOperationStore(doc, TABLE_NAME, operationId);
  const reset = async () => {
    const { snapshot, reports } = buildSeedSnapshot();
    snapshot.operationId = operationId;
    snapshot.needs.forEach((n) => {
      n.operationId = operationId;
    });
    snapshot.depots.forEach((d) => {
      d.operationId = operationId;
    });
    snapshot.teams.forEach((t) => {
      t.operationId = operationId;
    });
    reports.forEach((r) => {
      r.operationId = operationId;
    });
    await seedOperationInDynamo(doc, TABLE_NAME, snapshot, reports);
  };

  if (!(await store.exists())) {
    if (!opts?.allowAutoSeed) return null;
    await reset();
    await replan(store, planDispatch, DEFAULT_PLANNER_CONFIG);
  }

  return { store, reset };
};

async function listOperations() {
  await ensureTableOnce();
  const { doc } = getClients();
  let ops = await listOperationsInDynamo(doc, TABLE_NAME);
  if (!ops.some((o) => o.operationId === OPERATION_ID)) {
    const handle = await resolveDynamoStore(OPERATION_ID, { allowAutoSeed: true });
    if (handle) ops = await listOperationsInDynamo(doc, TABLE_NAME);
  }
  return ops;
}

async function createOperation(snapshot: PlanningSnapshot) {
  await ensureTableOnce();
  const { doc } = getClients();
  await seedOperationInDynamo(doc, TABLE_NAME, snapshot, []);
  const store = new DynamoOperationStore(doc, TABLE_NAME, snapshot.operationId);
  return {
    store,
    reset: async () => {
      await seedOperationInDynamo(doc, TABLE_NAME, snapshot, []);
    },
  };
}

export async function handler(event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> {
  try {
    const result = await routeApiRequest(
      {
        method: event.httpMethod,
        path: event.path,
        rawBody: event.body,
      },
      resolveDynamoStore,
      {
        tableName: TABLE_NAME,
        endpointConfigured: getEndpointConfigured(),
        eventBusConfigured: Boolean(
          process.env.KAMBAL_EVENT_BUS_NAME || process.env.KAMBAL_EVENTBRIDGE_ENDPOINT,
        ),
        listOperations,
        createOperation,
        publishOutreachEvent: getEventBusPublisher(),
      },
    );

    return {
      statusCode: result.statusCode,
      headers: CORS_HEADERS,
      body: JSON.stringify(result.body),
    };
  } catch (err) {
    console.error("Unhandled API error", err);
    return {
      statusCode: 500,
      headers: CORS_HEADERS,
      body: JSON.stringify({
        error: {
          code: "INTERNAL_ERROR",
          message: err instanceof Error ? err.message : "Unexpected error",
          retryable: false,
        },
      }),
    };
  }
}
