import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import type { LatLng } from '@dk/shared';

import { isNight } from '@/lib/sunPosition';

/**
 * How the map looks: `auto` follows the sun (night from sunset to sunrise), `day` and `night`
 * force a look. Independent of the app theme, as on Android: a night map under a light app theme
 * still gets the night look and its bright overlays.
 */
export type MapLookPreference = 'auto' | 'day' | 'night';

const STORAGE_KEY = 'dk.mapLook';
/** Jerusalem: the sun reference until a map has reported where it is. */
const ISRAEL_FALLBACK: LatLng = { lat: 31.78, lng: 35.22 };
/** How often `auto` re-checks the sun. */
const CLOCK_TICK_MS = 60_000;

interface MapLookApi {
  preference: MapLookPreference;
  setPreference: (preference: MapLookPreference) => void;
  /** Whether maps should draw their night look right now. */
  night: boolean;
  /** Called by the map with the point it shows, so `auto` uses the local sunrise and sunset. */
  noteLocation: (location: LatLng) => void;
}

const MapLookContext = createContext<MapLookApi | null>(null);

function isPreference(value: unknown): value is MapLookPreference {
  return value === 'auto' || value === 'day' || value === 'night';
}

function loadPreference(): MapLookPreference {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (isPreference(stored)) return stored;
  } catch {
    /* storage unavailable: fall back to automatic */
  }
  return 'auto';
}

/**
 * Publishes the day/night map look to every map. The sun position is computed in the browser
 * (see `sunPosition`); nothing goes to the network. Kept on the device, like the Android setting.
 */
export function MapLookProvider({ children }: { children: ReactNode }) {
  const [preference, setPreferenceState] = useState<MapLookPreference>(loadPreference);
  const [place, setPlace] = useState<LatLng>(ISRAEL_FALLBACK);
  const [now, setNow] = useState(() => Date.now());

  // The clock only ticks while the look follows the sun. A tab coming back from the background
  // re-checks at once, since timers are throttled while it is hidden.
  useEffect(() => {
    if (preference !== 'auto') return;
    const tick = () => setNow(Date.now());
    tick();
    const timer = window.setInterval(tick, CLOCK_TICK_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') tick();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [preference]);

  const setPreference = useCallback((next: MapLookPreference) => {
    setPreferenceState(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      /* not persisted; the choice still holds for this session */
    }
  }, []);

  const noteLocation = useCallback((location: LatLng) => {
    // A tenth of a degree (about 10 km) moves sunset by well under a minute, and rounding keeps a
    // moving car from re-rendering on every fix.
    const lat = Math.round(location.lat * 10) / 10;
    const lng = Math.round(location.lng * 10) / 10;
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
    setPlace((current) => (current.lat === lat && current.lng === lng ? current : { lat, lng }));
  }, []);

  const night =
    preference === 'night' || (preference === 'auto' && isNight(place.lat, place.lng, now));

  const value = useMemo(
    () => ({ preference, setPreference, night, noteLocation }),
    [preference, setPreference, night, noteLocation],
  );

  return <MapLookContext.Provider value={value}>{children}</MapLookContext.Provider>;
}

const DAY_ONLY: MapLookApi = {
  preference: 'day',
  setPreference: () => undefined,
  night: false,
  noteLocation: () => undefined,
};

/** The map look. Outside the provider (a test or an isolated render) the map stays in day look. */
export function useMapLook(): MapLookApi {
  return useContext(MapLookContext) ?? DAY_ONLY;
}
