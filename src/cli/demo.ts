import { DEFAULT_PLANNER_CONFIG, planDispatch } from "../planner/plan.js";
import { replan } from "../service/replan.js";
import { InMemoryOperationStore } from "../store/memory.js";
import { buildSeedSnapshot, OPERATION_ID } from "../sim/seed.js";
import type { DomainEvent } from "../events/contracts.js";
import { formatDiff, formatNeeds, formatPlan, needLabel } from "./format.js";

const ev = (eventId: string, type: DomainEvent["type"], payload: Record<string, unknown>): DomainEvent => ({
  eventId, operationId: OPERATION_ID, type, occurredAt: "2026-12-19T23:05:00+05:30", payload,
});

async function main() {
  const { snapshot } = buildSeedSnapshot();
  const store = new InMemoryOperationStore(snapshot);
  const cfg = DEFAULT_PLANNER_CONFIG;

  console.log("== SYNTHETIC DATA: Kambal demo night ==\n");
  console.log("Needs (consolidated from reports):");
  console.log(formatNeeds(snapshot));

  console.log("\n== 1. Initial plan ==");
  const first = await replan(store, planDispatch, cfg);
  let snap = await store.readSnapshot();
  console.log(formatPlan(snap, first.committed));

  // team_1 finishes its first stop
  const team1 = first.committed.runs.find((r) => r.teamId === "team_1")!;
  const doneStop = team1.stops[0]!;
  console.log(`\n== 2. Event: team_1 completes ${needLabel(snap, doneStop.stopId)} (triggers repair) ==`);
  const done = ev("evt_stop_done_001", "STOP_DONE", { stopId: doneStop.stopId });
  console.log("  apply:", (await store.applyEvent(done)).status);
  console.log("  duplicate delivery:", (await store.applyEvent(done)).status);

  // While the repair is being calculated, team_2 drops out (real event, real stale rejection)
  console.log("\n== 3. Repair starts; mid-calculation, team_2 becomes unavailable ==");
  const second = await replan(store, planDispatch, cfg, {
    hooks: {
      betweenSnapshotAndCommit: async ({ attempt }) => {
        if (attempt === 1) await store.applyEvent(ev("evt_drop_team2", "VOLUNTEER_UNAVAILABLE", { teamId: "team_2" }));
      },
    },
  });
  snap = await store.readSnapshot();
  console.log(formatPlan(snap, second.committed));
  console.log("\nDiff vs previous plan:");
  console.log(formatDiff(snap, second.diff));

  console.log("\n== Event log (from the running store) ==");
  for (const l of await store.getLog()) console.log(`  ${String(l.seq).padStart(2)}  ${l.type.padEnd(20)} ${l.message}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
