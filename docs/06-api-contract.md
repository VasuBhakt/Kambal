# 06 — API contract (MVP)

All endpoints are scoped to one `operationId`. Use JSON. Return stable IDs and explicit status/error codes. The paths below are a proposed contract, not an existing deployed API.

## Reporter

### `POST /operations/{operationId}/reports`

Request:
```json
{
  "submissionKey": "client-generated-uuid",
  "location": { "lat": 28.61, "lng": 77.21 },
  "headcountEstimate": 2,
  "tags": ["elderly", "no_blanket"]
}
```

Response `201`:
```json
{
  "reportId": "rpt_001",
  "status": "RECEIVED"
}
```

Repeated submission with the same `submissionKey` returns the existing report outcome instead of creating a second report.

## Coordinator

### `GET /operations/{operationId}/board`
Returns current needs, teams, depots, active plan version, uncovered items, recent events, and the operation's `stateRevision`.

### `POST /operations/{operationId}/needs/{needId}/review`
```json
{ "decision": "VERIFY", "reasonCode": "COORDINATOR_CONFIRMED" }
```
Allowed decisions: `VERIFY`, `DISMISS`, `KEEP_PENDING`.

### `POST /operations/{operationId}/plans`
Creates a planning request. May run synchronously for the small local demo or enqueue a repair event. Response should include candidate/committed plan version and whether a stale retry occurred.

### `GET /operations/{operationId}/plans/{version}`
Returns one immutable plan version and its objective breakdown.

### `POST /operations/{operationId}/events`
```json
{
  "eventId": "evt_204",
  "type": "VOLUNTEER_UNAVAILABLE",
  "occurredAt": "2026-12-18T18:20:00+05:30",
  "payload": { "teamId": "team_03", "reasonCode": "WITHDRAWN" }
}
```
Supported MVP event types: `VOLUNTEER_UNAVAILABLE`, `STOP_DONE`, `STOP_NOT_FOUND`, `STOCK_CHANGED`, `NEW_REPORT_CONFIRMED`.

The event processor must be idempotent by `eventId`.

## Volunteer run

### `GET /operations/{operationId}/teams/{teamId}/run`
Returns the team's current committed run and stop statuses.

### `POST /operations/{operationId}/runs/{runId}/claim`
```json
{
  "claimId": "claim_abc123",
  "expectedPlanVersion": 8
}
```
The stock reservation and run claim are atomic. Return `409` for a stale plan, already-claimed run, or insufficient stock, with a machine-readable error code.

### `POST /operations/{operationId}/stops/{stopId}/complete`
```json
{
  "eventId": "evt_stop_done_001",
  "completedAt": "2026-12-18T18:35:00+05:30"
}
```
Applying the completion must be idempotent and must increment `stateRevision`.

## Common error shape

```json
{
  "error": {
    "code": "STALE_PLAN",
    "message": "The operation changed while this plan was being calculated.",
    "retryable": true
  }
}
```

Avoid sending exact street locations to reporter-facing endpoints or public/shared views.
