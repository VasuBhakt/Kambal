import { buildSeedSnapshot, OPERATION_ID } from "../sim/seed.js";
import { DEFAULT_PLANNER_CONFIG, planDispatch } from "../planner/plan.js";
import { replan } from "../service/replan.js";
import {
  createDynamoClients,
  DynamoOperationStore,
  ensureOperationsTable,
  seedOperationInDynamo,
} from "../store/dynamo.js";

async function main() {
  const endpoint =
    process.env.KAMBAL_DYNAMODB_ENDPOINT ||
    process.env.DYNAMODB_ENDPOINT ||
    "http://localhost:4566";
  const tableName = process.env.KAMBAL_TABLE_NAME || "KambalOperations";
  const withPlan = process.argv.includes("--with-plan");

  const { client, doc } = createDynamoClients({ endpoint });
  await ensureOperationsTable(client, tableName);

  const { snapshot, reports } = buildSeedSnapshot();
  await seedOperationInDynamo(doc, tableName, snapshot, reports);
  console.log(`Seeded ${OPERATION_ID} in ${tableName} at ${endpoint} (${snapshot.needs.length} needs, ${reports.length} reports).`);

  if (withPlan) {
    const store = new DynamoOperationStore(doc, tableName, OPERATION_ID);
    const out = await replan(store, planDispatch, DEFAULT_PLANNER_CONFIG);
    console.log(`Committed initial plan v${out.committed.planVersion} at stateRevision=${out.committed.inputStateRevision + 1}.`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
