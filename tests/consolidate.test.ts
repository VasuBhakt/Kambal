import { describe, expect, it } from "vitest";
import { consolidateReports, DEFAULT_CONSOLIDATION_CONFIG as CC } from "../src/domain/consolidate.js";
import { DEFAULT_PRIORITY_CONFIG as PC } from "../src/domain/priority.js";
import type { Report } from "../src/domain/types.js";

const now = new Date("2026-12-19T23:00:00+05:30");
const rep = (id: string, lat: number, lng: number, head: number, key: string, minAgo = 30): Report => ({
  reportId: id, operationId: "op", location: { lat, lng }, headcountEstimate: head, tags: [],
  createdAt: new Date(now.getTime() - minAgo * 60_000).toISOString(), status: "NEW",
  submissionKey: `s_${id}`, reporterKeyHash: key,
});

describe("consolidateReports", () => {
  it("merges nearby reports, uses MAX headcount (not sum) and counts distinct reporters", () => {
    const needs = consolidateReports(
      [rep("r1", 22.5, 88.3, 2, "a"), rep("r2", 22.50003, 88.30002, 3, "b"), rep("r3", 22.50001, 88.3, 2, "c")],
      "op", now, CC, PC);
    expect(needs).toHaveLength(1);
    expect(needs[0]!.headcountEstimate).toBe(3);
    expect(needs[0]!.corroborationCount).toBe(3);
    expect(needs[0]!.reportIds).toEqual(["r1", "r2", "r3"]);
  });
  it("repeat reports from one reporter do not inflate corroboration", () => {
    const needs = consolidateReports([rep("r1", 22.5, 88.3, 2, "a"), rep("r2", 22.50002, 88.3, 2, "a")], "op", now, CC, PC);
    expect(needs[0]!.corroborationCount).toBe(1);
  });
  it("keeps distant reports separate", () => {
    const needs = consolidateReports([rep("r1", 22.5, 88.3, 1, "a"), rep("r2", 22.6, 88.4, 1, "b")], "op", now, CC, PC);
    expect(needs).toHaveLength(2);
  });
  it("marks stale clusters EXPIRED", () => {
    const needs = consolidateReports([rep("r1", 22.5, 88.3, 1, "a", 500)], "op", now, CC, PC);
    expect(needs[0]!.fulfillmentStatus).toBe("EXPIRED");
  });
  it("age is measured from the first report, so corroboration does not reset urgency", () => {
    const one = consolidateReports([rep("r1", 22.5, 88.3, 2, "a", 200)], "op", now, CC, PC)[0]!;
    const two = consolidateReports([rep("r1", 22.5, 88.3, 2, "a", 200), rep("r2", 22.50001, 88.3, 2, "b", 5)], "op", now, CC, PC)[0]!;
    expect(two.priorityScore).toBeGreaterThanOrEqual(one.priorityScore);
  });
  it("is deterministic regardless of input order", () => {
    const rs = [rep("r1", 22.5, 88.3, 1, "a"), rep("r2", 22.5001, 88.3, 2, "b"), rep("r3", 22.7, 88.5, 1, "c")];
    expect(consolidateReports([...rs].reverse(), "op", now, CC, PC)).toEqual(consolidateReports(rs, "op", now, CC, PC));
  });
});
