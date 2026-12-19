import type { PlanCandidate, PlanningSnapshot } from "../domain/types.js";
import type { DomainEvent, EventApplyResult } from "../events/contracts.js";
import { applyEventToSnapshot } from "../events/apply.js";
import type { CommitResult, LogEntry, OperationStore } from "./contracts.js";

export class InMemoryOperationStore implements OperationStore {
  private state: PlanningSnapshot;
  private readonly seen = new Map<string, { outcome: string; revision: number }>();
  private readonly log: LogEntry[] = [];
  private seq = 0;

  constructor(initial: PlanningSnapshot) {
    this.state = structuredClone(initial);
  }

  async readSnapshot(): Promise<PlanningSnapshot> {
    return structuredClone(this.state);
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
    return { status: "COMMITTED", newStateRevision: this.state.stateRevision };
  }

  async appendLog(type: LogEntry["type"], message: string): Promise<void> {
    this.log.push({ seq: ++this.seq, type, message });
  }

  async getLog(): Promise<LogEntry[]> {
    return structuredClone(this.log);
  }
}
