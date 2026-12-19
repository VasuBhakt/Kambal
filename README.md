# Kambal — Starter Pack

**Cold-wave outreach intelligence and adaptive dispatch**

Kambal helps an outreach coordinator turn scattered, potentially duplicated reports of people sleeping rough into a prioritized, capacity-aware volunteer run plan. When field conditions change, Kambal recalculates the uncompleted work and explains what changed while preserving completed and committed work.

> **Prototype status:** This repository is a starter pack: product/technical specifications, API and data contracts, a small TypeScript domain scaffold, test placeholders, and an AWS SAM template. It is not a finished deployment or a validated operational safety system.

## Implementation status (v0.3 — Full MVP + Stretch Views)

Working and tested:

- **Report consolidation & intake:** single-link clustering, MAX headcount, distinct-reporter corroboration, expiry, and idempotent anonymous report submission (`POST /operations/{id}/reports` by `submissionKey`) + coordinator review (`VERIFY` / `DISMISS`). Age is measured from the **first** report.
- **Explainable priority score** with per-factor breakdown (`vulnerability × corroboration × age × cold`).
- **Pure planner & repair:** greedy priority-ordered insertion + bounded relocate local search. Enforces vehicle capacity, **shared depot stock across teams**, shift end, no duplicate assignment; every uncovered need carries a reason. Hard constraints beat the freeze rule (stock that no longer exists releases the lowest-priority committed stops). Completed stops fixed, next stop frozen, dropout reassignment, disruption penalty, structured diff (`added` / `removed` / `moved` / `reordered` / `unchanged` + metrics). `stopId === needId`.
- **Events & concurrency (`InMemoryOperationStore` + `DynamoOperationStore`):** `VOLUNTEER_UNAVAILABLE`, `STOP_DONE`, `STOCK_CHANGED`, idempotent by `eventId`; ordinary mutations increment `stateRevision` unconditionally (`ADD`); `commitPlan` uses a single `TransactWriteItems` conditional on `stateRevision` and `currentPlanVersion`. `CancellationReasons` are inspected so only `TransactionConflict` retries with backoff; `ConditionalCheckFailed` returns `STALE` or `ALREADY_APPLIED`.
- **API & SAM bundle:** `GET /board`, `POST /plans`, `POST /events`, `POST /simulate` (real `betweenSnapshotAndCommit` barrier hook against DynamoDB), `POST /reset`, `POST /reports`, `POST /needs/{needId}/review`, `GET /teams/{teamId}/run`. Runs via `sam build` + `sam local start-api` or the fast Node HTTP wrapper (`npm run dev:api`).
- **Coordinator Board UI (`web/`):** React + Vite dashboard polling `/board`, displaying needs, depots, runs, uncovered reasons, SVG coordinate plot, live concurrency audit log, stale-plan rejection banner, structured diff, plus **Volunteer Run View** and **Anonymous Street Report** tabs.

Known simplifications: local search is relocate-only (no swap / 2-opt); travel is haversine × detour, not road routing; `STOP_DONE` completes all earlier stops in the run; synthetic data uses approximate coordinates around Kolkata. See `docs/12-spec-amendments.md` for spec overrides.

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

Requires **Node.js 22+**, **Docker**, and optionally **AWS SAM CLI** (for `sam build` / `sam local start-api`).

### 1. Install, typecheck, and run unit tests + CLI demo (no Docker needed)
```bash
npm install
npm run typecheck
npm test
npm run demo
```

### 2. Start LocalStack DynamoDB & run real DynamoDB integration tests
```bash
docker compose up -d
npm run test:dynamo
npm run seed
```

### 3. Start the API (choose either Local Node Lambda Runner or SAM Local)
- **Fast local HTTP adapter** (wraps `src/handlers/api.ts` against LocalStack on `http://localhost:3001`):
  ```bash
  npm run dev:api
  ```
- **AWS SAM Local** (builds with `esbuild` and starts API Gateway + Lambda on `http://localhost:3000`):
  ```bash
  npm run build
  sam local start-api --env-vars infra/env.local.json
  ```
  *(If using SAM Local on port 3000, enter `http://localhost:3000` in the UI's API input or set `VITE_API_URL=http://localhost:3000`.)*

### 4. Start the Coordinator Board UI
```bash
cd web
npm install
npm run dev
```
Open `http://localhost:5173` and click **Simulate the night** to watch the real mid-replan stale rejection, retry, commit, and diff.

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
