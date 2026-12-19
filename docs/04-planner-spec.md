# 04 — Planner specification

## Planner contract

Input is an immutable `PlanningSnapshot` plus `PlannerConfig`. Output is a `PlanCandidate` plus diagnostics. The planner must be deterministic for identical input and config.

## Hard constraints

A candidate route is feasible only when:

1. Team is available and has not dropped out.
2. Total blanket load does not exceed the team's vehicle capacity.
3. Required blankets do not exceed the depot's available stock allocated to the operation.
4. Estimated route completion is before the team's shift end.
5. Completed stops and explicitly committed work are not moved or deleted during repair.
6. A need is not assigned twice.

## Objective

Use a transparent weighted objective, for example:

`score = α * coveredPriority - β * estimatedTravelMinutes - γ * disruptionCost`

Where:
- `coveredPriority` is the sum of the priority weights for covered needs (or covered fractions for partial fulfillment if implemented).
- `estimatedTravelMinutes` is the sum of estimated travel minutes.
- `disruptionCost` penalizes moving a stop between teams or changing its order relative to the previous plan.
- `α`, `β`, and `γ` are configuration values, not hard-coded truths.

**Priority must dominate travel convenience.** A high-priority need must not be left uncovered solely to save a small amount of travel time. Choose and document weights using seeded examples; do not claim the weights are validated humanitarian policy.

## Suggested MVP algorithm

1. Build feasible starting routes from each available team's depot.
2. Sort open needs by priority score descending, with deterministic tie-breakers.
3. For each need, evaluate insertion into every feasible position of every team route.
4. Choose the feasible insertion with the best marginal objective gain.
5. If no insertion is feasible, add the need to `uncovered[]` with a reason.
6. Run a small bounded local-search pass (relocate, swap, and 2-opt) without violating hard constraints.
7. For repair, freeze completed/committed stops and optimize only the uncompleted suffix/remaining assignments, with disruption penalties.
8. Emit a diff against the previous committed plan.

Do not call this globally optimal. It is a heuristic planner.

## Uncovered reasons

Use explicit machine-readable reasons:
- `NO_AVAILABLE_TEAM`
- `INSUFFICIENT_DEPOT_STOCK`
- `TEAM_CAPACITY_EXCEEDED`
- `SHIFT_END_CONSTRAINT`
- `NO_FEASIBLE_INSERTION`
- `NEEDS_COORDINATOR_REVIEW`

## Travel approximation

For a time-boxed demo, estimate road distance as haversine distance multiplied by a configurable detour factor, then divide by a configurable average speed. Label the result **estimated travel time**. It is not road-network routing, turn-by-turn navigation, or a safety guarantee.

## Priority heuristic

Use an explainable configurable formula. A possible starting shape is:

`priority = vulnerabilityWeight * corroborationFactor * (1 + cappedAgeFactor) * coldFactor`

Requirements:
- Clamp outputs to a documented range.
- Report age is not an unlimited urgency multiplier; old reports should expire or require reconfirmation.
- Corroboration is a heuristic signal, not a probability.
- Cold factor is either sourced from the configured weather input or fixed for the demo and labelled synthetic.
- Coordinator can override a score or mark a need for review; record the override in the event log.

## Tests required before UI polish

- No route exceeds vehicle capacity.
- No depot is over-reserved.
- No route exceeds shift end.
- Each need is assigned at most once.
- Every unassigned need has a reason.
- A volunteer dropout triggers a feasible repair or an explicit uncovered reason.
- Completed stops stay fixed.
- Repair diff correctly reports added, removed, moved, reordered, and unchanged stops.
- Identical input yields identical output.
