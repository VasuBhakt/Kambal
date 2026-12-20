import { useEffect, useRef } from "react";
import L from "leaflet";
import type { BoardNeed, Depot, GeoPoint, PlanCandidate } from "../types";

const TEAM_COLORS = ["#38bdf8", "#818cf8", "#2dd4bf", "#f59e0b", "#f472b6"];

interface Props {
  operationId: string;
  theme: "light" | "dark";
  needs: BoardNeed[];
  depots: Depot[];
  plan: PlanCandidate | null;
  selectedNeedId: string | null;
  onSelectNeed?: (needId: string | null) => void;
  pickedPoint?: GeoPoint | null;
  onPickPoint?: (pt: GeoPoint) => void;
  focusCenter?: GeoPoint | null;
  height?: number;
  title?: string;
  subtitle?: string;
}

export function CityMap({
  operationId,
  theme,
  needs,
  depots,
  plan,
  selectedNeedId,
  onSelectNeed,
  pickedPoint,
  onPickPoint,
  focusCenter,
  height = 370,
  title = "Live Street Map",
  subtitle = "Real coordinates · Solid = delivered · Dashed = active",
}: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileRef = useRef<L.TileLayer | null>(null);
  const layerRef = useRef<L.LayerGroup | null>(null);
  const fittedKeyRef = useRef<string | null>(null);
  const allPtsRef = useRef<L.LatLngExpression[]>([]);
  const onPickRef = useRef(onPickPoint);
  onPickRef.current = onPickPoint;

  // Initialize Leaflet map once
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const initial = focusCenter ?? depots[0]?.location ?? needs[0]?.location ?? { lat: 20.5937, lng: 78.9629 };
    const map = L.map(containerRef.current, {
      center: [initial.lat, initial.lng],
      zoom: focusCenter || depots[0] || needs[0] ? 12 : 5,
      zoomControl: true,
    });
    const layer = L.layerGroup().addTo(map);
    map.on("click", (e: L.LeafletMouseEvent) => {
      onPickRef.current?.({
        lat: Number(e.latlng.lat.toFixed(5)),
        lng: Number(e.latlng.lng.toFixed(5)),
      });
    });
    mapRef.current = map;
    layerRef.current = layer;

    const timer = window.setTimeout(() => map.invalidateSize(), 120);
    const ro = new ResizeObserver(() => map.invalidateSize());
    ro.observe(containerRef.current);

    return () => {
      window.clearTimeout(timer);
      ro.disconnect();
      map.remove();
      mapRef.current = null;
      tileRef.current = null;
      layerRef.current = null;
    };
  }, []);

  // Load standard OpenStreetMap street tiles (zero API key required)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || tileRef.current) return;
    tileRef.current = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap contributors",
      maxZoom: 19,
    }).addTo(map);
  }, []);

  // Center explicitly when user searches a city/place
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !focusCenter) return;
    map.setView([focusCenter.lat, focusCenter.lng], 13, { animate: true });
  }, [focusCenter]);

  // Render routes, depots, needs, and picked pin
  useEffect(() => {
    const map = mapRef.current;
    const layer = layerRef.current;
    if (!map || !layer) return;

    layer.clearLayers();
    const needMap = new Map(needs.map((n) => [n.needId, n]));
    const depotMap = new Map(depots.map((d) => [d.depotId, d]));
    const uncoveredSet = new Set((plan?.uncovered ?? []).map((u) => u.needId));

    // Routes
    (plan?.runs ?? []).forEach((run, idx) => {
      const depot = depotMap.get(run.depotId);
      if (!depot || run.stops.length === 0) return;
      const color = TEAM_COLORS[idx % TEAM_COLORS.length]!;
      const depotLL: L.LatLngExpression = [depot.location.lat, depot.location.lng];

      const doneLLs = run.stops
        .filter((s) => s.status === "DONE" || s.status === "NOT_FOUND")
        .map((s) => needMap.get(s.needId))
        .filter((n): n is BoardNeed => Boolean(n))
        .map((n): L.LatLngExpression => [n.location.lat, n.location.lng]);

      const openLLs = run.stops
        .filter((s) => s.status === "OPEN" || s.status === "CLAIMED")
        .map((s) => needMap.get(s.needId))
        .filter((n): n is BoardNeed => Boolean(n))
        .map((n): L.LatLngExpression => [n.location.lat, n.location.lng]);

      if (doneLLs.length > 0) {
        L.polyline([depotLL, ...doneLLs], {
          color: "#2dd4bf",
          weight: 3.5,
          opacity: 0.75,
        }).addTo(layer);
      }

      const crewPos = doneLLs.length > 0 ? doneLLs[doneLLs.length - 1]! : depotLL;
      if (openLLs.length > 0) {
        L.polyline([crewPos, ...openLLs], {
          color,
          weight: 3.2,
          opacity: 0.9,
          dashArray: "7 6",
        }).addTo(layer);
      }
    });

    // Needs
    for (const n of needs) {
      const done = n.fulfillmentStatus === "COMPLETED";
      const uncovered = uncoveredSet.has(n.needId);
      const selected = selectedNeedId === n.needId;
      const color = done ? "#2dd4bf" : uncovered ? "#fb7185" : "#38bdf8";

      const marker = L.circleMarker([n.location.lat, n.location.lng], {
        radius: selected ? 9 : 6.5,
        color: selected ? "#ffffff" : "#0f172a",
        weight: selected ? 2.5 : 1.5,
        fillColor: color,
        fillOpacity: 0.95,
      }).addTo(layer);

      marker.bindTooltip(`${n.label} (${n.blanketsRequired})`, {
        direction: "top",
        offset: [0, -6],
      });
      marker.on("click", () => onSelectNeed?.(selected ? null : n.needId));
    }

    // Depots
    for (const d of depots) {
      const name = d.name || d.depotId;
      const icon = L.divIcon({
        className: "depot-map-pin",
        html: `<div class="depot-pin-box" title="${name}">${d.availableBlankets}</div>`,
        iconSize: [26, 26],
        iconAnchor: [13, 13],
      });
      L.marker([d.location.lat, d.location.lng], { icon })
        .bindTooltip(`${name} · ${d.availableBlankets} blankets`, { direction: "top" })
        .addTo(layer);
    }

    // Picked point marker (when creating depot or sighting)
    if (pickedPoint) {
      L.circleMarker([pickedPoint.lat, pickedPoint.lng], {
        radius: 9,
        color: "#ffffff",
        weight: 2.5,
        fillColor: "#f59e0b",
        fillOpacity: 0.95,
      })
        .bindTooltip(`Selected (${pickedPoint.lat.toFixed(4)}, ${pickedPoint.lng.toFixed(4)})`)
        .addTo(layer);
    }

    // Fit bounds cleanly when operation, depots, or initial sightings change
    const pts: L.LatLngExpression[] = [
      ...depots.map((d): L.LatLngExpression => [d.location.lat, d.location.lng]),
      ...needs.map((n): L.LatLngExpression => [n.location.lat, n.location.lng]),
    ];
    allPtsRef.current = pts;
    const fitKey = `${operationId}|${depots.map((d) => `${d.location.lat.toFixed(4)},${d.location.lng.toFixed(4)}`).join(";")}|${needs.length > 0 ? 1 : 0}`;
    if (pts.length > 0 && fittedKeyRef.current !== fitKey) {
      fittedKeyRef.current = fitKey;
      map.invalidateSize();
      map.fitBounds(L.latLngBounds(pts), { padding: [36, 36], maxZoom: 14 });
    }
  }, [operationId, needs, depots, plan, selectedNeedId, pickedPoint, onSelectNeed]);

  const handleRecenter = () => {
    const map = mapRef.current;
    const pts = allPtsRef.current;
    if (!map || pts.length === 0) return;
    map.invalidateSize();
    map.fitBounds(L.latLngBounds(pts), { padding: [36, 36], maxZoom: 14 });
  };

  return (
    <div className="card anim-in delay-1">
      <div className="card-head">
        <h3>{title}</h3>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <span className="tag">
            <span className="beacon" /> {subtitle}
          </span>
          {(depots.length > 0 || needs.length > 0) && (
            <button type="button" className="btn btn-sm" onClick={handleRecenter}>
              ⌖ Fit
            </button>
          )}
        </div>
      </div>

      <div
        ref={containerRef}
        className="leaflet-frame"
        style={{ height, width: "100%", borderRadius: 14, overflow: "hidden" }}
      />

      <div className="legend">
        <span>
          <i className="dot" style={{ background: "#38bdf8" }} /> Depot / Route 1
        </span>
        <span>
          <i className="dot" style={{ background: "#818cf8" }} /> Route 2
        </span>
        <span>
          <i className="dot" style={{ background: "#2dd4bf" }} /> Delivered / Route 3
        </span>
        <span>
          <i className="dot" style={{ background: "#fb7185" }} /> Waiting
        </span>
        {onPickPoint && (
          <span>
            <i className="dot" style={{ background: "#f59e0b" }} /> Click map to set location
          </span>
        )}
      </div>
    </div>
  );
}
