# 05 — Concurrency, event idempotency, and stock reservations

This is where Kambal's AWS architecture becomes substantive. The planner computes against a snapshot, but field state can change while it runs. The database must prevent a candidate based on stale state from becoming the active plan.

## A. State revision and optimistic plan commit

Keep `stateRevision` and `currentPlanVersion` in the operation `META` item.

### Snapshot protocol

1. Strongly read `stateRevision = r0`.
2. Strongly query the operation partition for reports, needs, teams, depots, active run/stop state, and current plan.
3. Strongly read `stateRevision = r1`.
4. If `r0 !== r1`, discard the read and retry (bounded, for example 2 attempts).
5. Compute candidate plan `vNext` from the stable snapshot.

### Commit protocol

Use one `TransactWriteItems` call:

- `Update META` only when `stateRevision = r0` **and** `currentPlanVersion = parentVersion`.
- Set `currentPlanVersion = vNext` and increment `stateRevision`.
- `Put PLAN#vNext` with `attribute_not_exists(PK)` (or equivalent uniqueness condition).

If any state-changing operation commits while the planner is running, its transaction increments `stateRevision`. The plan commit's condition then fails. Record a `STALE_PLAN_REJECTED` diagnostic, reload the snapshot, and recompute.

### Why the global revision fence matters

Checking only `currentPlanVersion` is insufficient: a volunteer can mark a stop done or a depot can lose stock without a new plan version being created yet. The state revision must advance for **every** planner-relevant mutation, and the mutation plus revision increment must be atomic.

### Demo beat

- Planner starts candidate plan v7 from state revision 42.
- A volunteer's `STOP_DONE` event commits and advances state revision to 43.
- Candidate v7 attempts to commit against revision 42 and is rejected.
- Planner reloads revision 43 and computes plan v8.
- UI shows: `Candidate v7 rejected: stale input state (42 → 43). Replanned and committed v8.`

Do not fake the conflict in the UI. Use a deterministic test hook/barrier in the simulation to pause the planner between snapshot and commit, apply the event, then release the planner.

## B. Event idempotency

Events from queues/rules/webhooks may be delivered more than once. Never claim exactly-once delivery.

Every event has a stable `eventId`. Apply a state-changing event using a transaction that:

1. Creates/updates the event record only if it has not already been applied.
2. Applies the domain mutation (for example, volunteer status change or stop completion).
3. Increments `META.stateRevision` with an expected-value condition.

If the same event is received again, the idempotency condition prevents the second mutation. Return the previously recorded outcome or `ALREADY_APPLIED`.

For events that are invalid or no longer applicable, record an explicit terminal outcome such as `IGNORED_STALE` rather than repeatedly retrying a poison event.

## C. Atomic run-level stock reservation

Do not reserve stock merely because a candidate plan was calculated. Reserve it when a volunteer claims/accepts a run. This avoids holding stock for plans that are immediately superseded.

Use one `TransactWriteItems` operation containing:

1. Conditional update to the depot: require `availableBlankets >= requestedQuantity`; decrement `availableBlankets` and increment `reservedBlankets` in the same update.
2. Conditional update to the run: status is `OPEN` and the run belongs to the expected current plan version; set status `CLAIMED`.
3. Put a reservation record keyed by `runId` or a stable reservation ID with `attribute_not_exists`.
4. Increment operation `stateRevision` with an expected-value condition.

All actions succeed or none do. A second volunteer claiming the same run loses the conditional race. A repeated request with the same idempotency key returns the previous reservation result. Releasing/cancelling a run must reverse the reservation transactionally.

Keep the MVP to one relief item type (blankets), one starting depot per team, and run-level reservations. Do not implement mid-route stock pickups.

## D. EventBridge and Streams

- EventBridge target delivery can be retried; duplicate handling is therefore required. Configure a retry policy and, if feasible, a dead-letter queue for failed target delivery.
- EventBridge is optional until the end-to-end smoke test passes. A coordinator-triggered repair can be the fallback.
- DynamoDB Streams can trigger a Lambda projection or event-feed worker. Stream order is guaranteed per item, not as a global total order across the entire operation.
- Streams do not push directly to the web UI. Keep polling in the MVP; add WebSockets/SSE only if the core product is already stable.

## E. Conflict and retry rules

Retry only known concurrency conflicts, with a small bounded attempt count. Do not retry validation failures, insufficient inventory, invalid status transitions, or malformed events as though they were transient. Surface a clear reason to the coordinator.

## F. Operational log examples

```text
23:17:04  EVENT_APPLIED       volunteer-3 -> UNAVAILABLE  event=evt-204
23:17:04  PLAN_CANDIDATE      candidate=v7 inputRevision=42
23:17:04  PLAN_REJECTED_STALE candidate=v7 expectedRevision=42 actualRevision=43
23:17:05  PLAN_RECALCULATED   candidate=v8 inputRevision=43
23:17:05  PLAN_COMMITTED      version=v8 parent=v6
23:17:05  PLAN_DIFF           moved=1 reordered=1 dropped=0 added=1
```

These are illustrative log lines; the implementation should emit the actual IDs and values from the running scenario.
