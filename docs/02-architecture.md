# 02 — Architecture

## Chosen implementation shape

- **Frontend:** React + Vite; MapLibre for a coordinator map if time permits.
- **Backend:** TypeScript Lambda functions behind API Gateway (AWS SAM).
- **Domain/planner:** Pure TypeScript modules, independent of AWS SDKs and Lambda event types.
- **Persistence:** DynamoDB single-table design for the prototype.
- **Eventing:** EventBridge for domain-event-triggered repair if the LocalStack smoke test succeeds.
- **Local development:** SAM CLI + LocalStack + Docker Compose.
- **Board updates:** Poll the API every 2–3 seconds in the MVP. DynamoDB Streams may trigger a projection Lambda later, but Streams do not directly push updates into a browser.

## Logical flow

```text
Reporter / Coordinator / Volunteer UI
                 |
              API Gateway
                 |
            API Lambda
      validate + persist + emit event
                 |
       DynamoDB (authoritative state)
          |                 |
          |                 +---- plan/version records
          |
      EventBridge domain event
                 |
          Repair Lambda
                 |
        Pure planner library
                 |
       conditional plan commit
                 |
        DynamoDB plan + event log
                 |
        UI polls current state
```

## Responsibility boundaries

### Frontend
- Collects and renders data; it does not compute authoritative plans.
- Does not contain coordinator secrets or privileged credentials.
- Displays estimates and heuristic score breakdowns with clear labels.

### API Lambda
- Validates requests and coordinator permissions.
- Writes state changes with revision and idempotency controls.
- Emits domain events after accepted state changes.
- Returns stable IDs and current plan/version information.

### Planner library
- Accepts a plain immutable planning snapshot and configuration.
- Returns a candidate plan, objective breakdown, uncovered items, and diagnostics.
- Has no DynamoDB calls, network calls, timers, or Lambda-specific dependencies.

### Repair Lambda
- Loads a stable snapshot.
- Runs the planner against uncompleted work.
- Attempts a conditional plan commit.
- On stale commit, reloads and retries a bounded number of times.

## Snapshot consistency

DynamoDB does not provide a general multi-item snapshot transaction for an arbitrary long planning read. Use a simple **revision fence** for this small prototype:

1. Strongly read the operation's `stateRevision` (`r0`).
2. Strongly query all planning records for the operation.
3. Strongly read `stateRevision` again (`r1`).
4. Accept the snapshot only when `r0 === r1`; otherwise reload.
5. Calculate the candidate plan.
6. Commit in a DynamoDB transaction whose update to the operation metadata is conditional on `stateRevision = r0` and `currentPlanVersion = parentVersion`.
7. The same transaction writes the new plan record and advances `currentPlanVersion` and `stateRevision`.

Every authoritative mutation that can affect planning must update its data and increment `stateRevision` in the same transaction. That includes report/need changes, volunteer availability, stop completion, stock reservations/releases, and other operational changes. If one mutation path forgets to increment the revision, the stale-plan protection is incomplete.

For the seeded hackathon workload (small number of records), the operation partition can be queried as one set. A production system would need more deliberate partitioning and read/write contention analysis.

## LocalStack-first AWS proof

The first AWS milestone is a real end-to-end local call:

`HTTP request -> API Gateway/Lambda -> DynamoDB write -> API response`

Then add the conditional plan commit and stock transaction. Treat EventBridge and DynamoDB Streams as optional until individually smoke-tested in the exact local environment.

## Important correction about Streams

DynamoDB Streams records table mutations and can invoke a Lambda event-source consumer. It does **not** directly broadcast to an open browser tab. Without WebSockets, SSE, or another push channel, the browser still polls an API. For the MVP, polling is simpler and more reliable. If Streams is added, use it for a derived event-feed/projection Lambda or downstream processing, not as a direct browser push mechanism.
