# 03 — Domain and data model

## Domain entities

### Report
An incoming observation. Keep it minimal and short-lived.

- `reportId`
- `operationId`
- `location: { lat, lng }`
- `headcountEstimate`
- `tags[]` (for example: `elderly`, `with_child`, `no_blanket`, `mobility_support`)
- `createdAt`
- `status`: `NEW | CLUSTERED | REVIEWED | DISMISSED | EXPIRED`
- `reporterKeyHash` (optional, short-lived, for rate limiting; never store a raw device token)
- `submissionKey` (idempotency key)

Do not store names, phone numbers, photos, identity details, or free-text descriptions that invite personal data.

### Need
A candidate operational need consolidated from reports.

- `needId`
- `operationId`
- `location`
- `headcountEstimate` (maximum across reports in the cluster; do not sum likely duplicates)
- `blanketsRequired` (coordinator-reviewable quantity derived from the estimate; not automatically assumed to equal headcount if local policy differs)
- `tags[]`
- `reportIds[]`
- `corroborationCount`
- `corroborationScore` (heuristic, not probability)
- `priorityScore`
- `reviewStatus`: `PENDING | VERIFIED | DISMISSED`
- `fulfillmentStatus`: `OPEN | ASSIGNED | PARTIAL | COMPLETED | EXPIRED`
- `updatedAt`

### Depot
A starting point where relief stock is held.

- `depotId`
- `location`
- `onHandBlankets`
- `reservedBlankets`
- `availableBlankets` (materialized counter maintained transactionally for conditional reservation)
- `updatedAt`

### Volunteer team
Treat the volunteer as a team/crew, not a tracked individual, for the MVP.

- `teamId`
- `startDepotId`
- `vehicleCapacityBlankets`
- `shiftEndsAt`
- `status`: `AVAILABLE | ASSIGNED | UNAVAILABLE`
- `currentLocation` (coarse or operationally necessary location only)
- `committedRunId` (optional)

### Plan
An immutable version of a proposed dispatch plan.

- `planVersion`
- `parentVersion`
- `inputStateRevision`
- `createdAt`
- `runs[]`
- `uncovered[]`
- `objectiveBreakdown`
- `status`: `CANDIDATE | COMMITTED | SUPERSEDED | REJECTED_STALE`

### Run / stop
A run is assigned to one team. A stop references a need and required blanket quantity. Store stop status separately if it must be updated while immutable plan versions are retained.

- `runId`, `teamId`, `planVersion`, `depotId`
- `stops[]`: `stopId`, `needId`, `sequence`, `blanketsToDeliver`, `status`
- `estimatedTravelMinutes`
- `estimatedFinishAt`

### Domain event

- `eventId` (stable and globally unique within the operation)
- `operationId`
- `type`
- `occurredAt`
- `payload`
- `status`: `RECEIVED | APPLIED | IGNORED_DUPLICATE | FAILED`
- `appliedAt`

## Single-table key sketch

For the prototype, use one operation partition so a small seeded operation can be loaded with a single Query:

| PK | SK | Item |
|---|---|---|
| `OP#<operationId>` | `META` | state revision, current plan version |
| `OP#<operationId>` | `REPORT#<reportId>` | report |
| `OP#<operationId>` | `NEED#<needId>` | consolidated need |
| `OP#<operationId>` | `DEPOT#<depotId>` | depot stock |
| `OP#<operationId>` | `TEAM#<teamId>` | volunteer team |
| `OP#<operationId>` | `PLAN#000007` | immutable plan version |
| `OP#<operationId>` | `EVENT#<eventId>` | event/idempotency record |
| `OP#<operationId>` | `RESERVATION#<runId>` | stock reservation |

Use explicit indexes only when needed. Avoid a full-table Scan in normal request paths. For a prototype, one operation partition and small seeded data are adequate; do not imply this is a production-scale partitioning design.

## Inventory invariant

For each depot:

`0 <= reservedBlankets <= onHandBlankets`

`availableBlankets = onHandBlankets - reservedBlankets` (store/update this counter as part of the same transaction so a conditional write can check `availableBlankets >= requestedQuantity`)

A completed delivery decreases both `onHandBlankets` and `reservedBlankets` by the delivered quantity. A cancelled unstarted reservation decreases `reservedBlankets` only. Every such mutation increments the operation's `stateRevision` in the same transaction.

## Concurrency invariant

A plan may commit only against the state revision it read. A run reservation may succeed only if:
- the run is still `OPEN` for the expected plan version;
- the reservation ID does not already exist; and
- the depot has enough unreserved stock.

The stock update, run-state update, reservation record, and state-revision increment must be atomic.
