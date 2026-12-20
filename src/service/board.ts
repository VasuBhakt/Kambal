import { distanceMeters } from "../domain/geo.js";
import { calculatePriority, DEFAULT_PRIORITY_CONFIG } from "../domain/priority.js";
import type {
  Depot,
  GeoPoint,
  Need,
  PlanCandidate,
  PlannedRun,
  PlanningSnapshot,
  ReportTag,
  UncoveredReason,
  VolunteerTeam,
} from "../domain/types.js";
import type { DomainEvent, DomainEventType } from "../events/contracts.js";
import type { PublishOutreachEvent } from "../events/eventbridge.js";
import { diffPlans } from "../planner/diff.js";
import type { PlanDiff } from "../planner/contracts.js";
import { DEFAULT_PLANNER_CONFIG, planDispatch } from "../planner/plan.js";
import { HOTSPOTS, OPERATION_ID } from "../sim/seed.js";
import type { LogEntry, OperationStore, OperationSummary } from "../store/contracts.js";
import { replan, StalePlanRetriesExhausted } from "./replan.js";

const VALID_TAGS = new Set<ReportTag>([
  "elderly",
  "with_child",
  "mobility_support",
  "no_blanket",
  "other_vulnerability",
]);

const hotspotByReport = new Map<string, string>();
{
  let n = 0;
  for (const h of HOTSPOTS) {
    for (const _ of h.reports) {
      hotspotByReport.set(`rpt_${String(++n).padStart(3, "0")}`, h.name);
    }
  }
}

const KOLKATA_LANDMARKS: Array<{ name: string; lat: number; lng: number }> = [
  ...HOTSPOTS.map((h) => ({ name: h.name, lat: h.lat, lng: h.lng })),
  { name: "Kalighat", lat: 22.5204, lng: 88.3422 },
  { name: "Ballygunge", lat: 22.528, lng: 88.3659 },
  { name: "Park Circus", lat: 22.5431, lng: 88.3657 },
  { name: "College Street", lat: 22.5765, lng: 88.3637 },
  { name: "Jadavpur", lat: 22.4989, lng: 88.3714 },
  { name: "Salt Lake", lat: 22.5867, lng: 88.4171 },
  { name: "Behala", lat: 22.5015, lng: 88.3186 },
];

export function resolveNeedLabel(
  need: Pick<Need, "needId" | "areaName" | "reportIds" | "location">,
): string {
  if (need.areaName?.trim()) return need.areaName.trim();
  for (const rid of need.reportIds) {
    const known = hotspotByReport.get(rid);
    if (known) return known;
  }
  let nearest: { name: string; dist: number } | null = null;
  for (const lm of KOLKATA_LANDMARKS) {
    const dist = distanceMeters(need.location, lm);
    if (!nearest || dist < nearest.dist) nearest = { name: lm.name, dist };
  }
  if (nearest && nearest.dist <= 2500) {
    return nearest.dist <= 300 ? nearest.name : `Near ${nearest.name}`;
  }
  return `Zone (${need.location.lat.toFixed(3)}, ${need.location.lng.toFixed(3)})`;
}

export interface BoardNeed extends Need {
  label: string;
  priorityBreakdown: Record<string, number>;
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
  uncovered: Array<{ needId: string; label: string; reason: UncoveredReason }>;
  latestDiff: PlanDiff | null;
  log: LogEntry[];
  syntheticDataNotice: string;
}

export async function buildBoard(store: OperationStore): Promise<BoardResponse> {
  const [snap, log] = await Promise.all([store.readSnapshot(), store.getLog()]);
  const now = new Date(snap.asOf);

  const needs: BoardNeed[] = [...snap.needs]
    .sort((a, b) => b.priorityScore - a.priorityScore || a.needId.localeCompare(b.needId))
    .map((n) => ({
      ...n,
      label: resolveNeedLabel(n),
      priorityBreakdown: calculatePriority(n, now, DEFAULT_PRIORITY_CONFIG).breakdown,
    }));

  const labelByNeed = new Map(needs.map((n) => [n.needId, n.label]));
  const plan = snap.previousPlan ?? null;

  let latestDiff: PlanDiff | null = null;
  if (plan) {
    const parent =
      plan.parentVersion > 0 && store.getPlan
        ? await store.getPlan(plan.parentVersion)
        : undefined;
    latestDiff = diffPlans(parent, plan, snap.needs);
  }

  return {
    operationId: snap.operationId,
    operationName: snap.operationName ?? snap.operationId,
    city: snap.city ?? "Custom",
    isDemo: snap.isDemo ?? snap.operationId === OPERATION_ID,
    asOf: snap.asOf,
    stateRevision: snap.stateRevision,
    currentPlanVersion: snap.currentPlanVersion,
    needs,
    depots: snap.depots,
    teams: snap.teams,
    plan,
    uncovered: (plan?.uncovered ?? []).map((u) => ({
      needId: u.needId,
      label: labelByNeed.get(u.needId) ?? u.needId,
      reason: u.reason,
    })),
    latestDiff,
    log,
    syntheticDataNotice:
      snap.isDemo === false
        ? "Live operational workspace — travel times are straight-line estimates, not turn-by-turn navigation."
        : "Sample Kolkata outreach scenario — travel times and triage scores are planning estimates.",
  };
}

export interface ApiResponse {
  statusCode: number;
  body: unknown;
}

export interface StoreHandle {
  store: OperationStore;
  reset: () => Promise<void>;
}

export type ResolveStore = (
  operationId: string,
  opts?: { allowAutoSeed?: boolean },
) => Promise<StoreHandle | null>;

function apiError(statusCode: number, code: string, message: string, retryable = false): ApiResponse {
  return { statusCode, body: { error: { code, message, retryable } } };
}

function parseBody(raw: string | null | undefined): Record<string, unknown> {
  if (!raw || !raw.trim()) return {};
  const parsed = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("Body must be a JSON object");
  }
  return parsed as Record<string, unknown>;
}

export interface ApiMetaOptions {
  tableName?: string;
  endpointConfigured?: boolean;
  eventBusConfigured?: boolean;
  listOperations?: () => Promise<OperationSummary[]>;
  createOperation?: (snapshot: PlanningSnapshot) => Promise<StoreHandle>;
  publishOutreachEvent?: PublishOutreachEvent;
}

export async function routeApiRequest(
  req: { method: string; path: string; rawBody?: string | null },
  resolveStore: ResolveStore,
  meta: ApiMetaOptions = {},
): Promise<ApiResponse> {
  const method = req.method.toUpperCase();
  const path = req.path.replace(/\/+$/, "") || "/";

  if (method === "OPTIONS") {
    return { statusCode: 200, body: { ok: true } };
  }

  if (method === "GET" && (path === "/health" || path.endsWith("/health"))) {
    return {
      statusCode: 200,
      body: {
        service: "kambal-api",
        status: "ok",
        tableName: meta.tableName ?? "in-memory",
        endpointConfigured: meta.endpointConfigured ?? false,
        eventBusConfigured: meta.eventBusConfigured ?? Boolean(meta.publishOutreachEvent),
      },
    };
  }

  let body: Record<string, unknown> = {};
  if (method === "POST") {
    try {
      body = parseBody(req.rawBody);
    } catch {
      return apiError(400, "INVALID_JSON", "Request body must be valid JSON.");
    }
  }

  const parts = path.split("/").filter(Boolean);

  // GET /operations
  if (method === "GET" && parts.length === 1 && parts[0] === "operations") {
    const operations = meta.listOperations ? await meta.listOperations() : [];
    return { statusCode: 200, body: { operations } };
  }

  // POST /operations (create custom city / outreach network)
  if (method === "POST" && parts.length === 1 && parts[0] === "operations") {
    if (!meta.createOperation) {
      return apiError(501, "NOT_IMPLEMENTED", "Creating operations is not configured.");
    }
    const operationName = typeof body.operationName === "string" ? body.operationName.trim() : "";
    const city = typeof body.city === "string" ? body.city.trim() : "";
    const rawDepots = Array.isArray(body.depots) ? body.depots : [];
    const rawTeams = Array.isArray(body.teams) ? body.teams : [];

    if (!operationName || !city || rawDepots.length === 0 || rawTeams.length === 0) {
      return apiError(
        400,
        "INVALID_OPERATION",
        "Provide operationName, city, at least 1 depot, and at least 1 volunteer team.",
      );
    }

    const slug = `${city}-${operationName}`
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_|_$/g, "")
      .slice(0, 28);
    const operationId =
      typeof body.operationId === "string" && body.operationId.trim()
        ? body.operationId.trim()
        : `op_${slug || "shift"}_${Date.now().toString(36)}`;

    const nowMs = Date.now();
    const depots: Depot[] = [];
    for (let i = 0; i < rawDepots.length; i++) {
      const d = rawDepots[i] as Record<string, unknown>;
      const loc = d?.location as Partial<GeoPoint> | undefined;
      const qty = Number(d?.availableBlankets);
      const name = typeof d?.name === "string" ? d.name.trim() : "";
      if (
        !name ||
        !loc ||
        typeof loc.lat !== "number" ||
        typeof loc.lng !== "number" ||
        !Number.isFinite(qty) ||
        qty < 0
      ) {
        return apiError(400, "INVALID_DEPOT", "Each depot needs name, location {lat, lng}, and stock >= 0.");
      }
      depots.push({
        depotId:
          typeof d.depotId === "string" && d.depotId.trim()
            ? d.depotId.trim()
            : `depot_${i + 1}`,
        operationId,
        name,
        location: { lat: loc.lat, lng: loc.lng },
        onHandBlankets: Math.round(qty),
        reservedBlankets: 0,
        availableBlankets: Math.round(qty),
      });
    }

    const depotIds = new Set(depots.map((d) => d.depotId));
    const teams: VolunteerTeam[] = [];
    for (let i = 0; i < rawTeams.length; i++) {
      const t = rawTeams[i] as Record<string, unknown>;
      const name = typeof t?.name === "string" ? t.name.trim() : "";
      const startDepotId =
        typeof t?.startDepotId === "string" && depotIds.has(t.startDepotId)
          ? t.startDepotId
          : depots[0]!.depotId;
      const cap = Number(t?.vehicleCapacityBlankets);
      const shiftHours = Number(t?.shiftHours ?? 6);
      if (!name || !Number.isFinite(cap) || cap < 1) {
        return apiError(
          400,
          "INVALID_TEAM",
          "Each crew needs name, valid startDepotId, and vehicleCapacityBlankets >= 1.",
        );
      }
      const shiftEndsAt =
        typeof t?.shiftEndsAt === "string" && t.shiftEndsAt
          ? t.shiftEndsAt
          : new Date(nowMs + Math.max(1, shiftHours) * 3600_000).toISOString();
      teams.push({
        teamId:
          typeof t.teamId === "string" && t.teamId.trim() ? t.teamId.trim() : `team_${i + 1}`,
        operationId,
        name,
        startDepotId,
        vehicleCapacityBlankets: Math.round(cap),
        shiftEndsAt,
        status: "AVAILABLE",
      });
    }

    const snapshot: PlanningSnapshot = {
      operationId,
      operationName,
      city,
      isDemo: false,
      asOf: new Date(nowMs).toISOString(),
      stateRevision: 1,
      currentPlanVersion: 0,
      needs: [],
      depots,
      teams,
    };

    const handle = await meta.createOperation(snapshot);
    return {
      statusCode: 201,
      body: { operationId, board: await buildBoard(handle.store) },
    };
  }

  // Expect /operations/{operationId}/...
  if (parts[0] !== "operations" || !parts[1]) {
    return apiError(404, "NOT_FOUND", `Route ${method} ${path} not found.`);
  }
  const operationId = decodeURIComponent(parts[1]);
  const sub = parts.slice(2);

  // GET /operations/{opId}/board
  if (method === "GET" && sub.length === 1 && sub[0] === "board") {
    const handle = await resolveStore(operationId, {
      allowAutoSeed: operationId === OPERATION_ID,
    });
    if (!handle) return apiError(404, "OPERATION_NOT_FOUND", `Operation ${operationId} not found.`);
    return { statusCode: 200, body: await buildBoard(handle.store) };
  }

  // POST /operations/{opId}/reset
  if (method === "POST" && sub.length === 1 && sub[0] === "reset") {
    const handle = await resolveStore(operationId, { allowAutoSeed: true });
    if (!handle) return apiError(404, "OPERATION_NOT_FOUND", `Operation ${operationId} not found.`);
    await handle.reset();
    let initialOutcome = null;
    if (body.withInitialPlan === true) {
      initialOutcome = await replan(handle.store, planDispatch, DEFAULT_PLANNER_CONFIG);
    }
    return {
      statusCode: 200,
      body: { ok: true, initialOutcome, board: await buildBoard(handle.store) },
    };
  }

  // POST /operations/{opId}/plans
  if (method === "POST" && sub.length === 1 && sub[0] === "plans") {
    const handle = await resolveStore(operationId, {
      allowAutoSeed: operationId === OPERATION_ID,
    });
    if (!handle) return apiError(404, "OPERATION_NOT_FOUND", `Operation ${operationId} not found.`);
    try {
      const outcome = await replan(handle.store, planDispatch, DEFAULT_PLANNER_CONFIG);
      return {
        statusCode: 200,
        body: { status: "COMMITTED", outcome, board: await buildBoard(handle.store) },
      };
    } catch (err) {
      if (err instanceof StalePlanRetriesExhausted) {
        return apiError(409, "STALE_PLAN", err.message, true);
      }
      throw err;
    }
  }

  // POST /operations/{opId}/events
  if (method === "POST" && sub.length === 1 && sub[0] === "events") {
    const handle = await resolveStore(operationId, {
      allowAutoSeed: operationId === OPERATION_ID,
    });
    if (!handle) return apiError(404, "OPERATION_NOT_FOUND", `Operation ${operationId} not found.`);

    const eventId = typeof body.eventId === "string" ? body.eventId.trim() : "";
    const type = body.type as DomainEventType;
    const validTypes: DomainEventType[] = [
      "VOLUNTEER_UNAVAILABLE",
      "VOLUNTEER_AVAILABLE",
      "STOP_DONE",
      "STOP_NOT_FOUND",
      "STOCK_CHANGED",
    ];
    if (!eventId || !validTypes.includes(type)) {
      return apiError(
        400,
        "INVALID_EVENT",
        "Event requires a non-empty eventId and valid type (VOLUNTEER_UNAVAILABLE, VOLUNTEER_AVAILABLE, STOP_DONE, STOP_NOT_FOUND, STOCK_CHANGED).",
      );
    }
    const payload =
      typeof body.payload === "object" && body.payload !== null && !Array.isArray(body.payload)
        ? (body.payload as Record<string, unknown>)
        : {};
    const event: DomainEvent = {
      eventId,
      operationId,
      type,
      occurredAt:
        typeof body.occurredAt === "string" ? body.occurredAt : new Date().toISOString(),
      payload,
    };

    if (body.asyncRepair === true) {
      if (!meta.publishOutreachEvent) {
        return apiError(
          501,
          "EVENT_BUS_NOT_CONFIGURED",
          "Asynchronous repair requires EventBridge publishing to be configured.",
        );
      }
      const published = await meta.publishOutreachEvent(event);
      await handle.store.appendLog(
        "EVENT_PUBLISHED",
        `${event.eventId} ${event.type} -> EventBridge bus ${published.busName}`,
      );
      return {
        statusCode: 202,
        body: {
          status: "QUEUED_FOR_REPAIR",
          published,
          event,
          board: await buildBoard(handle.store),
        },
      };
    }

    const result = await handle.store.applyEvent(event);
    let replanOutcome = null;
    if (body.autoReplan === true && result.status === "APPLIED") {
      replanOutcome = await replan(handle.store, planDispatch, DEFAULT_PLANNER_CONFIG);
    }
    let published = null;
    if (result.status === "APPLIED" && meta.publishOutreachEvent) {
      try {
        published = await meta.publishOutreachEvent(event);
        await handle.store.appendLog(
          "EVENT_PUBLISHED",
          `${event.eventId} ${event.type} -> EventBridge bus ${published.busName}`,
        );
      } catch (err) {
        console.warn("Non-fatal EventBridge fanout failure:", err);
      }
    }
    return {
      statusCode: 200,
      body: { result, replanOutcome, published, board: await buildBoard(handle.store) },
    };
  }

  // POST /operations/{opId}/simulate
  if (method === "POST" && sub.length === 1 && sub[0] === "simulate") {
    const handle = await resolveStore(operationId, { allowAutoSeed: true });
    if (!handle) return apiError(404, "OPERATION_NOT_FOUND", `Operation ${operationId} not found.`);

    await handle.reset();
    const initial = await replan(handle.store, planDispatch, DEFAULT_PLANNER_CONFIG);

    const team1Run = initial.committed.runs.find((r) => r.teamId === "team_1" && r.stops.length > 0);
    const firstStop = team1Run?.stops[0] ?? initial.committed.runs.find((r) => r.stops.length > 0)?.stops[0];
    if (!firstStop) {
      return apiError(500, "SIMULATION_FAILED", "Initial plan produced no stops.");
    }

    const doneEvent: DomainEvent = {
      eventId: "evt_stop_done_001",
      operationId,
      type: "STOP_DONE",
      occurredAt: "2026-12-19T23:12:00+05:30",
      payload: { stopId: firstStop.stopId },
    };
    const stopDone = await handle.store.applyEvent(doneEvent);
    const duplicate = await handle.store.applyEvent(doneEvent);

    // Deterministic barrier: real VOLUNTEER_UNAVAILABLE event lands mid-calculation.
    const repair = await replan(handle.store, planDispatch, DEFAULT_PLANNER_CONFIG, {
      hooks: {
        betweenSnapshotAndCommit: async ({ attempt }) => {
          if (attempt === 1) {
            await handle.store.applyEvent({
              eventId: "evt_drop_team2",
              operationId,
              type: "VOLUNTEER_UNAVAILABLE",
              occurredAt: "2026-12-19T23:15:00+05:30",
              payload: { teamId: "team_2", reasonCode: "WITHDRAWN" },
            });
          }
        },
      },
    });

    return {
      statusCode: 200,
      body: {
        initial,
        stopDone,
        duplicate,
        repair,
        board: await buildBoard(handle.store),
      },
    };
  }

  // POST /operations/{opId}/reports
  if (method === "POST" && sub.length === 1 && sub[0] === "reports") {
    const handle = await resolveStore(operationId, {
      allowAutoSeed: operationId === OPERATION_ID,
    });
    if (!handle) return apiError(404, "OPERATION_NOT_FOUND", `Operation ${operationId} not found.`);
    if (!handle.store.submitReport) {
      return apiError(501, "NOT_IMPLEMENTED", "Report intake not supported by store.");
    }

    const submissionKey = typeof body.submissionKey === "string" ? body.submissionKey.trim() : "";
    const loc = body.location as Partial<GeoPoint> | undefined;
    const headcount = Number(body.headcountEstimate);
    const rawTags = Array.isArray(body.tags) ? body.tags : [];
    const tags = rawTags.filter(
      (t): t is ReportTag => typeof t === "string" && VALID_TAGS.has(t as ReportTag),
    );

    if (
      !submissionKey ||
      !loc ||
      typeof loc.lat !== "number" ||
      typeof loc.lng !== "number" ||
      !Number.isFinite(headcount) ||
      headcount < 1
    ) {
      return apiError(
        400,
        "INVALID_REPORT",
        "Report requires submissionKey, location { lat, lng }, and headcountEstimate >= 1.",
      );
    }

    const result = await handle.store.submitReport({
      submissionKey,
      location: { lat: loc.lat, lng: loc.lng },
      areaName: typeof body.areaName === "string" ? body.areaName : undefined,
      headcountEstimate: Math.round(headcount),
      tags,
      urgent: body.urgent === true,
    });

    let replanOutcome = null;
    if (body.autoReplan === true && result.status === "CREATED") {
      replanOutcome = await replan(handle.store, planDispatch, DEFAULT_PLANNER_CONFIG);
    }

    return {
      statusCode: result.status === "CREATED" ? 201 : 200,
      body: { result, replanOutcome, board: await buildBoard(handle.store) },
    };
  }

  // POST /operations/{opId}/needs/{needId}/review
  if (method === "POST" && sub.length === 3 && sub[0] === "needs" && sub[2] === "review") {
    const handle = await resolveStore(operationId, {
      allowAutoSeed: operationId === OPERATION_ID,
    });
    if (!handle) return apiError(404, "OPERATION_NOT_FOUND", `Operation ${operationId} not found.`);
    if (!handle.store.reviewNeed) {
      return apiError(501, "NOT_IMPLEMENTED", "Need review not supported by store.");
    }

    const needId = decodeURIComponent(sub[1]!);
    const decision = body.decision;
    if (
      decision !== "VERIFY" &&
      decision !== "DISMISS" &&
      decision !== "KEEP_PENDING" &&
      decision !== "PRIORITIZE"
    ) {
      return apiError(
        400,
        "INVALID_REVIEW",
        "decision must be VERIFY, DISMISS, KEEP_PENDING, or PRIORITIZE.",
      );
    }

    try {
      const result = await handle.store.reviewNeed(needId, decision);
      let replanOutcome = null;
      if (body.autoReplan === true) {
        replanOutcome = await replan(handle.store, planDispatch, DEFAULT_PLANNER_CONFIG);
      }
      return {
        statusCode: 200,
        body: { result, replanOutcome, board: await buildBoard(handle.store) },
      };
    } catch (err) {
      return apiError(404, "NEED_NOT_FOUND", (err as Error).message);
    }
  }

  // POST /operations/{opId}/depots
  if (method === "POST" && sub.length === 1 && sub[0] === "depots") {
    const handle = await resolveStore(operationId, {
      allowAutoSeed: operationId === OPERATION_ID,
    });
    if (!handle) return apiError(404, "OPERATION_NOT_FOUND", `Operation ${operationId} not found.`);
    if (!handle.store.addDepot) {
      return apiError(501, "NOT_IMPLEMENTED", "Adding depots not supported by store.");
    }
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const loc = body.location as Partial<GeoPoint> | undefined;
    const qty = Number(body.availableBlankets);
    if (
      !name ||
      !loc ||
      typeof loc.lat !== "number" ||
      typeof loc.lng !== "number" ||
      !Number.isFinite(qty) ||
      qty < 0
    ) {
      return apiError(400, "INVALID_DEPOT", "Depot requires name, location {lat, lng}, and stock >= 0.");
    }
    const result = await handle.store.addDepot({
      depotId: typeof body.depotId === "string" ? body.depotId : undefined,
      name,
      location: { lat: loc.lat, lng: loc.lng },
      availableBlankets: Math.round(qty),
    });
    if (body.autoReplan === true) {
      await replan(handle.store, planDispatch, DEFAULT_PLANNER_CONFIG);
    }
    return { statusCode: 201, body: { result, board: await buildBoard(handle.store) } };
  }

  // POST /operations/{opId}/teams
  if (method === "POST" && sub.length === 1 && sub[0] === "teams") {
    const handle = await resolveStore(operationId, {
      allowAutoSeed: operationId === OPERATION_ID,
    });
    if (!handle) return apiError(404, "OPERATION_NOT_FOUND", `Operation ${operationId} not found.`);
    if (!handle.store.addTeam) {
      return apiError(501, "NOT_IMPLEMENTED", "Adding crews not supported by store.");
    }
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const startDepotId = typeof body.startDepotId === "string" ? body.startDepotId.trim() : "";
    const cap = Number(body.vehicleCapacityBlankets);
    const shiftHours = Number(body.shiftHours ?? 6);
    if (!name || !startDepotId || !Number.isFinite(cap) || cap < 1) {
      return apiError(
        400,
        "INVALID_TEAM",
        "Crew requires name, startDepotId, and vehicleCapacityBlankets >= 1.",
      );
    }
    const shiftEndsAt =
      typeof body.shiftEndsAt === "string" && body.shiftEndsAt
        ? body.shiftEndsAt
        : new Date(Date.now() + Math.max(1, shiftHours) * 3600_000).toISOString();
    const result = await handle.store.addTeam({
      teamId: typeof body.teamId === "string" ? body.teamId : undefined,
      name,
      startDepotId,
      vehicleCapacityBlankets: Math.round(cap),
      shiftEndsAt,
    });
    if (body.autoReplan === true) {
      await replan(handle.store, planDispatch, DEFAULT_PLANNER_CONFIG);
    }
    return { statusCode: 201, body: { result, board: await buildBoard(handle.store) } };
  }

  // GET /operations/{opId}/teams/{teamId}/run
  if (method === "GET" && sub.length === 3 && sub[0] === "teams" && sub[2] === "run") {
    const handle = await resolveStore(operationId, {
      allowAutoSeed: operationId === OPERATION_ID,
    });
    if (!handle) return apiError(404, "OPERATION_NOT_FOUND", `Operation ${operationId} not found.`);
    const teamId = decodeURIComponent(sub[1]!);
    const snap = await handle.store.readSnapshot();
    const team = snap.teams.find((t) => t.teamId === teamId);
    if (!team) return apiError(404, "TEAM_NOT_FOUND", `Team ${teamId} not found.`);

    const depot = snap.depots.find((d) => d.depotId === team.startDepotId) ?? null;
    const run: PlannedRun | null =
      snap.previousPlan?.runs.find((r) => r.teamId === teamId) ?? null;
    const needsById = Object.fromEntries(
      snap.needs.map((n) => [n.needId, { ...n, label: resolveNeedLabel(n) }]),
    );

    return {
      statusCode: 200,
      body: {
        operationId: snap.operationId,
        stateRevision: snap.stateRevision,
        currentPlanVersion: snap.currentPlanVersion,
        team,
        depot,
        run,
        needsById,
      },
    };
  }

  // POST /operations/{opId}/runs/{runId}/claim
  if (method === "POST" && sub.length === 3 && sub[0] === "runs" && sub[2] === "claim") {
    const handle = await resolveStore(operationId, {
      allowAutoSeed: operationId === OPERATION_ID,
    });
    if (!handle) return apiError(404, "OPERATION_NOT_FOUND", `Operation ${operationId} not found.`);
    if (!handle.store.claimRun) {
      return apiError(501, "NOT_IMPLEMENTED", "Run claim reservation not supported by store.");
    }

    const runId = decodeURIComponent(sub[1]!);
    const claimId = typeof body.claimId === "string" ? body.claimId.trim() : "";
    const expectedPlanVersion = Number(body.expectedPlanVersion);
    if (!claimId || !Number.isInteger(expectedPlanVersion) || expectedPlanVersion < 1) {
      return apiError(
        400,
        "INVALID_CLAIM",
        "Claim requires non-empty claimId and positive integer expectedPlanVersion.",
      );
    }

    const result = await handle.store.claimRun({
      runId,
      claimId,
      expectedPlanVersion,
    });

    if (result.status === "CONFLICT") {
      return {
        statusCode: 409,
        body: {
          error: {
            code: result.code,
            message: result.message,
            retryable: result.code === "STALE_PLAN",
          },
        },
      };
    }

    return {
      statusCode: 200,
      body: {
        result,
        board: await buildBoard(handle.store),
      },
    };
  }

  return apiError(404, "NOT_FOUND", `Route ${method} ${path} not found.`);
}
