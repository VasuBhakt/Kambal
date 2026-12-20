import type {
  GeoPoint,
  NeedReviewStatus,
  PlanCandidate,
  PlanningSnapshot,
  ReportTag,
} from "../domain/types.js";
import type { DomainEvent, EventApplyResult } from "../events/contracts.js";

export type CommitResult =
  | { status: "COMMITTED"; newStateRevision: number }
  | { status: "STALE"; actualStateRevision: number; actualPlanVersion: number };

export interface SubmitReportInput {
  submissionKey: string;
  location: GeoPoint;
  areaName?: string;
  headcountEstimate: number;
  tags: ReportTag[];
  urgent?: boolean;
}

export interface SubmitReportResult {
  status: "CREATED" | "DUPLICATE";
  reportId: string;
  needId: string;
  newStateRevision: number;
}

export interface ReviewNeedResult {
  needId: string;
  reviewStatus: NeedReviewStatus;
  newStateRevision: number;
}

export interface OperationSummary {
  operationId: string;
  operationName: string;
  city: string;
  isDemo: boolean;
  createdAt: string;
}

export interface AddDepotInput {
  depotId?: string;
  name: string;
  location: GeoPoint;
  availableBlankets: number;
}

export interface AddTeamInput {
  teamId?: string;
  name: string;
  startDepotId: string;
  vehicleCapacityBlankets: number;
  shiftEndsAt: string;
}

export interface ClaimRunInput {
  runId: string;
  claimId: string;
  expectedPlanVersion: number;
}

export type ClaimRunResult =
  | {
      status: "CLAIMED";
      runId: string;
      claimId: string;
      reservedBlankets: number;
      newStateRevision: number;
      idempotentReplay: boolean;
    }
  | {
      status: "CONFLICT";
      code: "STALE_PLAN" | "ALREADY_CLAIMED" | "INSUFFICIENT_STOCK" | "RUN_NOT_FOUND" | "TEAM_UNAVAILABLE";
      message: string;
    };

export interface LogEntry {
  seq: number;
  type:
    | "EVENT_APPLIED"
    | "EVENT_DUPLICATE"
    | "EVENT_IGNORED"
    | "EVENT_PUBLISHED"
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
  getPlan?(version: number): Promise<PlanCandidate | undefined>;
  submitReport?(input: SubmitReportInput): Promise<SubmitReportResult>;
  reviewNeed?(
    needId: string,
    decision: "VERIFY" | "DISMISS" | "KEEP_PENDING" | "PRIORITIZE",
  ): Promise<ReviewNeedResult>;
  addDepot?(input: AddDepotInput): Promise<{ depotId: string; newStateRevision: number }>;
  addTeam?(input: AddTeamInput): Promise<{ teamId: string; newStateRevision: number }>;
  claimRun?(input: ClaimRunInput): Promise<ClaimRunResult>;
}
