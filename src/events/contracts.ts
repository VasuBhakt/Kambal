/** MVP event set (STOP_NOT_FOUND and NEW_REPORT_CONFIRMED were cut). */
export type DomainEventType =
  | "VOLUNTEER_UNAVAILABLE"
  | "VOLUNTEER_AVAILABLE"
  | "STOP_DONE"
  | "STOP_NOT_FOUND"
  | "STOCK_CHANGED";

export interface DomainEvent<TPayload = Record<string, unknown>> {
  eventId: string;
  operationId: string;
  type: DomainEventType;
  occurredAt: string;
  payload: TPayload;
}

export type EventApplyResult =
  | { status: "APPLIED"; newStateRevision: number }
  | { status: "ALREADY_APPLIED"; priorStateRevision?: number }
  | { status: "IGNORED_STALE"; reason: string };
