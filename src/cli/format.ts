import type { PlanCandidate, PlanningSnapshot } from "../domain/types.js";
import type { PlanDiff } from "../planner/contracts.js";
import { HOTSPOTS } from "../sim/seed.js";

const hotspotByReport = new Map<string, string>();
{
  let n = 0;
  for (const h of HOTSPOTS) for (const _ of h.reports) hotspotByReport.set(`rpt_${String(++n).padStart(3, "0")}`, h.name);
}

export function needLabel(snap: PlanningSnapshot, needId: string): string {
  const need = snap.needs.find((n) => n.needId === needId);
  const first = need?.reportIds[0];
  return `${needId.replace("need_", "")}:${(first && hotspotByReport.get(first)) ?? "?"}`;
}

export function formatNeeds(snap: PlanningSnapshot): string {
  const rows = [...snap.needs]
    .sort((a, b) => b.priorityScore - a.priorityScore)
    .map(
      (n) =>
        `  ${needLabel(snap, n.needId).padEnd(26)} reports=${String(n.reportIds.length).padEnd(2)} corrob=${n.corroborationCount} headcount=${n.headcountEstimate} blankets=${n.blanketsRequired} priority=${n.priorityScore.toFixed(2)}`,
    );
  return rows.join("\n");
}

export function formatPlan(snap: PlanningSnapshot, plan: PlanCandidate): string {
  const lines: string[] = [];
  lines.push(
    `Plan v${plan.planVersion} (parent v${plan.parentVersion}, input revision ${plan.inputStateRevision}) ` +
      `covered priority=${plan.objectiveBreakdown.coveredPriority} travel=${plan.objectiveBreakdown.estimatedTravelMinutes}min score=${plan.objectiveBreakdown.totalScore}`,
  );
  for (const r of plan.runs) {
    const team = snap.teams.find((t) => t.teamId === r.teamId);
    lines.push(`  ${r.teamId} [${team?.status}] from ${r.depotId}  ~${r.estimatedTravelMinutes}min remaining`);
    if (r.stops.length === 0) lines.push("    (no stops)");
    for (const s of r.stops) {
      lines.push(`    ${s.sequence}. ${s.status.padEnd(6)} ${needLabel(snap, s.needId)}  x${s.blanketsToDeliver}`);
    }
  }
  if (plan.uncovered.length) {
    lines.push("  UNCOVERED:");
    for (const u of plan.uncovered) lines.push(`    ${needLabel(snap, u.needId)}  reason=${u.reason}`);
  } else lines.push("  UNCOVERED: none");
  return lines.join("\n");
}

export function formatDiff(snap: PlanningSnapshot, d: PlanDiff): string {
  const names = (ids: string[]) => (ids.length ? ids.map((i) => needLabel(snap, i)).join(", ") : "-");
  const m = d.metrics;
  return [
    `  added:     ${names(d.addedStopIds)}`,
    `  removed:   ${names(d.removedStopIds)}`,
    `  moved:     ${names(d.movedStopIds)}`,
    `  reordered: ${names(d.reorderedStopIds)}`,
    `  unchanged: ${d.unchangedStopIds.length} stops (completed preserved: ${m.completedStopsPreserved})`,
    `  covered priority ${m.coveredPriorityBefore.toFixed(2)} -> ${m.coveredPriorityAfter.toFixed(2)}, travel ${m.travelMinutesBefore.toFixed(1)} -> ${m.travelMinutesAfter.toFixed(1)} min, uncovered ${m.uncoveredBefore} -> ${m.uncoveredAfter}`,
  ].join("\n");
}
