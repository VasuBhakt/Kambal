import http from "node:http";
import type { APIGatewayProxyEvent } from "aws-lambda";
import { handler } from "./api.js";

const PORT = Number(process.env.PORT || 3001);

if (!process.env.KAMBAL_DYNAMODB_ENDPOINT && !process.env.DYNAMODB_ENDPOINT) {
  process.env.KAMBAL_DYNAMODB_ENDPOINT = "http://localhost:4566";
}
if (!process.env.KAMBAL_EVENT_BUS_NAME) {
  process.env.KAMBAL_EVENT_BUS_NAME = "default";
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const body = chunks.length ? Buffer.concat(chunks).toString("utf8") : null;

  const event = {
    httpMethod: req.method || "GET",
    path: url.pathname,
    body,
    headers: req.headers as Record<string, string>,
    multiValueHeaders: {},
    isBase64Encoded: false,
    pathParameters: null,
    queryStringParameters: null,
    multiValueQueryStringParameters: null,
    stageVariables: null,
    requestContext: {} as APIGatewayProxyEvent["requestContext"],
    resource: "",
  } satisfies APIGatewayProxyEvent;

  const out = await handler(event);
  res.writeHead(out.statusCode, out.headers as Record<string, string>);
  res.end(out.body);
});

server.listen(PORT, () => {
  console.log(
    `Kambal local API listening on http://localhost:${PORT} (DynamoDB: ${process.env.KAMBAL_DYNAMODB_ENDPOINT})`,
  );
});
