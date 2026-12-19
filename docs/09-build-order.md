# 09 — Build order and time-box

This order prioritizes a working core over a broad feature list.

## Milestone 0 — Environment smoke test (60–90 minutes max)

- Confirm Docker, SAM CLI, Node.js 22, and LocalStack run locally.
- Create one DynamoDB table and write/read one item through the AWS SDK endpoint.
- Run one SAM Lambda locally.
- Test EventBridge only after the basic path works.
- Stop debugging optional services after the time box; use the documented fallback.

## Milestone 1 — Pure planner (first hard gate)

- Define TypeScript domain types.
- Implement deterministic travel estimate.
- Implement priority score with configurable weights.
- Implement greedy insertion and uncovered reasons.
- Add capacity, stock, shift-end and no-duplicate assignment tests.

**Gate:** seeded data produces a feasible plan and explicit uncovered list from a command-line test.

## Milestone 2 — Repair and plan diff

- Freeze completed/committed stops.
- Simulate a volunteer becoming unavailable.
- Re-optimize remaining work.
- Add disruption penalty.
- Generate a structured plan diff.

**Gate:** tests prove completed stops never move and the result is deterministic.

## Milestone 3 — Concurrency correctness

- Implement `stateRevision` on the operation metadata record.
- Make every planner-relevant mutation increment it transactionally.
- Implement stable snapshot read with revision fence.
- Implement conditional plan commit.
- Add a deterministic pause/barrier to the demo simulation.

**Gate:** a state update during planning causes a stale candidate rejection and a fresh plan commit.

## Milestone 4 — Events and reservations

- Add event IDs and idempotency transaction.
- Add run-level atomic stock reservation.
- Test duplicate event delivery and two competing run claims.
- Add EventBridge repair trigger only if the basic transaction path is stable.

**Gate:** duplicates do not double-apply; stock cannot be oversubscribed.

## Milestone 5 — API and board

- Implement report, board, plan, event, claim, and stop-completion endpoints.
- Build coordinator board first: needs, teams, plan, uncovered list, event log, diff.
- Add simple reporter form and mobile run view only after board works.
- Poll the board API; no WebSockets in MVP.

## Milestone 6 — Submission hardening

- Clean-clone test.
- Seed/reset script.
- README architecture and run instructions.
- Run all tests.
- Record two takes of the demo.
- Verify public repo and video links.
- Submit before the final hours; reserve contingency time.

## Hard cut order if behind

1. Remove DynamoDB Streams.
2. Remove EventBridge automatic trigger; use manual coordinator repair.
3. Remove live weather API; use labelled synthetic conditions.
4. Remove map polish; show route list and simple plotted points.
5. Remove separate volunteer view; preserve the run status API.

Do **not** cut stale-plan rejection, idempotent state changes, or the planner tests. Those are the technical story.
