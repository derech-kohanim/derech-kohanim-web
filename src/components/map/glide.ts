import { useEffect, useRef, useState } from 'react';
import type { LatLng } from '@dk/shared';

import { distanceMeters } from '@/lib/geo';

/** Where the driving camera and the location marker are, and how close the camera is. */
export interface Pose {
  position: LatLng;
  /** Direction of travel, degrees clockwise from north. */
  heading: number;
  zoom: number;
}

/** About one GPS fix interval, so each glide ends as the next fix arrives. */
const GLIDE_MS = 1_000;
/**
 * A faster feed (the simulator ticks several times a second) glides over its own interval, so
 * the marker does not trail a whole second behind; never shorter than this.
 */
const GLIDE_MIN_MS = 120;
/** Further than this between poses is a jump (a reroute, a recentre), not driving: move at once. */
const GLIDE_MAX_METERS = 300;

/** Interpolates an angle the short way round (350 to 10 passes through 0, not 180). */
export function lerpAngle(from: number, to: number, t: number): number {
  const delta = ((((to - from) % 360) + 540) % 360) - 180;
  return (((from + delta * t) % 360) + 360) % 360;
}

/**
 * Glides a pose between position fixes. Each new target starts a linear glide from wherever the
 * pose is drawn right now, over about one fix interval, so a 1 Hz GPS still gives continuous
 * motion when sampled on every animation frame. Zoom and heading glide with the position.
 */
export class PoseGlide {
  private from: Pose | null = null;
  private to: Pose | null = null;
  private startedAt = 0;
  private durationMs = GLIDE_MS;
  private lastTargetAt: number | null = null;

  /** Starts a glide to `target`; the first pose, or a jump, is applied at once. */
  setTarget(target: Pose, now = performance.now()): void {
    const current = this.sample(now);
    const interval = this.lastTargetAt === null ? GLIDE_MS : now - this.lastTargetAt;
    this.lastTargetAt = now;
    if (!current || distanceMeters(current.position, target.position) > GLIDE_MAX_METERS) {
      this.from = target;
      this.to = target;
      this.startedAt = now;
      return;
    }
    this.from = current;
    this.to = target;
    this.startedAt = now;
    this.durationMs = Math.min(GLIDE_MS, Math.max(GLIDE_MIN_MS, interval));
  }

  /** Ends any glide where it is heading, e.g. when following resumes after the overview. */
  snap(): void {
    this.from = this.to;
  }

  /** Holds `zoom` from now on, e.g. after a pinch, without gliding to it. */
  setZoom(zoom: number): void {
    const settled = this.from === this.to;
    if (this.to) this.to = { ...this.to, zoom };
    if (this.from) this.from = settled ? this.to : { ...this.from, zoom };
  }

  /** Forgets the pose entirely; the next target is applied at once. */
  clear(): void {
    this.from = null;
    this.to = null;
    this.lastTargetAt = null;
  }

  /** True while a glide is still under way at `now`. */
  isMoving(now = performance.now()): boolean {
    return this.from !== this.to && now - this.startedAt < this.durationMs;
  }

  /** The pose to draw at `now`. */
  sample(now = performance.now()): Pose | null {
    const { from, to } = this;
    if (!from || !to) return null;
    const t = Math.min(1, Math.max(0, (now - this.startedAt) / this.durationMs));
    if (t >= 1 || from === to) return to;
    return {
      position: {
        lat: from.position.lat + (to.position.lat - from.position.lat) * t,
        lng: from.position.lng + (to.position.lng - from.position.lng) * t,
      },
      heading: lerpAngle(from.heading, to.heading, t),
      zoom: from.zoom + (to.zoom - from.zoom) * t,
    };
  }
}

/**
 * Feeds `target` into a glide and calls `onFrame` with the glided pose on every animation frame
 * while it moves (and once for each new target). Nothing runs while the pose is still.
 */
export function useGlideFrames(
  target: Pose | null,
  onFrame: (pose: Pose | null) => void,
): PoseGlide {
  const glide = useRef(new PoseGlide()).current;
  const frameHandler = useRef(onFrame);
  frameHandler.current = onFrame;

  const lat = target?.position.lat;
  const lng = target?.position.lng;
  const heading = target?.heading;
  const zoom = target?.zoom;

  useEffect(() => {
    if (lat === undefined || lng === undefined || heading === undefined || zoom === undefined) {
      glide.clear();
      frameHandler.current(null);
      return;
    }
    glide.setTarget({ position: { lat, lng }, heading, zoom });
    let frame = 0;
    const tick = () => {
      const now = performance.now();
      frameHandler.current(glide.sample(now));
      if (glide.isMoving(now)) frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [glide, lat, lng, heading, zoom]);

  return glide;
}

/** React state flavour of [useGlideFrames], for maps drawn by React (the schematic map). */
export function useGlidedPose(target: Pose | null): Pose | null {
  const [pose, setPose] = useState<Pose | null>(target);
  useGlideFrames(target, setPose);
  return pose;
}

/** One glide shared by several imperative layers (camera, marker, route) of the same map. */
export interface GlideFeed {
  /** The pose drawn right now, or null when there is nothing to follow. */
  current: () => Pose | null;
  /** Calls `listener` on every glided frame; returns the unsubscribe. */
  subscribe: (listener: (pose: Pose | null) => void) => () => void;
  /** Holds a zoom the driver chose (a pinch) from now on, without gliding to it. */
  setZoom: (zoom: number) => void;
}

/** A [GlideFeed] over `target`, for maps whose layers are moved imperatively (Google). */
export function useGlideFeed(target: Pose | null): GlideFeed {
  const state = useRef<{ pose: Pose | null; listeners: Set<(pose: Pose | null) => void> }>({
    pose: null,
    listeners: new Set(),
  }).current;
  const glide = useGlideFrames(target, (pose) => {
    state.pose = pose;
    state.listeners.forEach((listener) => listener(pose));
  });
  const feed = useRef<GlideFeed>({
    current: () => state.pose,
    subscribe: (listener) => {
      state.listeners.add(listener);
      return () => state.listeners.delete(listener);
    },
    setZoom: (zoom) => glide.setZoom(zoom),
  }).current;
  return feed;
}
