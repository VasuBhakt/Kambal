# 01 — MVP scope and acceptance criteria

## Must ship

### A. Report intake
- Reporter can submit a map pin or coordinates, approximate headcount, tags, and an optional short non-identifying note.
- No account, name, phone number, or photograph is required.
- API returns a report ID and a received status.
- Repeat submission with the same client submission key does not create duplicate records.

### B. Consolidation
- Candidate reports are grouped using configurable distance and age thresholds.
- Headcount aggregation uses the **maximum reported headcount**, not the sum, to avoid double-counting duplicate observations.
- The UI displays report count and a corroboration score; it never labels this score as truth probability.
- Coordinator can confirm, dismiss, or keep a candidate pending.

### C. Priority
- Score is explainable and configurable.
- Show the contribution of vulnerability tags, corroboration, report age, and cold-weather context.
- The score is explicitly described as a triage heuristic, not medical triage or a validated risk model.

### D. Planner
- Small seeded operation: approximately 8–12 consolidated needs, 3 teams, 2 depots, and one relief item type (blankets).
- Respect vehicle carrying capacity, available stock, team availability, and shift end.
- Every unassigned need appears in an uncovered list with a reason.
- Route travel values are estimates; no turn-by-turn navigation is claimed.

### E. Plan repair and consistency
- Plan stores `version`, `parentVersion`, and `inputStateRevision`.
- A plan can commit only if its input state revision and expected parent plan version are still current.
- A failed compare-and-swap produces a `STALE_PLAN_REJECTED` event and a retry from fresh state.
- Completed stops and explicitly committed work are preserved during repair.
- Plan diff shows added, removed, reordered, reassigned, and unchanged stops.

### F. Event and stock correctness
- State-changing events carry stable IDs and are applied idempotently.
- A run claim reserves its stock atomically with a transaction and changes the run from `OPEN` to `CLAIMED` only once.
- A repeated request with the same idempotency key returns the prior outcome.

### G. Demo and usability
- Coordinator can launch a deterministic “Simulate the night” scenario.
- Coordinator sees current needs, teams, routes, stock, uncovered needs, and event history.
- Volunteer sees a simple mobile-friendly assigned run with `Done` and `Can't find` actions.

## Cut immediately if behind

1. EventBridge-triggered automatic repair; allow a coordinator-triggered repair while retaining the event log and version checks.
2. DynamoDB Streams projection; use polling for the board.
3. Real weather API; use a clearly labelled seeded cold-weather context.
4. Reporter styling and a separate volunteer route screen; retain basic functional flows.
5. Multiple item types, multiple depot pickups, or multi-depot stock transfers.

## Do not build

- Shelter bed matching.
- Person transportation.
- Medical triage.
- Real SMS or WhatsApp integration.
- Authentication accounts for reporters.
- AI agents or natural-language decision-making.
- A production-grade routing engine.

## Definition of done

- A clean clone can install, test, seed, and launch using documented commands.
- Planner tests cover capacity, stock, shift-end, volunteer dropout, completed-stop preservation, and stale-plan rejection.
- Duplicate event delivery does not apply the same state change twice.
- Concurrent run claims cannot reserve the same available stock twice.
- The complete scripted demo works from seeded data without manual database editing.
- All demo data is labelled synthetic.
