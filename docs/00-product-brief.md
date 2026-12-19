# 00 — Product brief

## Working name

**Kambal** (working name; the name evokes a blanket, but the product is not a blanket-inventory application).

## Product statement

Kambal is a cold-wave outreach operations tool for NGO and volunteer coordinators. It consolidates incoming street-level observations, highlights unmet needs, creates capacity-aware volunteer runs, and safely repairs the uncompleted portion of a plan when field state changes.

## Primary user

An NGO or volunteer coordinator organizing a winter-night outreach operation in an Indian city.

## Secondary users

- Volunteers who need a clear, current run list.
- Community members who can submit a minimal report without creating an account.

## User problem

During a cold spell, coordinators may receive observations through calls, messages, and volunteers in the field. Reports can be duplicated, urgency differs, and available volunteers and supplies can change while dispatch is underway. The coordinator needs one current operational view and a way to decide what to do next without losing track of completed or committed work.

Do not claim that every NGO currently uses spreadsheets or phone calls; describe this as the workflow problem Kambal is designed to address unless independently validated with an organization.

## Core user journey

1. A reporter submits an approximate location, rough headcount, and a small set of vulnerability/need tags.
2. Kambal groups nearby reports within a configurable time window into a candidate need.
3. The coordinator reviews the candidate, checks the corroboration signal, and confirms or dismisses it.
4. The priority engine computes an explainable heuristic score.
5. The planner assigns available teams and supplies to feasible multi-stop runs.
6. The coordinator sees covered and uncovered needs, with reasons.
7. A field event arrives (for example, a volunteer becomes unavailable or a stop is completed).
8. Kambal applies the event once, advances the state revision, rejects any stale plan candidate, replans, and displays a plan diff.

## Product promise

**Keep the dispatch plan useful as the night changes.**

Kambal does not promise that every person will be reached, that estimated travel times are exact, or that an algorithm can make the final humanitarian decision. It gives the coordinator a better operational picture and a transparent plan to review.

## Differentiation

The differentiating implementation is the combination of:

- Report-to-need consolidation and corroboration visibility.
- Priority-weighted, resource-constrained multi-stop assignment.
- Versioned plan commits against changing operational state.
- Atomic run-level stock reservation.
- Idempotent event handling and minimal-change plan repair.

None of the individual ideas—outreach reporting, route optimization, inventory reservations, or optimistic concurrency—is claimed as newly invented. See `10-related-work-and-positioning.md`.
