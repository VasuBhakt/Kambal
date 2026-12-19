import { useCallback, useEffect, useMemo, useState } from "react";
import { api, loadSavedApiBase, saveApiBase } from "./api";
import { RoutePlot } from "./components/RoutePlot";
import type { BoardResponse, LogEntry, ReportTag, SimulateResponse } from "./types";

type Tab = "dispatch" | "crew" | "report" | "journal";
type Theme = "light" | "dark";

const ALL_TAGS: ReportTag[] = [
  "elderly",
  "with_child",
  "mobility_support",
  "no_blanket",
  "other_vulnerability",
];

const TAG_LABELS: Record<ReportTag, string> = {
  elderly: "Elderly",
  with_child: "With child",
  mobility_support: "Needs mobility help",
  no_blanket: "No blanket",
  other_vulnerability: "Vulnerable",
};

const CREW_NAMES: Record<string, string> = {
  team_1: "Crew 1 · Central Van",
  team_2: "Crew 2 · Central Van",
  team_3: "Crew 3 · South Van",
};

const KOLKATA_ZONES = [
  { name: "Kalighat", lat: 22.5204, lng: 88.3422 },
  { name: "Ballygunge", lat: 22.528, lng: 88.3659 },
  { name: "Park Circus", lat: 22.5431, lng: 88.3657 },
  { name: "College Street", lat: 22.5765, lng: 88.3637 },
  { name: "Jadavpur", lat: 22.4989, lng: 88.3714 },
  { name: "Sealdah area", lat: 22.56752, lng: 88.37002 },
  { name: "Park Street", lat: 22.55352, lng: 88.35232 },
];

const crewName = (id: string) => CREW_NAMES[id] ?? id;
const depotName = (id: string) =>
  id === "depot_central" ? "Central Depot" : id === "depot_south" ? "South Depot" : id;

function waitingReason(reason: string): string {
  switch (reason) {
    case "TEAM_CAPACITY_EXCEEDED":
      return "Active vans are full for this round";
    case "INSUFFICIENT_DEPOT_STOCK":
      return "Depot has no unallocated blankets left";
    case "NO_AVAILABLE_TEAM":
      return "No active crew on shift right now";
    case "SHIFT_END_CONSTRAINT":
      return "Too far to reach before shift ends";
    case "NEEDS_COORDINATOR_REVIEW":
      return "Waiting for coordinator confirmation";
    default:
      return "Could not fit into current routes";
  }
}

function journalLine(entry: LogEntry, labelFor: (id: string) => string): string {
  const m = entry.message;
  if (entry.type === "PLAN_COMMITTED") {
    const v = m.match(/version=(v\d+)/)?.[1] ?? "";
    return `Updated routes (${v}) sent out to active crews.`;
  }
  if (entry.type === "PLAN_REJECTED_STALE") {
    return "A crew change happened mid-calculation — outdated draft was discarded safely before recalculating.";
  }
  if (entry.type === "EVENT_DUPLICATE") {
    return "Repeated delivery confirmation was ignored automatically so blankets aren’t deducted twice.";
  }
  if (entry.type === "EVENT_APPLIED") {
    if (m.includes("STOP_DONE")) return "A crew confirmed blankets were delivered at a stop.";
    if (m.includes("VOLUNTEER_UNAVAILABLE")) return "A volunteer crew went off-shift.";
    if (m.includes("VOLUNTEER_AVAILABLE")) return "A volunteer crew returned to active duty.";
    if (m.includes("STOCK_CHANGED")) return "Depot blanket count was updated.";
    if (m.includes("REPORT_SUBMITTED")) {
      const id = m.match(/->\s*(need_\S+)/)?.[1];
      return `New street sighting added for ${id ? labelFor(id) : "a location"}.`;
    }
    if (m.includes("NEED_REVIEWED")) return "Coordinator updated location priority or status.";
  }
  if (entry.type === "PLAN_DIFF") return `Summary: ${m}`;
  return m;
}

const FLAKES = Array.from({ length: 24 }, (_, i) => ({
  id: i,
  left: `${(i * 4.3 + (i % 3) * 2.1) % 98}%`,
  size: i % 4 === 0 ? 15 : i % 3 === 0 ? 11 : 8,
  dur: `${11 + (i % 7) * 2.2}s`,
  delay: `${-((i * 1.7) % 14)}s`,
  sway: `${i % 2 === 0 ? 18 : -22}px`,
  glyph: i % 5 === 0 ? "❄" : "•",
  opacity: i % 5 === 0 ? 0.42 : 0.3,
}));

function SnowfallOverlay() {
  return (
    <div className="snow-layer" aria-hidden="true">
      {FLAKES.map((f) => (
        <span
          key={f.id}
          className="snowflake"
          style={
            {
              left: f.left,
              fontSize: f.size,
              opacity: f.opacity,
              "--dur": f.dur,
              "--delay": f.delay,
              "--sway": f.sway,
            } as React.CSSProperties
          }
        >
          {f.glyph}
        </span>
      ))}
    </div>
  );
}

function CoverageGauge({ covered, total }: { covered: number; total: number }) {
  const pct = total > 0 ? Math.round((covered / total) * 100) : 0;
  const r = 20;
  const circ = 2 * Math.PI * r;
  const offset = circ - (pct / 100) * circ;
  return (
    <div className="gauge-card">
      <svg width="50" height="50" className="gauge-ring" viewBox="0 0 50 50">
        <circle cx="25" cy="25" r={r} fill="none" stroke="var(--line-strong)" strokeWidth="5" />
        <circle
          cx="25"
          cy="25"
          r={r}
          fill="none"
          stroke="var(--good)"
          strokeWidth="5"
          strokeLinecap="round"
          strokeDasharray={circ}
          strokeDashoffset={offset}
          transform="rotate(-90 25 25)"
        />
        <text
          x="25"
          y="29"
          textAnchor="middle"
          fontSize="11.5"
          fontWeight="700"
          fill="var(--ink)"
        >
          {pct}%
        </text>
      </svg>
      <div>
        <div style={{ fontSize: 12, color: "var(--muted)" }}>Night Coverage</div>
        <div style={{ fontSize: 14, fontWeight: 600 }}>
          {covered} of {total} spots
        </div>
      </div>
    </div>
  );
}

export function App() {
  const [theme, setTheme] = useState<Theme>(() => {
    try {
      return document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
    } catch {
      return "dark";
    }
  });
  const [tab, setTab] = useState<Tab>("dispatch");
  const [apiBase, setApiBase] = useState<string>(loadSavedApiBase);
  const [board, setBoard] = useState<BoardResponse | null>(null);
  const [simResult, setSimResult] = useState<SimulateResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [autoPoll, setAutoPoll] = useState(true);
  const [selectedNeedId, setSelectedNeedId] = useState<string | null>(null);
  const [openMathId, setOpenMathId] = useState<string | null>(null);
  const [showTech, setShowTech] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);

  const [selectedTeam, setSelectedTeam] = useState("team_1");
  const [crewAutoReplan, setCrewAutoReplan] = useState(true);

  const [subKey, setSubKey] = useState(() => `sub_${Date.now()}`);
  const [areaName, setAreaName] = useState("Kalighat");
  const [lat, setLat] = useState(22.5204);
  const [lng, setLng] = useState(88.3422);
  const [headcount, setHeadcount] = useState(3);
  const [tags, setTags] = useState<ReportTag[]>(["elderly", "no_blanket"]);
  const [urgentReport, setUrgentReport] = useState(true);
  const [reportReply, setReportReply] = useState<string | null>(null);

  const toggleTheme = () => {
    const next: Theme = theme === "dark" ? "light" : "dark";
    setTheme(next);
    document.documentElement.setAttribute("data-theme", next);
    try {
      localStorage.setItem("kambal-theme", next);
    } catch {
      // ignore
    }
  };

  const refresh = useCallback(async () => {
    try {
      const next = await api.getBoard(apiBase);
      setBoard(next);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to connect to dispatch server");
    }
  }, [apiBase]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!autoPoll) return;
    const id = window.setInterval(() => void refresh(), 2500);
    return () => window.clearInterval(id);
  }, [autoPoll, refresh]);

  const needLabelMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const n of board?.needs ?? []) m.set(n.needId, n.label);
    return m;
  }, [board]);

  const labelFor = useCallback((id: string) => needLabelMap.get(id) ?? id, [needLabelMap]);

  const act = async (message: string | (() => string), fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      setFlash(typeof message === "function" ? message() : message);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Action failed");
    } finally {
      setBusy(false);
    }
  };

  const handleSimulate = () => {
    setToolsOpen(false);
    return act(
      "Field disruption scenario complete: Sealdah delivered, Crew 2 stepped off-shift mid-plan, stale draft blocked, and routes adapted.",
      async () => {
        const res = await api.simulate(apiBase);
        setSimResult(res);
        setBoard(res.board);
      },
    );
  };

  const handleReplan = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.replan(apiBase);
      setSimResult(null);
      setBoard(res.board);
      const d = res.outcome.diff;
      const changed =
        d.addedStopIds.length +
        d.movedStopIds.length +
        d.removedStopIds.length +
        d.reorderedStopIds.length;
      if (changed > 0) {
        const parts: string[] = [];
        if (d.addedStopIds.length) parts.push(`added ${d.addedStopIds.map((id) => res.board.needs.find((n) => n.needId === id)?.label ?? id).join(", ")}`);
        if (d.movedStopIds.length) parts.push(`moved ${d.movedStopIds.map((id) => res.board.needs.find((n) => n.needId === id)?.label ?? id).join(", ")}`);
        if (d.removedStopIds.length) parts.push(`waiting: ${d.removedStopIds.map((id) => res.board.needs.find((n) => n.needId === id)?.label ?? id).join(", ")}`);
        setFlash(`Routes updated (Plan v${res.outcome.committed.planVersion}): ${parts.join(" · ")}.`);
      } else if (res.board.uncovered.length > 0) {
        setFlash(
          `Checked routes (Plan v${res.outcome.committed.planVersion}) — ${res.board.uncovered.length} spot(s) remain waiting because active vans or depot stock are at full allocation. Restock a depot or bring an off-shift crew back to fit them.`,
        );
      } else {
        setFlash(`Routes verified (Plan v${res.outcome.committed.planVersion}) — all locations are covered.`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Recalculate failed");
    } finally {
      setBusy(false);
    }
  };

  const handleReset = () => {
    setToolsOpen(false);
    return act("Shift reset to starting routes (Plan v1).", async () => {
      const res = await api.reset(apiBase, true);
      setSimResult(null);
      setBoard(res.board);
    });
  };

  const sendEvent = (
    message: string,
    type: "VOLUNTEER_UNAVAILABLE" | "VOLUNTEER_AVAILABLE" | "STOP_DONE" | "STOCK_CHANGED",
    payload: Record<string, unknown>,
    autoReplan = true,
  ) =>
    act(message, async () => {
      const res = await api.sendEvent(apiBase, {
        eventId: `evt_${type.toLowerCase()}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        type,
        payload,
        autoReplan,
      });
      setSimResult(null);
      setBoard(res.board);
    });

  const handleReportSubmit = async (reuseKey: boolean) => {
    const key = reuseKey ? subKey : `sub_${Date.now()}`;
    if (!reuseKey) setSubKey(key);
    await act("Field sighting logged and routes recalculated.", async () => {
      const res = await api.submitReport(apiBase, {
        submissionKey: key,
        location: { lat, lng },
        areaName: areaName.trim() || undefined,
        headcountEstimate: headcount,
        tags,
        urgent: urgentReport,
        autoReplan: true,
      });
      setBoard(res.board);
      const assignedRun = res.board.plan?.runs.find((r) =>
        r.stops.some((s) => s.needId === res.result.needId),
      );
      const resolvedName =
        res.board.needs.find((n) => n.needId === res.result.needId)?.label ?? areaName;
      if (res.result.status === "DUPLICATE") {
        setReportReply(`Already received earlier (duplicate ignored) — linked to ${resolvedName}.`);
      } else if (assignedRun) {
        setReportReply(
          `Logged ${resolvedName} and assigned it to ${crewName(assignedRun.teamId)}!`,
        );
      } else {
        setReportReply(
          `Logged ${resolvedName} — currently in Waiting because active vans/depots are full. Restock a depot or bring a crew back on shift to assign it.`,
        );
      }
    });
  };

  const totalPeople = board?.needs.reduce((acc, n) => acc + n.headcountEstimate, 0) ?? 0;
  const totalReports = board?.needs.reduce((acc, n) => acc + n.reportIds.length, 0) ?? 0;
  const reachedNeeds =
    board?.needs.filter((n) => n.fulfillmentStatus === "COMPLETED").length ?? 0;
  const coveredNeeds = board?.plan?.runs.reduce((acc, r) => acc + r.stops.length, 0) ?? 0;
  const totalBlankets = board?.depots.reduce((acc, d) => acc + d.availableBlankets, 0) ?? 0;
  const activeCrews = board?.teams.filter((t) => t.status === "AVAILABLE").length ?? 0;

  return (
    <>
      <SnowfallOverlay />
      <header className="topbar">
        <div className="topbar-inner">
          <button type="button" className="brand" onClick={() => setTab("dispatch")}>
            <span className="lantern-badge">K</span>
            <span>
              <span className="brand-title">Kambal</span>
              <span className="brand-sub">
                <span className="beacon" /> Cold-Wave Outreach Dispatch
              </span>
            </span>
          </button>

          <nav className="nav-pills" aria-label="Workspace">
            {(
              [
                ["dispatch", "Live Dispatch"],
                ["crew", "Volunteer Run"],
                ["report", "Report Sighting"],
                ["journal", "Shift Log"],
              ] as [Tab, string][]
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                className={`nav-pill ${tab === id ? "active" : ""}`}
                onClick={() => setTab(id)}
              >
                {label}
              </button>
            ))}
          </nav>

          <div className="topbar-right">
            <button
              type="button"
              className="icon-toggle"
              onClick={toggleTheme}
              title={`Switch to ${theme === "dark" ? "daylight" : "night shift"} theme`}
              aria-label="Toggle theme"
            >
              {theme === "dark" ? "☀" : "☾"}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setToolsOpen((o) => !o)}
            >
              Shift Tools ▾
            </button>
            {toolsOpen && (
              <div className="menu-popover">
                <div className="menu-popover-title">Scenario &amp; Reset</div>
                <button
                  type="button"
                  className="btn btn-sm btn-warm"
                  disabled={busy}
                  onClick={handleSimulate}
                >
                  Simulate Mid-Plan Disruption
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={busy}
                  onClick={handleReset}
                >
                  Reset to Starting Shift
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      <main className="shell">
        {busy && <div className="sim-progress" aria-label="Updating routes" />}

        {error && (
          <div className="alert alert-danger">
            <strong>Cannot reach dispatch server:</strong> {error}{" "}
            <button
              type="button"
              className="btn btn-sm"
              style={{ marginLeft: 8 }}
              onClick={() => setTab("journal")}
            >
              Check Server Settings ({apiBase})
            </button>
          </div>
        )}
        {flash && !error && <div className="alert alert-good">{flash}</div>}

        {/* TAB 1: LIVE DISPATCH */}
        {tab === "dispatch" && (
          <>
            <section className="brief-hero anim-in">
              <div>
                <p className="eyebrow">
                  <span className="beacon" /> Kolkata Night Operations · Active Shift
                </p>
                <h1 className="brief-title">
                  Coordinating tonight’s <em>blanket outreach</em> across the city.
                </h1>
                <p className="brief-sub">
                  {totalReports} field sightings merged into{" "}
                  <strong>{board?.needs.length ?? 0} zones</strong> (~{totalPeople} people).
                  Duplicate sightings strengthen priority without inflating blanket counts.
                </p>
              </div>

              <div className="hero-right">
                <CoverageGauge covered={coveredNeeds} total={board?.needs.length ?? 0} />
                <div className="brief-actions">
                  <button
                    type="button"
                    className="btn btn-warm"
                    onClick={() => setTab("report")}
                  >
                    + Log Sighting
                  </button>
                  <button type="button" className="btn" disabled={busy} onClick={handleReplan}>
                    Recalculate
                  </button>
                </div>
              </div>
            </section>

            <section className="pulse-strip anim-in delay-1">
              <div className="pulse-tile">
                <div className="label">Spots on Active Routes</div>
                <div className="num">
                  {coveredNeeds} / {board?.needs.length ?? 0}
                </div>
                <div className="hint">
                  {reachedNeeds} delivered · {board?.uncovered.length ?? 0} waiting
                </div>
              </div>
              <div className="pulse-tile">
                <div className="label">Blankets at Depots</div>
                <div className="num">{totalBlankets}</div>
                <div className="hint">
                  {(board?.depots ?? [])
                    .map((d) => `${depotName(d.depotId).replace(" Depot", "")}: ${d.availableBlankets}`)
                    .join(" · ") || "—"}
                </div>
              </div>
              <div className="pulse-tile">
                <div className="label">Crews on the Road</div>
                <div className="num">
                  {activeCrews} / {board?.teams.length ?? 0}
                </div>
                <div className="hint">
                  {activeCrews === board?.teams.length
                    ? "All crews on shift"
                    : "Bring off-shift crew back anytime"}
                </div>
              </div>
              <div className="pulse-tile">
                <div className="label">Dispatch Version</div>
                <div className="num">
                  {board?.currentPlanVersion ? `Plan v${board.currentPlanVersion}` : "—"}
                </div>
                <div className="hint">{autoPoll ? "Live sync every 2.5s" : "Sync paused"}</div>
              </div>
            </section>

            {(simResult || board?.latestDiff) && board && (
              <div className="story-card anim-in delay-2">
                <div>
                  <strong>Latest dispatch update (Plan v{board.currentPlanVersion}):</strong>{" "}
                  <span style={{ color: "var(--ink-2)" }}>
                    {board.latestDiff?.movedStopIds.length
                      ? `${board.latestDiff.movedStopIds.map(labelFor).join(", ")} shifted to an active van.`
                      : board.latestDiff?.addedStopIds.length
                        ? `Added ${board.latestDiff.addedStopIds.map(labelFor).join(", ")} to active routes.`
                        : "Active routes are balanced."}
                    {board.latestDiff?.removedStopIds.length
                      ? ` ${board.latestDiff.removedStopIds.map(labelFor).join(", ")} moved to waiting list.`
                      : ""}
                  </span>
                </div>
                <div className="story-beats">
                  {simResult ? (
                    <>
                      <span className="tag tag-good">1. Delivery locked</span>
                      <span className="tag tag-warn">
                        2. Stale draft v{simResult.repair.rejected[0]?.planVersion ?? "?"} stopped
                      </span>
                      <span className="tag tag-sky">
                        3. Plan v{simResult.repair.committed.planVersion} live
                      </span>
                    </>
                  ) : (
                    <span className="tag tag-good">
                      {board.latestDiff?.metrics.completedStopsPreserved ?? reachedNeeds} completed
                      delivery preserved
                    </span>
                  )}
                </div>
              </div>
            )}

            {board && (
              <div className="workspace anim-in delay-3">
                {/* Left Column */}
                <div className="stack">
                  <section className="card">
                    <div className="card-head">
                      <h2>Crews &amp; Route Journeys</h2>
                      <span className="tag">
                        <span className="beacon" /> {activeCrews} active
                      </span>
                    </div>

                    {board.teams.map((team) => {
                      const run = board.plan?.runs.find((r) => r.teamId === team.teamId);
                      const load = (run?.stops ?? [])
                        .filter((s) => s.status !== "DONE")
                        .reduce((a, s) => a + s.blanketsToDeliver, 0);
                      const pct = Math.min(
                        100,
                        Math.round((load / Math.max(1, team.vehicleCapacityBlankets)) * 100),
                      );
                      const active = team.status === "AVAILABLE";
                      const firstOpenIdx = (run?.stops ?? []).findIndex((s) => s.status !== "DONE");

                      return (
                        <div key={team.teamId} className="crew-box">
                          <div className="card-head" style={{ marginBottom: 4 }}>
                            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                              <strong>{crewName(team.teamId)}</strong>
                              <span className={`tag ${active ? "tag-good" : "tag-warn"}`}>
                                {active ? "On Shift" : "Off Shift"}
                              </span>
                            </div>

                            {active ? (
                              <button
                                type="button"
                                className="btn btn-sm"
                                disabled={busy}
                                onClick={() =>
                                  sendEvent(
                                    `${crewName(team.teamId)} went off-shift and stops were reassigned.`,
                                    "VOLUNTEER_UNAVAILABLE",
                                    { teamId: team.teamId },
                                  )
                                }
                              >
                                Mark Off-Shift
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="btn btn-sm btn-warm"
                                disabled={busy}
                                onClick={() =>
                                  sendEvent(
                                    `${crewName(team.teamId)} is back on shift and routes updated.`,
                                    "VOLUNTEER_AVAILABLE",
                                    { teamId: team.teamId },
                                  )
                                }
                              >
                                Bring Back
                              </button>
                            )}
                          </div>

                          <div
                            style={{
                              display: "flex",
                              justifyContent: "space-between",
                              fontSize: 12,
                              color: "var(--muted)",
                            }}
                          >
                            <span>
                              Van load: {load} / {team.vehicleCapacityBlankets} blankets ·{" "}
                              {depotName(team.startDepotId)}
                            </span>
                            <span>
                              {run && run.stops.some((s) => s.status !== "DONE")
                                ? `~${run.estimatedTravelMinutes} min drive`
                                : "Idle"}
                            </span>
                          </div>
                          <div className="meter">
                            <div className="meter-fill" style={{ width: `${pct}%` }} />
                          </div>

                          {run && run.stops.length > 0 ? (
                            <div className="journey">
                              {run.stops.map((s, idx) => {
                                const isDone = s.status === "DONE";
                                const isNext = !isDone && idx === firstOpenIdx;
                                return (
                                  <div key={s.stopId} className="journey-stop">
                                    <span
                                      className={`journey-node ${
                                        isDone ? "done" : isNext ? "next" : ""
                                      }`}
                                    />
                                    <div>
                                      <strong>
                                        {s.sequence}. {labelFor(s.needId)}
                                      </strong>
                                      <div style={{ fontSize: 12, color: "var(--muted)" }}>
                                        {s.blanketsToDeliver} blankets
                                        {isNext ? " · Next stop" : ""}
                                      </div>
                                    </div>
                                    {isDone ? (
                                      <span className="tag tag-good">✓ Delivered</span>
                                    ) : (
                                      <button
                                        type="button"
                                        className="btn btn-sm"
                                        disabled={busy}
                                        onClick={() =>
                                          sendEvent(
                                            `Delivered ${s.blanketsToDeliver} blankets at ${labelFor(s.needId)}.`,
                                            "STOP_DONE",
                                            { stopId: s.stopId },
                                          )
                                        }
                                      >
                                        Mark Reached
                                      </button>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          ) : (
                            <div style={{ fontSize: 13, color: "var(--muted)" }}>
                              {active
                                ? "No stops assigned on this round."
                                : "Off shift — completed deliveries stay saved."}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </section>

                  <section className="card">
                    <div className="card-head">
                      <h3>Supplies at Depots</h3>
                      <span className="tag">Shared stock</span>
                    </div>
                    <div className="depot-grid">
                      {board.depots.map((d) => (
                        <div key={d.depotId} className="depot-item">
                          <div
                            style={{
                              display: "flex",
                              justifyContent: "space-between",
                              alignItems: "center",
                              marginBottom: 10,
                            }}
                          >
                            <strong>{depotName(d.depotId)}</strong>
                            <span className="tag">{d.availableBlankets} blankets</span>
                          </div>
                          <div style={{ display: "flex", gap: 8 }}>
                            <button
                              type="button"
                              className="btn btn-sm"
                              disabled={busy || d.availableBlankets === 0}
                              onClick={() =>
                                sendEvent(
                                  `Removed 2 blankets from ${depotName(d.depotId)}.`,
                                  "STOCK_CHANGED",
                                  {
                                    depotId: d.depotId,
                                    availableBlankets: Math.max(0, d.availableBlankets - 2),
                                  },
                                )
                              }
                            >
                              -2 blankets
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm"
                              disabled={busy}
                              onClick={() =>
                                sendEvent(
                                  `Restocked 5 blankets at ${depotName(d.depotId)}.`,
                                  "STOCK_CHANGED",
                                  {
                                    depotId: d.depotId,
                                    availableBlankets: d.availableBlankets + 5,
                                  },
                                )
                              }
                            >
                              +5 restock
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </section>

                  <section className="card">
                    <div className="card-head">
                      <h3>Still Waiting ({board.uncovered.length})</h3>
                      <span className="tag">Needs capacity or stock</span>
                    </div>
                    {board.uncovered.length === 0 ? (
                      <p style={{ margin: 0, fontSize: 13.5, color: "var(--muted)" }}>
                        Every verified spot is covered on this round.
                      </p>
                    ) : (
                      board.uncovered.map((u) => (
                        <div key={u.needId} className="stop-row">
                          <div>
                            <strong>{u.label}</strong>
                            <div style={{ fontSize: 12.5, color: "var(--ink-2)" }}>
                              {waitingReason(u.reason)}
                            </div>
                          </div>
                          <button
                            type="button"
                            className="btn btn-sm"
                            disabled={busy}
                            onClick={() =>
                              act(`Prioritized ${u.label} and recalculated routes.`, async () => {
                                const res = await api.reviewNeed(apiBase, u.needId, "PRIORITIZE");
                                setBoard(res.board);
                              })
                            }
                          >
                            Prioritize
                          </button>
                        </div>
                      ))
                    )}
                  </section>
                </div>

                {/* Right Column */}
                <div className="stack">
                  <RoutePlot
                    needs={board.needs}
                    depots={board.depots}
                    plan={board.plan}
                    selectedNeedId={selectedNeedId}
                    onSelectNeed={setSelectedNeedId}
                  />

                  <section className="card">
                    <div className="card-head">
                      <h3>People Waiting — Priority Order</h3>
                      <span className="tag">Max headcount per spot</span>
                    </div>

                    {board.needs.map((n) => {
                      const highlighted = selectedNeedId === n.needId;
                      const showMath = openMathId === n.needId;
                      const urgent =
                        n.priorityScore >= 5
                          ? { text: "Urgent", cls: "tag-danger" }
                          : n.priorityScore >= 3.8
                            ? { text: "High", cls: "tag-warn" }
                            : { text: "Standard", cls: "tag" };

                      return (
                        <div
                          key={n.needId}
                          className={`need-card ${highlighted ? "highlighted" : ""}`}
                          onClick={() => setSelectedNeedId(highlighted ? null : n.needId)}
                          style={{ cursor: "pointer" }}
                        >
                          <div className="need-head">
                            <div>
                              <strong>{n.label}</strong>{" "}
                              <span className={`tag ${urgent.cls}`} style={{ marginLeft: 4 }}>
                                {urgent.text}
                              </span>
                              {n.fulfillmentStatus === "COMPLETED" && (
                                <span className="tag tag-good" style={{ marginLeft: 4 }}>
                                  Reached
                                </span>
                              )}
                              {n.reviewStatus === "DISMISSED" && (
                                <span className="tag tag-warn" style={{ marginLeft: 4 }}>
                                  Skipped
                                </span>
                              )}
                            </div>

                            <div
                              style={{ display: "flex", gap: 6 }}
                              onClick={(e) => e.stopPropagation()}
                            >
                              <button
                                type="button"
                                className="btn btn-sm"
                                onClick={() => setOpenMathId(showMath ? null : n.needId)}
                              >
                                {showMath ? "Hide" : "Why?"}
                              </button>
                              {n.reviewStatus !== "DISMISSED" ? (
                                <button
                                  type="button"
                                  className="btn btn-sm"
                                  disabled={busy}
                                  onClick={() =>
                                    act(`Skipped ${n.label} and updated routes.`, async () => {
                                      const res = await api.reviewNeed(apiBase, n.needId, "DISMISS");
                                      setBoard(res.board);
                                    })
                                  }
                                >
                                  Skip
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  className="btn btn-sm btn-warm"
                                  disabled={busy}
                                  onClick={() =>
                                    act(`Restored ${n.label} and updated routes.`, async () => {
                                      const res = await api.reviewNeed(apiBase, n.needId, "VERIFY");
                                      setBoard(res.board);
                                    })
                                  }
                                >
                                  Restore
                                </button>
                              )}
                            </div>
                          </div>

                          <div style={{ fontSize: 12.5, color: "var(--ink-2)", marginTop: 4 }}>
                            <strong>{n.blanketsRequired} blankets</strong> ({n.reportIds.length}{" "}
                            sighting{n.reportIds.length === 1 ? "" : "s"} merged)
                            {n.tags.length > 0 && ` · ${n.tags.map((t) => TAG_LABELS[t]).join(", ")}`}
                          </div>

                          {showMath && (
                            <div
                              className="anim-in"
                              onClick={(e) => e.stopPropagation()}
                              style={{
                                marginTop: 8,
                                padding: "8px 10px",
                                borderRadius: 9,
                                background: "var(--surface-2)",
                                fontSize: 12,
                                color: "var(--ink-2)",
                              }}
                            >
                              Priority score <strong>{n.priorityScore.toFixed(2)}</strong> =
                              vulnerability ({n.priorityBreakdown.vulnerability?.toFixed(1)}) ×
                              corroboration ({n.priorityBreakdown.corroboration?.toFixed(2)}) × wait
                              time ({n.priorityBreakdown.ageFactor?.toFixed(2)}) × cold factor (
                              {n.priorityBreakdown.coldFactor?.toFixed(1)}). Triage heuristic—not
                              medical triage.
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </section>
                </div>
              </div>
            )}
          </>
        )}

        {/* TAB 2: VOLUNTEER RUN */}
        {tab === "crew" && board && (
          <section className="card anim-in" style={{ maxWidth: 540 }}>
            <div className="card-head">
              <div>
                <p className="eyebrow">For Drivers &amp; Walkers</p>
                <h2 style={{ margin: 0, fontSize: 20 }}>Your Blanket Run</h2>
              </div>
              <select
                value={selectedTeam}
                onChange={(e) => setSelectedTeam(e.target.value)}
                style={{
                  background: "var(--ground)",
                  border: "1px solid var(--line-strong)",
                  color: "var(--ink)",
                  padding: "7px 11px",
                  borderRadius: 9,
                  fontFamily: "inherit",
                }}
              >
                {board.teams.map((t) => (
                  <option key={t.teamId} value={t.teamId}>
                    {crewName(t.teamId)} ({t.status === "AVAILABLE" ? "On Shift" : "Off Shift"})
                  </option>
                ))}
              </select>
            </div>

            <label
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                fontSize: 13,
                color: "var(--ink-2)",
                marginBottom: 14,
              }}
            >
              <input
                type="checkbox"
                checked={crewAutoReplan}
                onChange={(e) => setCrewAutoReplan(e.target.checked)}
              />
              Automatically update remaining routes after each delivery
            </label>

            {(() => {
              const team = board.teams.find((t) => t.teamId === selectedTeam);
              const run = board.plan?.runs.find((r) => r.teamId === selectedTeam);
              if (!run || run.stops.length === 0) {
                return (
                  <p style={{ color: "var(--muted)", margin: 0 }}>
                    {team?.status === "UNAVAILABLE"
                      ? `${crewName(selectedTeam)} is currently off-shift.`
                      : `No stops assigned to ${crewName(selectedTeam)} right now.`}
                  </p>
                );
              }
              return (
                <div className="journey">
                  {run.stops.map((s) => {
                    const isDone = s.status === "DONE";
                    return (
                      <div key={s.stopId} className="journey-stop">
                        <span className={`journey-node ${isDone ? "done" : "next"}`} />
                        <div>
                          <strong>
                            Stop {s.sequence}: {labelFor(s.needId)}
                          </strong>
                          <div style={{ fontSize: 12.5, color: "var(--muted)" }}>
                            Hand out {s.blanketsToDeliver} blankets
                          </div>
                        </div>
                        {isDone ? (
                          <span className="tag tag-good">✓ Delivered</span>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-warm btn-sm"
                            disabled={busy}
                            onClick={() =>
                              sendEvent(
                                `Marked ${labelFor(s.needId)} reached.`,
                                "STOP_DONE",
                                { stopId: s.stopId },
                                crewAutoReplan,
                              )
                            }
                          >
                            Arrived &amp; Delivered
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            })()}
          </section>
        )}

        {/* TAB 3: REPORT SIGHTING */}
        {tab === "report" && (
          <section className="card form-wrap anim-in">
            <div className="card-head">
              <div>
                <p className="eyebrow">Community &amp; Field Intake</p>
                <h2 style={{ margin: 0, fontSize: 20 }}>Log a Cold-Weather Sighting</h2>
              </div>
              <span className="tag">Anonymous · No sign-up</span>
            </div>
            <p style={{ marginTop: 0, fontSize: 13.5, color: "var(--ink-2)" }}>
              Report people sleeping rough without blankets. Reports within 50m merge into the same
              zone automatically so crews aren’t dispatched twice.
            </p>

            <div className="field">
              <label>Neighborhood / Landmark Name</label>
              <input
                value={areaName}
                placeholder="e.g. Kalighat Temple Gate, Park Circus..."
                onChange={(e) => setAreaName(e.target.value)}
              />
            </div>

            <div className="field">
              <label>Kolkata Neighborhood Quick-Select</label>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                {KOLKATA_ZONES.map((z) => (
                  <button
                    key={z.name}
                    type="button"
                    className={`btn btn-sm ${areaName === z.name ? "btn-warm" : ""}`}
                    onClick={() => {
                      setAreaName(z.name);
                      setLat(z.lat);
                      setLng(z.lng);
                    }}
                  >
                    {z.name}
                  </button>
                ))}
              </div>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <div className="field">
                <label>Approximate Latitude</label>
                <input
                  type="number"
                  step="0.0001"
                  value={lat}
                  onChange={(e) => setLat(Number(e.target.value))}
                />
              </div>
              <div className="field">
                <label>Approximate Longitude</label>
                <input
                  type="number"
                  step="0.0001"
                  value={lng}
                  onChange={(e) => setLng(Number(e.target.value))}
                />
              </div>
            </div>

            <div className="field">
              <label>Estimated people needing blankets</label>
              <input
                type="number"
                min={1}
                max={20}
                value={headcount}
                onChange={(e) => setHeadcount(Number(e.target.value))}
              />
            </div>

            <div className="field">
              <label>Observed situation</label>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                {ALL_TAGS.map((t) => {
                  const active = tags.includes(t);
                  return (
                    <button
                      key={t}
                      type="button"
                      className={`btn btn-sm ${active ? "btn-warm" : ""}`}
                      onClick={() =>
                        setTags((prev) =>
                          prev.includes(t) ? prev.filter((x) => x !== t) : [...prev, t],
                        )
                      }
                    >
                      {TAG_LABELS[t]}
                    </button>
                  );
                })}
              </div>
            </div>

            <label
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                fontSize: 13.5,
                color: "var(--ink-2)",
                marginBottom: 14,
              }}
            >
              <input
                type="checkbox"
                checked={urgentReport}
                onChange={(e) => setUrgentReport(e.target.checked)}
              />
              Mark as urgent (exposed for hours — prioritize ahead of lower-urgency stops)
            </label>

            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 6 }}>
              <button
                type="button"
                className="btn btn-warm"
                disabled={busy}
                onClick={() => handleReportSubmit(false)}
              >
                Submit Sighting &amp; Assign
              </button>
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => handleReportSubmit(true)}
              >
                Re-send Same Submission
              </button>
            </div>

            {reportReply && (
              <div className="alert alert-good" style={{ marginTop: 14, marginBottom: 0 }}>
                {reportReply}
              </div>
            )}
          </section>
        )}

        {/* TAB 4: SHIFT LOG & SETTINGS */}
        {tab === "journal" && (
          <div className="stack anim-in">
            <section className="card">
              <div className="card-head">
                <div>
                  <p className="eyebrow">Shift Journal</p>
                  <h2 style={{ margin: 0, fontSize: 20 }}>What Happened Tonight</h2>
                </div>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setShowTech((v) => !v)}
                >
                  {showTech ? "Hide Technical Trace" : "Show Concurrency Trace"}
                </button>
              </div>

              {(board?.log ?? []).length === 0 ? (
                <p style={{ color: "var(--muted)", margin: 0 }}>No events logged yet.</p>
              ) : (
                [...(board?.log ?? [])]
                  .filter((l) => showTech || l.type !== "PLAN_CANDIDATE")
                  .reverse()
                  .map((l) => (
                    <div key={l.seq} className="stop-row">
                      <span>{journalLine(l, labelFor)}</span>
                      <span
                        className={`tag ${
                          l.type === "PLAN_REJECTED_STALE"
                            ? "tag-warn"
                            : l.type === "PLAN_COMMITTED"
                              ? "tag-good"
                              : ""
                        }`}
                      >
                        #{l.seq}
                      </span>
                    </div>
                  ))
              )}

              {showTech && board && (
                <div className="tech-drawer">
                  {[...board.log].reverse().map((l) => (
                    <div key={l.seq} className="tech-line">
                      <span style={{ color: "var(--muted)", minWidth: 28 }}>#{l.seq}</span>
                      <span style={{ color: "var(--accent)", minWidth: 165 }}>{l.type}</span>
                      <span>{l.message}</span>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="card form-wrap">
              <div className="card-head">
                <h3>Dispatch Server Settings</h3>
                <span className="tag">State rev {board?.stateRevision ?? "—"}</span>
              </div>
              <div className="field">
                <label>API Endpoint (saved in browser)</label>
                <input
                  value={apiBase}
                  onChange={(e) => {
                    setApiBase(e.target.value);
                    saveApiBase(e.target.value);
                  }}
                />
                <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 4 }}>
                  <code>http://localhost:3000</code> for SAM Local ·{" "}
                  <code>http://localhost:3001</code> for local runner.
                </div>
              </div>
              <button type="button" className="btn btn-sm" onClick={() => setAutoPoll((p) => !p)}>
                Live Sync: {autoPoll ? "On (2.5s)" : "Paused"}
              </button>
            </section>
          </div>
        )}

        <footer className="footnote">
          <span>
            Sample Kolkata outreach dataset · Travel times are straight-line estimates, not
            turn-by-turn navigation.
          </span>
          <span>Decision-support triage — human coordinators approve dispatch.</span>
        </footer>
      </main>
    </>
  );
}
