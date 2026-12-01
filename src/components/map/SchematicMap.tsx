import { useEffect, useMemo } from 'react';
import type {
  DangerZoneFeature,
  GeoJsonLineString,
  LatLng,
  Stringency,
  ZoneFeature,
} from '@dk/shared';
import { useTranslation } from 'react-i18next';

import { toLatLngs } from '@/lib/geo';
import { EVENT_EMOJI, type TrafficSegment } from '@/navigation/events';

import { useMapLook } from '@/state/MapLookProvider';

import { useGlidedPose } from './glide';
import { mapPalette, paletteCssVars } from './mapLook';
import styles from './map.module.css';
import { splitRouteAt } from './routeSplit';
import type { MapCanvasProps } from './types';

const ZONE_CLASS: Record<Stringency, string> = {
  basic: styles.zoneBasic,
  taharat: styles.zoneTaharat,
  machmirim: styles.zoneMachmirim,
};

const zoneClass = (stringency: Stringency) => ZONE_CLASS[stringency] ?? styles.zone;

const WIDTH = 1000;
const HEIGHT = 700;
const PADDING = 0.14;

interface Bounds {
  minLng: number;
  maxLng: number;
  minLat: number;
  maxLat: number;
}

function collectBounds(
  zones: (ZoneFeature | DangerZoneFeature)[],
  lines: (GeoJsonLineString | null | undefined)[],
  points: (LatLng | null | undefined)[],
): Bounds {
  const lngs: number[] = [];
  const lats: number[] = [];

  for (const zone of zones) {
    for (const ring of zone.geometry.coordinates) {
      for (const [lng, lat] of ring) {
        lngs.push(lng);
        lats.push(lat);
      }
    }
  }
  for (const line of lines) {
    for (const [lng, lat] of line?.coordinates ?? []) {
      lngs.push(lng);
      lats.push(lat);
    }
  }
  for (const point of points) {
    if (point) {
      lngs.push(point.lng);
      lats.push(point.lat);
    }
  }

  if (lngs.length === 0) {
    return { minLng: 34.79, maxLng: 34.88, minLat: 32.05, maxLat: 32.11 };
  }

  const minLng = Math.min(...lngs);
  const maxLng = Math.max(...lngs);
  const minLat = Math.min(...lats);
  const maxLat = Math.max(...lats);
  const padLng = (maxLng - minLng || 0.01) * PADDING;
  const padLat = (maxLat - minLat || 0.01) * PADDING;

  return {
    minLng: minLng - padLng,
    maxLng: maxLng + padLng,
    minLat: minLat - padLat,
    maxLat: maxLat + padLat,
  };
}

/** Latitude span shown at a given zoom level, halving with each step in. */
function spanForZoom(zoom: number): number {
  return 0.02 * Math.pow(2, 15 - zoom);
}

function boundsAround(center: LatLng, zoom: number): Bounds {
  const latSpan = spanForZoom(zoom);
  const lngSpan = latSpan * 1.4;
  return {
    minLng: center.lng - lngSpan,
    maxLng: center.lng + lngSpan,
    minLat: center.lat - latSpan,
    maxLat: center.lat + latSpan,
  };
}

/**
 * Schematic map used when no Google Maps key is configured. It draws the same geometry the
 * real map draws, plus the traffic overlay and the on-route events, so every screen stays
 * reviewable without a billing account.
 */
export function SchematicMap({
  zones,
  dangerZones = [],
  onZoneSelect,
  origin,
  destination,
  route,
  alternativeRoutes = [],
  unavoidedRoute,
  naiveRoute,
  vehicle,
  vehicleHeading,
  verifiedClean = true,
  focusOnVehicle = false,
  followOffset = 0,
  center,
  camera,
  onVisibleBoundsChange,
  traffic = [],
  events = [],
}: MapCanvasProps) {
  const { t } = useTranslation();
  // Day or night colours for the drawing, matching the Google map's look.
  const { night } = useMapLook();
  const paletteStyle = useMemo(() => paletteCssVars(mapPalette(night)), [night]);

  // The vehicle, the driving zoom and the heading glide between fixes, frame by frame; the frame
  // and the marker are drawn from the glided pose. The visible area reported upward stays on the
  // fixes, so the zone filter does not re-run on every frame.
  const glided = useGlidedPose(
    vehicle ? { position: vehicle, heading: vehicleHeading ?? 0, zoom: camera?.zoom ?? 16 } : null,
  );
  const shownVehicle = vehicle ? glided?.position ?? vehicle : null;
  const shownHeading = vehicle ? glided?.heading ?? vehicleHeading : vehicleHeading;
  const shownZoom = vehicle && glided ? glided.zoom : camera?.zoom ?? 16;

  // The point the camera holds: the vehicle while driving, or a given centre (home screen).
  const focusPoint = focusOnVehicle ? vehicle : center;
  const shownFocus = focusOnVehicle ? shownVehicle : center;
  const following = Boolean(focusPoint) && Boolean(camera) && (camera?.follow ?? true);

  // Where the vehicle cuts the route: the driven part is drawn grey beneath the part ahead.
  const split = useMemo(
    () => (route && vehicle ? splitRouteAt(toLatLngs(route.coordinates), vehicle) : null),
    [route, vehicle],
  );

  const bounds = useMemo(
    () =>
      following && shownFocus
        ? boundsAround(shownFocus, shownZoom)
        : collectBounds(
            [...zones, ...dangerZones],
            [route, naiveRoute, unavoidedRoute, ...alternativeRoutes],
            [origin, destination, vehicle],
          ),
    [
      following,
      shownFocus,
      shownZoom,
      zones,
      dangerZones,
      route,
      naiveRoute,
      unavoidedRoute,
      alternativeRoutes,
      origin,
      destination,
      vehicle,
    ],
  );

  // What is reported upward, so the screen can filter the zone layers to what is on screen. In
  // the camera-driven branch that is the visible frame itself, so zooming out really does reveal
  // more zones. The fit branch derives its frame FROM the drawn geometry, zones included, so the
  // trip geometry alone is reported there: feeding a zone-derived box back into the zone filter
  // would leave it chasing its own tail.
  const reportedBounds = useMemo(() => {
    if (following && focusPoint) return boundsAround(focusPoint, camera?.zoom ?? 16);
    const lines = [route, naiveRoute, unavoidedRoute, ...alternativeRoutes];
    const points = [origin, destination, vehicle];
    // Nothing to anchor on: stay quiet and let the screen's own fallback bounds decide.
    if (!lines.some(Boolean) && !points.some(Boolean)) return null;
    return collectBounds([], lines, points);
  }, [
    following,
    focusPoint,
    camera?.zoom,
    route,
    naiveRoute,
    unavoidedRoute,
    alternativeRoutes,
    origin,
    destination,
    vehicle,
  ]);

  // Memoised above, so this only fires on a real camera or geometry change; no debounce needed.
  useEffect(() => {
    if (onVisibleBoundsChange && reportedBounds) onVisibleBoundsChange(reportedBounds);
  }, [onVisibleBoundsChange, reportedBounds]);

  const toX = (lng: number) => ((lng - bounds.minLng) / (bounds.maxLng - bounds.minLng)) * WIDTH;
  const toY = (lat: number) =>
    HEIGHT - ((lat - bounds.minLat) / (bounds.maxLat - bounds.minLat)) * HEIGHT;

  const pathOf = (line: GeoJsonLineString) =>
    line.coordinates
      .map(([lng, lat], index) => `${index === 0 ? 'M' : 'L'} ${toX(lng)} ${toY(lat)}`)
      .join(' ');

  const pointsPath = (coordinates: [number, number][]) =>
    coordinates
      .map(([lng, lat], index) => `${index === 0 ? 'M' : 'L'} ${toX(lng)} ${toY(lat)}`)
      .join(' ');

  // While driving, the route ahead starts at the drawn marker and the driven part ends there.
  const here: [number, number] | null = shownVehicle ? [shownVehicle.lng, shownVehicle.lat] : null;
  const aheadPath =
    route && split && here
      ? pointsPath([here, ...route.coordinates.slice(split.aheadStart)])
      : route
        ? pathOf(route)
        : '';
  const traveledPath =
    route && split && here
      ? pointsPath([...route.coordinates.slice(0, split.behindEnd + 1), here])
      : null;

  const segmentPath = (segment: TrafficSegment) =>
    (route?.coordinates.slice(segment.fromIndex, segment.toIndex + 1) ?? [])
      .map(([lng, lat], index) => `${index === 0 ? 'M' : 'L'} ${toX(lng)} ${toY(lat)}`)
      .join(' ');

  // Heading up rotates the world around the vehicle; the arrow then points straight up.
  const headingUp = following && (camera?.headingUp ?? false);
  const rotation = headingUp ? -(shownHeading ?? 0) : 0;
  const arrowRotation = headingUp ? 0 : shownHeading ?? 0;
  const centerX = shownVehicle ? toX(shownVehicle.lng) : WIDTH / 2;
  const centerY = shownVehicle ? toY(shownVehicle.lat) : HEIGHT / 2;

  return (
    // Not selectable: the SVG's own <text> glyphs and the hint below would otherwise turn a
    // pan into a text selection, and the browser would keep the rest of the drag.
    <div
      className={`${styles.canvas} dk-no-select`}
      style={paletteStyle}
      data-map-look={night ? 'night' : 'day'}
    >
      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        preserveAspectRatio="xMidYMid slice"
        className={styles.svg}
        // The car sits low while following: the drawing runs past the bottom edge, so its middle
        // (where the car is) lands `followOffset` of the height below the middle of the map.
        style={
          following && focusOnVehicle && followOffset > 0
            ? { blockSize: `${(1 + 2 * followOffset) * 100}%` }
            : undefined
        }
        role="img"
        aria-label={t('map.fallbackTitle')}
      >
        <g transform={`rotate(${rotation} ${centerX} ${centerY})`}>
          <g className={styles.grid}>
            {Array.from({ length: 21 }, (_, index) => (
              <line
                key={`v${index}`}
                x1={((index - 5) * WIDTH) / 10}
                y1={-HEIGHT}
                x2={((index - 5) * WIDTH) / 10}
                y2={HEIGHT * 2}
              />
            ))}
            {Array.from({ length: 16 }, (_, index) => (
              <line
                key={`h${index}`}
                x1={-WIDTH}
                y1={((index - 4) * HEIGHT) / 7}
                x2={WIDTH * 2}
                y2={((index - 4) * HEIGHT) / 7}
              />
            ))}
          </g>

          {zones.map((zone) => (
            <polygon
              key={zone.properties.id}
              className={`${zoneClass(zone.properties.stringency)} ${
                onZoneSelect ? styles.zoneInteractive : ''
              }`}
              points={zone.geometry.coordinates[0]
                .map(([lng, lat]) => `${toX(lng)},${toY(lat)}`)
                .join(' ')}
              onClick={
                onZoneSelect
                  ? () => onZoneSelect({ kind: 'stringency', feature: zone })
                  : undefined
              }
            />
          ))}

          {dangerZones.map((zone) => (
            <polygon
              key={`danger-${zone.properties.id}`}
              className={`${styles.zoneDanger} ${onZoneSelect ? styles.zoneInteractive : ''}`}
              points={zone.geometry.coordinates[0]
                .map(([lng, lat]) => `${toX(lng)},${toY(lat)}`)
                .join(' ')}
              onClick={
                onZoneSelect ? () => onZoneSelect({ kind: 'danger', feature: zone }) : undefined
              }
            />
          ))}

          {naiveRoute && <path className={styles.routeNaive} d={pathOf(naiveRoute)} />}
          {alternativeRoutes.map((geometry, index) =>
            geometry ? (
              <path key={`alt-${index}`} className={styles.routeAlt} d={pathOf(geometry)} />
            ) : null,
          )}
          {unavoidedRoute && (
            <path className={styles.routeUnavoided} d={pathOf(unavoidedRoute)} />
          )}
          {route && (
            <>
              {traveledPath && <path className={styles.routeTraveled} d={traveledPath} />}
              <path
                className={`${styles.routeCasing} ${
                  verifiedClean ? '' : styles['routeCasing--unverified']
                }`}
                d={aheadPath}
              />
              <path
                className={`${styles.route} ${verifiedClean ? '' : styles['route--unverified']}`}
                d={aheadPath}
              />
              {traffic.map((segment, index) => (
                <path
                  key={index}
                  className={
                    segment.level === 'heavy' ? styles.trafficHeavy : styles.trafficModerate
                  }
                  d={segmentPath(segment)}
                />
              ))}
            </>
          )}

          {events.map((event) => (
            <g
              key={event.id}
              transform={`translate(${toX(event.location.lng)} ${toY(event.location.lat)})`}
            >
              <circle className={styles.eventPin} r={17} />
              <text className={styles.eventGlyph} textAnchor="middle" dominantBaseline="central">
                {EVENT_EMOJI[event.type]}
              </text>
            </g>
          ))}

          {origin && <Endpoint x={toX(origin.lng)} y={toY(origin.lat)} kind="origin" />}
          {destination && (
            <Endpoint x={toX(destination.lng)} y={toY(destination.lat)} kind="destination" />
          )}
        </g>

        {shownVehicle && (
          <g transform={`translate(${centerX} ${centerY})`}>
            <circle className={styles.vehicleHalo} r={30} />
            <g transform={`rotate(${arrowRotation})`}>
              <path className={styles.vehicle} d="M 0 -16 L 12 14 L 0 7 L -12 14 Z" />
            </g>
          </g>
        )}
      </svg>
      {/* Nothing but the driving information competes for attention while moving. */}
      {!focusOnVehicle && <span className={styles.note}>{t('map.fallbackHint')}</span>}
    </div>
  );
}

function Endpoint({ x, y, kind }: { x: number; y: number; kind: 'origin' | 'destination' }) {
  return (
    <g>
      <circle cx={x} cy={y} r={13} className={styles.endpointOuter} />
      <circle
        cx={x}
        cy={y}
        r={9}
        className={kind === 'origin' ? styles.endpointOrigin : styles.endpointDestination}
      />
    </g>
  );
}
