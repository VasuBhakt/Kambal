/**
 * Minimal SAM handler placeholder. Replace with routing/validation and the
 * DynamoDB repository. Keep domain/planner code independent of this file.
 */
import type { APIGatewayProxyEvent, APIGatewayProxyResult } from "aws-lambda";

export async function handler(
  event: APIGatewayProxyEvent,
): Promise<APIGatewayProxyResult> {
  if (event.httpMethod === "GET" && event.path.endsWith("/health")) {
    return {
      statusCode: 200,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ service: "kambal-api", status: "ok" }),
    };
  }

  return {
    statusCode: 501,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      error: {
        code: "NOT_IMPLEMENTED",
        message: "API routes are specified in docs/06-api-contract.md.",
        retryable: false,
      },
    }),
  };
}
