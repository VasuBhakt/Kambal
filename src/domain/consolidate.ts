import { calculatePriority, type PriorityConfig } from "./priority.js";
import { distanceMeters } from "./geo.js";
import type { GeoPoint, Need, Report, ReportTag } from "./types.js";

export interface ConsolidationConfig {
  radiusMeters: number;
  /** A cluster whose newest report is older than this is marked EXPIRED. */
  expiryMinutes: number;
  blanketsPerPerson: number;
}

export const DEFAULT_CONSOLIDATION_CONFIG: ConsolidationConfig = {
  radiusMeters: 50,
  expiryMinutes: 360,
  blanketsPerPerson: 1,
};

/**
 * Single-link clustering of nearby reports into candidate needs.
 * - headcount = MAX across the cluster (never the sum) to avoid double counting
 * - corroboration = distinct reporter keys (falls back to submissionKey)
 * - coordinator review is cut for the MVP: needs are created VERIFIED
 */
export function consolidateReports(
  reports: Report[],
  operationId: string,
  now: Date,
  cc: ConsolidationConfig,
  pc: PriorityConfig,
): Need[] {
  const live = reports
    .filter((r) => r.status !== "DISMISSED" && r.status !== "EXPIRED")
    .sort((a, b) => a.reportId.localeCompare(b.reportId));

  const parent = live.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]!]!;
      i = parent[i]!;
    }
    return i;
  };
  for (let i = 0; i < live.length; i++) {
    for (let j = i + 1; j < live.length; j++) {
      if (distanceMeters(live[i]!.location, live[j]!.location) <= cc.radiusMeters) {
        parent[find(j)] = find(i);
      }
    }
  }

  const groups = new Map<number, Report[]>();
  live.forEach((r, i) => {
    const root = find(i);
    const g = groups.get(root);
    if (g) g.push(r);
    else groups.set(root, [r]);
  });

  const needs: Need[] = [];
  for (const group of groups.values()) {
    const ids = group.map((r) => r.reportId).sort();
    const times = group.map((r) => new Date(r.createdAt).getTime());
    const first = new Date(Math.min(...times)).toISOString();
    const last = new Date(Math.max(...times)).toISOString();
    const loc: GeoPoint = {
      lat: group.reduce((a, r) => a + r.location.lat, 0) / group.length,
      lng: group.reduce((a, r) => a + r.location.lng, 0) / group.length,
    };
    const headcount = Math.max(...group.map((r) => r.headcountEstimate));
    const tags = [...new Set(group.flatMap((r) => r.tags))].sort() as ReportTag[];
    const independent = new Set(group.map((r) => r.reporterKeyHash ?? r.submissionKey)).size;
    const expired = now.getTime() - new Date(last).getTime() > cc.expiryMinutes * 60_000;

    const partial = { tags, corroborationCount: independent, firstReportedAt: first };
    const pr = calculatePriority(partial, now, pc);
    const areaName = group.find((r) => r.areaName)?.areaName;

    needs.push({
      needId: `need_${ids[0]}`,
      operationId,
      location: loc,
      ...(areaName ? { areaName } : {}),
      headcountEstimate: headcount,
      blanketsRequired: Math.max(1, Math.ceil(headcount * cc.blanketsPerPerson)),
      tags,
      reportIds: ids,
      corroborationCount: independent,
      corroborationScore: pr.breakdown.corroboration!,
      priorityScore: pr.score,
      reviewStatus: "VERIFIED",
      fulfillmentStatus: expired ? "EXPIRED" : "OPEN",
      firstReportedAt: first,
      lastReportedAt: last,
      updatedAt: last,
    });
  }
  return needs.sort((a, b) => a.needId.localeCompare(b.needId));
}
