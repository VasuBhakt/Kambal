# 11 — Decisions and open questions

## Decisions already made for the starter pack

| Decision | Choice | Reason |
|---|---|---|
| Product positioning | Street-to-relief dispatch | Clear distinction from blanket inventory/pickup management |
| Language | TypeScript | Shared contracts and planner types can be reused across frontend/backend |
| Planner | Pure library | Testable without Lambda or DynamoDB |
| Plan concurrency | Global operation state revision + conditional commit | Detects any planning-relevant mutation during calculation |
| Stock reservation | Atomic run-level claim transaction | Candidate plans do not reserve stock before volunteers accept runs |
| Event handling | Stable event IDs + transactional idempotency | Retries/duplicates must not double-apply state changes |
| Board updates | Polling | Simpler than WebSockets; Streams do not directly push to browsers |
| Routing | Haversine × configurable detour factor | Predictable offline demo; explicitly an estimate |
| Demo data | Synthetic | Protects privacy and avoids implying NGO partnership |

## Still to decide in implementation

1. Final operation/city seed dataset and synthetic coordinates.
2. Exact clustering radius and time window, chosen for the demo and labelled configurable.
3. Default priority weights and caps.
4. Whether EventBridge LocalStack integration is stable enough to keep.
5. Whether to enable DynamoDB Streams at all (not required for MVP).
6. Minimal coordinator authentication approach for local demo.
7. Final product name/logo.

## Explicit assumptions

- One operation/night per demo.
- One relief item type (blankets).
- One starting depot per volunteer team.
- Small synthetic workload (8–12 needs, 3 teams, 2 depots).
- No shelter-bed matching, transport of people, or medical triage.
- Coordinator verifies candidate needs before dispatch.
