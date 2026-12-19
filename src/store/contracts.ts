import type { PlanCandidate, PlanningSnapshot } from "../domain/types.js";
import type { DomainEvent, EventApplyResult } from "../events/contracts.js";

export type CommitResult =
  | { status: "COMMITTED"; newStateRevision: number }
  | { status: "STALE"; actualStateRevision: number; actualPlanVersion: number };

export interface LogEntry {
  seq: number;
  type:
    | "EVENT_APPLIED"
    | "EVENT_DUPLICATE"
    | "EVENT_IGNORED"
    | "PLAN_CANDIDATE"
    | "PLAN_REJECTED_STALE"
    | "PLAN_COMMITTED"
    | "PLAN_DIFF";
  message: string;
}

/**
 * Persistence boundary. The in-memory store is the reference implementation used by
 * tests and the demo; the DynamoDB store must satisfy the same semantics:
 *  - applyEvent: idempotent by eventId; ordinary mutations increment stateRevision
 *    UNCONDITIONALLY (ADD), never with an expected-value condition
 *  - commitPlan: one transaction, conditional on stateRevision AND currentPlanVersion
 */
export interface OperationStore {
  readSnapshot(): Promise<PlanningSnapshot>;
  applyEvent(event: DomainEvent): Promise<EventApplyResult>;
  commitPlan(
    candidate: PlanCandidate,
    expected: { stateRevision: number; parentVersion: number },
  ): Promise<CommitResult>;
  appendLog(type: LogEntry["type"], message: string): Promise<void>;
  getLog(): Promise<LogEntry[]>;
}
