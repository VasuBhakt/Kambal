# Kambal

**Cold-wave outreach intelligence and adaptive dispatch**

Kambal helps NGO and volunteer coordinators set up city outreach networks, turn scattered street-level sightings into a prioritized blanket-distribution plan, and safely recalculate uncompleted routes when field conditions change—without losing track of completed or committed deliveries.

> **Prototype disclaimer:** Kambal is a decision-support prototype. Human coordinators must verify reports and approve dispatch. Travel times are straight-line (`haversine × detour`) estimates, not turn-by-turn navigation, and priority scores are configurable triage heuristics—not medical triage.

## What’s implemented

- **Multi-city network setup (`POST /operations`, `GET /operations`, `POST /depots`, `POST /teams`):** Create an outreach operation for any city with custom depots, blanket stock, volunteer crews, vehicle capacities, and shift windows—or load the optional **Kolkata Sample Night** walkthrough from **Demo Options ▾**.
- **Real street mapping & geocoding (`web/src/components/CityMap.tsx`):** Interactive Leaflet map with OpenStreetMap/CartoDB street tiles (light/dark adaptive), Nominatim place search, click-to-pin coordinates for depots and sightings, solid trails for completed deliveries, and dashed lines for active route legs.
- **Report consolidation & intake:** Single-link clustering (50m radius), **MAX** headcount per cluster (never summed), distinct-reporter corroboration, expiry, named neighborhoods (`areaName` + nearest-landmark fallback), idempotent anonymous submission (`submissionKey`), and coordinator review (`VERIFY`, `DISMISS`, `PRIORITIZE`).
- **Pure capacity- & stock-aware planner & repair:** Greedy priority-ordered insertion + bounded relocate local search enforcing vehicle capacity, **shared depot stock across teams**, shift end, completed-stop preservation, next-stop freeze (overridden only by hard constraints), explicit uncovered reasons, and structured diffs (`added`, `removed`, `moved`, `reordered`, `unchanged`).
- **DynamoDB optimistic concurrency & idempotency (`src/store/dynamo.ts`):**
  - Revision-fenced snapshot reads (`r0 === r1` around operation partition query).
  - Idempotent event application (`VOLUNTEER_UNAVAILABLE`, `VOLUNTEER_AVAILABLE`, `STOP_DONE`, `STOCK_CHANGED`) via conditional `EVENT#<eventId>` + unconditional `ADD stateRevision`.
  - Conditional `commitPlan` via single `TransactWriteItems` (`stateRevision = r0 AND currentPlanVersion = parentVersion`).
  - `CancellationReasons` classification: retries only transient `TransactionConflict`, never stale-plan or duplicate-event condition failures.
- **Web application (`web/`):** Winter-themed React + Vite app with **Live Dispatch**, **Volunteer Run**, **Report Sighting**, **Setup Network**, and **Shift Log** (including a collapsible **Show Concurrency Trace** for reviewers).

## The signature concurrency flow

A crew marks a stop complete—or goes off-shift—while a planner is calculating a new plan. The candidate fails its conditional DynamoDB `TransactWriteItems` commit because `stateRevision` moved; Kambal reloads current state, recalculates while keeping completed deliveries intact, commits the new plan version, and displays the diff. Use **Demo Options ▾ → Run Kolkata Disruption Demo** (or `npm run demo`) to run this deterministically with a real barrier hook.

## Quick start

Requires **Node.js 22+**, **Docker**, and **AWS SAM CLI** (or use the included local HTTP adapter).

### 1. Install, typecheck, unit tests, and CLI demo (no Docker needed)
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

### 3. Start the API (SAM Local or fast local HTTP adapter)
- **AWS SAM Local** (`http://localhost:3000`, matches UI default):
  ```bash
  npm run build
  sam local start-api --env-vars infra/env.local.json --warm-containers EAGER
  ```
- **Fast local HTTP adapter** (`http://localhost:3001`, wraps the exact same `handler`):
  ```bash
  npm run dev:api
  ```
  *(If using `:3001`, update the API Endpoint under **Shift Log → Dispatch Server Settings**.)*

### 4. Start the Web App
```bash
cd web
npm install
npm run dev
```
Open `http://localhost:5173`. Use **Setup Network** to configure your own city, depots, and crews on the live map—or click **Demo Options ▾ → Run Kolkata Disruption Demo** for the guided concurrency walkthrough.

## Repository map

```text
.
├── README.md
├── docker-compose.yml            # LocalStack DynamoDB container
├── docs/                         # Product, architecture, planner, and API specs
├── infra/
│   ├── template.yaml             # AWS SAM template (DynamoDB + API & Repair Lambdas)
│   └── env.local.json            # LocalStack endpoint overrides for SAM Local
├── src/
│   ├── cli/                      # Scripted night demo & DynamoDB seed CLI
│   ├── domain/                   # Types, geo distance, consolidation, priority heuristic
│   ├── events/                   # Domain event contracts & pure state transitions
│   ├── handlers/                 # SAM API & Repair Lambdas + local HTTP runner
│   ├── planner/                  # Pure dispatch & repair optimizer + plan diff
│   ├── service/                  # Replan loop (barrier hook) & API router
│   ├── sim/                      # Synthetic Kolkata seed dataset
│   └── store/                    # OperationStore contract, InMemory & DynamoDB stores
├── tests/                        # Unit, API, concurrency, and LocalStack integration tests
└── web/                          # React + Vite + Leaflet outreach web application
```

## Before using this outside a prototype

Exact locations of vulnerable individuals must remain restricted in any real deployment. Travel time estimates (`haversine × detour`) are not road routing or navigation, and heuristic urgency scores must not replace trained outreach judgement or emergency services.
