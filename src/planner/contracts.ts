import type { PlanCandidate, PlanningSnapshot } from "../domain/types.js";

export interface PlannerConfig {
  averageSpeedKph: number;
  detourFactor: number;
  minutesPerStop: number;
  /** Time to load at the depot before a team's first delivery. */
  depotLoadingMinutes: number;
  priorityWeight: number;
  travelTimeWeight: number;
  disruptionWeight: number;
  /** Local search accepts at most passes x 10 improving moves. */
  maxLocalSearchPasses: number;
  /** Treat the next pending stop of an available team as committed (being driven to). */
  freezeNextStop: boolean;
}

export interface PlanDiffMetrics {
  coveredPriorityBefore: number;
  coveredPriorityAfter: number;
  travelMinutesBefore: number;
  travelMinutesAfter: number;
  completedStopsPreserved: number;
  uncoveredBefore: number;
  uncoveredAfter: number;
}

/** All ids are stopIds, which equal needIds. */
export interface PlanDiff {
  addedStopIds: string[];
  removedStopIds: string[];
  movedStopIds: string[];
  reorderedStopIds: string[];
  unchangedStopIds: string[];
  metrics: PlanDiffMetrics;
}

export interface PlannerResult {
  candidate: PlanCandidate;
  diff: PlanDiff;
  diagnostics: string[];
}

/** Pure function contract: no network, AWS SDK, database, clock, or Lambda imports. */
export type Planner = (
  snapshot: PlanningSnapshot,
  config: PlannerConfig,
) => PlannerResult;
