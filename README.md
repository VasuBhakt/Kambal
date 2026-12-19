# Kambal — Starter Pack

**Cold-wave outreach intelligence and adaptive dispatch**

Kambal helps an outreach coordinator turn scattered, potentially duplicated reports of people sleeping rough into a prioritized, capacity-aware volunteer run plan. When field conditions change, Kambal recalculates the uncompleted work and explains what changed while preserving completed and committed work.

> **Prototype status:** This repository is a starter pack: product/technical specifications, API and data contracts, a small TypeScript domain scaffold, test placeholders, and an AWS SAM template. It is not a finished deployment or a validated operational safety system.

## Implementation status (v0.2)

Working and tested (`npm test` = 31 tests, `npm run typecheck` clean, `npm run demo` prints a full scripted night):

- Report consolidation: single-link clustering, MAX headcount, distinct-reporter corroboration, expiry. Age is measured from the **first** report.
- Explainable priority score with breakdown.
- Pure planner: greedy priority-ordered insertion + bounded relocate local search. Enforces vehicle capacity, **shared depot stock across teams**, shift end, no duplicate assignment; every uncovered need carries a reason. Hard constraints beat the freeze rule (stock that no longer exists releases the lowest-priority committed stops).
- Repair: completed stops fixed, next stop of each available team frozen, dropout reassignment, disruption penalty, structured diff (added / removed / moved / reordered / unchanged + metrics). `stopId === needId`.
- Events: `VOLUNTEER_UNAVAILABLE`, `STOP_DONE`, `STOCK_CHANGED`, idempotent by `eventId`; ordinary mutations bump `stateRevision` unconditionally.
- Stale-plan rejection: `replan()` with a deterministic barrier hook. A real event lands mid-calculation, the stale candidate is rejected by the commit check, a fresh snapshot is replanned and committed. Reference implementation is `InMemoryOperationStore`.

Not built yet (in priority order):

1. **DynamoDB store** implementing `OperationStore` (conditional `TransactWriteItems` commit; retry only `TransactionConflict` cancellations, never the stale-plan or idempotency condition failures; inspect `CancellationReasons`).
2. LocalStack smoke test + SAM API handlers (board, events, replan).
3. Coordinator board (poll the API).
4. Simulation endpoint / button, clean-clone test, final README + video.

Known simplifications: local search is relocate-only (no swap / 2-opt); travel is haversine x detour, not routing; STOP_DONE completes all earlier stops in the run (stops are done in order); synthetic data uses approximate coordinates, verify before showing a map. See `docs/12-spec-amendments.md` for where this differs from docs 03 and 05.

## The product in one sentence

On a cold-wave night, Kambal consolidates street-level reports into verified, prioritized relief needs, assigns available outreach teams and supplies, and repairs dispatch plans when reports or field conditions change.

## The one feature judges should remember

A volunteer marks a stop complete while a planner is calculating a new plan. The planner's candidate is rejected because its state snapshot is stale; Kambal reloads current state, recalculates, and commits a new plan version. The UI shows the rejected version, the successful version, and a concise diff.

This demonstrates actual distributed-systems correctness around a useful planning engine—not just a planner running inside Lambda.

## Scope guardrails

### In the MVP
- Anonymous, minimal-data report submission.
- Spatial/time-window report consolidation with a visible corroboration score.
- Configurable, explainable urgency heuristics.
- Small capacity-aware multi-stop planner.
- Uncovered-needs list with explicit reasons.
- Plan versioning with optimistic concurrency.
- Idempotent event application.
- Atomic reservation when a volunteer claims a run.
- One scripted disruption scenario and a before/after plan diff.
- Coordinator board and simple mobile run view.

### Explicitly out of scope
- Shelter-bed matching or person transportation.
- Medical triage or emergency dispatch.
- Public display of exact locations.
- Real SMS delivery, real NGO integrations, or claims of NGO deployment.
- Turn-by-turn navigation or guaranteed road travel times.
- AI agents, multi-depot transfers, and complex inventory procurement.

## Quick start

The source scaffold assumes **TypeScript + Node.js 22 + AWS SAM CLI + LocalStack**. It is deliberately small and does not pretend the application is complete.

1. Install Node.js 22, Docker, AWS SAM CLI, and LocalStack.
2. Copy `.env.example` to `.env` and set the LocalStack endpoint and credentials required by your local setup.
3. Install dependencies: `npm install`.
4. Run unit tests: `npm test`.
5. Build the Lambda package: `npm run build`.
6. Start LocalStack, deploy the SAM template, seed synthetic data, and run the API locally. See `docs/09-build-order.md` before wiring the deployment commands; the exact LocalStack/SAM invocation depends on the LocalStack edition and your local configuration.

The code scaffold currently includes domain contracts, a priority-heuristic helper, API/repair handler placeholders, and a test example. The actual greedy planner, persistence repository, idempotent event transaction, and conditional plan-commit implementation are still to be built. The first engineering milestone is **not** the UI: implement and test the pure planner, then implement stale-plan rejection.

## Repository map

```text
.
├── README.md
├── docs/
│   ├── 00-product-brief.md
│   ├── 01-mvp-and-acceptance.md
│   ├── 02-architecture.md
│   ├── 03-domain-and-data-model.md
│   ├── 04-planner-spec.md
│   ├── 05-concurrency-and-events.md
│   ├── 06-api-contract.md
│   ├── 07-privacy-safety-and-limitations.md
│   ├── 08-demo-script.md
│   ├── 09-build-order.md
│   ├── 10-related-work-and-positioning.md
│   └── 11-decisions-and-open-questions.md
├── infra/template.yaml
├── src/
│   ├── domain/
│   ├── events/
│   ├── handlers/
│   └── planner/
└── tests/
```

## Important terminology

- **Report:** an incoming observation submitted by a reporter.
- **Need:** a consolidated, coordinator-reviewable record derived from one or more reports.
- **Run:** an ordered set of stops assigned to one volunteer team.
- **Plan:** one versioned dispatch proposal for a particular outreach operation.
- **State revision:** a monotonically increasing number changed by every authoritative mutation relevant to planning.
- **Corroboration score:** a heuristic signal based on reports that appear independent; it is **not** a probability that a report is true.

## Before using this outside a demo

Kambal is a decision-support prototype. A human coordinator must verify reports and approve dispatch. Exact locations must remain restricted. The planner's distance/time estimates are not navigation. It must not replace emergency services, trained outreach judgement, or locally approved safety procedures.
