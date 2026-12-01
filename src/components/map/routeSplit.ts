import type { LatLng } from '@dk/shared';

import { nearestPointIndex } from '@/lib/geo';

/** Where the vehicle cuts the route: the last vertex behind it and the first vertex ahead. */
export interface RouteSplit {
  behindEnd: number;
  aheadStart: number;
}

/**
 * Splits the route at the vertex nearest the vehicle, then decides on which side of that vertex
 * the vehicle is (by projecting onto the segment that leaves it), so neither the driven part nor
 * the part ahead doubles back past the car.
 */
export function splitRouteAt(points: LatLng[], vehicle: LatLng): RouteSplit | null {
  if (points.length === 0) return null;
  const nearest = nearestPointIndex(points, vehicle);
  const next = points[nearest + 1];
  if (!next) return { behindEnd: nearest, aheadStart: nearest };
  const from = points[nearest];
  // Local flat projection: plenty accurate over one route segment.
  const scale = Math.cos((from.lat * Math.PI) / 180);
  const sx = (next.lng - from.lng) * scale;
  const sy = next.lat - from.lat;
  const vx = (vehicle.lng - from.lng) * scale;
  const vy = vehicle.lat - from.lat;
  const along = sx * vx + sy * vy;
  if (along > 0) return { behindEnd: nearest, aheadStart: nearest + 1 };
  return { behindEnd: Math.max(0, nearest - 1), aheadStart: nearest };
}
