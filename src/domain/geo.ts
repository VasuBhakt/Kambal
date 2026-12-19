import type { GeoPoint } from "./types.js";

export function haversineKm(a: GeoPoint, b: GeoPoint): number {
  const R = 6371;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

export function distanceMeters(a: GeoPoint, b: GeoPoint): number {
  return haversineKm(a, b) * 1000;
}

/** Estimated (not routed) travel time: haversine x detour factor / average speed. */
export function travelMinutes(
  a: GeoPoint,
  b: GeoPoint,
  speedKph: number,
  detourFactor: number,
): number {
  return ((haversineKm(a, b) * detourFactor) / speedKph) * 60;
}
