# 08 — Three-minute demo script

**Target length: 2:45–2:55.** Use the deterministic simulation. Do not type a long scenario live.

## 0:00–0:20 — Who and why

“On a cold-wave night, outreach coordinators receive reports through several channels while volunteers and supplies are limited. Kambal consolidates those reports and keeps the dispatch plan current as the situation changes. All locations and people in this demo are synthetic.”

## 0:20–0:50 — Reports become needs

- Submit/seed several reports.
- Show nearby duplicates consolidating into candidate needs.
- Show headcount max rule, corroboration count, and priority breakdown.
- Show a coordinator verifying the candidate.

Narration: “The score is an explainable prioritization heuristic, not a prediction of truth or medical triage.”

## 0:50–1:25 — Initial dispatch

- Generate plan v6.
- Show the three teams, their ordered stops, blanket quantities, and estimated travel time.
- Show an uncovered need and the exact reason.

Narration: “The planner respects team capacity, depot stock and shift end. Travel times are estimates, not navigation.”

## 1:25–2:15 — The distributed-systems moment

- Start a plan calculation and pause at the snapshot/commit barrier.
- Apply a volunteer/stop event that increments the operation state revision.
- Release the planner.
- Show the stale candidate rejected, then a fresh candidate committed.
- Show the plan diff and disruption cost.

Narration: “The planner calculated against revision 42. A field update advanced the operation to revision 43. DynamoDB rejected the stale commit, so Kambal recalculated from current state instead of overwriting the new information.”

## 2:15–2:35 — Stock correctness

- Show one run claim reserving blankets.
- Trigger a duplicate/concurrent claim attempt.
- Show one reservation accepted and the conflicting request rejected.

Keep this to about 15–20 seconds; do not make it the headline.

## 2:35–2:55 — AWS and close

Show the actual local execution path: SAM/Lambda, DynamoDB conditional transaction, and EventBridge if it is enabled. Explain the local AWS setup honestly.

Close: “Kambal is a decision-support prototype for outreach coordinators. It turns reports into an explainable plan—and prevents stale plans from silently replacing current field state.”

## Recording checklist

- Show a clean seeded scenario; do not expose real people's data.
- Confirm the video is under three minutes and accessible while signed out.
- Show actual AWS/local AWS service calls or logs, not an architecture slide alone.
- Keep a plain map/list fallback in case map tiles fail.
- Do not claim real NGO deployment, verified impact, exact travel times, or safety certification.
