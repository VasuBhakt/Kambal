import { describe, expect, it } from "vitest";
import { routeApiRequest, type ResolveStore } from "../src/service/board.js";
import { buildSeedSnapshot, OPERATION_ID } from "../src/sim/seed.js";
import { InMemoryOperationStore } from "../src/store/memory.js";

function createTestResolver(): ResolveStore {
  const stores = new Map<string, { store: InMemoryOperationStore; reset: () => Promise<void> }>();
  return async (operationId, opts) => {
    let entry = stores.get(operationId);
    if (!entry) {
      if (!opts?.allowAutoSeed) return null;
      const makeStore = () => {
        const { snapshot, reports } = buildSeedSnapshot();
        snapshot.operationId = operationId;
        return new InMemoryOperationStore(snapshot, reports);
      };
      entry = {
        store: makeStore(),
        reset: async () => {
          entry!.store = makeStore();
        },
      };
      stores.set(operationId, entry);
    }
    return entry;
  };
}

describe("API router (board, simulation, events, reports, review, volunteer run)", () => {
  it("returns health and auto-seeds default operation board", async () => {
    const resolve = createTestResolver();
    const health = await routeApiRequest({ method: "GET", path: "/health" }, resolve);
    expect(health.statusCode).toBe(200);

    const board = await routeApiRequest(
      { method: "GET", path: `/operations/${OPERATION_ID}/board` },
      resolve,
    );
    expect(board.statusCode).toBe(200);
    const data = board.body as { needs: unknown[]; currentPlanVersion: number; stateRevision: number };
    expect(data.needs).toHaveLength(10);
    expect(data.currentPlanVersion).toBe(0);
    expect(data.stateRevision).toBe(1);
  });

  it("runs deterministic simulate-the-night with real stale-plan rejection and diff", async () => {
    const resolve = createTestResolver();
    const sim = await routeApiRequest(
      { method: "POST", path: `/operations/${OPERATION_ID}/simulate`, rawBody: "{}" },
      resolve,
    );
    expect(sim.statusCode).toBe(200);
    const body = sim.body as {
      stopDone: { status: string };
      duplicate: { status: string };
      repair: {
        attempts: number;
        rejected: Array<{ planVersion: number }>;
        committed: { planVersion: number };
      };
      board: {
        currentPlanVersion: number;
        latestDiff: { movedStopIds: string[] };
        log: Array<{ type: string }>;
      };
    };

    expect(body.stopDone.status).toBe("APPLIED");
    expect(body.duplicate.status).toBe("ALREADY_APPLIED");
    expect(body.repair.attempts).toBe(2);
    expect(body.repair.rejected).toHaveLength(1);
    expect(body.repair.committed.planVersion).toBeGreaterThan(body.repair.rejected[0]!.planVersion);
    expect(body.board.currentPlanVersion).toBe(body.repair.committed.planVersion);
    expect(body.board.latestDiff.movedStopIds.length).toBeGreaterThan(0);
    expect(body.board.log.some((l) => l.type === "PLAN_REJECTED_STALE")).toBe(true);
  });

  it("supports idempotent report intake, need review, and volunteer team run endpoint", async () => {
    const resolve = createTestResolver();
    await routeApiRequest(
      {
        method: "POST",
        path: `/operations/${OPERATION_ID}/reset`,
        rawBody: JSON.stringify({ withInitialPlan: true }),
      },
      resolve,
    );

    const reportBody = JSON.stringify({
      submissionKey: "sub_live_001",
      location: { lat: 22.54, lng: 88.36 },
      headcountEstimate: 3,
      tags: ["elderly", "no_blanket"],
      autoReplan: true,
    });
    const r1 = await routeApiRequest(
      { method: "POST", path: `/operations/${OPERATION_ID}/reports`, rawBody: reportBody },
      resolve,
    );
    expect(r1.statusCode).toBe(201);
    const r2 = await routeApiRequest(
      { method: "POST", path: `/operations/${OPERATION_ID}/reports`, rawBody: reportBody },
      resolve,
    );
    expect(r2.statusCode).toBe(200);
    expect((r2.body as { result: { status: string } }).result.status).toBe("DUPLICATE");

    const needId = (r1.body as { result: { needId: string } }).result.needId;
    const rev = await routeApiRequest(
      {
        method: "POST",
        path: `/operations/${OPERATION_ID}/needs/${needId}/review`,
        rawBody: JSON.stringify({ decision: "DISMISS", autoReplan: true }),
      },
      resolve,
    );
    expect(rev.statusCode).toBe(200);

    const runRes = await routeApiRequest(
      { method: "GET", path: `/operations/${OPERATION_ID}/teams/team_1/run` },
      resolve,
    );
    expect(runRes.statusCode).toBe(200);
    expect((runRes.body as { team: { teamId: string } }).team.teamId).toBe("team_1");
  });

  it("supports marking a team off-shift and bringing them back on shift", async () => {
    const resolve = createTestResolver();
    await routeApiRequest(
      {
        method: "POST",
        path: `/operations/${OPERATION_ID}/events`,
        rawBody: JSON.stringify({
          eventId: "evt_off_1",
          type: "VOLUNTEER_UNAVAILABLE",
          payload: { teamId: "team_2" },
        }),
      },
      resolve,
    );
    const back = await routeApiRequest(
      {
        method: "POST",
        path: `/operations/${OPERATION_ID}/events`,
        rawBody: JSON.stringify({
          eventId: "evt_on_1",
          type: "VOLUNTEER_AVAILABLE",
          payload: { teamId: "team_2" },
          autoReplan: true,
        }),
      },
      resolve,
    );
    expect(back.statusCode).toBe(200);
    const teams = (back.body as { board: { teams: Array<{ teamId: string; status: string }> } })
      .board.teams;
    expect(teams.find((t) => t.teamId === "team_2")?.status).toBe("AVAILABLE");
  });
});
