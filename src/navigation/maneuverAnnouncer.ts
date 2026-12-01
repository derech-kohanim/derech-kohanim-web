/**
 * Decides when a manoeuvre is spoken, the way Waze does it: a few announcements per manoeuvre,
 * each at a distance that depends on the speed, never a countdown of every distance rung.
 *
 * Each manoeuvre has three stages: an early heads-up, a near reminder, and "now". A stage is said
 * at most once, and a stage that was skipped (the driver was already closer than it when the
 * manoeuvre came up, e.g. right after the previous turn) is never said late.
 *
 * The same rules as the Android app's ManeuverAnnouncer, so both apps speak alike.
 */
export type Stage = 1 | 2 | 3; // early, near, now

const FAST_MPS = 22; // ~80 km/h
const MEDIUM_MPS = 14; // ~50 km/h
/** A spoken instruction takes two to three seconds, so "now" starts about four seconds out. */
const NOW_SECONDS = 4;
const NOW_MIN_METERS = 40;

export function earlyMeters(speedMps: number): number {
  return speedMps >= FAST_MPS ? 800 : speedMps >= MEDIUM_MPS ? 500 : 300;
}

export function nearMeters(speedMps: number): number {
  return speedMps >= FAST_MPS ? 300 : speedMps >= MEDIUM_MPS ? 200 : 100;
}

export function nowMeters(speedMps: number): number {
  return Math.max(NOW_MIN_METERS, speedMps * NOW_SECONDS);
}

export function stageFor(distanceMeters: number, speedMps: number): Stage | null {
  if (distanceMeters <= nowMeters(speedMps)) return 3;
  if (distanceMeters <= nearMeters(speedMps)) return 2;
  if (distanceMeters <= earlyMeters(speedMps)) return 1;
  return null;
}

export class ManeuverAnnouncer {
  /** The highest stage already said, per manoeuvre id. */
  private readonly said = new Map<string, Stage>();

  reset(): void {
    this.said.clear();
  }

  /**
   * Returns the stage to speak now for manoeuvre `id` at `distanceMeters` while moving at
   * `speedMps`, or null when nothing should be said.
   */
  decide(id: string, distanceMeters: number, speedMps: number): Stage | null {
    const stage = stageFor(distanceMeters, speedMps);
    if (stage === null) return null;
    const previous = this.said.get(id);
    if (previous !== undefined && previous >= stage) return null;
    this.said.set(id, stage);
    return stage;
  }

  /** Marks `id` as fully announced, e.g. a manoeuvre the driver has already passed. */
  markDone(id: string): void {
    this.said.set(id, 3);
  }
}

/** The distances a stage can be said at, longest first (a subset of the voice ladder). */
const SPOKEN_RUNGS = [800, 500, 300, 200, 100, 50];
/** A distance may be rounded up to a rung by this much, so 270 m is said as 300. */
const ROUND_UP_FACTOR = 1.15;

/** The distance to say for an early or near announcement at `distanceMeters`. */
export function spokenRung(distanceMeters: number): number {
  return SPOKEN_RUNGS.find((rung) => rung <= distanceMeters * ROUND_UP_FACTOR) ?? 50;
}
