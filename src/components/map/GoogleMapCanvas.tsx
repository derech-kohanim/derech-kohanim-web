import { useEffect, useMemo, useRef } from 'react';
import type { DangerZoneFeature, GeoJsonLineString, LatLng, ZoneFeature } from '@dk/shared';
// Aliased: the overlays below keep their drawn polygons in a plain `Map`, which the component of
// the same name would otherwise shadow.
import { APIProvider, Map as GoogleMap, Marker, useMap, useMapsLibrary } from '@vis.gl/react-google-maps';

import { env } from '@/env';
import { distanceMeters, toLatLngs } from '@/lib/geo';
import type { GeoBox } from '@/lib/zoneFilter';
import { EVENT_EMOJI, type RouteEvent, type TrafficSegment } from '@/navigation/events';
import { useMapLook } from '@/state/MapLookProvider';

import { type GlideFeed, type Pose, useGlideFeed } from './glide';
import { type MapPalette, mapPalette, zoneColor } from './mapLook';
import styles from './map.module.css';
import { type RouteSplit, splitRouteAt } from './routeSplit';
import type { MapCanvasProps, SelectedZone } from './types';
import googleMapDay from './styles/googleMapDay.json';
import googleMapNight from './styles/googleMapNight.json';

const DEFAULT_ZOOM = 14;
const DRIVING_ZOOM = 17;
/** The 3D perspective tilt held while driving, so navigation is always a 3D roadmap. */
const DRIVING_TILT = 45;
/**
 * Shortest gap between two viewport reports. A drag fires `bounds_changed` on every frame and the
 * driving camera pans on every position fix, so the reports are throttled: re-filtering the
 * country-wide zone layers belongs at human pace, not at frame pace.
 */
const VIEWPORT_THROTTLE_MS = 250;

/** A zone polygon already on the map, held with the feature it was built from. */
interface DrawnZone<T> {
  feature: T;
  polygon: google.maps.Polygon;
}

/**
 * The Waze-like Google base map styles (same JSON as the Android app's MapStyleOptions). Used on a
 * raster map; a map created with a Map ID ignores `styles` and takes its look from the cloud
 * styling of that Map ID instead (see below).
 */
const GOOGLE_MAP_STYLES: Record<'day' | 'night', google.maps.MapTypeStyle[]> = {
  day: googleMapDay as google.maps.MapTypeStyle[],
  night: googleMapNight as google.maps.MapTypeStyle[],
};

// The overlay colours (route casing and active line, alternatives, the grey driven stretch, zones,
// traffic, event pins and the arrow) come from the day or night palette in `mapLook`.

export function GoogleMapCanvas(props: MapCanvasProps) {
  const { night } = useMapLook();
  const palette = mapPalette(night);
  const centre = props.vehicle ?? props.center ?? props.origin ?? { lat: 32.0807, lng: 34.8338 };

  // Whether the map is actually turned so travel points up. This mirrors the Camera below (which
  // only sets the heading while following the driving vehicle), so the arrow can be rotated to
  // match: on a heading-up map the arrow points straight up (0), otherwise it points along travel.
  const focusPoint = props.focusOnVehicle ? props.vehicle : props.center;
  const following = Boolean(props.camera) && (props.camera?.follow ?? true) && Boolean(focusPoint);
  const mapHeadingUp = following && Boolean(props.camera?.headingUp) && Boolean(props.vehicle);

  // The route is split where the vehicle is: the part ahead in the route colours, the part
  // already driven in grey beneath it. The split follows the fixes; the shared end point between
  // the two rides the glided marker on every frame. Traffic keeps the full route so its by-index
  // segments stay aligned, and drops the segments already behind.
  const routePoints = useMemo(
    () => (props.route ? toLatLngs(props.route.coordinates) : []),
    [props.route],
  );
  const split = useMemo(
    () => (props.vehicle ? splitRouteAt(routePoints, props.vehicle) : null),
    [routePoints, props.vehicle],
  );

  // The vehicle glides between fixes; the marker, the route split and the following camera all
  // read the same glided pose on every animation frame.
  const glideTarget: Pose | null = props.vehicle
    ? {
        position: props.vehicle,
        heading: props.vehicleHeading ?? 0,
        zoom: props.camera?.zoom ?? DRIVING_ZOOM,
      }
    : null;
  const glide = useGlideFeed(glideTarget);

  return (
    // Not selectable: a drag on the map is a pan, never the start of a text selection.
    <div
      className={`${styles.canvas} dk-no-select`}
      style={{ background: palette.background }}
      data-map-look={night ? 'night' : 'day'}
    >
      <APIProvider apiKey={env.googleMapsKey}>
        <GoogleMap
          // A vector Map ID lets the map rotate to the heading and tilt into 3D while driving;
          // without one Google renders a raster map that stays flat and north-up.
          mapId={env.googleMapsId || undefined}
          // The Waze-like day/night base map. Google ignores `styles` on a map with a Map ID, so
          // there the look is the Map ID's cloud styling in its light or dark color scheme (the
          // map is re-created when the scheme flips); without one the JSON styles apply directly.
          {...(env.googleMapsId
            ? { colorScheme: night ? 'DARK' : 'LIGHT' }
            : { styles: GOOGLE_MAP_STYLES[night ? 'night' : 'day'] })}
          backgroundColor={palette.background}
          // Always the roadmap base (never satellite/terrain), so the driving view is a clean 3D
          // roadmap once the camera tilts.
          mapTypeId="roadmap"
          defaultCenter={centre}
          defaultZoom={
            props.focusOnVehicle ? props.camera?.zoom ?? DRIVING_ZOOM : props.camera?.zoom ?? DEFAULT_ZOOM
          }
          // Open the driving view already tilted into 3D, before the camera effect runs.
          defaultTilt={props.focusOnVehicle ? DRIVING_TILT : 0}
          gestureHandling="greedy"
          disableDefaultUI
          // No POI info cards while driving: a tap must not open a details popup.
          clickableIcons={!props.disablePoi}
          style={{ inlineSize: '100%', blockSize: '100%' }}
        >
          <Viewport onChange={props.onVisibleBoundsChange} />
          <Zones zones={props.zones} onSelect={props.onZoneSelect} palette={palette} />
          <DangerZones
            zones={props.dangerZones ?? []}
            onSelect={props.onZoneSelect}
            palette={palette}
          />
          <Line geometry={props.naiveRoute} color={palette.routeNaive} weight={3} dashed />
          {/* Faded alternatives sit under the selected route (zIndex 0). */}
          {(props.alternativeRoutes ?? []).map((geometry, index) => (
            <Line
              key={index}
              geometry={geometry}
              color={palette.routeAlt}
              weight={8}
              opacity={0.9}
              zIndex={0}
            />
          ))}
          {/* The unavoided comparison route: a clear warning style, never the selected one. */}
          <Line geometry={props.unavoidedRoute} color={palette.warning} weight={5} dashed />
          {/* Selected route: a dimensional casing + active line, always on top of alternatives. */}
          <RouteLine
            geometry={props.route}
            verifiedClean={props.verifiedClean}
            split={split}
            glide={glide}
            palette={palette}
          />
          <Traffic
            route={props.route}
            traffic={props.traffic ?? []}
            trimIndex={split?.behindEnd ?? 0}
            palette={palette}
          />
          {props.origin && <Marker position={props.origin} />}
          {props.destination && <Marker position={props.destination} />}
          <Events events={props.events ?? []} palette={palette} />
          <Vehicle glide={glide} headingUp={mapHeadingUp} palette={palette} />
          <Camera {...props} glide={glide} />
        </GoogleMap>
      </APIProvider>
    </div>
  );
}

/**
 * Reports the visible area upward, throttled. `idle` alone would miss a long uninterrupted drag
 * (it only fires once the camera stops), so `bounds_changed` drives the same throttled report and
 * `idle` guarantees a final, exact one.
 */
function Viewport({ onChange }: { onChange?: (bounds: GeoBox) => void }) {
  const map = useMap();

  useEffect(() => {
    if (!map || !onChange) return;
    let timer = 0;
    let lastReport = 0;

    const report = () => {
      const bounds = map.getBounds();
      if (!bounds) return;
      lastReport = Date.now();
      const northEast = bounds.getNorthEast();
      const southWest = bounds.getSouthWest();
      onChange({
        minLat: southWest.lat(),
        maxLat: northEast.lat(),
        minLng: southWest.lng(),
        maxLng: northEast.lng(),
      });
    };

    // Trailing throttle: during a continuous drag the wait shrinks as time passes since the last
    // report, so it lands about once per interval instead of never.
    const schedule = () => {
      window.clearTimeout(timer);
      const wait = Math.max(0, VIEWPORT_THROTTLE_MS - (Date.now() - lastReport));
      timer = window.setTimeout(report, wait);
    };

    const listeners = [
      map.addListener('bounds_changed', schedule),
      map.addListener('idle', schedule),
    ];
    // A map that is already idle emits nothing, so take the opening reading directly.
    schedule();

    return () => {
      window.clearTimeout(timer);
      // A map whose API failed to load (bad key, a filtered network) hands back no listener.
      listeners.forEach((listener) => listener?.remove());
    };
  }, [map, onChange]);

  return null;
}

function Traffic({
  route,
  traffic,
  trimIndex = 0,
  palette,
}: {
  route: GeoJsonLineString | null | undefined;
  traffic: TrafficSegment[];
  /** Vehicle's slice point into the full route; segments entirely behind it are dropped. */
  trimIndex?: number;
  palette: MapPalette;
}) {
  const map = useMap();
  const maps = useMapsLibrary('maps');

  useEffect(() => {
    if (!map || !maps || !route) return;
    const lines = traffic
      // Drop segments the driver has already passed, and clamp a straddling one to the vehicle.
      .filter((segment) => segment.toIndex > trimIndex)
      .map((segment) => {
        const color = segment.level === 'heavy' ? palette.danger : palette.warning;
        const from = Math.max(segment.fromIndex, trimIndex);
        return new maps.Polyline({
          path: route.coordinates
            .slice(from, segment.toIndex + 1)
            .map(([lng, lat]) => ({ lat, lng })),
          strokeColor: color,
          strokeWeight: 8,
          strokeOpacity: 0.95,
          zIndex: 3,
          clickable: false,
          map,
        });
      });
    return () => lines.forEach((line) => line.setMap(null));
  }, [map, maps, route, traffic, trimIndex, palette]);

  return null;
}

function Events({ events, palette }: { events: RouteEvent[]; palette: MapPalette }) {
  return (
    <>
      {events.map((event) => (
        <Marker
          key={event.id}
          position={event.location}
          label={{ text: EVENT_EMOJI[event.type], fontSize: '20px' }}
          icon={{
            path: 0,
            scale: 14,
            fillColor: palette.surface,
            fillOpacity: 1,
            strokeColor: palette.border,
            strokeWeight: 2,
          }}
        />
      ))}
    </>
  );
}

function Zones({
  zones,
  onSelect,
  palette,
}: {
  zones: ZoneFeature[];
  onSelect?: (selection: SelectedZone) => void;
  palette: MapPalette;
}) {
  const map = useMap();
  const maps = useMapsLibrary('maps');
  // The polygons on the map, keyed by zone id. The drawn set now changes with the camera, so only
  // the difference is applied: rebuilding every polygon on each pan would be slow and flickery.
  // The feature is kept alongside so a re-fetched layer (new objects, same ids) still redraws.
  const drawn = useRef(new Map<number, DrawnZone<ZoneFeature>>());
  // Held in a ref so a fresh callback identity does not force that rebuild either.
  const select = useRef(onSelect);
  const clickable = Boolean(onSelect);
  // Read when a polygon is built; a look change recolours the drawn ones in its own effect.
  const currentPalette = useRef(palette);
  currentPalette.current = palette;

  useEffect(() => {
    select.current = onSelect;
  }, [onSelect]);

  useEffect(() => {
    if (!map || !maps) return;
    const wanted = new Map(zones.map((zone) => [zone.properties.id, zone]));
    for (const [id, entry] of drawn.current) {
      if (wanted.get(id) === entry.feature) continue;
      entry.polygon.setMap(null);
      drawn.current.delete(id);
    }
    for (const zone of zones) {
      if (drawn.current.has(zone.properties.id)) continue;
      const polygon = new maps.Polygon({
        paths: zone.geometry.coordinates.map((ring) => ring.map(([lng, lat]) => ({ lat, lng }))),
        ...stringencyZoneStyle(currentPalette.current, zone),
        strokeOpacity: 0.95,
        strokeWeight: 2,
        clickable,
        map,
      });
      if (clickable) {
        polygon.addListener('click', () => select.current?.({ kind: 'stringency', feature: zone }));
      }
      drawn.current.set(zone.properties.id, { feature: zone, polygon });
    }
  }, [map, maps, zones, clickable]);

  // Day/night switch: recolour the polygons already drawn instead of rebuilding them.
  useEffect(() => {
    drawn.current.forEach((entry) =>
      entry.polygon.setOptions(stringencyZoneStyle(palette, entry.feature)),
    );
  }, [palette]);

  // A new map instance (or a change in interactivity) invalidates every polygon, so they are all
  // dropped and the effect above rebuilds them; on unmount they are simply cleared.
  useEffect(() => {
    const entries = drawn.current;
    return () => {
      entries.forEach((entry) => entry.polygon.setMap(null));
      entries.clear();
    };
  }, [map, maps, clickable]);

  return null;
}

function DangerZones({
  zones,
  onSelect,
  palette,
}: {
  zones: DangerZoneFeature[];
  onSelect?: (selection: SelectedZone) => void;
  palette: MapPalette;
}) {
  const map = useMap();
  const maps = useMapsLibrary('maps');
  // Same diffing as the stringency layer, and it matters more here: a danger ring carries
  // thousands of vertices, so rebuilding one that is already on screen is pure waste.
  const drawn = useRef(new Map<number, DrawnZone<DangerZoneFeature>>());
  const select = useRef(onSelect);
  const clickable = Boolean(onSelect);
  const currentPalette = useRef(palette);
  currentPalette.current = palette;

  useEffect(() => {
    select.current = onSelect;
  }, [onSelect]);

  useEffect(() => {
    if (!map || !maps) return;
    const wanted = new Map(zones.map((zone) => [zone.properties.id, zone]));
    for (const [id, entry] of drawn.current) {
      if (wanted.get(id) === entry.feature) continue;
      entry.polygon.setMap(null);
      drawn.current.delete(id);
    }
    for (const zone of zones) {
      if (drawn.current.has(zone.properties.id)) continue;
      const polygon = new maps.Polygon({
        paths: zone.geometry.coordinates.map((ring) => ring.map(([lng, lat]) => ({ lat, lng }))),
        ...dangerZoneStyle(currentPalette.current),
        strokeOpacity: 1,
        strokeWeight: 3,
        clickable,
        map,
      });
      if (clickable) {
        polygon.addListener('click', () => select.current?.({ kind: 'danger', feature: zone }));
      }
      drawn.current.set(zone.properties.id, { feature: zone, polygon });
    }
  }, [map, maps, zones, clickable]);

  useEffect(() => {
    const style = dangerZoneStyle(palette);
    drawn.current.forEach((entry) => entry.polygon.setOptions(style));
  }, [palette]);

  useEffect(() => {
    const entries = drawn.current;
    return () => {
      entries.forEach((entry) => entry.polygon.setMap(null));
      entries.clear();
    };
  }, [map, maps, clickable]);

  return null;
}

/** Colour each stringency polygon by its own layer, not by the requested level. */
function stringencyZoneStyle(palette: MapPalette, zone: ZoneFeature): google.maps.PolygonOptions {
  const color = zoneColor(palette, zone.properties.stringency);
  return { strokeColor: color, fillColor: color, fillOpacity: palette.zoneFillAlpha };
}

/**
 * Danger zones are a separate axis: their own violet token and a heavier outline so they never
 * read as one of the three stringency layers.
 */
function dangerZoneStyle(palette: MapPalette): google.maps.PolygonOptions {
  return {
    strokeColor: palette.zoneDanger,
    fillColor: palette.zoneDanger,
    fillOpacity: palette.dangerFillAlpha,
  };
}

function Line({
  geometry,
  color,
  weight,
  dashed = false,
  opacity = 0.95,
  zIndex,
}: {
  geometry: GeoJsonLineString | null | undefined;
  /** A resolved colour string (hex or hsl), not a token name. */
  color: string;
  weight: number;
  dashed?: boolean;
  opacity?: number;
  zIndex?: number;
}) {
  const map = useMap();
  const maps = useMapsLibrary('maps');

  useEffect(() => {
    if (!map || !maps || !geometry) return;
    const polyline = new maps.Polyline({
      path: geometry.coordinates.map(([lng, lat]) => ({ lat, lng })),
      strokeColor: color,
      strokeWeight: dashed ? 0 : weight,
      strokeOpacity: dashed ? 0 : opacity,
      zIndex,
      icons: dashed
        ? [
            {
              icon: { path: 'M 0,-1 0,1', strokeColor: color, strokeOpacity: 0.9, strokeWeight: weight, scale: 3 },
              offset: '0',
              repeat: '16px',
            },
          ]
        : undefined,
      clickable: false,
      map,
    });
    return () => polyline.setMap(null);
  }, [map, maps, geometry, color, weight, dashed, opacity, zIndex]);

  return null;
}

/**
 * The selected route, drawn Waze-style: a darker casing under a brighter active line so the road
 * reads as dimensional. An unverified route (could not be proven zone-clean) keeps a clear
 * warning look - danger red, dashed active - while still getting the two-layer casing treatment.
 * While driving (`split` given) only the road ahead gets that treatment; the part already driven
 * is drawn in grey beneath it, and the point where the two meet follows the glided marker.
 */
function RouteLine({
  geometry,
  verifiedClean,
  split,
  glide,
  palette,
}: {
  geometry: GeoJsonLineString | null | undefined;
  verifiedClean?: boolean;
  split?: RouteSplit | null;
  glide?: GlideFeed;
  palette: MapPalette;
}) {
  const map = useMap();
  const maps = useMapsLibrary('maps');
  // Each layer is a long body (re-pathed only when the split moves) plus a two-point link to the
  // marker (re-pathed every frame), so a frame never rebuilds the whole route. Paths are always
  // set through setOptions: getPath/setPath are not reliable on every Maps build.
  const lines = useRef<{
    traveled: google.maps.Polyline;
    traveledLink: google.maps.Polyline;
    casing: google.maps.Polyline;
    casingLink: google.maps.Polyline;
    active: google.maps.Polyline;
    activeLink: google.maps.Polyline;
  } | null>(null);

  useEffect(() => {
    if (!map || !maps || !geometry) return;
    const unverified = verifiedClean === false;
    // Unverified (a route that could not be proven clean): the same two-layer treatment in red.
    const casingColor = unverified ? palette.routeCasingDanger : palette.routeCasing;
    const activeColor = unverified ? palette.routeActiveDanger : palette.routeActive;

    const traveledOptions: google.maps.PolylineOptions = {
      strokeColor: palette.traveled,
      strokeWeight: 10,
      strokeOpacity: 1,
      zIndex: 1,
      clickable: false,
      map,
    };
    const casingOptions: google.maps.PolylineOptions = {
      strokeColor: casingColor,
      strokeWeight: 12,
      strokeOpacity: 1,
      zIndex: 1,
      clickable: false,
      map,
    };
    const activeOptions: google.maps.PolylineOptions = {
      strokeColor: activeColor,
      // A dashed active line signals the unverified warning; a clean route is a solid bright line.
      strokeWeight: unverified ? 0 : 8,
      strokeOpacity: unverified ? 0 : 1,
      zIndex: 2,
      icons: unverified
        ? [
            {
              icon: {
                path: 'M 0,-1 0,1',
                strokeColor: activeColor,
                strokeOpacity: 1,
                strokeWeight: 8,
                scale: 3,
              },
              offset: '0',
              repeat: '18px',
            },
          ]
        : undefined,
      clickable: false,
      map,
    };
    const drawn = {
      traveled: new maps.Polyline(traveledOptions),
      traveledLink: new maps.Polyline(traveledOptions),
      casing: new maps.Polyline(casingOptions),
      casingLink: new maps.Polyline(casingOptions),
      active: new maps.Polyline(activeOptions),
      activeLink: new maps.Polyline(activeOptions),
    };
    lines.current = drawn;
    return () => {
      lines.current = null;
      Object.values(drawn).forEach((line) => line.setMap(null));
    };
  }, [map, maps, geometry, verifiedClean, palette]);

  // The bodies change only when the vehicle passes a vertex (or the route changes).
  const behindEnd = split?.behindEnd ?? null;
  const aheadStart = split?.aheadStart ?? null;
  useEffect(() => {
    const drawn = lines.current;
    if (!drawn || !geometry) return;
    const path = geometry.coordinates.map(([lng, lat]) => ({ lat, lng }));
    if (behindEnd === null || aheadStart === null) {
      for (const line of [drawn.traveled, drawn.traveledLink, drawn.casingLink, drawn.activeLink]) {
        line.setOptions({ path: [] });
      }
      drawn.casing.setOptions({ path });
      drawn.active.setOptions({ path });
      return;
    }
    const traveled = path.slice(0, behindEnd + 1);
    const ahead = path.slice(aheadStart);
    drawn.traveled.setOptions({ path: traveled });
    drawn.casing.setOptions({ path: ahead });
    drawn.active.setOptions({ path: ahead });

    // Every frame: the links run from the marker to the nearest vertex on either side.
    const link = (pose: Pose | null) => {
      const here = pose?.position;
      if (!here || lines.current !== drawn) return;
      const last = traveled[traveled.length - 1];
      const first = ahead[0];
      drawn.traveledLink.setOptions({ path: last ? [last, here] : [] });
      drawn.casingLink.setOptions({ path: first ? [here, first] : [] });
      drawn.activeLink.setOptions({ path: first ? [here, first] : [] });
    };
    link(glide?.current() ?? null);
    return glide?.subscribe(link);
  }, [geometry, verifiedClean, palette, map, maps, behindEnd, aheadStart, glide]);

  return null;
}

/** The location arrow. Moved imperatively on every glided frame, outside React. */
function Vehicle({
  glide,
  headingUp,
  palette,
}: {
  glide: GlideFeed;
  /** True when the map itself is rotated to the heading; the arrow then points straight up. */
  headingUp: boolean;
  palette: MapPalette;
}) {
  const map = useMap();
  const maps = useMapsLibrary('marker');

  useEffect(() => {
    if (!map || !maps) return;
    const marker = new google.maps.Marker({ map, clickable: false, zIndex: 1000, visible: false });
    let rotation: number | null = null;
    const apply = (pose: Pose | null) => {
      if (!pose) {
        marker.setVisible(false);
        return;
      }
      marker.setPosition(pose.position);
      marker.setVisible(true);
      // The Symbol rotation is measured in screen space, not map space. On a heading-up map the
      // world is already turned so travel points up, so the arrow sits at 0; north-up rotates it.
      const wanted = headingUp ? 0 : pose.heading;
      if (rotation !== null && Math.abs(wanted - rotation) < 0.5) return;
      rotation = wanted;
      marker.setIcon({
        path: google.maps.SymbolPath.FORWARD_CLOSED_ARROW,
        scale: 8,
        rotation: wanted,
        // A brighter blue at night so the arrow still stands out on the navy map; the white
        // outline keeps it apart from the blue route line in both looks.
        fillColor: palette.puckFill,
        fillOpacity: 1,
        strokeColor: palette.puckStroke,
        strokeWeight: 2,
      });
    };
    apply(glide.current());
    const unsubscribe = glide.subscribe(apply);
    return () => {
      unsubscribe();
      marker.setMap(null);
    };
  }, [map, maps, glide, headingUp, palette]);

  return null;
}
/** Frames the route once, then follows the vehicle while driving. */
function Camera({
  zones,
  origin,
  destination,
  route,
  vehicle,
  focusOnVehicle,
  followOffset = 0,
  center,
  camera,
  onCameraChange,
  glide,
}: MapCanvasProps & { glide: GlideFeed }) {
  const map = useMap();
  const core = useMapsLibrary('core');
  const focusPoint = focusOnVehicle ? vehicle : center;
  const following = Boolean(camera) && (camera?.follow ?? true) && Boolean(focusPoint);
  // The zooms this component wrote last, so a zoom_changed event can be told apart from a pinch.
  // Several are kept: while the zoom glides, an event may report a zoom from a frame or two ago.
  const appliedZooms = useRef<number[]>([]);
  const noteZoom = (zoom: number) => {
    appliedZooms.current = [zoom, ...appliedZooms.current].slice(0, 6);
  };

  // Best effort: when the driver drags the map, stop following so the camera does not fight
  // them. Recentre (or the overview toggle) turns following back on.
  useEffect(() => {
    if (!map || !onCameraChange) return;
    const listener = map.addListener('dragstart', () => onCameraChange({ follow: false }));
    return () => listener?.remove();
  }, [map, onCameraChange]);

  // Same idea for the zoom: a pinch while following pins the zoom, so the automatic driving
  // zoom stops overriding it on the next position update.
  useEffect(() => {
    if (!map || !onCameraChange || !following) return;
    const listener = map.addListener('zoom_changed', () => {
      const zoom = map.getZoom();
      if (zoom == null || appliedZooms.current.length === 0) return;
      if (appliedZooms.current.some((applied) => Math.abs(zoom - applied) < 0.01)) return;
      noteZoom(zoom);
      // Hold the pinched zoom from this frame on, instead of gliding back to it from the old one.
      glide.setZoom(zoom);
      onCameraChange({ zoom, autoZoom: false });
    });
    return () => listener?.remove();
  }, [map, onCameraChange, following, glide]);

  // Frames the trip: the route and its endpoints. Deliberately not keyed on the zones - the drawn
  // zone set follows the camera now, so re-fitting whenever it changes would snap the map back and
  // undo the user's own panning.
  useEffect(() => {
    if (!map || !core || following) return;
    const bounds = new core.LatLngBounds();
    let used = false;
    for (const [lng, lat] of route?.coordinates ?? []) {
      bounds.extend({ lat, lng });
      used = true;
    }
    for (const point of [origin, destination]) {
      if (point) {
        bounds.extend(point);
        used = true;
      }
    }
    if (used) map.fitBounds(bounds, 64);
    // Overview/planning is a flat top-down frame; the 3D tilt belongs to the driving view.
    map.setTilt?.(0);
  }, [map, core, route, origin, destination, following]);

  // With no route and no endpoints to anchor on, the zones themselves frame the opening view.
  // Once only, and for the same reason: from here on they follow the camera, so framing them
  // again on every change would let the camera drive itself in a circle.
  const framedFromZones = useRef(false);
  useEffect(() => {
    if (!map || !core || following || framedFromZones.current) return;
    if (route || origin || destination) return;
    const bounds = new core.LatLngBounds();
    let used = false;
    for (const zone of zones) {
      for (const [lng, lat] of zone.geometry.coordinates[0]) {
        bounds.extend({ lat, lng });
        used = true;
      }
    }
    if (!used) return;
    map.fitBounds(bounds, 64);
    framedFromZones.current = true;
  }, [map, core, zones, route, origin, destination, following]);

  // Following the driving vehicle: the camera rides the glide, frame by frame, instead of
  // jumping to each fix. Heading up turns the map with the glided heading.
  const followVehicle = following && Boolean(focusOnVehicle && vehicle);
  const headingUp = Boolean(camera?.headingUp);
  useEffect(() => {
    if (!map || !followVehicle) return;
    // The browser map has no camera padding, so the car is placed low by aiming the camera a
    // little ahead of it. The overlay only lends its projection, to measure how far ahead.
    const probe = new google.maps.OverlayView();
    probe.onAdd = () => undefined;
    probe.draw = () => undefined;
    probe.onRemove = () => undefined;
    probe.setMap(map);
    // Driving is always a 3D roadmap: a fixed tilt so streets and buildings render in
    // perspective, regardless of the heading-up/north-up toggle. Needs the vector map;
    // ignored where unsupported.
    map.setTilt?.(DRIVING_TILT);
    const apply = (pose: Pose | null) => {
      if (!pose) return;
      noteZoom(pose.zoom);
      try {
        moveTo(pose);
      } catch {
        // A map whose API did not finish loading cannot move; the drive goes on without it.
      }
    };
    const moveTo = (pose: Pose) => {
      const heading = headingUp ? pose.heading : 0;
      const ahead = followOffset > 0 ? lowCarOffsetMeters(map, probe, pose, followOffset) : 0;
      const center = ahead > 0 ? offsetPoint(pose.position, heading, ahead) : pose.position;
      if (map.moveCamera) {
        map.moveCamera({ center, zoom: pose.zoom, heading, tilt: DRIVING_TILT });
      } else {
        map.setCenter(center);
        map.setZoom(pose.zoom);
        map.setHeading?.(heading);
      }
    };
    apply(glide.current());
    const unsubscribe = glide.subscribe(apply);
    return () => {
      unsubscribe();
      probe.setMap(null);
    };
  }, [map, followVehicle, headingUp, glide, followOffset]);

  // Following a fixed centre (the home screen): no glide, just keep it in view.
  useEffect(() => {
    if (!map || !following || !focusPoint || followVehicle) return;
    map.panTo(focusPoint);
    if (camera) {
      noteZoom(camera.zoom);
      map.setZoom(camera.zoom);
      map.setHeading?.(0);
      map.setTilt?.(DRIVING_TILT);
    }
  }, [map, following, focusPoint, followVehicle, camera]);

  return null;
}

const METERS_PER_DEGREE_LAT = 111_320;

/** The point `meters` from `from` along `bearing` (degrees). Flat-earth: fine over a few km. */
function offsetPoint(from: LatLng, bearing: number, meters: number): LatLng {
  const radians = (bearing * Math.PI) / 180;
  const lat = from.lat + (meters * Math.cos(radians)) / METERS_PER_DEGREE_LAT;
  const lng =
    from.lng +
    (meters * Math.sin(radians)) / (METERS_PER_DEGREE_LAT * Math.cos((from.lat * Math.PI) / 180));
  return { lat, lng };
}

/**
 * How far ahead of the car to aim the camera so the car shows `fraction` of the map height below
 * the middle. Measured on the map as it is drawn now (tilt included) through the overlay's
 * projection, then scaled to the zoom being applied; a top-down estimate stands in until the
 * projection is ready.
 */
function lowCarOffsetMeters(
  map: google.maps.Map,
  probe: google.maps.OverlayView,
  pose: Pose,
  fraction: number,
): number {
  // A map whose API did not finish loading (a filtered network) may lack its div or projection.
  const div = map.getDiv?.() as HTMLElement | undefined;
  const width = div?.clientWidth ?? 0;
  const height = div?.clientHeight ?? 0;
  if (height === 0) return 0;
  const pixels = height * fraction;
  try {
    const projection = probe.getProjection();
    const center = map.getCenter();
    const zoom = map.getZoom();
    if (projection && center && zoom != null) {
      const below = projection.fromContainerPixelToLatLng(
        new google.maps.Point(width / 2, height / 2 + pixels),
      );
      if (below) {
        const measured = distanceMeters({ lat: center.lat(), lng: center.lng() }, {
          lat: below.lat(),
          lng: below.lng(),
        });
        if (measured > 0) return measured * Math.pow(2, zoom - pose.zoom);
      }
    }
  } catch {
    // Fall through to the top-down estimate.
  }
  const metersPerPixel =
    (156_543.03392 * Math.cos((pose.position.lat * Math.PI) / 180)) / Math.pow(2, pose.zoom);
  return pixels * metersPerPixel;
}
