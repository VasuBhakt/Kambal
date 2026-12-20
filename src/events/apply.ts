import type { PlanningSnapshot } from "../domain/types.js";
import type { DomainEvent } from "./contracts.js";

export type MutationResult = { status: "APPLIED" } | { status: "IGNORED_STALE"; reason: string };

/**
 * Pure state transition for one domain event. MUTATES the snapshot passed in, so
 * callers apply it to a clone and keep the clone only on APPLIED.
 * Revision bookkeeping and idempotency live in the store, not here.
 */
export function applyEventToSnapshot(snap: PlanningSnapshot, ev: DomainEvent): MutationResult {
  switch (ev.type) {
    case "VOLUNTEER_UNAVAILABLE":
    case "VOLUNTEER_AVAILABLE": {
      const target = ev.type === "VOLUNTEER_UNAVAILABLE" ? "UNAVAILABLE" : "AVAILABLE";
      const team = snap.teams.find((t) => t.teamId === ev.payload["teamId"]);
      if (!team) return { status: "IGNORED_STALE", reason: "unknown team" };
      if (team.status === target) {
        return { status: "IGNORED_STALE", reason: `team already ${target.toLowerCase()}` };
      }
      team.status = target;
      if (target === "UNAVAILABLE") {
        const run = snap.previousPlan?.runs.find((r) => r.teamId === team.teamId);
        if (run) {
          const depot = snap.depots.find((d) => d.depotId === run.depotId);
          let released = 0;
          for (const s of run.stops) {
            if (s.status === "CLAIMED") {
              s.status = "OPEN";
              released += s.blanketsToDeliver;
            }
          }
          run.claimStatus = "OPEN";
          delete run.claimId;
          if (depot && released > 0) {
            const takeBack = Math.min(depot.reservedBlankets, released);
            depot.reservedBlankets -= takeBack;
            depot.availableBlankets += takeBack;
          }
        }
      }
      return { status: "APPLIED" };
    }
    case "STOP_DONE": {
      const stopId = ev.payload["stopId"];
      const run = snap.previousPlan?.runs.find((r) => r.stops.some((s) => s.stopId === stopId));
      if (!run) return { status: "IGNORED_STALE", reason: "stop not in current plan" };
      const idx = run.stops.findIndex((s) => s.stopId === stopId);
      if (run.stops[idx]!.status === "DONE") {
        return { status: "IGNORED_STALE", reason: "stop already done" };
      }
      // Stops are completed in order: completing stop i completes every earlier open stop.
      const depot = snap.depots.find((d) => d.depotId === run.depotId);
      for (let i = 0; i <= idx; i++) {
        const s = run.stops[i]!;
        if (s.status === "DONE") continue;
        const wasClaimed = s.status === "CLAIMED";
        s.status = "DONE";
        const need = snap.needs.find((n) => n.needId === s.needId);
        if (need) need.fulfillmentStatus = "COMPLETED";
        if (depot) {
          depot.onHandBlankets = Math.max(0, depot.onHandBlankets - s.blanketsToDeliver);
          if (wasClaimed) {
            depot.reservedBlankets = Math.max(0, depot.reservedBlankets - s.blanketsToDeliver);
          } else {
            depot.availableBlankets = Math.max(0, depot.availableBlankets - s.blanketsToDeliver);
          }
        }
      }
      return { status: "APPLIED" };
    }
    case "STOP_NOT_FOUND": {
      const stopId = ev.payload["stopId"];
      const run = snap.previousPlan?.runs.find((r) => r.stops.some((s) => s.stopId === stopId));
      if (!run) return { status: "IGNORED_STALE", reason: "stop not in current plan" };
      const s = run.stops.find((st) => st.stopId === stopId)!;
      if (s.status === "DONE" || s.status === "NOT_FOUND") {
        return { status: "IGNORED_STALE", reason: "stop already finalized" };
      }
      const wasClaimed = s.status === "CLAIMED";
      s.status = "NOT_FOUND";
      const need = snap.needs.find((n) => n.needId === s.needId);
      if (need) need.fulfillmentStatus = "EXPIRED";
      if (wasClaimed) {
        const depot = snap.depots.find((d) => d.depotId === run.depotId);
        if (depot) {
          const takeBack = Math.min(depot.reservedBlankets, s.blanketsToDeliver);
          depot.reservedBlankets -= takeBack;
          depot.availableBlankets += takeBack;
        }
        const remaining = run.stops.filter(
          (st) => st.status === "OPEN" || st.status === "CLAIMED",
        );
        if (remaining.length === 0 || remaining.some((st) => st.status === "OPEN")) {
          run.claimStatus = "OPEN";
          delete run.claimId;
        }
      }
      return { status: "APPLIED" };
    }
    case "STOCK_CHANGED": {
      const depot = snap.depots.find((d) => d.depotId === ev.payload["depotId"]);
      const qty = ev.payload["availableBlankets"];
      if (!depot) return { status: "IGNORED_STALE", reason: "unknown depot" };
      if (typeof qty !== "number" || qty < 0) {
        return { status: "IGNORED_STALE", reason: "invalid quantity" };
      }
      depot.availableBlankets = qty;
      return { status: "APPLIED" };
    }
  }
}
