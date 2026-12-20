import { EventBridgeClient, PutEventsCommand } from "@aws-sdk/client-eventbridge";
import type { DomainEvent } from "./contracts.js";

export const EVENT_SOURCE = "kambal.operations";
export const OUTREACH_STATE_CHANGED = "OutreachStateChanged";

export interface PublishedEventResult {
  eventId: string;
  busName: string;
}

export type PublishOutreachEvent = (event: DomainEvent) => Promise<PublishedEventResult>;

export function createEventBridgeClient(opts?: { endpoint?: string; region?: string }) {
  const endpoint =
    opts?.endpoint ??
    (process.env.KAMBAL_EVENTBRIDGE_ENDPOINT ||
      process.env.KAMBAL_DYNAMODB_ENDPOINT ||
      process.env.DYNAMODB_ENDPOINT ||
      undefined);
  const region = opts?.region ?? (process.env.AWS_REGION || "ap-south-1");

  return new EventBridgeClient({
    region,
    ...(endpoint
      ? {
          endpoint,
          credentials: {
            accessKeyId: process.env.AWS_ACCESS_KEY_ID || "test",
            secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY || "test",
          },
        }
      : {}),
  });
}

export async function publishOutreachStateChanged(
  client: EventBridgeClient,
  event: DomainEvent,
  busName = process.env.KAMBAL_EVENT_BUS_NAME || "default",
): Promise<PublishedEventResult> {
  const res = await client.send(
    new PutEventsCommand({
      Entries: [
        {
          EventBusName: busName,
          Source: EVENT_SOURCE,
          DetailType: OUTREACH_STATE_CHANGED,
          Detail: JSON.stringify(event),
          Time: Number.isNaN(Date.parse(event.occurredAt))
            ? new Date()
            : new Date(event.occurredAt),
        },
      ],
    }),
  );

  if ((res.FailedEntryCount ?? 0) > 0) {
    const first = res.Entries?.[0];
    throw new Error(
      `EventBridge PutEvents failed (${first?.ErrorCode ?? "UNKNOWN"}): ${first?.ErrorMessage ?? "unknown error"}`,
    );
  }

  return {
    eventId: res.Entries?.[0]?.EventId ?? event.eventId,
    busName,
  };
}
