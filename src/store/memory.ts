import { consolidateReports, DEFAULT_CONSOLIDATION_CONFIG } from "../domain/consolidate.js";
import { DEFAULT_PRIORITY_CONFIG } from "../domain/priority.js";
import type { NeedReviewStatus, PlanCandidate, PlanningSnapshot, Report } from "../domain/types.js";
import type { DomainEvent, EventApplyResult } from "../events/contracts.js";
import { applyEventToSnapshot } from "../events/apply.js";
import type {
  AddDepotInput,
  AddTeamInput,
  ClaimRunInput,
  ClaimRunResult,
  CommitResult,
  LogEntry,
  OperationStore,
  ReviewNeedResult,
  SubmitReportInput,
  SubmitReportResult,
} from "./contracts.js";

export class InMemoryOperationStore implements OperationStore {
  private state: PlanningSnapshot;
  private readonly seen = new Map<string, { outcome: string; revision: number }>();
  private readonly plans = new Map<number, PlanCandidate>();
  private readonly reports: Report[] = [];
  private readonly submissionKeys = new Map<string, { reportId: string; needId: string }>();
  private readonly claims = new Map<
    string,
    { runId: string; reservedBlankets: number; newStateRevision: number }
  >();
  private readonly runReservations = new Set<string>();
  private readonly log: LogEntry[] = [];
  private seq = 0;

  constructor(initial: PlanningSnapshot, initialReports: Report[] = []) {
    this.state = structuredClone(initial);
    if (initial.previousPlan) {
      this.plans.set(initial.previousPlan.planVersion, structuredClone(initial.previousPlan));
    }
    this.reports = structuredClone(initialReports);
    for (const r of this.reports) {
      const need = this.state.needs.find((n) => n.reportIds.includes(r.reportId));
      if (need) this.submissionKeys.set(r.submissionKey, { reportId: r.reportId, needId: need.needId });
    }
  }

  async readSnapshot(): Promise<PlanningSnapshot> {
    const copy = structuredClone(this.state);
    if (copy.isDemo === false) copy.asOf = new Date().toISOString();
    return copy;
  }

  async applyEvent(event: DomainEvent): Promise<EventApplyResult> {
    const prior = this.seen.get(event.eventId);
    if (prior) {
      await this.appendLog("EVENT_DUPLICATE", `${event.eventId} ${event.type} already ${prior.outcome}`);
      return { status: "ALREADY_APPLIED", priorStateRevision: prior.revision };
    }
    const draft = structuredClone(this.state);
    const result = applyEventToSnapshot(draft, event);
    if (result.status === "IGNORED_STALE") {
      // Terminal outcome is recorded so a poison event is never retried forever.
      this.seen.set(event.eventId, { outcome: "IGNORED_STALE", revision: this.state.stateRevision });
      await this.appendLog("EVENT_IGNORED", `${event.eventId} ${event.type}: ${result.reason}`);
      return { status: "IGNORED_STALE", reason: result.reason };
    }
    draft.stateRevision += 1; // unconditional increment for ordinary mutations
    this.state = draft;
    this.seen.set(event.eventId, { outcome: "APPLIED", revision: draft.stateRevision });
    await this.appendLog(
      "EVENT_APPLIED",
      `${event.eventId} ${event.type} -> state revision ${draft.stateRevision}`,
    );
    return { status: "APPLIED", newStateRevision: draft.stateRevision };
  }

  async commitPlan(
    candidate: PlanCandidate,
    expected: { stateRevision: number; parentVersion: number },
  ): Promise<CommitResult> {
    if (
      this.state.stateRevision !== expected.stateRevision ||
      this.state.currentPlanVersion !== expected.parentVersion
    ) {
      return {
        status: "STALE",
        actualStateRevision: this.state.stateRevision,
        actualPlanVersion: this.state.currentPlanVersion,
      };
    }
    this.state.previousPlan = structuredClone(candidate);
    this.state.currentPlanVersion = candidate.planVersion;
    this.state.stateRevision += 1;
    this.plans.set(candidate.planVersion, structuredClone(candidate));
    return { status: "COMMITTED", newStateRevision: this.state.stateRevision };
  }

  async getPlan(version: number): Promise<PlanCandidate | undefined> {
    if (this.state.previousPlan?.planVersion === version) {
      return structuredClone(this.state.previousPlan);
    }
    const found = this.plans.get(version);
    return found ? structuredClone(found) : undefined;
  }

  async submitReport(input: SubmitReportInput): Promise<SubmitReportResult> {
    const existing = this.submissionKeys.get(input.submissionKey);
    if (existing) {
      return {
        status: "DUPLICATE",
        reportId: existing.reportId,
        needId: existing.needId,
        newStateRevision: this.state.stateRevision,
      };
    }

    const reportId = `rpt_${String(this.reports.length + 1).padStart(3, "0")}`;
    const createdAt = input.urgent
      ? new Date(Date.parse(this.state.asOf) - 120 * 60_000).toISOString()
      : this.state.asOf;
    const report: Report = {
      reportId,
      operationId: this.state.operationId,
      location: input.location,
      ...(input.areaName?.trim() ? { areaName: input.areaName.trim() } : {}),
      headcountEstimate: input.headcountEstimate,
      tags: input.tags,
      createdAt,
      status: "NEW",
      submissionKey: input.submissionKey,
      reporterKeyHash: `sub_${input.submissionKey}`,
    };
    this.reports.push(report);

    const prevById = new Map(this.state.needs.map((n) => [n.needId, n]));
    const consolidated = consolidateReports(
      this.reports,
      this.state.operationId,
      new Date(this.state.asOf),
      DEFAULT_CONSOLIDATION_CONFIG,
      DEFAULT_PRIORITY_CONFIG,
    );
    for (const need of consolidated) {
      const prev = prevById.get(need.needId);
      if (prev) {
        need.reviewStatus = prev.reviewStatus;
        need.fulfillmentStatus = prev.fulfillmentStatus;
        need.priorityScore = Math.max(need.priorityScore, prev.priorityScore);
      }
    }
    this.state.needs = consolidated;
    this.state.stateRevision += 1;

    const targetNeed = consolidated.find((n) => n.reportIds.includes(reportId))!;
    this.submissionKeys.set(input.submissionKey, { reportId, needId: targetNeed.needId });
    await this.appendLog(
      "EVENT_APPLIED",
      `REPORT_SUBMITTED ${reportId} -> ${targetNeed.needId} (state revision ${this.state.stateRevision})`,
    );
    return {
      status: "CREATED",
      reportId,
      needId: targetNeed.needId,
      newStateRevision: this.state.stateRevision,
    };
  }

  async reviewNeed(
    needId: string,
    decision: "VERIFY" | "DISMISS" | "KEEP_PENDING" | "PRIORITIZE",
  ): Promise<ReviewNeedResult> {
    const need = this.state.needs.find((n) => n.needId === needId);
    if (!need) throw new Error(`Unknown need ${needId}`);
    const statusMap: Record<typeof decision, NeedReviewStatus> = {
      VERIFY: "VERIFIED",
      PRIORITIZE: "VERIFIED",
      DISMISS: "DISMISSED",
      KEEP_PENDING: "PENDING",
    };
    need.reviewStatus = statusMap[decision];
    if (decision === "PRIORITIZE") {
      need.priorityScore = Math.max(need.priorityScore, 9.5);
    }
    this.state.stateRevision += 1;
    await this.appendLog(
      "EVENT_APPLIED",
      `NEED_REVIEWED ${needId} -> ${decision === "PRIORITIZE" ? "PRIORITIZED" : need.reviewStatus} (state revision ${this.state.stateRevision})`,
    );
    return {
      needId,
      reviewStatus: need.reviewStatus,
      newStateRevision: this.state.stateRevision,
    };
  }

  async addDepot(input: AddDepotInput): Promise<{ depotId: string; newStateRevision: number }> {
    const depotId =
      input.depotId?.trim() || `depot_${this.state.depots.length + 1}_${Date.now().toString(36)}`;
    this.state.depots.push({
      depotId,
      operationId: this.state.operationId,
      name: input.name.trim(),
      location: input.location,
      onHandBlankets: input.availableBlankets,
      reservedBlankets: 0,
      availableBlankets: input.availableBlankets,
    });
    this.state.stateRevision += 1;
    await this.appendLog(
      "EVENT_APPLIED",
      `DEPOT_ADDED ${input.name.trim()} (${input.availableBlankets} blankets)`,
    );
    return { depotId, newStateRevision: this.state.stateRevision };
  }

  async addTeam(input: AddTeamInput): Promise<{ teamId: string; newStateRevision: number }> {
    const teamId =
      input.teamId?.trim() || `team_${this.state.teams.length + 1}_${Date.now().toString(36)}`;
    this.state.teams.push({
      teamId,
      operationId: this.state.operationId,
      name: input.name.trim(),
      startDepotId: input.startDepotId,
      vehicleCapacityBlankets: input.vehicleCapacityBlankets,
      shiftEndsAt: input.shiftEndsAt,
      status: "AVAILABLE",
    });
    this.state.stateRevision += 1;
    await this.appendLog("EVENT_APPLIED", `TEAM_ADDED ${input.name.trim()}`);
    return { teamId, newStateRevision: this.state.stateRevision };
  }

  async claimRun(input: ClaimRunInput): Promise<ClaimRunResult> {
    const prior = this.claims.get(input.claimId);
    if (prior) {
      await this.appendLog(
        "EVENT_DUPLICATE",
        `CLAIM ${input.claimId} already claimed run ${prior.runId} (${prior.reservedBlankets} blankets)`,
      );
      return {
        status: "CLAIMED",
        runId: prior.runId,
        claimId: input.claimId,
        reservedBlankets: prior.reservedBlankets,
        newStateRevision: prior.newStateRevision,
        idempotentReplay: true,
      };
    }

    if (
      !this.state.previousPlan ||
      this.state.currentPlanVersion !== input.expectedPlanVersion
    ) {
      return {
        status: "CONFLICT",
        code: "STALE_PLAN",
        message: `Plan v${this.state.currentPlanVersion} is active; expected v${input.expectedPlanVersion}.`,
      };
    }

    const run = this.state.previousPlan.runs.find((r) => r.runId === input.runId);
    if (!run) {
      return {
        status: "CONFLICT",
        code: "RUN_NOT_FOUND",
        message: `Run ${input.runId} not found in plan v${input.expectedPlanVersion}.`,
      };
    }

    const team = this.state.teams.find((t) => t.teamId === run.teamId);
    if (!team || team.status === "UNAVAILABLE") {
      return {
        status: "CONFLICT",
        code: "TEAM_UNAVAILABLE",
        message: `Team ${run.teamId} is unavailable.`,
      };
    }

    const reservationKey = `${run.runId}#v${input.expectedPlanVersion}`;
    const openStops = run.stops.filter((s) => s.status === "OPEN");
    if (
      run.claimStatus === "CLAIMED" ||
      this.runReservations.has(reservationKey) ||
      (openStops.length === 0 && run.stops.some((s) => s.status === "CLAIMED"))
    ) {
      return {
        status: "CONFLICT",
        code: "ALREADY_CLAIMED",
        message: `Run ${input.runId} has already been claimed on plan v${input.expectedPlanVersion}.`,
      };
    }

    const qty = openStops.reduce((sum, s) => sum + s.blanketsToDeliver, 0);
    const depot = this.state.depots.find((d) => d.depotId === run.depotId);
    if (!depot || depot.availableBlankets < qty) {
      return {
        status: "CONFLICT",
        code: "INSUFFICIENT_STOCK",
        message: `Depot ${run.depotId} has ${depot?.availableBlankets ?? 0} available blanket(s); run requires ${qty}.`,
      };
    }

    depot.availableBlankets -= qty;
    depot.reservedBlankets += qty;
    for (const stop of run.stops) {
      if (stop.status === "OPEN") stop.status = "CLAIMED";
    }
    run.claimStatus = "CLAIMED";
    run.claimId = input.claimId;
    this.state.stateRevision += 1;

    this.claims.set(input.claimId, {
      runId: run.runId,
      reservedBlankets: qty,
      newStateRevision: this.state.stateRevision,
    });
    this.runReservations.add(reservationKey);

    await this.appendLog(
      "EVENT_APPLIED",
      `RUN_CLAIMED ${run.runId} (${qty} blankets reserved at ${depot.depotId}) -> state revision ${this.state.stateRevision}`,
    );

    return {
      status: "CLAIMED",
      runId: run.runId,
      claimId: input.claimId,
      reservedBlankets: qty,
      newStateRevision: this.state.stateRevision,
      idempotentReplay: false,
    };
  }

  async appendLog(type: LogEntry["type"], message: string): Promise<void> {
    this.log.push({ seq: ++this.seq, type, message });
  }

  async getLog(): Promise<LogEntry[]> {
    return structuredClone(this.log);
  }
}
