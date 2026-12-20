import { describe, expect, it } from "vitest";
import type { PlanningSnapshot } from "../src/domain/types.js";
import { routeApiRequest, type ResolveStore, type StoreHandle } from "../src/service/board.js";
import { buildSeedSnapshot, OPERATION_ID } from "../src/sim/seed.js";
import type { OperationSummary } from "../src/store/contracts.js";
import { InMemoryOperationStore } from "../src/store/memory.js";

function createTestHarness() {
  const stores = new Map<string, StoreHandle>();
  const summaries: OperationSummary[] = [];

  const resolve: ResolveStore = async (operationId, opts) => {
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

  const meta = {
    listOperations: async () => summaries,
    createOperation: async (snapshot: PlanningSnapshot) => {
      const handle: StoreHandle = {
        store: new InMemoryOperationStore(snapshot, []),
        reset: async () => {
          handle.store = new InMemoryOperationStore(snapshot, []);
        },
      };
      stores.set(snapshot.operationId, handle);
      summaries.push({
        operationId: snapshot.operationId,
        operationName: snapshot.operationName ?? snapshot.operationId,
        city: snapshot.city ?? "Custom",
        isDemo: false,
        createdAt: snapshot.asOf,
      });
      return handle;
    },
  };

  return { resolve, meta };
}

const createTestResolver = (): ResolveStore => createTestHarness().resolve;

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

  it("creates a custom city network, adds depot/crew, and dispatches a named sighting", async () => {
    const { resolve, meta } = createTestHarness();
    const created = await routeApiRequest(
      {
        method: "POST",
        path: "/operations",
        rawBody: JSON.stringify({
          operationName: "Central Delhi Cold Relief",
          city: "New Delhi",
          depots: [
            {
              name: "Connaught Depot",
              location: { lat: 28.6315, lng: 77.2167 },
              availableBlankets: 20,
            },
          ],
          teams: [
            {
              name: "Delhi Van 1",
              startDepotId: "depot_1",
              vehicleCapacityBlankets: 10,
              shiftHours: 6,
            },
          ],
        }),
      },
      resolve,
      meta,
    );
    expect(created.statusCode).toBe(201);
    const opId = (created.body as { operationId: string }).operationId;

    const listRes = await routeApiRequest({ method: "GET", path: "/operations" }, resolve, meta);
    expect((listRes.body as { operations: unknown[] }).operations).toHaveLength(1);

    const addDepot = await routeApiRequest(
      {
        method: "POST",
        path: `/operations/${opId}/depots`,
        rawBody: JSON.stringify({
          name: "Old Delhi Depot",
          location: { lat: 28.6562, lng: 77.241 },
          availableBlankets: 15,
        }),
      },
      resolve,
      meta,
    );
    expect(addDepot.statusCode).toBe(201);

    const addTeam = await routeApiRequest(
      {
        method: "POST",
        path: `/operations/${opId}/teams`,
        rawBody: JSON.stringify({
          name: "Delhi Van 2",
          startDepotId: "depot_1",
          vehicleCapacityBlankets: 12,
          shiftHours: 6,
        }),
      },
      resolve,
      meta,
    );
    expect(addTeam.statusCode).toBe(201);

    const report = await routeApiRequest(
      {
        method: "POST",
        path: `/operations/${opId}/reports`,
        rawBody: JSON.stringify({
          submissionKey: "delhi_sub_1",
          areaName: "Kashmere Gate ISBT",
          location: { lat: 28.6675, lng: 77.2282 },
          headcountEstimate: 4,
          tags: ["elderly", "no_blanket"],
          urgent: true,
          autoReplan: true,
        }),
      },
      resolve,
      meta,
    );
    expect(report.statusCode).toBe(201);
    const board = (
      report.body as {
        board: {
          city: string;
          needs: Array<{ label: string }>;
          plan: { runs: Array<{ stops: Array<{ needId: string }> }> };
        };
      }
    ).board;
    expect(board.city).toBe("New Delhi");
    expect(board.needs[0]!.label).toBe("Kashmere Gate ISBT");
    expect(board.plan.runs.some((r) => r.stops.length === 1)).toBe(true);
  });

  it("reserves stock atomically on POST /runs/{runId}/claim and rejects conflicts with 409", async () => {
    const { resolve } = createTestHarness();
    const initial = await routeApiRequest(
      { method: "POST", path: `/operations/${OPERATION_ID}/plans`, rawBody: "{}" },
      resolve,
    );
    expect(initial.statusCode).toBe(200);
    const board0 = (
      initial.body as {
        board: {
          plan: {
            planVersion: number;
            runs: Array<{ runId: string; depotId: string; stops: Array<{ blanketsToDeliver: number }> }>;
          };
          depots: Array<{ depotId: string; availableBlankets: number; reservedBlankets: number }>;
        };
      }
    ).board;
    const planVer = board0.plan.planVersion;
    const run = board0.plan.runs.find((r) => r.stops.length > 0)!;
    const runQty = run.stops.reduce((a, s) => a + s.blanketsToDeliver, 0);
    const depotBefore = board0.depots.find((d) => d.depotId === run.depotId)!;

    // Invalid claim rejected with 400
    const bad = await routeApiRequest(
      {
        method: "POST",
        path: `/operations/${OPERATION_ID}/runs/${run.runId}/claim`,
        rawBody: JSON.stringify({ claimId: "", expectedPlanVersion: planVer }),
      },
      resolve,
    );
    expect(bad.statusCode).toBe(400);

    // Stale plan rejected with 409 retryable=true
    const stale = await routeApiRequest(
      {
        method: "POST",
        path: `/operations/${OPERATION_ID}/runs/${run.runId}/claim`,
        rawBody: JSON.stringify({ claimId: "claim_stale", expectedPlanVersion: planVer + 9 }),
      },
      resolve,
    );
    expect(stale.statusCode).toBe(409);
    expect((stale.body as { error: { code: string; retryable: boolean } }).error).toMatchObject({
      code: "STALE_PLAN",
      retryable: true,
    });

    // Valid claim reserves stock atomically
    const ok = await routeApiRequest(
      {
        method: "POST",
        path: `/operations/${OPERATION_ID}/runs/${run.runId}/claim`,
        rawBody: JSON.stringify({ claimId: "claim_ok_1", expectedPlanVersion: planVer }),
      },
      resolve,
    );
    expect(ok.statusCode).toBe(200);
    const okBody = ok.body as {
      result: { status: string; reservedBlankets: number; idempotentReplay: boolean };
      board: {
        depots: Array<{ depotId: string; availableBlankets: number; reservedBlankets: number }>;
        plan: { runs: Array<{ runId: string; claimStatus?: string; stops: Array<{ status: string }> }> };
      };
    };
    expect(okBody.result.reservedBlankets).toBe(runQty);
    expect(okBody.result.idempotentReplay).toBe(false);

    const depotAfter = okBody.board.depots.find((d) => d.depotId === run.depotId)!;
    expect(depotAfter.availableBlankets).toBe(depotBefore.availableBlankets - runQty);
    expect(depotAfter.reservedBlankets).toBe(depotBefore.reservedBlankets + runQty);
    const claimedRun = okBody.board.plan.runs.find((r) => r.runId === run.runId)!;
    expect(claimedRun.claimStatus).toBe("CLAIMED");
    expect(claimedRun.stops.every((s) => s.status === "CLAIMED")).toBe(true);

    // Same claimId replays idempotently
    const replay = await routeApiRequest(
      {
        method: "POST",
        path: `/operations/${OPERATION_ID}/runs/${run.runId}/claim`,
        rawBody: JSON.stringify({ claimId: "claim_ok_1", expectedPlanVersion: planVer }),
      },
      resolve,
    );
    expect(replay.statusCode).toBe(200);
    expect((replay.body as { result: { idempotentReplay: boolean } }).result.idempotentReplay).toBe(true);

    // Competing claimId fails with 409 ALREADY_CLAIMED
    const compete = await routeApiRequest(
      {
        method: "POST",
        path: `/operations/${OPERATION_ID}/runs/${run.runId}/claim`,
        rawBody: JSON.stringify({ claimId: "claim_compete_2", expectedPlanVersion: planVer }),
      },
      resolve,
    );
    expect(compete.statusCode).toBe(409);
    expect((compete.body as { error: { code: string; retryable: boolean } }).error).toMatchObject({
      code: "ALREADY_CLAIMED",
      retryable: false,
    });
  });

  it("handles STOP_NOT_FOUND and publishes OutreachStateChanged events on inline and asyncRepair routes", async () => {
    const published: Array<{ eventId: string; type: string }> = [];
    const { resolve, meta } = createTestHarness();
    const metaWithBus = {
      ...meta,
      eventBusConfigured: true,
      publishOutreachEvent: async (ev: { eventId: string; type: string }) => {
        published.push({ eventId: ev.eventId, type: ev.type });
        return { eventId: `eb_${ev.eventId}`, busName: "default" };
      },
    };

    const initial = await routeApiRequest(
      { method: "POST", path: `/operations/${OPERATION_ID}/plans`, rawBody: "{}" },
      resolve,
      metaWithBus,
    );
    const board0 = (
      initial.body as { board: { plan: { runs: Array<{ stops: Array<{ stopId: string }> }> } } }
    ).board;
    const targetStopId = board0.plan.runs.find((r) => r.stops.length > 0)!.stops[0]!.stopId;

    // Inline STOP_NOT_FOUND applies event AND emits EventBridge fanout
    const nfRes = await routeApiRequest(
      {
        method: "POST",
        path: `/operations/${OPERATION_ID}/events`,
        rawBody: JSON.stringify({
          eventId: "evt_nf_api_1",
          type: "STOP_NOT_FOUND",
          payload: { stopId: targetStopId },
          autoReplan: true,
        }),
      },
      resolve,
      metaWithBus,
    );
    expect(nfRes.statusCode).toBe(200);
    expect(published).toHaveLength(1);
    expect(published[0]).toEqual({ eventId: "evt_nf_api_1", type: "STOP_NOT_FOUND" });
    const nfBoard = (
      nfRes.body as {
        board: {
          plan: { runs: Array<{ stops: Array<{ stopId: string; status: string }> }> };
          log: Array<{ type: string }>;
        };
      }
    ).board;
    expect(
      nfBoard.plan.runs.some((r) =>
        r.stops.some((s) => s.stopId === targetStopId && s.status === "NOT_FOUND"),
      ),
    ).toBe(true);
    expect(nfBoard.log.some((l) => l.type === "EVENT_PUBLISHED")).toBe(true);

    // asyncRepair=true queues onto EventBridge (202) without mutating store synchronously
    const asyncRes = await routeApiRequest(
      {
        method: "POST",
        path: `/operations/${OPERATION_ID}/events`,
        rawBody: JSON.stringify({
          eventId: "evt_async_1",
          type: "VOLUNTEER_UNAVAILABLE",
          payload: { teamId: "team_2" },
          asyncRepair: true,
        }),
      },
      resolve,
      metaWithBus,
    );
    expect(asyncRes.statusCode).toBe(202);
    expect((asyncRes.body as { status: string }).status).toBe("QUEUED_FOR_REPAIR");
    expect(published).toHaveLength(2);
    const asyncBoard = (
      asyncRes.body as { board: { teams: Array<{ teamId: string; status: string }> } }
    ).board;
    expect(asyncBoard.teams.find((t) => t.teamId === "team_2")?.status).toBe("AVAILABLE");
  });
});
