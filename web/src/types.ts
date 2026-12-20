export type ReportTag =
  | "elderly"
  | "with_child"
  | "mobility_support"
  | "no_blanket"
  | "other_vulnerability";

export interface GeoPoint {
  lat: number;
  lng: number;
}

export interface OperationSummary {
  operationId: string;
  operationName: string;
  city: string;
  isDemo: boolean;
  createdAt: string;
}

export interface BoardNeed {
  needId: string;
  label: string;
  areaName?: string;
  location: GeoPoint;
  headcountEstimate: number;
  blanketsRequired: number;
  tags: ReportTag[];
  reportIds: string[];
  corroborationCount: number;
  corroborationScore: number;
  priorityScore: number;
  priorityBreakdown: Record<string, number>;
  reviewStatus: "PENDING" | "VERIFIED" | "DISMISSED";
  fulfillmentStatus: "OPEN" | "ASSIGNED" | "PARTIAL" | "COMPLETED" | "EXPIRED";
}

export interface Depot {
  depotId: string;
  name?: string;
  location: GeoPoint;
  onHandBlankets: number;
  reservedBlankets: number;
  availableBlankets: number;
}

export interface VolunteerTeam {
  teamId: string;
  name?: string;
  startDepotId: string;
  vehicleCapacityBlankets: number;
  shiftEndsAt: string;
  status: "AVAILABLE" | "ASSIGNED" | "UNAVAILABLE";
}

export interface PlanningStop {
  stopId: string;
  needId: string;
  sequence: number;
  blanketsToDeliver: number;
  status: "OPEN" | "CLAIMED" | "DONE" | "NOT_FOUND" | "CANCELLED";
}

export interface PlannedRun {
  runId: string;
  teamId: string;
  depotId: string;
  claimStatus?: "OPEN" | "CLAIMED";
  claimId?: string;
  stops: PlanningStop[];
  estimatedTravelMinutes: number;
  estimatedFinishAt: string;
}

export interface PlanCandidate {
  planVersion: number;
  parentVersion: number;
  inputStateRevision: number;
  createdAt: string;
  runs: PlannedRun[];
  uncovered: Array<{ needId: string; reason: string }>;
  objectiveBreakdown: {
    coveredPriority: number;
    estimatedTravelMinutes: number;
    disruptionCost: number;
    totalScore: number;
  };
}

export interface PlanDiff {
  addedStopIds: string[];
  removedStopIds: string[];
  movedStopIds: string[];
  reorderedStopIds: string[];
  unchangedStopIds: string[];
  metrics: {
    coveredPriorityBefore: number;
    coveredPriorityAfter: number;
    travelMinutesBefore: number;
    travelMinutesAfter: number;
    completedStopsPreserved: number;
    uncoveredBefore: number;
    uncoveredAfter: number;
  };
}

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

export interface BoardResponse {
  operationId: string;
  operationName: string;
  city: string;
  isDemo: boolean;
  asOf: string;
  stateRevision: number;
  currentPlanVersion: number;
  needs: BoardNeed[];
  depots: Depot[];
  teams: VolunteerTeam[];
  plan: PlanCandidate | null;
  uncovered: Array<{ needId: string; label: string; reason: string }>;
  latestDiff: PlanDiff | null;
  log: LogEntry[];
  syntheticDataNotice: string;
}

export interface SimulateResponse {
  initial: { committed: PlanCandidate };
  stopDone: { status: string; newStateRevision?: number };
  duplicate: { status: string; priorStateRevision?: number };
  repair: {
    attempts: number;
    rejected: Array<{
      planVersion: number;
      inputStateRevision: number;
      actualStateRevision: number;
    }>;
    committed: PlanCandidate;
    diff: PlanDiff;
  };
  board: BoardResponse;
}
