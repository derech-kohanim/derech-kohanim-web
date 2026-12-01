import type { LatLng } from '@dk/shared';
import { distanceMeters } from '@/lib/geo';

/**
 * Places the driver on the route: the closest point of the route line (projected onto its
 * segments, not snapped to a vertex) and how far along the route that point is, in metres.
 *
 * The search is forward-biased so a road that passes near itself (a loop, a hairpin, a return
 * along a parallel road) cannot make the position jump: it looks a little behind the last known
 * segment and a limited distance ahead of it. Only when nothing in that window is on the route
 * does it search the rest of the route ahead, which covers a driver who really skipped forward.
 *
 * The same algorithm as the Android app's RouteTracker, so both behave alike.
 */
export interface Located {
  /** Index of the segment's first vertex; the route continues from segmentIndex + 1. */
  segmentIndex: number;
  /** The point on the route line closest to the position. */
  point: LatLng;
  /** Distance from the position to the route line. */
  offsetMeters: number;
  /** Distance along the route from its start to `point`. */
  alongMeters: number;
}

/** Within this distance of the line the driver counts as on the route. */
export const ON_ROUTE_METERS = 45;
/** How far ahead the first, local search reaches. Covers several seconds of any GPS gap. */
const WINDOW_AHEAD_METERS = 800;
const LOOK_BACK_SEGMENTS = 2;
const METERS_PER_DEGREE = 111_320;

export class RouteTracker {
  readonly cumulative: number[];

  constructor(readonly points: LatLng[]) {
    this.cumulative = new Array<number>(points.length).fill(0);
    for (let i = 1; i < points.length; i += 1) {
      this.cumulative[i] = this.cumulative[i - 1] + distanceMeters(points[i - 1], points[i]);
    }
  }

  get totalMeters(): number {
    return this.cumulative[this.cumulative.length - 1] ?? 0;
  }

  /** Distance along the route to vertex `index` (clamped). */
  alongAt(index: number): number {
    if (this.cumulative.length === 0) return 0;
    return this.cumulative[Math.min(Math.max(index, 0), this.cumulative.length - 1)];
  }

  locate(position: LatLng, fromSegment: number): Located | null {
    const n = this.points.length;
    if (n === 0) return null;
    if (n === 1) {
      return { segmentIndex: 0, point: this.points[0], offsetMeters: distanceMeters(position, this.points[0]), alongMeters: 0 };
    }
    const lastSegment = n - 2;
    const from = clamp(fromSegment, 0, lastSegment);
    const start = clamp(from - LOOK_BACK_SEGMENTS, 0, lastSegment);
    const windowEnd = this.windowEndFrom(from);

    let foot = this.nearest(position, start, windowEnd);
    if (foot.offsetMeters > ON_ROUTE_METERS && windowEnd < lastSegment) {
      const ahead = this.nearest(position, windowEnd + 1, lastSegment);
      if (ahead.offsetMeters <= ON_ROUTE_METERS) foot = ahead;
    }
    return foot;
  }

  private nearest(position: LatLng, first: number, last: number): Located {
    const metersPerLng = METERS_PER_DEGREE * Math.cos((position.lat * Math.PI) / 180);
    let best: Located | null = null;
    for (let i = first; i <= last; i += 1) {
      const a = this.points[i];
      const b = this.points[i + 1];
      const ax = (a.lng - position.lng) * metersPerLng;
      const ay = (a.lat - position.lat) * METERS_PER_DEGREE;
      const dx = (b.lng - position.lng) * metersPerLng - ax;
      const dy = (b.lat - position.lat) * METERS_PER_DEGREE - ay;
      const lengthSq = dx * dx + dy * dy;
      const t = lengthSq === 0 ? 0 : clamp(-(ax * dx + ay * dy) / lengthSq, 0, 1);
      const px = ax + t * dx;
      const py = ay + t * dy;
      const offset = Math.sqrt(px * px + py * py);
      if (best === null || offset < best.offsetMeters) {
        best = {
          segmentIndex: i,
          point: { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t },
          offsetMeters: offset,
          alongMeters: this.cumulative[i] + t * (this.cumulative[i + 1] - this.cumulative[i]),
        };
      }
    }
    return best!;
  }

  /** The last segment that starts within WINDOW_AHEAD_METERS of `segment`'s start. */
  private windowEndFrom(segment: number): number {
    const limit = this.cumulative[segment] + WINDOW_AHEAD_METERS;
    const lastSegment = this.points.length - 2;
    let end = segment;
    while (end < lastSegment && this.cumulative[end + 1] <= limit) end += 1;
    return end;
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}
