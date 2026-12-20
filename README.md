# ❄️ Kambal — Cold-Wave Outreach & Adaptive Dispatch

[![Winter Hacks](https://img.shields.io/badge/WeMakeDevs-Winter%20Hacks%20(Bharat%20Builds%20Tour%2003)-0284c7?style=flat-square&logo=amazonaws&logoColor=white)](https://www.wemakedevs.org/aws/winter)
[![AWS](https://img.shields.io/badge/AWS-Lambda%20%7C%20DynamoDB%20%7C%20EventBridge%20%7C%20SAM-232F3E?style=flat-square&logo=amazonaws&logoColor=ff9900)](infra/template.yaml)
[![Node.js](https://img.shields.io/badge/Node.js-22%2B-339933?style=flat-square&logo=node.js&logoColor=white)](package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6?style=flat-square&logo=typescript&logoColor=white)](tsconfig.json)
[![Docker](https://img.shields.io/badge/Docker-Compose%20Ready-2496ED?style=flat-square&logo=docker&logoColor=white)](docker-compose.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-teal?style=flat-square)](LICENSE)

> Built for **Winter Hacks** (*Bharat Builds Tour — Event 03*) by **WeMakeDevs × AWS Builder Center** ([wemakedevs.org/aws/winter](https://www.wemakedevs.org/aws/winter)).

**Kambal** helps NGO and volunteer coordinators set up city outreach networks, consolidate scattered street-level sightings into unmet needs, allocate blankets across shared depots without double-booking stock, and safely replan uncompleted routes when field conditions change mid-night.

> **Prototype Disclaimer:** Kambal is a decision-support tool—human coordinators verify reports and dispatch decisions. Travel times use `haversine × 1.4` straight-line estimates (not turn-by-turn navigation), and urgency scores are transparent heuristics (not medical triage). Sample Kolkata data is synthetic.

---

## ⚡ Core Capabilities

- **🗺️ Multi-City Network Setup (`POST /operations`, `POST /depots`, `POST /teams`):** Create a custom operation for any city with real depot coordinates (Nominatim search + interactive Leaflet map click), blanket stock, crew capacities, and shift windows—or explore the optional **Kolkata Sample Night**.
- **📍 Sighting Consolidation & Triage (`POST /reports`, `POST /needs/{needId}/review`):** Clusters reports within `50m`, uses **`MAX` reported headcount** per cluster (never summed) to prevent double-counting, tracks distinct-reporter corroboration, preserves anonymous submission idempotency (`submissionKey`), and supports coordinator review (`VERIFY`, `DISMISS`, `KEEP_PENDING`, `PRIORITIZE`).
- **🧭 Pure Resource-Constrained Planner (`src/planner/plan.ts`):** Greedy priority insertion + bounded local search enforcing vehicle capacity, **shared depot stock across crews**, shift-end constraints, completed/terminal stop preservation, next-stop freeze (overridden by hard stock/capacity constraints), and structured `diffPlans` output.
- **🔒 Atomic Run-Level Stock Reservation (`POST /runs/{runId}/claim`):** Crews atomically lock depot inventory (`OPEN → CLAIMED`) in a single DynamoDB transaction before rolling out. Concurrent competing claims cannot double-reserve the same blankets (`409 ALREADY_CLAIMED` / `INSUFFICIENT_STOCK` / `STALE_PLAN`), while identical `claimId` retries replay idempotently.
- **📱 Field Lifecycle (`STOP_DONE`, `STOP_NOT_FOUND`, `VOLUNTEER_UNAVAILABLE`):**
  - `STOP_DONE` decrements `reservedBlankets` + `onHandBlankets` (for claimed stops) or `availableBlankets` + `onHandBlankets` (for unclaimed stops) and keeps finished stops immutable.
  - `STOP_NOT_FOUND` marks absent stops `NOT_FOUND`, sets need `EXPIRED`, preserves `onHandBlankets`, and restores claimed stock back to `availableBlankets`.
  - `VOLUNTEER_UNAVAILABLE` returns remaining claimed blankets to the depot pool and reassigns open stops around completed deliveries.

---

## ☁️ AWS Architecture & Services Used

```text
Web UI (React + Vite + Leaflet)
   │
   ▼  HTTP / JSON
API Gateway (ANY /{proxy+}) ──► KambalApiFunction (Node 22 Lambda, esbuild)
                                   │
                    ┌──────────────┴──────────────┐
                    ▼                             ▼
       Amazon DynamoDB (Single-Table)    Amazon EventBridge (default bus)
       "KambalOperations" (PAY_PER_REQUEST)   source: "kambal.operations"
       • Conditional TransactWriteItems       detail-type: "OutreachStateChanged"
       • Snapshot revision fence (r0 === r1)      │
       • CLAIM# + RESERVATION# locks              ▼
                                         KambalRepairFunction (Node 22 Lambda)
                                         • Idempotent applyEvent + adaptive replan
```

### AWS Services Implemented

| Service | Resource / SDK | Role in Kambal |
|---|---|---|
| **Amazon DynamoDB** | `KambalOperationsTable` (`@aws-sdk/client-dynamodb`, `@aws-sdk/lib-dynamodb`) | Single-table (`PK`, `SK`) store partitioned by `OPS` and `OP#<operationId>` (`META`, `DEPOT#`, `TEAM#`, `NEED#`, `REPORT#`, `SUBKEY#`, `PLAN#v...`, `EVENT#`, `CLAIM#`, `RESERVATION#`, `LOG#`). Uses `ConsistentRead: true` snapshot fencing (`r0 === r1`) and conditional `TransactWriteCommand` (`CancellationReasons` routing). |
| **AWS Lambda** | `KambalApiFunction`, `KambalRepairFunction` (`nodejs22.x`, bundled via `esbuild`) | `KambalApiFunction` handles REST routing and auto-seeds + plans `v1` on cold start; `KambalRepairFunction` consumes EventBridge events for idempotent mutation + optimistic replanning. |
| **Amazon API Gateway** | SAM `Api` (`ANY /{proxy+}`) | Fronts `KambalApiFunction` with CORS headers and unified error envelope `{ error: { code, message, retryable } }`. |
| **Amazon EventBridge** | `@aws-sdk/client-eventbridge` (`PutEventsCommand`), `OutreachStateChanged` rule | Emits `OutreachStateChanged` (`source: kambal.operations`) on applied events; supports inline fanout (`200`) and asynchronous repair queuing (`asyncRepair: true` → `202 QUEUED_FOR_REPAIR` → `KambalRepairFunction`). |
| **AWS SAM** | `infra/template.yaml`, `infra/env.local.json` | Defines tables, IAM `DynamoDBCrudPolicy`, `EventBridgePutEventsPolicy`, Lambdas, and builds deployable `.aws-sam/build` artifacts. |
| **LocalStack** | `localstack/localstack:3.5.0` (`dynamodb,events,sqs`) | Runs real DynamoDB transactions and EventBridge rule/event delivery locally with zero AWS credentials required. |

### Concurrency & Consistency Model (`src/store/dynamo.ts`)

1. **Snapshot Read Fence:** Reads `META.stateRevision` (`r0`), queries `PK = OP#<id>`, and re-reads `META.stateRevision` (`r1`), retrying if `r0 !== r1`.
2. **Event Idempotency (`applyEvent`):** Writes `EVENT#<eventId>` with `attribute_not_exists(PK)` and unconditionally bumps `META` (`ADD stateRevision :one`), so unrelated concurrent mutations never block each other.
3. **Optimistic Plan Commit (`commitPlan`):** Conditional on `stateRevision = :r0 AND currentPlanVersion = :parentVer`. Concurrent writers cancel with `ConditionalCheckFailed` (`STALE_PLAN`), triggering bounded recomputation from fresh state (`replan.ts`).
4. **Atomic Claim Transaction (`claimRun`):** Executes a 5-item `TransactWriteCommand` (`Put CLAIM#`, `Put RESERVATION#`, `Update DEPOT#` with `availableBlankets >= :qty`, `Update PLAN#`, `Update META` with `currentPlanVersion` + `stateRevision` guard), classifying `CancellationReasons` into `idempotentReplay`, `ALREADY_CLAIMED`, `INSUFFICIENT_STOCK`, `STALE_PLAN`, or backoff retry on `TransactionConflict`.

---

## 🚀 Quick Start

### Option A: One-Command Full Stack (🐳 Docker Compose — Fastest)

Runs LocalStack (`dynamodb,events,sqs`), the API server (`:3001`), and the Nginx-proxied React UI (`:8080`) with zero CORS issues:

```bash
docker compose up -d --build
```

Open **`http://localhost:8080`** (Wait ~10–15s on first boot for LocalStack health checks; `op_demo_night` auto-seeds with **Plan v1** on first load).

### Option B: Local Node + LocalStack + SAM Local (Development & Tests)

Requires **Node.js 22+**, **Docker**, and **AWS SAM CLI** (optional if using `npm run dev:api`).

```bash
# 1. Install, typecheck, and run offline unit/API tests (44 tests)
npm install
npm run typecheck
npm test

# 2. Start LocalStack (DynamoDB + EventBridge) and run AWS integration tests (8 tests)
docker compose up -d localstack
npm run test:dynamo
npm run seed
```

Start the API using **either** AWS SAM Local (`:3000`, matches UI default) or the fast local HTTP adapter (`:3001`):

```bash
# Option 1: AWS SAM Local runtime (http://localhost:3000)
npm run build
sam local start-api --env-vars infra/env.local.json --warm-containers EAGER

# Option 2: Fast local Node wrapper around src/handlers/api.ts (http://localhost:3001)
npm run dev:api
```

Then start the Vite UI in a second terminal (`http://localhost:5173`):

```bash
cd web
npm install
npm run dev
```

*(If using `dev:api` on `:3001`, set the API Endpoint to `http://localhost:3001` under **Shift Log → Dispatch Server Settings**.)*

### Option C: Deploy to Real AWS

```bash
npm run build
sam deploy --guided
```

---

## 🔌 API Contract Summary (`src/service/board.ts`)

| Method & Path | Purpose |
|---|---|
| `GET /health` | Service status, active DynamoDB table, endpoint, and EventBridge readiness |
| `GET /operations` | List all custom and demo outreach operations |
| `POST /operations` | Create a new city outreach network (`depots`, `teams`, `operationName`, `city`) |
| `GET /operations/{opId}/board` | Full coordinator snapshot (`needs`, `depots`, `teams`, active `plan`, `uncovered`, `latestDiff`, `log`) |
| `POST /operations/{opId}/plans` | Run planner + conditional commit (`COMMITTED` or `409 STALE_PLAN`) |
| `POST /operations/{opId}/reports` | Idempotent street sighting intake (`submissionKey`), auto-clustered by location |
| `POST /operations/{opId}/needs/{needId}/review` | Coordinator triage decision (`VERIFY`, `DISMISS`, `KEEP_PENDING`, `PRIORITIZE`) |
| `POST /operations/{opId}/depots` / `/teams` | Expand an active network with additional depots or volunteer crews |
| `GET /operations/{opId}/teams/{teamId}/run` | Mobile-focused single-team route and stop statuses |
| `POST /operations/{opId}/runs/{runId}/claim` | Atomic 5-item stock reservation (`200 CLAIMED` or `409 ALREADY_CLAIMED` / `INSUFFICIENT_STOCK` / `STALE_PLAN`) |
| `POST /operations/{opId}/events` | Apply `VOLUNTEER_UNAVAILABLE`, `VOLUNTEER_AVAILABLE`, `STOP_DONE`, `STOP_NOT_FOUND`, `STOCK_CHANGED` (supports `asyncRepair: true` → `202` via EventBridge) |
| `POST /operations/{opId}/simulate` / `/reset` | Deterministic concurrency walkthrough or operation reset |

---

## 🔮 Future Scope

1. **📡 Real-Time Sync:** Pair DynamoDB Streams with API Gateway WebSockets for sub-second multi-coordinator updates instead of periodic polling.
2. **🔐 Role-Based Access & Cloud Routing:** Add Amazon Cognito JWT authorizers for coordinator/crew routes (keeping anonymous public sightings open) and Amazon Location Service for live traffic route matrices.
3. **🌐 Full Cloud Distribution:** Host `web/dist` on Amazon S3 + CloudFront alongside an SQS Dead-Letter Queue on EventBridge for production poison-event alerting.

---

## 📁 Repository Map

```text
├── Dockerfile.api / web/Dockerfile   # Container images + Nginx reverse proxy for compose stack
├── docker-compose.yml                # LocalStack (DynamoDB/EventBridge/SQS) + API + Web UI
├── docs/                             # Product brief, architecture, planner, concurrency & API specs
├── infra/
│   ├── template.yaml                 # AWS SAM template (DynamoDB, API & Repair Lambdas, EventBridge)
│   └── env.local.json                # LocalStack endpoint overrides for SAM Local
├── src/
│   ├── cli/                          # Night demo script & DynamoDB seed CLI
│   ├── domain/                       # Types, geo distance, MAX clustering, priority heuristic
│   ├── events/                       # Event contracts, pure state transitions & EventBridge PutEvents
│   ├── handlers/                     # SAM API & Repair Lambdas + local HTTP runner
│   ├── planner/                      # Pure dispatch & repair optimizer + plan diff
│   ├── service/                      # Replan loop & REST API router
│   ├── sim/                          # Synthetic Kolkata sample scenario
│   └── store/                        # OperationStore contract, InMemory & DynamoDB transaction stores
├── tests/                            # 44 unit/API tests + 8 LocalStack DynamoDB/EventBridge tests
└── web/                              # React + Vite + Leaflet outreach web application
```

---

## 👤 Maintainer & 📄 License

- **Maintainer:** Swastik Bose ([@VasuBhakt](https://github.com/VasuBhakt))
- **License:** Released under the [MIT License](LICENSE).
