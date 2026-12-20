import { useCallback, useEffect, useMemo, useState } from "react";
import {
  api,
  DEMO_OPERATION_ID,
  geocodePlace,
  loadSavedApiBase,
  loadSavedOperationId,
  reverseGeocode,
  saveApiBase,
  saveOperationId,
  searchPlaces,
  type PlaceSuggestion,
} from "./api";
import { CityMap } from "./components/CityMap";
import type {
  BoardResponse,
  GeoPoint,
  LogEntry,
  OperationSummary,
  ReportTag,
  SimulateResponse,
} from "./types";

type Tab = "home" | "dispatch" | "crew" | "report" | "setup" | "journal";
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
    if (m.includes("DEPOT_ADDED")) return `Added depot: ${m.replace("DEPOT_ADDED ", "")}.`;
    if (m.includes("TEAM_ADDED")) return `Added volunteer crew: ${m.replace("TEAM_ADDED ", "")}.`;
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

function KambalLogo({ size = 44 }: { size?: number }) {
  const uid = `kambal-grad-${size}`;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={uid} x1="6" y1="6" x2="58" y2="58" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#38bdf8" />
          <stop offset="55%" stopColor="#0284c7" />
          <stop offset="100%" stopColor="#1e3a8a" />
        </linearGradient>
      </defs>
      <rect x="2" y="2" width="60" height="60" rx="16" fill={`url(#${uid})`} />
      <rect
        x="3.2"
        y="3.2"
        width="57.6"
        height="57.6"
        rx="14.8"
        stroke="rgba(224,242,254,0.45)"
        strokeWidth="1.5"
      />
      {/* Crystalline 6-point snowflake */}
      <g stroke="#e0f2fe" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
        <path d="M32 11v34" />
        <path d="M17.3 19.5l29.4 17" />
        <path d="M46.7 19.5l-29.4 17" />
        {/* Delicate crystal tips */}
        <path d="M28.2 14.5L32 18l3.8-3.5" />
        <path d="M18.6 24.4l4.7-1.4-.9-4.8" />
        <path d="M45.4 24.4l-4.7-1.4.9-4.8" />
        <path d="M18.6 31.6l4.7 1.4-.9 4.8" />
        <path d="M45.4 31.6l-4.7 1.4.9 4.8" />
      </g>
      <circle cx="32" cy="28" r="4.2" fill="#ffffff" />
      {/* Protective folded blanket / outreach horizon */}
      <path
        d="M14 48.5c5.2-5.4 11.4-8.2 18-8.2s12.8 2.8 18 8.2"
        stroke="#ffffff"
        strokeWidth="3.4"
        strokeLinecap="round"
      />
      <path
        d="M19 52.8c4-3.6 8.3-5.4 13-5.4s9 1.8 13 5.4"
        stroke="rgba(186,230,253,0.8)"
        strokeWidth="2.2"
        strokeLinecap="round"
      />
    </svg>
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
        <div style={{ fontSize: 12, color: "var(--muted)" }}>Coverage</div>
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
  const [tab, setTab] = useState<Tab>("home");
  const [apiBase, setApiBase] = useState<string>(loadSavedApiBase);
  const [operationId, setOperationId] = useState<string>(loadSavedOperationId);
  const [operations, setOperations] = useState<OperationSummary[]>([]);
  const [board, setBoard] = useState<BoardResponse | null>(null);
  const [simResult, setSimResult] = useState<SimulateResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [autoPoll, setAutoPoll] = useState(true);
  const [selectedNeedId, setSelectedNeedId] = useState<string | null>(null);
  const [openMathId, setOpenMathId] = useState<string | null>(null);
  const [showTech, setShowTech] = useState(false);

  // Field Crew tab
  const [selectedTeam, setSelectedTeam] = useState("");
  const [crewAutoReplan, setCrewAutoReplan] = useState(true);

  // Report Sighting tab
  const [subKey, setSubKey] = useState(() => `sub_${Date.now()}`);
  const [placeQuery, setPlaceQuery] = useState("");
  const [placeResults, setPlaceResults] = useState<PlaceSuggestion[]>([]);
  const [areaName, setAreaName] = useState("");
  const [lat, setLat] = useState(22.5646);
  const [lng, setLng] = useState(88.3515);
  const [reportFocus, setReportFocus] = useState<GeoPoint | null>(null);
  const [headcount, setHeadcount] = useState(2);
  const [tags, setTags] = useState<ReportTag[]>(["elderly", "no_blanket"]);
  const [urgentReport, setUrgentReport] = useState(true);
  const [reportReply, setReportReply] = useState<string | null>(null);

  // Setup Network tab — New City Network wizard
  const [newOpName, setNewOpName] = useState("Winter Outreach Shift");
  const [newCity, setNewCity] = useState("Bengaluru");
  const [setupFocus, setSetupFocus] = useState<GeoPoint | null>({ lat: 12.9716, lng: 77.5946 });
  const [pickedSetupPt, setPickedSetupPt] = useState<GeoPoint>({ lat: 12.9716, lng: 77.5946 });
  const [depotQuery, setDepotQuery] = useState("");
  const [depotResults, setDepotResults] = useState<PlaceSuggestion[]>([]);
  const [draftDepotName, setDraftDepotName] = useState("");
  const [draftDepotStock, setDraftDepotStock] = useState(24);
  const [draftDepots, setDraftDepots] = useState<
    Array<{ name: string; location: GeoPoint; availableBlankets: number }>
  >([]);
  const [draftTeamName, setDraftTeamName] = useState("Outreach Van 1");
  const [draftTeamCap, setDraftTeamCap] = useState(10);
  const [draftTeamShiftHrs, setDraftTeamShiftHrs] = useState(6);
  const [draftTeamDepotIdx, setDraftTeamDepotIdx] = useState(0);
  const [draftTeams, setDraftTeams] = useState<
    Array<{ name: string; depotIdx: number; vehicleCapacityBlankets: number; shiftHours: number }>
  >([{ name: "Outreach Van 1", depotIdx: 0, vehicleCapacityBlankets: 12, shiftHours: 6 }]);

  // Inline expand network on Live Dispatch
  const [showAddCrew, setShowAddCrew] = useState(false);
  const [showAddDepot, setShowAddDepot] = useState(false);
  const [addDepotQuery, setAddDepotQuery] = useState("");
  const [addDepotResults, setAddDepotResults] = useState<PlaceSuggestion[]>([]);
  const [addDepotPoint, setAddDepotPoint] = useState<GeoPoint | null>(null);
  const [addDepotName, setAddDepotName] = useState("");
  const [addDepotStock, setAddDepotStock] = useState(15);
  const [addTeamName, setAddTeamName] = useState("");
  const [addTeamDepot, setAddTeamDepot] = useState("");
  const [addTeamCap, setAddTeamCap] = useState(10);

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

  const loadOperations = useCallback(async () => {
    try {
      const res = await api.listOperations(apiBase);
      setOperations(res.operations);
    } catch {
      // ignore transient error; getBoard handles surfacing connection error
    }
  }, [apiBase]);

  const refresh = useCallback(async () => {
    try {
      const next = await api.getBoard(apiBase, operationId);
      setBoard(next);
      setError(null);
      if (next.teams.length > 0 && !next.teams.some((t) => t.teamId === selectedTeam)) {
        setSelectedTeam(next.teams[0]!.teamId);
      }
      if (next.depots.length > 0 && !next.depots.some((d) => d.depotId === addTeamDepot)) {
        setAddTeamDepot(next.depots[0]!.depotId);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to connect to dispatch server");
    }
  }, [apiBase, operationId, selectedTeam, addTeamDepot]);

  useEffect(() => {
    void loadOperations();
    void refresh();
  }, [loadOperations, refresh]);

  useEffect(() => {
    if (!autoPoll) return;
    const id = window.setInterval(() => void refresh(), 2500);
    return () => window.clearInterval(id);
  }, [autoPoll, refresh]);

  const switchOperation = (nextOpId: string) => {
    setOperationId(nextOpId);
    saveOperationId(nextOpId);
    setBoard(null);
    setSimResult(null);
    setSelectedNeedId(null);
    setFlash(null);
  };

  useEffect(() => {
    const d0 = board?.depots[0];
    if (!d0) return;
    setLat(d0.location.lat);
    setLng(d0.location.lng);
    setReportFocus(d0.location);
    setPlaceResults([]);
    setAreaName("");
  }, [board?.operationId]);

  const needLabelMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const n of board?.needs ?? []) m.set(n.needId, n.label);
    return m;
  }, [board]);

  const depotLabelMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const d of board?.depots ?? []) m.set(d.depotId, d.name || d.depotId);
    return m;
  }, [board]);

  const crewLabelMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const t of board?.teams ?? []) m.set(t.teamId, t.name || t.teamId);
    return m;
  }, [board]);

  const labelFor = useCallback((id: string) => needLabelMap.get(id) ?? id, [needLabelMap]);
  const depotName = useCallback((id: string) => depotLabelMap.get(id) ?? id, [depotLabelMap]);
  const crewName = useCallback((id: string) => crewLabelMap.get(id) ?? id, [crewLabelMap]);

  const act = async (message: string, fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      setFlash(message);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Action failed");
    } finally {
      setBusy(false);
    }
  };

  const handleSimulate = () =>
    act(
      "Sample disruption run complete on Kolkata night: Sealdah delivered, Crew 2 went off-shift mid-plan, stale draft blocked, and routes adapted.",
      async () => {
        const res = await api.simulate(apiBase, DEMO_OPERATION_ID);
        switchOperation(DEMO_OPERATION_ID);
        setSimResult(res);
        setBoard(res.board);
        setTab("dispatch");
        await loadOperations();
      },
    );

  const handleLoadSample = () =>
    act("Loaded optional Sample Night (Kolkata) with initial routes.", async () => {
      const res = await api.reset(apiBase, DEMO_OPERATION_ID, true);
      switchOperation(DEMO_OPERATION_ID);
      setBoard(res.board);
      setTab("dispatch");
      await loadOperations();
    });

  const handleReplan = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.replan(apiBase, operationId);
      setSimResult(null);
      setBoard(res.board);
      const d = res.outcome.diff;
      const changed =
        d.addedStopIds.length +
        d.movedStopIds.length +
        d.removedStopIds.length +
        d.reorderedStopIds.length;
      const resolveFromResp = (id: string) =>
        res.board.needs.find((n) => n.needId === id)?.label ?? id;
      if (changed > 0) {
        const parts: string[] = [];
        if (d.addedStopIds.length)
          parts.push(`added ${d.addedStopIds.map(resolveFromResp).join(", ")}`);
        if (d.movedStopIds.length)
          parts.push(`moved ${d.movedStopIds.map(resolveFromResp).join(", ")}`);
        if (d.removedStopIds.length)
          parts.push(`waiting: ${d.removedStopIds.map(resolveFromResp).join(", ")}`);
        setFlash(
          `Routes updated (Plan v${res.outcome.committed.planVersion}): ${parts.join(" · ")}.`,
        );
      } else if (res.board.uncovered.length > 0) {
        setFlash(
          `Checked routes (Plan v${res.outcome.committed.planVersion}) — ${res.board.uncovered.length} spot(s) remain waiting because active vans or depot stock are at full allocation. Restock a depot or add a crew under Setup Network.`,
        );
      } else {
        setFlash(
          `Routes verified (Plan v${res.outcome.committed.planVersion}) — all reported spots are covered.`,
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Recalculate failed");
    } finally {
      setBusy(false);
    }
  };

  const sendEvent = (
    message: string,
    type:
      | "VOLUNTEER_UNAVAILABLE"
      | "VOLUNTEER_AVAILABLE"
      | "STOP_DONE"
      | "STOP_NOT_FOUND"
      | "STOCK_CHANGED",
    payload: Record<string, unknown>,
    autoReplan = true,
  ) =>
    act(message, async () => {
      const res = await api.sendEvent(apiBase, operationId, {
        eventId: `evt_${type.toLowerCase()}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        type,
        payload,
        autoReplan,
      });
      setSimResult(null);
      setBoard(res.board);
    });

  const handleClaimRun = (
    teamId: string,
    runId: string,
    qty: number,
    expectedPlanVersion: number,
  ) =>
    act(
      `Reserved ${qty} blankets for ${crewName(teamId)} (Plan v${expectedPlanVersion}).`,
      async () => {
        const res = await api.claimRun(apiBase, operationId, runId, {
          claimId: `claim_${runId}_v${expectedPlanVersion}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          expectedPlanVersion,
        });
        setSimResult(null);
        setBoard(res.board);
      },
    );

  const handleGeocodeSighting = async () => {
    const results = await searchPlaces(placeQuery, board?.city);
    if (results.length === 0) {
      setPlaceResults([]);
      setError(
        `Could not find "${placeQuery}" on OpenStreetMap. Click the map directly or enter lat/lng.`,
      );
      return;
    }
    setError(null);
    setPlaceResults(results);
    const first = results[0]!;
    setLat(first.lat);
    setLng(first.lng);
    setReportFocus({ lat: first.lat, lng: first.lng });
    setAreaName(first.shortName);
  };

  const handleSelectSightingPlace = (p: PlaceSuggestion) => {
    setLat(p.lat);
    setLng(p.lng);
    setReportFocus({ lat: p.lat, lng: p.lng });
    setAreaName(p.shortName);
    setPlaceResults([]);
  };

  const handlePickSightingOnMap = async (pt: GeoPoint) => {
    setLat(pt.lat);
    setLng(pt.lng);
    setPlaceResults([]);
    const guessed = await reverseGeocode(pt.lat, pt.lng);
    if (guessed) setAreaName(guessed);
  };

  const handleSearchDepotAddress = async () => {
    const results = await searchPlaces(depotQuery, newCity);
    if (results.length === 0) {
      setDepotResults([]);
      setError(`Could not find "${depotQuery}" in ${newCity}. Click the map directly.`);
      return;
    }
    setError(null);
    setDepotResults(results);
    const first = results[0]!;
    const pt = { lat: first.lat, lng: first.lng };
    setSetupFocus(pt);
    setPickedSetupPt(pt);
    setDraftDepotName(first.shortName);
    if (!addDepotName.trim()) setAddDepotName(first.shortName);
  };

  const handleSelectDepotPlace = (p: PlaceSuggestion) => {
    const pt = { lat: p.lat, lng: p.lng };
    setSetupFocus(pt);
    setPickedSetupPt(pt);
    setDraftDepotName(p.shortName);
    setAddDepotName(p.shortName);
    setDepotResults([]);
  };

  const handlePickSetupOnMap = async (pt: GeoPoint) => {
    setPickedSetupPt(pt);
    setDepotResults([]);
    const guessed = await reverseGeocode(pt.lat, pt.lng);
    if (guessed) {
      setDraftDepotName(guessed);
      if (!addDepotName.trim()) setAddDepotName(guessed);
    }
  };

  const handleReportSubmit = async (reuseKey: boolean) => {
    const key = reuseKey ? subKey : `sub_${Date.now()}`;
    if (!reuseKey) setSubKey(key);
    await act("Field sighting logged and routes updated.", async () => {
      const res = await api.submitReport(apiBase, operationId, {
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
        res.board.needs.find((n) => n.needId === res.result.needId)?.label ??
        (areaName || "Location");
      if (res.result.status === "DUPLICATE") {
        setReportReply(`Already received earlier (duplicate ignored) — linked to ${resolvedName}.`);
      } else if (assignedRun) {
        const assignedCrew =
          res.board.teams.find((t) => t.teamId === assignedRun.teamId)?.name ?? assignedRun.teamId;
        setReportReply(`Logged ${resolvedName} and assigned it to ${assignedCrew}!`);
      } else {
        setReportReply(
          `Logged ${resolvedName} — currently in Waiting because active vans/depots are full. Restock or add a crew in Setup Network.`,
        );
      }
    });
  };

  const handleLocateNewCity = async () => {
    const found = await geocodePlace(newCity);
    if (!found) {
      setError(`Could not locate "${newCity}". Click the map directly to place depots.`);
      return;
    }
    setError(null);
    const pt = { lat: Number(found.lat.toFixed(5)), lng: Number(found.lng.toFixed(5)) };
    setSetupFocus(pt);
    setPickedSetupPt(pt);
  };

  const handleCreateOperation = () => {
    const depotsToUse =
      draftDepots.length > 0
        ? draftDepots
        : draftDepotName.trim()
          ? [
              {
                name: draftDepotName.trim(),
                location: pickedSetupPt,
                availableBlankets: draftDepotStock,
              },
            ]
          : [];
    if (depotsToUse.length === 0) {
      setError("Search an address or click the map and add at least 1 depot first.");
      return;
    }
    return act(`Created "${newOpName}" in ${newCity}.`, async () => {
      const res = await api.createOperation(apiBase, {
        operationName: newOpName.trim() || "Winter Outreach",
        city: newCity.trim() || "Custom City",
        depots: depotsToUse,
        teams: draftTeams.map((t) => ({
          name: t.name,
          startDepotId: `depot_${Math.min(t.depotIdx, depotsToUse.length - 1) + 1}`,
          vehicleCapacityBlankets: t.vehicleCapacityBlankets,
          shiftHours: t.shiftHours,
        })),
      });
      await loadOperations();
      switchOperation(res.operationId);
      setBoard(res.board);
      setTab("dispatch");
    });
  };

  const handleSearchCurrentDepot = async () => {
    const results = await searchPlaces(addDepotQuery, board?.city);
    if (results.length === 0) {
      setAddDepotResults([]);
      setError(`Could not find "${addDepotQuery}" in ${board?.city ?? "city"}.`);
      return;
    }
    setError(null);
    setAddDepotResults(results);
    const first = results[0]!;
    setAddDepotPoint({ lat: first.lat, lng: first.lng });
    if (!addDepotName.trim()) setAddDepotName(first.shortName);
  };

  const handleAddDepotToCurrent = () => {
    const loc = addDepotPoint ?? board?.depots[0]?.location;
    if (!addDepotName.trim() || !loc) {
      setError("Search an address and enter a depot name first.");
      return;
    }
    return act(`Added depot "${addDepotName.trim()}" and updated routes.`, async () => {
      const res = await api.addDepot(apiBase, operationId, {
        name: addDepotName.trim(),
        location: loc,
        availableBlankets: addDepotStock,
        autoReplan: true,
      });
      setBoard(res.board);
      setAddDepotName("");
      setAddDepotQuery("");
      setAddDepotResults([]);
      setAddDepotPoint(null);
      setShowAddDepot(false);
    });
  };

  const handleAddTeamToCurrent = () => {
    if (!addTeamName.trim() || !addTeamDepot) {
      setError("Enter a crew name and starting depot.");
      return;
    }
    return act(`Added crew "${addTeamName.trim()}" and recalculated routes.`, async () => {
      const res = await api.addTeam(apiBase, operationId, {
        name: addTeamName.trim(),
        startDepotId: addTeamDepot,
        vehicleCapacityBlankets: addTeamCap,
        shiftHours: 6,
        autoReplan: true,
      });
      setBoard(res.board);
      setAddTeamName("");
      setShowAddCrew(false);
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
          <button type="button" className="brand" onClick={() => setTab("home")}>
            <span className="lantern-badge">
              <KambalLogo size={44} />
            </span>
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
                ["home", "Home"],
                ["dispatch", "Live Dispatch"],
                ["crew", "Volunteer Run"],
                ["report", "Report Sighting"],
                ["setup", "Setup Network"],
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
            {tab !== "home" && operations.length > 0 && (
              <select
                aria-label="Active city network"
                className="op-select"
                value={operationId}
                onChange={(e) => {
                  if (e.target.value === "__NEW__") {
                    setTab("setup");
                  } else {
                    switchOperation(e.target.value);
                  }
                }}
              >
                {operations.map((op) => (
                  <option key={op.operationId} value={op.operationId}>
                    {op.city}: {op.operationName}
                    {op.isDemo ? " (Sample)" : ""}
                  </option>
                ))}
                {!operations.some((o) => o.operationId === operationId) && (
                  <option value={operationId}>{board?.operationName ?? "Active Shift"}</option>
                )}
                <option value="__NEW__">+ New City Network...</option>
              </select>
            )}

            <button
              type="button"
              className="icon-toggle"
              onClick={toggleTheme}
              title={`Switch to ${theme === "dark" ? "daylight" : "night shift"} theme`}
              aria-label="Toggle theme"
            >
              {theme === "dark" ? "☀" : "☾"}
            </button>
          </div>
        </div>
      </header>

      <main className="shell">
        {busy && <div className="sim-progress" aria-label="Updating routes" />}

        {error && (
          <div className="alert alert-danger">
            <strong>Notice:</strong> {error}{" "}
            <button
              type="button"
              className="btn btn-sm"
              style={{ marginLeft: 8 }}
              onClick={() => setTab("journal")}
            >
              Server Settings
            </button>
          </div>
        )}
        {flash && !error && <div className="alert alert-good">{flash}</div>}

        {/* LANDING PAGE (DIY NETWORK SETUP FIRST, DEMO LAST) */}
        {tab === "home" && (
          <div className="landing-wrap anim-in">
            <section className="landing-hero">
              <div>
                <div className="landing-brand-row">
                  <span className="landing-logo-halo">
                    <KambalLogo size={78} />
                  </span>
                  <div>
                    <div className="landing-wordmark">Kambal</div>
                    <p className="eyebrow" style={{ marginTop: 4, marginBottom: 0 }}>
                      <span className="beacon" /> Winter Night Outreach &amp; Relief Dispatch
                    </p>
                  </div>
                </div>

                <h1 className="landing-headline">
                  Coordinate blanket outreach across <em>your city</em> tonight.
                </h1>
                <p className="landing-lead">
                  Set up your local blanket depots and volunteer crews on a live street map, turn
                  anonymous street sightings into fair routes, and keep stock and deliveries safe
                  even when plans change mid-shift.
                </p>

                <div className="landing-cta-row">
                  <button
                    type="button"
                    className="btn btn-primary btn-hero"
                    onClick={() => setTab("setup")}
                  >
                    Plan Your City Network →
                  </button>
                  <button
                    type="button"
                    className="btn btn-hero"
                    onClick={() => setTab("dispatch")}
                  >
                    Open Live Dispatch Board
                  </button>
                  <button
                    type="button"
                    className="btn btn-hero"
                    onClick={() => setTab("report")}
                  >
                    + Log a Street Sighting
                  </button>
                </div>
              </div>

              <div className="landing-diy-card">
                <p className="eyebrow" style={{ marginBottom: 4 }}>
                  Ready For Your City
                </p>
                <strong style={{ fontSize: 16.5 }}>Start a Custom Night Shift in 3 Steps</strong>
                <ul className="landing-checklist">
                  <li>
                    <span className="landing-step-num">1</span>
                    <span>
                      <strong>Search your city &amp; place depots:</strong> Pin real addresses or
                      click the street map to set depot coordinates and blanket inventory.
                    </span>
                  </li>
                  <li>
                    <span className="landing-step-num">2</span>
                    <span>
                      <strong>Add volunteer crews:</strong> Assign each van or walking team a home
                      depot, carrying capacity, and shift window.
                    </span>
                  </li>
                  <li>
                    <span className="landing-step-num">3</span>
                    <span>
                      <strong>Dispatch &amp; claim stock safely:</strong> Crews claim their run’s
                      blankets atomically and mark stops Delivered or Not Found on the road.
                    </span>
                  </li>
                </ul>
              </div>
            </section>

            <section className="landing-pillars">
              <article className="pillar-card">
                <span className="tag tag-good">Real Geography</span>
                <h3>Any City, Real Street Coordinates</h3>
                <p>
                  No locked demo presets. Search neighbourhoods in Delhi, Bengaluru, Lucknow,
                  Mumbai, or anywhere else and watch routes cluster naturally around each depot.
                </p>
              </article>

              <article className="pillar-card">
                <span className="tag">Fair Triage</span>
                <h3>Max Headcount, Never Double-Counted</h3>
                <p>
                  Multiple volunteers spotting the same corner are grouped within 50m using maximum
                  headcount and vulnerability urgency—never summed by mistake.
                </p>
              </article>

              <article className="pillar-card">
                <span className="tag">Zero Double-Allocation</span>
                <h3>Atomic Claims &amp; Live Re-Routing</h3>
                <p>
                  Two crews cannot claim the same depot blankets twice. If a volunteer goes off-shift
                  or misses a group, reserved stock releases cleanly and remaining stops adapt.
                </p>
              </article>
            </section>

            <section className="landing-demo-footer">
              <div>
                <p className="eyebrow" style={{ marginBottom: 4 }}>
                  Optional Sample Scenario
                </p>
                <strong style={{ fontSize: 15.5 }}>
                  Want to see how a shift works before setting up your own city?
                </strong>
                <div style={{ fontSize: 13, color: "var(--muted)", marginTop: 3 }}>
                  Loads a synthetic 10-zone Kolkata winter night with pre-seeded depots, crews, and
                  disruption simulation.
                </div>
              </div>

              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={handleLoadSample}
                >
                  Open Kolkata Sample Board
                </button>
                <button
                  type="button"
                  className="btn btn-warm"
                  disabled={busy}
                  onClick={handleSimulate}
                >
                  Run Guided Disruption Walkthrough
                </button>
              </div>
            </section>
          </div>
        )}

        {/* TAB 1: LIVE DISPATCH */}
        {tab === "dispatch" && (
          <>
            <section className="brief-hero anim-in">
              <div>
                <p className="eyebrow">
                  <span className="beacon" /> {board?.city ?? "Operations"} ·{" "}
                  {board?.operationName ?? "Active Shift"}
                  {board?.isDemo ? " · Sample Dataset" : ""}
                </p>
                <h1 className="brief-title">
                  Coordinating blanket outreach across <em>{board?.city ?? "the city"}.</em>
                </h1>
                <p className="brief-sub">
                  {board && board.needs.length > 0
                    ? `${totalReports} field sighting(s) consolidated into ${board.needs.length} zones (~${totalPeople} people).`
                    : "Your network is ready. Log a street sighting to begin assigning blankets and routes."}
                </p>
              </div>

              <div className="hero-right">
                <CoverageGauge covered={coveredNeeds} total={board?.needs.length ?? 0} />
                <div className="brief-actions">
                  <button
                    type="button"
                    className="btn btn-warm"
                    onClick={() => {
                      if (board?.depots[0]) {
                        setLat(board.depots[0].location.lat);
                        setLng(board.depots[0].location.lng);
                        setReportFocus(board.depots[0].location);
                      }
                      setTab("report");
                    }}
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
                    .map((d) => `${depotName(d.depotId)}: ${d.availableBlankets}`)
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
                  {board?.currentPlanVersion ? `Plan v${board.currentPlanVersion}` : "No plan yet"}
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
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => setShowAddCrew((v) => !v)}
                      >
                        {showAddCrew ? "Close" : "+ Add Crew"}
                      </button>
                    </div>

                    {showAddCrew && (
                      <div className="crew-box anim-in" style={{ marginBottom: 12 }}>
                        <strong style={{ fontSize: 13, display: "block", marginBottom: 8 }}>
                          Add Crew to {board.operationName}
                        </strong>
                        <div style={{ display: "grid", gridTemplateColumns: "1.2fr 1fr 0.6fr auto", gap: 6 }}>
                          <input
                            placeholder="Crew name"
                            value={addTeamName}
                            onChange={(e) => setAddTeamName(e.target.value)}
                            style={{
                              background: "var(--surface-solid)",
                              border: "1px solid var(--line-strong)",
                              color: "var(--ink)",
                              padding: "6px 8px",
                              borderRadius: 8,
                            }}
                          />
                          <select
                            value={addTeamDepot}
                            onChange={(e) => setAddTeamDepot(e.target.value)}
                            style={{
                              background: "var(--surface-solid)",
                              border: "1px solid var(--line-strong)",
                              color: "var(--ink)",
                              padding: "6px 8px",
                              borderRadius: 8,
                            }}
                          >
                            {board.depots.map((d) => (
                              <option key={d.depotId} value={d.depotId}>
                                {depotName(d.depotId)}
                              </option>
                            ))}
                          </select>
                          <input
                            type="number"
                            min={1}
                            value={addTeamCap}
                            onChange={(e) => setAddTeamCap(Number(e.target.value))}
                            title="Blanket capacity"
                            style={{
                              background: "var(--surface-solid)",
                              border: "1px solid var(--line-strong)",
                              color: "var(--ink)",
                              padding: "6px 8px",
                              borderRadius: 8,
                            }}
                          />
                          <button
                            type="button"
                            className="btn btn-sm btn-warm"
                            disabled={busy}
                            onClick={handleAddTeamToCurrent}
                          >
                            Add
                          </button>
                        </div>
                      </div>
                    )}

                    {board.teams.map((team) => {
                      const run = board.plan?.runs.find((r) => r.teamId === team.teamId);
                      const load = (run?.stops ?? [])
                        .filter((s) => s.status === "OPEN" || s.status === "CLAIMED")
                        .reduce((a, s) => a + s.blanketsToDeliver, 0);
                      const pct = Math.min(
                        100,
                        Math.round((load / Math.max(1, team.vehicleCapacityBlankets)) * 100),
                      );
                      const active = team.status === "AVAILABLE";
                      const firstOpenIdx = (run?.stops ?? []).findIndex(
                        (s) => s.status === "OPEN" || s.status === "CLAIMED",
                      );

                      return (
                        <div key={team.teamId} className="crew-box">
                          <div className="card-head" style={{ marginBottom: 4 }}>
                            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                              <strong>{crewName(team.teamId)}</strong>
                              <span className={`tag ${active ? "tag-good" : "tag-warn"}`}>
                                {active ? "On Shift" : "Off Shift"}
                              </span>
                              {(() => {
                                if (!active || !run) return null;
                                const pending = run.stops.filter(
                                  (s) => s.status === "OPEN" || s.status === "CLAIMED",
                                );
                                if (pending.length === 0) return null;
                                const claimed =
                                  run.claimStatus === "CLAIMED" ||
                                  pending.every((s) => s.status === "CLAIMED");
                                const claimedQty = pending
                                  .filter((s) => s.status === "CLAIMED")
                                  .reduce((a, s) => a + s.blanketsToDeliver, 0);
                                return claimed ? (
                                  <span className="tag tag-good">
                                    ✓ Claimed · {claimedQty} reserved
                                  </span>
                                ) : null;
                              })()}
                            </div>

                            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                              {(() => {
                                if (!active || !run || !board.plan) return null;
                                const openQty = run.stops
                                  .filter((s) => s.status === "OPEN")
                                  .reduce((a, s) => a + s.blanketsToDeliver, 0);
                                const isClaimed =
                                  run.claimStatus === "CLAIMED" ||
                                  (run.stops.some(
                                    (s) => s.status === "OPEN" || s.status === "CLAIMED",
                                  ) &&
                                    openQty === 0);
                                if (isClaimed || openQty === 0) return null;
                                return (
                                  <button
                                    type="button"
                                    className="btn btn-primary btn-sm"
                                    disabled={busy}
                                    onClick={() =>
                                      handleClaimRun(
                                        team.teamId,
                                        run.runId,
                                        openQty,
                                        board.plan!.planVersion,
                                      )
                                    }
                                  >
                                    Claim Run ({openQty})
                                  </button>
                                );
                              })()}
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
                              {run &&
                              run.stops.some((s) => s.status === "OPEN" || s.status === "CLAIMED")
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
                                const isNotFound = s.status === "NOT_FOUND";
                                const isNext = !isDone && !isNotFound && idx === firstOpenIdx;
                                return (
                                  <div key={s.stopId} className="journey-stop">
                                    <span
                                      className={`journey-node ${
                                        isDone || isNotFound ? "done" : isNext ? "next" : ""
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
                                    ) : isNotFound ? (
                                      <span className="tag tag-warn">Not Found</span>
                                    ) : (
                                      <div style={{ display: "flex", gap: 6 }}>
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
                                        <button
                                          type="button"
                                          className="btn btn-sm"
                                          disabled={busy}
                                          onClick={() =>
                                            sendEvent(
                                              `Group not found at ${labelFor(s.needId)}; spot expired and routes updated.`,
                                              "STOP_NOT_FOUND",
                                              { stopId: s.stopId },
                                            )
                                          }
                                        >
                                          Not Found
                                        </button>
                                      </div>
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
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => setShowAddDepot((v) => !v)}
                      >
                        {showAddDepot ? "Close" : "+ Add Depot"}
                      </button>
                    </div>

                    {showAddDepot && (
                      <div className="crew-box anim-in" style={{ marginBottom: 12 }}>
                        <strong style={{ fontSize: 13, display: "block", marginBottom: 8 }}>
                          Add Depot in {board.city}
                        </strong>
                        <div style={{ display: "flex", gap: 6, marginBottom: 6 }}>
                          <input
                            placeholder={`Search address in ${board.city}...`}
                            value={addDepotQuery}
                            onChange={(e) => setAddDepotQuery(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                void handleSearchCurrentDepot();
                              }
                            }}
                            style={{
                              flex: 1,
                              background: "var(--surface-solid)",
                              border: "1px solid var(--line-strong)",
                              color: "var(--ink)",
                              padding: "6px 8px",
                              borderRadius: 8,
                            }}
                          />
                          <button type="button" className="btn btn-sm" onClick={handleSearchCurrentDepot}>
                            Find
                          </button>
                        </div>
                        {addDepotResults.length > 0 && (
                          <div className="addr-results" style={{ marginBottom: 8 }}>
                            {addDepotResults.map((p, idx) => (
                              <button
                                key={idx}
                                type="button"
                                className="addr-item"
                                onClick={() => {
                                  setAddDepotPoint({ lat: p.lat, lng: p.lng });
                                  setAddDepotName(p.shortName);
                                  setAddDepotResults([]);
                                }}
                              >
                                <strong>{p.shortName}</strong>
                                <small>{p.displayName}</small>
                              </button>
                            ))}
                          </div>
                        )}
                        <div style={{ display: "grid", gridTemplateColumns: "1.4fr 0.7fr auto", gap: 6 }}>
                          <input
                            placeholder="Depot name"
                            value={addDepotName}
                            onChange={(e) => setAddDepotName(e.target.value)}
                            style={{
                              background: "var(--surface-solid)",
                              border: "1px solid var(--line-strong)",
                              color: "var(--ink)",
                              padding: "6px 8px",
                              borderRadius: 8,
                            }}
                          />
                          <input
                            type="number"
                            min={0}
                            value={addDepotStock}
                            onChange={(e) => setAddDepotStock(Number(e.target.value))}
                            title="Initial blankets"
                            style={{
                              background: "var(--surface-solid)",
                              border: "1px solid var(--line-strong)",
                              color: "var(--ink)",
                              padding: "6px 8px",
                              borderRadius: 8,
                            }}
                          />
                          <button
                            type="button"
                            className="btn btn-sm btn-warm"
                            disabled={busy}
                            onClick={handleAddDepotToCurrent}
                          >
                            Save
                          </button>
                        </div>
                      </div>
                    )}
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
                            <span className="tag">
                              {d.availableBlankets} avail
                              {d.reservedBlankets > 0 ? ` · ${d.reservedBlankets} claimed` : ""}
                            </span>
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
                                const res = await api.reviewNeed(
                                  apiBase,
                                  operationId,
                                  u.needId,
                                  "PRIORITIZE",
                                );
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
                  <CityMap
                    operationId={board.operationId}
                    theme={theme}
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

                    {board.needs.length === 0 ? (
                      <p style={{ margin: 0, fontSize: 13.5, color: "var(--muted)" }}>
                        No sightings logged yet. Click <strong>+ Log Sighting</strong> to add the
                        first location.
                      </p>
                    ) : (
                      board.needs.map((n) => {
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
                                        const res = await api.reviewNeed(
                                          apiBase,
                                          operationId,
                                          n.needId,
                                          "DISMISS",
                                        );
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
                                        const res = await api.reviewNeed(
                                          apiBase,
                                          operationId,
                                          n.needId,
                                          "VERIFY",
                                        );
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
                              {n.tags.length > 0 &&
                                ` · ${n.tags.map((t) => TAG_LABELS[t]).join(", ")}`}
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
                                corroboration ({n.priorityBreakdown.corroboration?.toFixed(2)}) ×
                                wait time ({n.priorityBreakdown.ageFactor?.toFixed(2)}) × cold
                                factor ({n.priorityBreakdown.coldFactor?.toFixed(1)}).
                              </div>
                            )}
                          </div>
                        );
                      })
                    )}
                  </section>
                </div>
              </div>
            )}
          </>
        )}

        {/* TAB 2: VOLUNTEER RUN */}
        {tab === "crew" && board && (
          <section className="card anim-in" style={{ maxWidth: 560 }}>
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
              const pendingStops = run.stops.filter(
                (s) => s.status === "OPEN" || s.status === "CLAIMED",
              );
              const openQty = run.stops
                .filter((s) => s.status === "OPEN")
                .reduce((a, s) => a + s.blanketsToDeliver, 0);
              const claimedQty = pendingStops
                .filter((s) => s.status === "CLAIMED")
                .reduce((a, s) => a + s.blanketsToDeliver, 0);
              const isClaimed =
                run.claimStatus === "CLAIMED" || (pendingStops.length > 0 && openQty === 0);
              return (
                <>
                  {team?.status === "AVAILABLE" && pendingStops.length > 0 && board.plan && (
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 10,
                        marginBottom: 14,
                        flexWrap: "wrap",
                      }}
                    >
                      {isClaimed ? (
                        <span className="tag tag-good">
                          ✓ Run Claimed · {claimedQty} blankets reserved
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          disabled={busy}
                          onClick={() =>
                            handleClaimRun(
                              team.teamId,
                              run.runId,
                              openQty,
                              board.plan!.planVersion,
                            )
                          }
                        >
                          Claim Run &amp; Reserve {openQty} Blankets
                        </button>
                      )}
                    </div>
                  )}
                  <div className="journey">
                  {run.stops.map((s) => {
                    const isDone = s.status === "DONE";
                    const isNotFound = s.status === "NOT_FOUND";
                    return (
                      <div key={s.stopId} className="journey-stop">
                        <span className={`journey-node ${isDone || isNotFound ? "done" : "next"}`} />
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
                        ) : isNotFound ? (
                          <span className="tag tag-warn">Not Found</span>
                        ) : (
                          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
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
                            <button
                              type="button"
                              className="btn btn-sm"
                              disabled={busy}
                              onClick={() =>
                                sendEvent(
                                  `Group not found at ${labelFor(s.needId)}; spot expired.`,
                                  "STOP_NOT_FOUND",
                                  { stopId: s.stopId },
                                  crewAutoReplan,
                                )
                              }
                            >
                              Can&apos;t Find
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                  </div>
                </>
              );
            })()}
          </section>
        )}

        {/* TAB 3: REPORT SIGHTING (CITY-AGNOSTIC WITH REAL MAP PICKING) */}
        {tab === "report" && board && (
          <div className="workspace anim-in">
            <section className="card">
              <div className="card-head">
                <div>
                  <p className="eyebrow">Community &amp; Field Intake · {board.city}</p>
                  <h2 style={{ margin: 0, fontSize: 20 }}>Log a Cold-Weather Sighting</h2>
                </div>
                <span className="tag">Anonymous · No sign-up</span>
              </div>

              <div className="field">
                <label>Search address, station, or area (OpenStreetMap)</label>
                <div style={{ display: "flex", gap: 8 }}>
                  <input
                    value={placeQuery}
                    placeholder={`e.g. Majestic, ${board.city} or Whitefield`}
                    onChange={(e) => setPlaceQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void handleGeocodeSighting();
                      }
                    }}
                  />
                  <button type="button" className="btn" onClick={handleGeocodeSighting}>
                    Find on Map
                  </button>
                </div>
                {placeResults.length > 0 && (
                  <div className="addr-results">
                    {placeResults.map((p, idx) => (
                      <button
                        key={idx}
                        type="button"
                        className="addr-item"
                        onClick={() => handleSelectSightingPlace(p)}
                      >
                        <strong>{p.shortName}</strong>
                        <small>{p.displayName}</small>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="field">
                <label>Neighborhood / Landmark Name</label>
                <input
                  value={areaName}
                  placeholder="Auto-filled on map click, or type landmark"
                  onChange={(e) => setAreaName(e.target.value)}
                />
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
                <div className="field">
                  <label>Latitude</label>
                  <input
                    type="number"
                    step="0.0001"
                    value={lat}
                    onChange={(e) => setLat(Number(e.target.value))}
                  />
                </div>
                <div className="field">
                  <label>Longitude</label>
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

            <CityMap
              operationId={board.operationId}
              theme={theme}
              needs={board.needs}
              depots={board.depots}
              plan={board.plan}
              selectedNeedId={selectedNeedId}
              onSelectNeed={setSelectedNeedId}
              pickedPoint={{ lat, lng }}
              onPickPoint={handlePickSightingOnMap}
              focusCenter={reportFocus}
              height={460}
              title="Click Anywhere to Pin Sighting"
              subtitle="Click street map to set exact coordinates"
            />
          </div>
        )}

        {/* TAB 4: SETUP NETWORK (CREATE ANY CITY / ADD DEPOTS & CREWS) */}
        {tab === "setup" && (
          <div className="workspace anim-in">
            <div className="stack">
              <section className="card">
                <div className="card-head">
                  <div>
                    <p className="eyebrow">New City / Outreach Network</p>
                    <h2 style={{ margin: 0, fontSize: 20 }}>Launch Your Own Network</h2>
                  </div>
                </div>

                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
                  <div className="field">
                    <label>Operation / Shift Name</label>
                    <input value={newOpName} onChange={(e) => setNewOpName(e.target.value)} />
                  </div>
                  <div className="field">
                    <label>City</label>
                    <div style={{ display: "flex", gap: 6 }}>
                      <input value={newCity} onChange={(e) => setNewCity(e.target.value)} />
                      <button type="button" className="btn btn-sm" onClick={handleLocateNewCity}>
                        Locate
                      </button>
                    </div>
                  </div>
                </div>

                <div
                  style={{
                    borderTop: "1px solid var(--line)",
                    paddingTop: 12,
                    marginTop: 4,
                    marginBottom: 12,
                  }}
                >
                  <strong style={{ fontSize: 13.5 }}>
                    Depots ({draftDepots.length}) — search an address or click the map
                  </strong>
                  <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
                    <input
                      placeholder={`Search depot address in ${newCity} (e.g. Whitefield, Majestic)...`}
                      value={depotQuery}
                      onChange={(e) => setDepotQuery(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void handleSearchDepotAddress();
                        }
                      }}
                      style={{
                        flex: 1,
                        background: "var(--ground)",
                        border: "1px solid var(--line-strong)",
                        color: "var(--ink)",
                        padding: "7px 10px",
                        borderRadius: 8,
                      }}
                    />
                    <button type="button" className="btn btn-sm" onClick={handleSearchDepotAddress}>
                      Find Address
                    </button>
                  </div>
                  {depotResults.length > 0 && (
                    <div className="addr-results">
                      {depotResults.map((p, idx) => (
                        <button
                          key={idx}
                          type="button"
                          className="addr-item"
                          onClick={() => handleSelectDepotPlace(p)}
                        >
                          <strong>{p.shortName}</strong>
                          <small>{p.displayName}</small>
                        </button>
                      ))}
                    </div>
                  )}
                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: "1.4fr 0.7fr auto",
                      gap: 8,
                      marginTop: 8,
                    }}
                  >
                    <input
                      placeholder="Depot name"
                      value={draftDepotName}
                      onChange={(e) => setDraftDepotName(e.target.value)}
                      style={{
                        background: "var(--ground)",
                        border: "1px solid var(--line-strong)",
                        color: "var(--ink)",
                        padding: "7px 10px",
                        borderRadius: 8,
                      }}
                    />
                    <input
                      type="number"
                      min={0}
                      value={draftDepotStock}
                      onChange={(e) => setDraftDepotStock(Number(e.target.value))}
                      title="Blankets in stock"
                      style={{
                        background: "var(--ground)",
                        border: "1px solid var(--line-strong)",
                        color: "var(--ink)",
                        padding: "7px 10px",
                        borderRadius: 8,
                      }}
                    />
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => {
                        if (!draftDepotName.trim()) return;
                        setDraftDepots((prev) => [
                          ...prev,
                          {
                            name: draftDepotName.trim(),
                            location: pickedSetupPt,
                            availableBlankets: draftDepotStock,
                          },
                        ]);
                        setDraftDepotName("");
                      }}
                    >
                      + Add Depot
                    </button>
                  </div>
                  <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 4 }}>
                    Pinned coords: {pickedSetupPt.lat.toFixed(4)}, {pickedSetupPt.lng.toFixed(4)}
                  </div>
                  {draftDepots.map((d, idx) => (
                    <div key={idx} className="stop-row">
                      <span>
                        <strong>{d.name}</strong> · {d.availableBlankets} blankets (
                        {d.location.lat.toFixed(3)}, {d.location.lng.toFixed(3)})
                      </span>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() =>
                          setDraftDepots((prev) => prev.filter((_, i) => i !== idx))
                        }
                      >
                        Remove
                      </button>
                    </div>
                  ))}
                </div>

                <div style={{ borderTop: "1px solid var(--line)", paddingTop: 12 }}>
                  <strong style={{ fontSize: 13.5 }}>Volunteer Crews ({draftTeams.length})</strong>
                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: "1.1fr 1fr 0.6fr 0.6fr auto",
                      gap: 6,
                      marginTop: 8,
                    }}
                  >
                    <input
                      placeholder="Crew name"
                      value={draftTeamName}
                      onChange={(e) => setDraftTeamName(e.target.value)}
                      style={{
                        background: "var(--ground)",
                        border: "1px solid var(--line-strong)",
                        color: "var(--ink)",
                        padding: "7px 8px",
                        borderRadius: 8,
                      }}
                    />
                    <select
                      value={draftTeamDepotIdx}
                      onChange={(e) => setDraftTeamDepotIdx(Number(e.target.value))}
                      style={{
                        background: "var(--ground)",
                        border: "1px solid var(--line-strong)",
                        color: "var(--ink)",
                        padding: "7px 8px",
                        borderRadius: 8,
                      }}
                    >
                      {draftDepots.map((d, i) => (
                        <option key={i} value={i}>
                          {d.name}
                        </option>
                      ))}
                    </select>
                    <input
                      type="number"
                      min={1}
                      value={draftTeamCap}
                      onChange={(e) => setDraftTeamCap(Number(e.target.value))}
                      title="Van capacity (blankets)"
                      style={{
                        background: "var(--ground)",
                        border: "1px solid var(--line-strong)",
                        color: "var(--ink)",
                        padding: "7px 8px",
                        borderRadius: 8,
                      }}
                    />
                    <input
                      type="number"
                      min={1}
                      value={draftTeamShiftHrs}
                      onChange={(e) => setDraftTeamShiftHrs(Number(e.target.value))}
                      title="Shift hours"
                      style={{
                        background: "var(--ground)",
                        border: "1px solid var(--line-strong)",
                        color: "var(--ink)",
                        padding: "7px 8px",
                        borderRadius: 8,
                      }}
                    />
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => {
                        if (!draftTeamName.trim()) return;
                        setDraftTeams((prev) => [
                          ...prev,
                          {
                            name: draftTeamName.trim(),
                            depotIdx: Math.min(draftTeamDepotIdx, draftDepots.length - 1),
                            vehicleCapacityBlankets: draftTeamCap,
                            shiftHours: draftTeamShiftHrs,
                          },
                        ]);
                        setDraftTeamName("");
                      }}
                    >
                      + Add
                    </button>
                  </div>

                  {draftTeams.map((t, idx) => (
                    <div key={idx} className="stop-row">
                      <span>
                        <strong>{t.name}</strong> · from{" "}
                        {draftDepots[t.depotIdx]?.name ?? "Depot 1"} · cap{" "}
                        {t.vehicleCapacityBlankets} · {t.shiftHours}h shift
                      </span>
                      {draftTeams.length > 1 && (
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() =>
                            setDraftTeams((prev) => prev.filter((_, i) => i !== idx))
                          }
                        >
                          Remove
                        </button>
                      )}
                    </div>
                  ))}
                </div>

                <div style={{ marginTop: 14 }}>
                  <button
                    type="button"
                    className="btn btn-warm"
                    disabled={busy}
                    onClick={handleCreateOperation}
                  >
                    Launch New City Operation
                  </button>
                </div>
              </section>
            </div>

            <CityMap
              operationId={`setup_${newCity}`}
              theme={theme}
              needs={[]}
              depots={draftDepots.map((d, i) => ({
                depotId: `draft_${i}`,
                name: d.name,
                location: d.location,
                onHandBlankets: d.availableBlankets,
                reservedBlankets: 0,
                availableBlankets: d.availableBlankets,
              }))}
              plan={null}
              selectedNeedId={null}
              pickedPoint={pickedSetupPt}
              onPickPoint={handlePickSetupOnMap}
              focusCenter={setupFocus}
              height={500}
              title="Click Map to Place Depots"
              subtitle={`Centered on ${newCity} · Click anywhere for coordinates`}
            />
          </div>
        )}

        {/* TAB 5: SHIFT LOG & SETTINGS */}
        {tab === "journal" && (
          <div className="stack anim-in">
            <section className="card">
              <div className="card-head">
                <div>
                  <p className="eyebrow">Shift Journal · {board?.operationName}</p>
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
            {board?.syntheticDataNotice ??
              "Travel times are straight-line estimates, not turn-by-turn navigation."}
          </span>
          <span>Decision-support triage — human coordinators approve dispatch.</span>
        </footer>
      </main>
    </>
  );
}
