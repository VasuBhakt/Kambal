# 10 — Related work and honest positioning

Kambal is not a claim that homeless outreach reporting, route optimization, dynamic vehicle routing, or optimistic concurrency is new. Related work already exists in each area.

## Event-example overlap: Blanket Run

The event's Blanket Run concept covers donated blanket/jacket stock, collection points, shelter requirements, pickup claims, and avoiding duplicate claims or wasted trips.

Kambal must not present inventory reservation or volunteer coordination alone as its differentiator. Its central workflow is **street-to-relief dispatch**:

1. Receive and consolidate street-level observations.
2. Show coordinator-reviewable, prioritized unmet needs.
3. Produce multi-stop outreach runs under team, stock, and shift constraints.
4. Reject stale plan candidates and repair the remaining work after field changes.

Keep stock as a constraint needed to make a relief run feasible, not as a warehouse/pickup-management product.

## Academic prior work: Project HOPE

Project HOPE (Homelessness Outreach Planning Effort) studies predictive outreach planning for people experiencing homelessness and optimizes outreach-worker routes to improve coverage. This is close prior work for the broad “homelessness outreach + optimized routes” proposition.

Kambal should therefore not claim to invent optimized outreach routing. Its proposed differentiation is the combined operational loop: report consolidation and review, physical relief-quantity constraints, versioned plan commits, event idempotency, and disruption-aware mid-operation repair.

Reference: https://amulyayadav.github.io/AI4SG2023/images/17.pdf

## Existing operational outreach tools

SMC HOME (San Mateo County) and other outreach platforms demonstrate that location-based intake, field reporting, assignment, and outreach tracking already exist. Kambal should not claim to invent digital homeless-outreach coordination.

Reference: https://www.smcgov.org/tsd/smc-home-homeless-outreach-and-mobile-engagement

## Dynamic routing prior art

Dynamic vehicle routing and minimal-disruption re-optimization are established research topics. Kambal applies these techniques to a specific, small-scale relief dispatch workflow; it does not claim a new routing algorithm.

Reference: https://doi.org/10.1016/j.trc.2021.103379

## Defensible pitch

“Kambal is a cold-wave outreach dispatch prototype. It consolidates street-level reports into coordinator-reviewable needs, creates capacity-aware volunteer runs, and uses version-checked, idempotent state changes so a plan calculated on stale field data cannot overwrite the current operation.”

## Claims to avoid

- “The first homeless outreach routing platform.”
- “A novel dynamic vehicle-routing algorithm.”
- “Guaranteed optimal routes.”
- “Predicts which people are most at risk” unless the model is independently validated.
- “Already used by NGOs” unless a real partnership/deployment exists.
- “Prevents deaths” or quantified impact claims without a credible evaluation.
