# 12 - Spec amendments (override docs 03 and 05 where they conflict)

1. **Revision increments.** Ordinary state mutations increment `stateRevision` with an unconditional atomic add (`ADD stateRevision :one`) in the same transaction as the mutation. Only the **plan commit** carries the expected-value condition (`stateRevision = r0` and `currentPlanVersion = parentVersion`). Docs 03 and 05 say every mutation uses an expected-value condition; that would make independent writers fail each other.
2. **Transaction conflicts.** Concurrent transactions touching the single META item can be cancelled with a `TransactionConflict` reason. Retry those with bounded exponential backoff. Do not retry `ConditionalCheckFailed` on the plan commit (that IS the stale-plan signal) or on the event-idempotency condition (that IS the duplicate signal). Inspect `CancellationReasons` to tell them apart.
3. **stopId.** `stopId === needId` (one stop per need) so plan diffs are stable across versions.
4. **Stop status.** Stop status lives inside the active plan's stop records. Plans are not strictly immutable; the event log is the audit trail.
5. **Rejected candidates burn version numbers.** v7 rejected, v8 committed with parent v6. Only committed plans are stored.
6. **Hard constraints beat freeze.** If stock falls below committed work, the lowest-priority committed stops are released and re-planned or reported uncovered.
7. **Cut from MVP:** coordinator review workflow (needs seed as VERIFIED), run-claim stock reservation, STOP_NOT_FOUND, NEW_REPORT_CONFIRMED, EventBridge auto-repair, DynamoDB Streams, live weather, separate volunteer UI.
