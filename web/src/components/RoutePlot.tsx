import type { BoardNeed, Depot, PlanCandidate } from "../types";

const TEAM_COLORS: Record<string, string> = {
  team_1: "#38bdf8", // Glacier sky
  team_2: "#818cf8", // Arctic indigo
  team_3: "#2dd4bf", // Aurora teal
};

interface Props {
  needs: BoardNeed[];
  depots: Depot[];
  plan: PlanCandidate | null;
  selectedNeedId: string | null;
  onSelectNeed: (needId: string | null) => void;
}

export function RoutePlot({ needs, depots, plan, selectedNeedId, onSelectNeed }: Props) {
  const allPts = [...needs.map((n) => n.location), ...depots.map((d) => d.location)];
  if (allPts.length === 0) return null;

  const lats = allPts.map((p) => p.lat);
  const lngs = allPts.map((p) => p.lng);
  const minLat = Math.min(...lats) - 0.015;
  const maxLat = Math.max(...lats) + 0.015;
  const minLng = Math.min(...lngs) - 0.018;
  const maxLng = Math.max(...lngs) + 0.018;

  const W = 540;
  const H = 330;
  const pad = 32;

  const project = (lat: number, lng: number) => {
    const x = pad + ((lng - minLng) / Math.max(0.0001, maxLng - minLng)) * (W - pad * 2);
    const y = H - pad - ((lat - minLat) / Math.max(0.0001, maxLat - minLat)) * (H - pad * 2);
    return { x, y };
  };

  const needMap = new Map(needs.map((n) => [n.needId, n]));
  const depotMap = new Map(depots.map((d) => [d.depotId, d]));
  const uncoveredSet = new Set((plan?.uncovered ?? []).map((u) => u.needId));
  const activeNeed = selectedNeedId ? needMap.get(selectedNeedId) : undefined;

  const labelPos = (label: string): { dx: number; dy: number; anchor: "start" | "end" } => {
    if (label.includes("Howrah")) return { dx: -10, dy: -8, anchor: "end" };
    if (label.includes("Esplanade")) return { dx: -10, dy: 5, anchor: "end" };
    if (label.includes("Park Street")) return { dx: 10, dy: 13, anchor: "start" };
    if (label.includes("Gariahat")) return { dx: 10, dy: 13, anchor: "start" };
    return { dx: 9, dy: 3, anchor: "start" };
  };

  return (
    <div className="card anim-in delay-1">
      <div className="card-head">
        <h3>Live Neighborhood Map</h3>
        <span className="tag">
          <span className="beacon" /> Solid = completed · Dashed = active leg
        </span>
      </div>

      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="plot-svg"
        role="img"
        aria-label="Neighborhood route map"
      >
        <defs>
          <radialGradient id="mapGlow" cx="50%" cy="45%" r="58%">
            <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.11" />
            <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
          </radialGradient>
        </defs>
        <rect x="0" y="0" width={W} height={H} fill="url(#mapGlow)" />

        {[0.25, 0.5, 0.75].map((f) => (
          <g key={f} stroke="var(--line)" strokeWidth="1" opacity="0.6">
            <line x1={pad} y1={H * f} x2={W - pad} y2={H * f} />
            <line x1={W * f} y1={pad} x2={W * f} y2={H - pad} />
          </g>
        ))}

        {/* Adaptive routes: solid trail for completed stops, flowing dashed line for remaining stops */}
        {(plan?.runs ?? []).map((run) => {
          const depot = depotMap.get(run.depotId);
          if (!depot || run.stops.length === 0) return null;
          const color = TEAM_COLORS[run.teamId] ?? "#38bdf8";
          const depotPt = project(depot.location.lat, depot.location.lng);

          const donePts = run.stops
            .filter((s) => s.status === "DONE")
            .map((s) => needMap.get(s.needId))
            .filter((n): n is BoardNeed => Boolean(n))
            .map((n) => project(n.location.lat, n.location.lng));

          const openPts = run.stops
            .filter((s) => s.status !== "DONE")
            .map((s) => needMap.get(s.needId))
            .filter((n): n is BoardNeed => Boolean(n))
            .map((n) => project(n.location.lat, n.location.lng));

          const completedPath = donePts.length > 0 ? [depotPt, ...donePts] : [];
          const crewPos = donePts.length > 0 ? donePts[donePts.length - 1]! : depotPt;
          const remainingPath = openPts.length > 0 ? [crewPos, ...openPts] : [];

          return (
            <g key={run.runId}>
              {completedPath.length > 1 && (
                <polyline
                  points={completedPath.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ")}
                  fill="none"
                  stroke="var(--good)"
                  strokeWidth="2.4"
                  opacity="0.55"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )}

              {remainingPath.length > 1 && (
                <>
                  <polyline
                    points={remainingPath
                      .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
                      .join(" ")}
                    fill="none"
                    stroke={color}
                    strokeWidth="5.5"
                    opacity="0.14"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  <polyline
                    points={remainingPath
                      .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
                      .join(" ")}
                    fill="none"
                    stroke={color}
                    strokeWidth="2.3"
                    strokeDasharray="7 5"
                    className="route-flow"
                    strokeLinecap="round"
                  />
                </>
              )}

              {/* Live crew position ring when en route after a delivery */}
              {donePts.length > 0 && openPts.length > 0 && (
                <circle
                  cx={crewPos.x}
                  cy={crewPos.y}
                  r={9}
                  fill="none"
                  stroke={color}
                  strokeWidth="2"
                  className="pin-pulse"
                />
              )}
            </g>
          );
        })}

        {/* Need pins */}
        {needs.map((n) => {
          const p = project(n.location.lat, n.location.lng);
          const done = n.fulfillmentStatus === "COMPLETED";
          const uncovered = uncoveredSet.has(n.needId);
          const fill = done ? "var(--good)" : uncovered ? "var(--danger)" : "var(--ink)";
          const pos = labelPos(n.label);
          const selected = selectedNeedId === n.needId;
          const shouldPulse = selected || (uncovered && n.priorityScore >= 4);

          return (
            <g
              key={n.needId}
              onClick={() => onSelectNeed(selected ? null : n.needId)}
              style={{ cursor: "pointer" }}
            >
              {shouldPulse && (
                <circle
                  cx={p.x}
                  cy={p.y}
                  r={10}
                  fill="none"
                  stroke={selected ? "var(--accent)" : "var(--danger)"}
                  strokeWidth="2"
                  className="pin-pulse"
                />
              )}
              <circle
                cx={p.x}
                cy={p.y}
                r={selected ? 7.5 : 5.5}
                fill={fill}
                stroke="var(--surface-solid)"
                strokeWidth="2"
              />
              <text
                x={p.x + pos.dx}
                y={p.y + pos.dy}
                textAnchor={pos.anchor}
                fontSize="10.5"
                fontWeight={selected ? "700" : "500"}
                fill={selected ? "var(--ink)" : "var(--ink-2)"}
              >
                {n.label.replace(" area", "")}
              </text>
            </g>
          );
        })}

        {/* Depots */}
        {depots.map((d) => {
          const p = project(d.location.lat, d.location.lng);
          const isCentral = d.depotId === "depot_central";
          const name = isCentral ? "Central Depot" : "South Depot";
          return (
            <g key={d.depotId}>
              <rect
                x={p.x - 6.5}
                y={p.y - 6.5}
                width="13"
                height="13"
                rx="3.5"
                fill="var(--accent)"
                stroke="var(--surface-solid)"
                strokeWidth="2"
              />
              <text
                x={p.x + (isCentral ? -10 : 10)}
                y={p.y + (isCentral ? -11 : -9)}
                textAnchor={isCentral ? "end" : "start"}
                fontSize="10.5"
                fontWeight="700"
                fill="var(--accent)"
              >
                {name} ({d.availableBlankets})
              </text>
            </g>
          );
        })}
      </svg>

      {activeNeed && (
        <div
          className="anim-in"
          style={{
            marginTop: 10,
            padding: "9px 12px",
            borderRadius: 11,
            background: "var(--accent-soft)",
            border: "1px solid color-mix(in srgb, var(--accent) 35%, transparent)",
            fontSize: 12.5,
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 8,
          }}
        >
          <span>
            <strong>{activeNeed.label}</strong> — {activeNeed.headcountEstimate} people (
            {activeNeed.blanketsRequired} blankets) · {activeNeed.reportIds.length} report(s)
          </span>
          <button type="button" className="btn btn-sm" onClick={() => onSelectNeed(null)}>
            Clear
          </button>
        </div>
      )}

      <div className="legend">
        <span>
          <i className="dot" style={{ background: "var(--accent)" }} /> Depot
        </span>
        <span>
          <i className="dot" style={{ background: "#38bdf8" }} /> Crew 1
        </span>
        <span>
          <i className="dot" style={{ background: "#818cf8" }} /> Crew 2
        </span>
        <span>
          <i className="dot" style={{ background: "#2dd4bf" }} /> Crew 3
        </span>
        <span>
          <i className="dot" style={{ background: "var(--good)" }} /> Delivered
        </span>
        <span>
          <i className="dot" style={{ background: "var(--danger)" }} /> Waiting
        </span>
      </div>
    </div>
  );
}
