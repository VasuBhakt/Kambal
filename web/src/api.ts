import type { BoardResponse, PlanDiff, ReportTag, SimulateResponse } from "./types";

const ENV_API_BASE =
  (import.meta as { env?: Record<string, string> }).env?.VITE_API_URL || "http://localhost:3000";

const API_STORAGE_KEY = "kambal-api-base";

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
    // ignore storage failures
  }
}

export const OPERATION_ID = "op_demo_night";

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

export const api = {
  getBoard: (base: string) => req<BoardResponse>(base, `/operations/${OPERATION_ID}/board`),
  reset: (base: string, withInitialPlan = true) =>
    req<{ ok: boolean; board: BoardResponse }>(base, `/operations/${OPERATION_ID}/reset`, {
      method: "POST",
      body: JSON.stringify({ withInitialPlan }),
    }),
  replan: (base: string) =>
    req<{
      status: string;
      outcome: {
        committed: { planVersion: number };
        diff: PlanDiff;
        attempts: number;
      };
      board: BoardResponse;
    }>(base, `/operations/${OPERATION_ID}/plans`, {
      method: "POST",
      body: JSON.stringify({}),
    }),
  simulate: (base: string) =>
    req<SimulateResponse>(base, `/operations/${OPERATION_ID}/simulate`, {
      method: "POST",
      body: JSON.stringify({}),
    }),
  sendEvent: (
    base: string,
    event: {
      eventId: string;
      type: "VOLUNTEER_UNAVAILABLE" | "VOLUNTEER_AVAILABLE" | "STOP_DONE" | "STOCK_CHANGED";
      payload: Record<string, unknown>;
      autoReplan?: boolean;
    },
  ) =>
    req<{ result: { status: string }; board: BoardResponse }>(
      base,
      `/operations/${OPERATION_ID}/events`,
      {
        method: "POST",
        body: JSON.stringify(event),
      },
    ),
  submitReport: (
    base: string,
    report: {
      submissionKey: string;
      location: { lat: number; lng: number };
      areaName?: string;
      headcountEstimate: number;
      tags: ReportTag[];
      urgent?: boolean;
      autoReplan?: boolean;
    },
  ) =>
    req<{ result: { status: string; reportId: string; needId: string }; board: BoardResponse }>(
      base,
      `/operations/${OPERATION_ID}/reports`,
      {
        method: "POST",
        body: JSON.stringify(report),
      },
    ),
  reviewNeed: (
    base: string,
    needId: string,
    decision: "VERIFY" | "DISMISS" | "KEEP_PENDING" | "PRIORITIZE",
    autoReplan = true,
  ) =>
    req<{ board: BoardResponse }>(
      base,
      `/operations/${OPERATION_ID}/needs/${encodeURIComponent(needId)}/review`,
      {
        method: "POST",
        body: JSON.stringify({ decision, autoReplan }),
      },
    ),
};
