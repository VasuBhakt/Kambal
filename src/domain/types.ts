export type ReportTag =
  | "elderly"
  | "with_child"
  | "mobility_support"
  | "no_blanket"
  | "other_vulnerability";

export type ReportStatus = "NEW" | "CLUSTERED" | "REVIEWED" | "DISMISSED" | "EXPIRED";

export type NeedReviewStatus = "PENDING" | "VERIFIED" | "DISMISSED";
export type NeedFulfillmentStatus =
  | "OPEN"
  | "ASSIGNED"
  | "PARTIAL"
  | "COMPLETED"
  | "EXPIRED";

export type TeamStatus = "AVAILABLE" | "ASSIGNED" | "UNAVAILABLE";
/**
 * MVP semantics: OPEN = planned, CLAIMED = committed / in progress (frozen during
 * repair), DONE = delivered (never moves). NOT_FOUND / CANCELLED are reserved.
 */
export type StopStatus = "OPEN" | "CLAIMED" | "DONE" | "NOT_FOUND" | "CANCELLED";

export interface GeoPoint {
  lat: number;
  lng: number;
}

export interface Report {
  reportId: string;
  operationId: string;
  location: GeoPoint;
  areaName?: string;
  headcountEstimate: number;
  tags: ReportTag[];
  createdAt: string;
  status: ReportStatus;
  submissionKey: string;
  reporterKeyHash?: string;
}

export interface Need {
  needId: string;
  operationId: string;
  location: GeoPoint;
  areaName?: string;
  headcountEstimate: number;
  blanketsRequired: number;
  tags: ReportTag[];
  reportIds: string[];
  corroborationCount: number;
  corroborationScore: number;
  priorityScore: number;
  reviewStatus: NeedReviewStatus;
  fulfillmentStatus: NeedFulfillmentStatus;
  /** Earliest report in the cluster. Age is measured from here, never from updatedAt. */
  firstReportedAt: string;
  lastReportedAt: string;
  updatedAt: string;
}

export interface Depot {
  depotId: string;
  operationId: string;
  name?: string;
  location: GeoPoint;
  onHandBlankets: number;
  /** Unused in the MVP (run-claim reservations were cut); kept for forward compatibility. */
  reservedBlankets: number;
  /** Blankets the planner may still allocate. STOP_DONE decrements it; STOCK_CHANGED overwrites it. */
  availableBlankets: number;
}

export interface VolunteerTeam {
  teamId: string;
  operationId: string;
  name?: string;
  startDepotId: string;
  vehicleCapacityBlankets: number;
  shiftEndsAt: string;
  status: TeamStatus;
  currentLocation?: GeoPoint;
}

/** stopId === needId: one stop per need, stable across plan versions so diffs are meaningful. */
export interface PlanningStop {
  stopId: string;
  needId: string;
  sequence: number;
  blanketsToDeliver: number;
  status: StopStatus;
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

export type UncoveredReason =
  | "NO_AVAILABLE_TEAM"
  | "INSUFFICIENT_DEPOT_STOCK"
  | "TEAM_CAPACITY_EXCEEDED"
  | "SHIFT_END_CONSTRAINT"
  | "NO_FEASIBLE_INSERTION"
  | "NEEDS_COORDINATOR_REVIEW";

export interface UncoveredNeed {
  needId: string;
  reason: UncoveredReason;
}

export interface PlanCandidate {
  planVersion: number;
  parentVersion: number;
  inputStateRevision: number;
  createdAt: string;
  runs: PlannedRun[];
  uncovered: UncoveredNeed[];
  objectiveBreakdown: {
    coveredPriority: number;
    estimatedTravelMinutes: number;
    disruptionCost: number;
    totalScore: number;
  };
}

export interface PlanningSnapshot {
  operationId: string;
  operationName?: string;
  city?: string;
  isDemo?: boolean;
  /** Simulated or real "now" (ISO). The planner never reads the wall clock. */
  asOf: string;
  stateRevision: number;
  currentPlanVersion: number;
  /** Optional override so rejected candidates burn version numbers (v7 rejected, v8 committed). */
  nextPlanVersion?: number;
  needs: Need[];
  depots: Depot[];
  teams: VolunteerTeam[];
  previousPlan?: PlanCandidate;
}
