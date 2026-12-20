import { consolidateReports, DEFAULT_CONSOLIDATION_CONFIG } from "../domain/consolidate.js";
import { DEFAULT_PRIORITY_CONFIG } from "../domain/priority.js";
import type { Depot, PlanningSnapshot, Report, ReportTag, VolunteerTeam } from "../domain/types.js";

/**
 * ALL DATA HERE IS SYNTHETIC. Coordinates are approximate points around Kolkata chosen
 * for the demo; check them on a map before showing a map. No real people, NGOs or depots.
 */
export const OPERATION_ID = "op_demo_night";
export const AS_OF = "2026-12-19T23:00:00+05:30";
const SHIFT_END = "2026-12-20T02:30:00+05:30";

interface Hotspot {
  name: string;
  lat: number;
  lng: number;
  reports: { minAgo: number; headcount: number; tags: ReportTag[]; reporter: string }[];
}

export const HOTSPOTS: Hotspot[] = [
  { name: "Howrah Station area", lat: 22.5839, lng: 88.3426, reports: [
    { minAgo: 150, headcount: 2, tags: ["elderly"], reporter: "a1" },
    { minAgo: 90, headcount: 3, tags: ["elderly"], reporter: "a2" },
    { minAgo: 40, headcount: 2, tags: [], reporter: "a3" } ] },
  { name: "Sealdah area", lat: 22.5675, lng: 88.3700, reports: [
    { minAgo: 200, headcount: 3, tags: ["with_child", "no_blanket"], reporter: "b1" },
    { minAgo: 120, headcount: 3, tags: ["with_child"], reporter: "b2" },
    { minAgo: 60, headcount: 4, tags: ["no_blanket"], reporter: "b3" },
    { minAgo: 30, headcount: 3, tags: ["with_child"], reporter: "b4" } ] },
  { name: "Esplanade", lat: 22.5646, lng: 88.3515, reports: [
    { minAgo: 100, headcount: 1, tags: ["no_blanket"], reporter: "c1" },
    { minAgo: 50, headcount: 1, tags: ["no_blanket"], reporter: "c2" } ] },
  { name: "Park Street", lat: 22.5535, lng: 88.3523, reports: [
    { minAgo: 70, headcount: 2, tags: [], reporter: "d1" } ] },
  { name: "Gariahat", lat: 22.5185, lng: 88.3664, reports: [
    { minAgo: 180, headcount: 2, tags: ["elderly"], reporter: "e1" },
    { minAgo: 110, headcount: 2, tags: ["elderly", "mobility_support"], reporter: "e2" } ] },
  { name: "Shyambazar", lat: 22.6009, lng: 88.3735, reports: [
    { minAgo: 160, headcount: 1, tags: [], reporter: "f1" },
    { minAgo: 80, headcount: 2, tags: ["no_blanket"], reporter: "f2" },
    { minAgo: 20, headcount: 1, tags: [], reporter: "f3" } ] },
  { name: "Ultadanga", lat: 22.5940, lng: 88.3930, reports: [
    { minAgo: 45, headcount: 3, tags: ["with_child"], reporter: "g1" } ] },
  { name: "Tollygunge", lat: 22.4986, lng: 88.3470, reports: [
    { minAgo: 130, headcount: 2, tags: ["no_blanket"], reporter: "h1" },
    { minAgo: 35, headcount: 2, tags: [], reporter: "h2" } ] },
  { name: "Garia", lat: 22.4640, lng: 88.3840, reports: [
    { minAgo: 55, headcount: 2, tags: ["mobility_support"], reporter: "i1" } ] },
  { name: "Dum Dum", lat: 22.6240, lng: 88.3980, reports: [
    { minAgo: 75, headcount: 1, tags: [], reporter: "j1" },
    { minAgo: 25, headcount: 1, tags: ["no_blanket"], reporter: "j2" } ] },
];

export const DEPOTS: Depot[] = [
  { depotId: "depot_central", operationId: OPERATION_ID, name: "Central Depot", location: { lat: 22.5646, lng: 88.3515 },
    onHandBlankets: 12, reservedBlankets: 0, availableBlankets: 12 },
  { depotId: "depot_south", operationId: OPERATION_ID, name: "South Depot", location: { lat: 22.5185, lng: 88.3664 },
    onHandBlankets: 8, reservedBlankets: 0, availableBlankets: 8 },
];

export const TEAMS: VolunteerTeam[] = [
  { teamId: "team_1", operationId: OPERATION_ID, name: "Crew 1 · Central Van", startDepotId: "depot_central",
    vehicleCapacityBlankets: 8, shiftEndsAt: SHIFT_END, status: "AVAILABLE" },
  { teamId: "team_2", operationId: OPERATION_ID, name: "Crew 2 · Central Van", startDepotId: "depot_central",
    vehicleCapacityBlankets: 8, shiftEndsAt: SHIFT_END, status: "AVAILABLE" },
  { teamId: "team_3", operationId: OPERATION_ID, name: "Crew 3 · South Van", startDepotId: "depot_south",
    vehicleCapacityBlankets: 8, shiftEndsAt: SHIFT_END, status: "AVAILABLE" },
];

export function buildSeedReports(): Report[] {
  const asOfMs = Date.parse(AS_OF);
  const out: Report[] = [];
  let n = 0;
  for (const h of HOTSPOTS) {
    h.reports.forEach((r, i) => {
      n += 1;
      out.push({
        reportId: `rpt_${String(n).padStart(3, "0")}`,
        operationId: OPERATION_ID,
        // ~11 m per 0.0001 deg: duplicates land well inside the 50 m cluster radius
        location: { lat: h.lat + i * 0.00008, lng: h.lng - i * 0.00006 },
        headcountEstimate: r.headcount,
        tags: r.tags,
        createdAt: new Date(asOfMs - r.minAgo * 60_000).toISOString(),
        status: "NEW",
        submissionKey: `sub_${n}`,
        reporterKeyHash: `anon_${r.reporter}`,
      });
    });
  }
  return out;
}

export function buildSeedSnapshot(): { snapshot: PlanningSnapshot; reports: Report[] } {
  const reports = buildSeedReports();
  const needs = consolidateReports(
    reports,
    OPERATION_ID,
    new Date(AS_OF),
    DEFAULT_CONSOLIDATION_CONFIG,
    DEFAULT_PRIORITY_CONFIG,
  );
  return {
    reports,
    snapshot: {
      operationId: OPERATION_ID,
      operationName: "Kolkata Sample Night",
      city: "Kolkata",
      isDemo: true,
      asOf: AS_OF,
      stateRevision: 1,
      currentPlanVersion: 0,
      needs,
      depots: structuredClone(DEPOTS),
      teams: structuredClone(TEAMS),
    },
  };
}
