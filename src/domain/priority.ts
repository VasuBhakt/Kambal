import type { Need, ReportTag } from "./types.js";

export interface PriorityConfig {
  vulnerabilityWeights: Partial<Record<ReportTag, number>>;
  corroborationBase: number;
  corroborationPerExtraReport: number;
  corroborationCap: number;
  ageMinutesPerStep: number;
  ageFactorCap: number;
  coldFactor: number;
  minimumScore: number;
  maximumScore: number;
}

/** Labelled demo heuristics. Not validated humanitarian policy. */
export const DEFAULT_PRIORITY_CONFIG: PriorityConfig = {
  vulnerabilityWeights: {
    elderly: 2,
    with_child: 2.5,
    mobility_support: 2,
    no_blanket: 1.5,
    other_vulnerability: 1.5,
  },
  corroborationBase: 1,
  corroborationPerExtraReport: 0.25,
  corroborationCap: 2,
  ageMinutesPerStep: 120,
  ageFactorCap: 1.5,
  coldFactor: 1.2,
  minimumScore: 0,
  maximumScore: 10,
};

/**
 * Explainable demo heuristic only. It is not medical triage, a validated risk
 * model, or a probability that the report is true.
 *
 * Age is measured from the FIRST report so that a corroborating report can never
 * reset (and thereby lower) a need's urgency.
 */
export function calculatePriority(
  need: Pick<Need, "tags" | "corroborationCount" | "firstReportedAt">,
  now: Date,
  config: PriorityConfig,
): { score: number; breakdown: Record<string, number> } {
  const vulnerability = Math.max(
    1,
    ...need.tags.map((tag) => config.vulnerabilityWeights[tag] ?? 1),
  );

  const corroboration = Math.min(
    config.corroborationCap,
    config.corroborationBase +
      Math.max(0, need.corroborationCount - 1) * config.corroborationPerExtraReport,
  );

  const ageMinutes = Math.max(
    0,
    (now.getTime() - new Date(need.firstReportedAt).getTime()) / 60_000,
  );
  const ageFactor = Math.min(
    config.ageFactorCap,
    1 + ageMinutes / Math.max(1, config.ageMinutesPerStep),
  );

  const coldFactor = Math.max(1, config.coldFactor);
  const raw = vulnerability * corroboration * ageFactor * coldFactor;
  const score = Math.min(config.maximumScore, Math.max(config.minimumScore, raw));

  return {
    score,
    breakdown: { vulnerability, corroboration, ageFactor, coldFactor, raw },
  };
}
