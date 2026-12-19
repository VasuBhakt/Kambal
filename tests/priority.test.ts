import { describe, expect, it } from "vitest";
import { calculatePriority, DEFAULT_PRIORITY_CONFIG as C } from "../src/domain/priority.js";

const now = new Date("2026-12-19T23:00:00+05:30");
const mk = (over: Partial<Parameters<typeof calculatePriority>[0]> = {}) => ({
  tags: [] as never[], corroborationCount: 1, firstReportedAt: "2026-12-19T22:30:00+05:30", ...over,
});

describe("calculatePriority", () => {
  it("is bounded and returns an explainable breakdown", () => {
    const r = calculatePriority(mk({ tags: ["with_child"], corroborationCount: 50, firstReportedAt: "2020-01-01T00:00:00Z" }), now, C);
    expect(r.score).toBeLessThanOrEqual(C.maximumScore);
    expect(r.score).toBeGreaterThanOrEqual(C.minimumScore);
    expect(Object.keys(r.breakdown)).toEqual(expect.arrayContaining(["vulnerability", "corroboration", "ageFactor", "coldFactor"]));
  });
  it("more vulnerable tags raise the score", () => {
    expect(calculatePriority(mk({ tags: ["with_child"] }), now, C).score)
      .toBeGreaterThan(calculatePriority(mk(), now, C).score);
  });
  it("more independent corroboration raises the score, up to the cap", () => {
    const s = (n: number) => calculatePriority(mk({ corroborationCount: n }), now, C).score;
    expect(s(2)).toBeGreaterThan(s(1));
    expect(s(100)).toBe(s(5));
  });
  it("older first report raises the score, up to the cap", () => {
    const s = (iso: string) => calculatePriority(mk({ firstReportedAt: iso }), now, C).score;
    expect(s("2026-12-19T20:00:00+05:30")).toBeGreaterThan(s("2026-12-19T22:50:00+05:30"));
    expect(s("2020-01-01T00:00:00Z")).toBe(s("2026-12-19T10:00:00+05:30"));
  });
  it("a new corroborating report never lowers urgency (age comes from the first report)", () => {
    const before = calculatePriority(mk({ corroborationCount: 1 }), now, C).score;
    const after = calculatePriority(mk({ corroborationCount: 2 }), now, C).score;
    expect(after).toBeGreaterThanOrEqual(before);
  });
});
