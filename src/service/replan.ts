import type { PlanCandidate } from "../domain/types.js";
import type { Planner, PlannerConfig, PlanDiff } from "../planner/contracts.js";
import type { OperationStore } from "../store/contracts.js";

export interface ReplanHooks {
  /**
   * Deterministic concurrency barrier for the demo and tests: awaited AFTER the
   * candidate is computed and BEFORE it is committed. Whatever the hook does (for
   * example applying a field event) happens for real while the plan is in flight.
   */
  betweenSnapshotAndCommit?: (info: {
    attempt: number;
    candidate: PlanCandidate;
  }) => Promise<void>;
}

export interface ReplanOutcome {
  committed: PlanCandidate;
  diff: PlanDiff;
  attempts: number;
  rejected: { planVersion: number; inputStateRevision: number; actualStateRevision: number }[];
}

export class StalePlanRetriesExhausted extends Error {
  constructor(attempts: number) {
    super(`STALE_PLAN_RETRIES_EXHAUSTED after ${attempts} attempts`);
  }
}

export async function replan(
  store: OperationStore,
  planner: Planner,
  cfg: PlannerConfig,
  opts: { maxAttempts?: number; hooks?: ReplanHooks } = {},
): Promise<ReplanOutcome> {
  const maxAttempts = opts.maxAttempts ?? 3;
  const rejected: ReplanOutcome["rejected"] = [];

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const snapshot = await store.readSnapshot();
    // Rejected candidates burn version numbers: v7 rejected, v8 committed (parent v6).
    snapshot.nextPlanVersion = snapshot.currentPlanVersion + attempt;
    const { candidate, diff } = planner(snapshot, cfg);
    await store.appendLog(
      "PLAN_CANDIDATE",
      `candidate v${candidate.planVersion} inputRevision=${snapshot.stateRevision} parent=v${snapshot.currentPlanVersion}`,
    );

    await opts.hooks?.betweenSnapshotAndCommit?.({ attempt, candidate });

    const result = await store.commitPlan(candidate, {
      stateRevision: snapshot.stateRevision,
      parentVersion: snapshot.currentPlanVersion,
    });

    if (result.status === "COMMITTED") {
      await store.appendLog(
        "PLAN_COMMITTED",
        `version=v${candidate.planVersion} parent=v${candidate.parentVersion} revision=${result.newStateRevision}`,
      );
      await store.appendLog(
        "PLAN_DIFF",
        `added=${diff.addedStopIds.length} removed=${diff.removedStopIds.length} moved=${diff.movedStopIds.length} reordered=${diff.reorderedStopIds.length} unchanged=${diff.unchangedStopIds.length}`,
      );
      return { committed: candidate, diff, attempts: attempt, rejected };
    }

    rejected.push({
      planVersion: candidate.planVersion,
      inputStateRevision: snapshot.stateRevision,
      actualStateRevision: result.actualStateRevision,
    });
    await store.appendLog(
      "PLAN_REJECTED_STALE",
      `candidate v${candidate.planVersion} expectedRevision=${snapshot.stateRevision} actualRevision=${result.actualStateRevision}`,
    );
  }
  throw new StalePlanRetriesExhausted(maxAttempts);
}
