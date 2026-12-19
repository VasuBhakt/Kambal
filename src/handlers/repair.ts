import type { DomainEvent } from "../events/contracts.js";
import { DEFAULT_PLANNER_CONFIG, planDispatch } from "../planner/plan.js";
import { replan } from "../service/replan.js";
import { createDynamoClients, DynamoOperationStore } from "../store/dynamo.js";

const TABLE_NAME = process.env.KAMBAL_TABLE_NAME || "KambalOperations";

let cachedDoc: ReturnType<typeof createDynamoClients>["doc"] | null = null;
function getDoc() {
  if (!cachedDoc) {
    const endpoint =
      process.env.KAMBAL_DYNAMODB_ENDPOINT || process.env.DYNAMODB_ENDPOINT || undefined;
    cachedDoc = createDynamoClients({ endpoint }).doc;
  }
  return cachedDoc;
}

export async function handler(event: { detail?: DomainEvent } | DomainEvent): Promise<void> {
  const domainEvent = "detail" in event && event.detail ? event.detail : (event as DomainEvent);
  if (!domainEvent?.eventId || !domainEvent?.operationId || !domainEvent?.type) {
    console.warn("Ignoring malformed repair event", JSON.stringify(event));
    return;
  }

  const store = new DynamoOperationStore(getDoc(), TABLE_NAME, domainEvent.operationId);
  const applied = await store.applyEvent(domainEvent);
  if (applied.status === "APPLIED") {
    const outcome = await replan(store, planDispatch, DEFAULT_PLANNER_CONFIG);
    console.info(
      `Repaired ${domainEvent.operationId}: v${outcome.committed.planVersion} after ${outcome.attempts} attempt(s)`,
    );
  }
}
