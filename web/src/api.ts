import type {
  BoardResponse,
  GeoPoint,
  OperationSummary,
  PlanDiff,
  ReportTag,
  SimulateResponse,
} from "./types";

const ENV_API_BASE =
  (import.meta as { env?: Record<string, string> }).env?.VITE_API_URL || "http://localhost:3000";

const API_STORAGE_KEY = "kambal-api-base";
const OP_STORAGE_KEY = "kambal-operation-id";
export const DEMO_OPERATION_ID = "op_demo_night";

export function loadSavedApiBase(): string {
  try {
    return localStorage.getItem(API_STORAGE_KEY) || ENV_API_BASE;
  } catch {
    return ENV_API_BASE;
  }
}

export function saveApiBase(url: string): void {
  try {
    localStorage.setItem(API_STORAGE_KEY, url);
  } catch {
    // ignore
  }
}

export function loadSavedOperationId(): string {
  try {
    return localStorage.getItem(OP_STORAGE_KEY) || DEMO_OPERATION_ID;
  } catch {
    return DEMO_OPERATION_ID;
  }
}

export function saveOperationId(opId: string): void {
  try {
    localStorage.setItem(OP_STORAGE_KEY, opId);
  } catch {
    // ignore
  }
}

async function req<T>(base: string, path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${base.replace(/\/+$/, "")}${path}`, {
    ...init,
    headers: {
      "content-type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const data = await res.json();
  if (!res.ok) {
    const msg = data?.error?.message || `HTTP ${res.status}`;
    throw new Error(msg);
  }
  return data as T;
}

export interface PlaceSuggestion {
  lat: number;
  lng: number;
  shortName: string;
  displayName: string;
}

export async function searchPlaces(
  query: string,
  cityBias?: string,
): Promise<PlaceSuggestion[]> {
  const raw = query.trim();
  if (!raw) return [];
  const fullQuery =
    cityBias && !raw.toLowerCase().includes(cityBias.toLowerCase()) && !raw.includes(",")
      ? `${raw}, ${cityBias}`
      : raw;
  const res = await fetch(
    `https://nominatim.openstreetmap.org/search?format=json&addressdetails=1&limit=5&q=${encodeURIComponent(fullQuery)}`,
  );
  if (!res.ok) return [];
  const rows = (await res.json()) as Array<{
    lat: string;
    lon: string;
    name?: string;
    display_name: string;
    address?: {
      neighbourhood?: string;
      suburb?: string;
      road?: string;
      city_district?: string;
      city?: string;
    };
  }>;
  return rows.map((r) => ({
    lat: Number(Number(r.lat).toFixed(5)),
    lng: Number(Number(r.lon).toFixed(5)),
    shortName:
      r.name ||
      r.address?.neighbourhood ||
      r.address?.suburb ||
      r.address?.road ||
      r.display_name.split(",")[0]!.trim(),
    displayName: r.display_name,
  }));
}

export async function geocodePlace(
  query: string,
): Promise<{ lat: number; lng: number; displayName: string } | null> {
  const results = await searchPlaces(query);
  const first = results[0];
  return first ? { lat: first.lat, lng: first.lng, displayName: first.displayName } : null;
}

export async function reverseGeocode(lat: number, lng: number): Promise<string | null> {
  try {
    const res = await fetch(
      `https://nominatim.openstreetmap.org/reverse?format=json&zoom=16&lat=${lat}&lon=${lng}`,
    );
    if (!res.ok) return null;
    const data = (await res.json()) as {
      name?: string;
      address?: {
        suburb?: string;
        neighbourhood?: string;
        city_district?: string;
        road?: string;
        city?: string;
        town?: string;
      };
    };
    return (
      data.name ||
      data.address?.neighbourhood ||
      data.address?.suburb ||
      data.address?.road ||
      data.address?.city_district ||
      data.address?.city ||
      null
    );
  } catch {
    return null;
  }
}

export const api = {
  listOperations: (base: string) =>
    req<{ operations: OperationSummary[] }>(base, "/operations"),
  createOperation: (
    base: string,
    payload: {
      operationName: string;
      city: string;
      depots: Array<{ name: string; location: GeoPoint; availableBlankets: number }>;
      teams: Array<{
        name: string;
        startDepotId: string;
        vehicleCapacityBlankets: number;
        shiftHours: number;
      }>;
    },
  ) =>
    req<{ operationId: string; board: BoardResponse }>(base, "/operations", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  getBoard: (base: string, opId: string) =>
    req<BoardResponse>(base, `/operations/${encodeURIComponent(opId)}/board`),
  reset: (base: string, opId: string, withInitialPlan = true) =>
    req<{ ok: boolean; board: BoardResponse }>(
      base,
      `/operations/${encodeURIComponent(opId)}/reset`,
      {
        method: "POST",
        body: JSON.stringify({ withInitialPlan }),
      },
    ),
  replan: (base: string, opId: string) =>
    req<{
      status: string;
      outcome: {
        committed: { planVersion: number };
        diff: PlanDiff;
        attempts: number;
      };
      board: BoardResponse;
    }>(base, `/operations/${encodeURIComponent(opId)}/plans`, {
      method: "POST",
      body: JSON.stringify({}),
    }),
  simulate: (base: string, opId: string) =>
    req<SimulateResponse>(base, `/operations/${encodeURIComponent(opId)}/simulate`, {
      method: "POST",
      body: JSON.stringify({}),
    }),
  sendEvent: (
    base: string,
    opId: string,
    event: {
      eventId: string;
      type:
        | "VOLUNTEER_UNAVAILABLE"
        | "VOLUNTEER_AVAILABLE"
        | "STOP_DONE"
        | "STOP_NOT_FOUND"
        | "STOCK_CHANGED";
      payload: Record<string, unknown>;
      autoReplan?: boolean;
    },
  ) =>
    req<{ result: { status: string }; board: BoardResponse }>(
      base,
      `/operations/${encodeURIComponent(opId)}/events`,
      {
        method: "POST",
        body: JSON.stringify(event),
      },
    ),
  submitReport: (
    base: string,
    opId: string,
    report: {
      submissionKey: string;
      location: GeoPoint;
      areaName?: string;
      headcountEstimate: number;
      tags: ReportTag[];
      urgent?: boolean;
      autoReplan?: boolean;
    },
  ) =>
    req<{ result: { status: string; reportId: string; needId: string }; board: BoardResponse }>(
      base,
      `/operations/${encodeURIComponent(opId)}/reports`,
      {
        method: "POST",
        body: JSON.stringify(report),
      },
    ),
  reviewNeed: (
    base: string,
    opId: string,
    needId: string,
    decision: "VERIFY" | "DISMISS" | "KEEP_PENDING" | "PRIORITIZE",
    autoReplan = true,
  ) =>
    req<{ board: BoardResponse }>(
      base,
      `/operations/${encodeURIComponent(opId)}/needs/${encodeURIComponent(needId)}/review`,
      {
        method: "POST",
        body: JSON.stringify({ decision, autoReplan }),
      },
    ),
  addDepot: (
    base: string,
    opId: string,
    depot: { name: string; location: GeoPoint; availableBlankets: number; autoReplan?: boolean },
  ) =>
    req<{ board: BoardResponse }>(
      base,
      `/operations/${encodeURIComponent(opId)}/depots`,
      {
        method: "POST",
        body: JSON.stringify(depot),
      },
    ),
  addTeam: (
    base: string,
    opId: string,
    team: {
      name: string;
      startDepotId: string;
      vehicleCapacityBlankets: number;
      shiftHours: number;
      autoReplan?: boolean;
    },
  ) =>
    req<{ board: BoardResponse }>(
      base,
      `/operations/${encodeURIComponent(opId)}/teams`,
      {
        method: "POST",
        body: JSON.stringify(team),
      },
    ),
  claimRun: (
    base: string,
    opId: string,
    runId: string,
    payload: { claimId: string; expectedPlanVersion: number },
  ) =>
    req<{
      result: {
        status: "CLAIMED";
        runId: string;
        claimId: string;
        reservedBlankets: number;
        newStateRevision: number;
        idempotentReplay: boolean;
      };
      board: BoardResponse;
    }>(base, `/operations/${encodeURIComponent(opId)}/runs/${encodeURIComponent(runId)}/claim`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
};
