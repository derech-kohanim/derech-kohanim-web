import type { CSSProperties } from 'react';

/**
 * The colours of everything the app draws on the map, per map look. They follow the map's
 * day/night look, not the app theme: a night map under a light app theme still needs the bright
 * night overlays. Mirrors the Android MapOverlayPalette; the zone, danger, warning and surface
 * values are the light and dark values of the same tokens in `tokens.css`.
 */
export interface MapPalette {
  night: boolean;
  /** Base map colour, for the schematic map and behind a loading Google map. */
  background: string;
  /** Schematic map grid lines. */
  grid: string;
  routeCasing: string;
  routeActive: string;
  routeCasingDanger: string;
  routeActiveDanger: string;
  routeAlt: string;
  /** The stretch already driven. */
  traveled: string;
  routeNaive: string;
  /** The navigation arrow. */
  puckFill: string;
  puckHalo: string;
  puckStroke: string;
  zoneBasic: string;
  zoneTaharat: string;
  zoneMachmirim: string;
  zoneDanger: string;
  zoneFillAlpha: number;
  dangerFillAlpha: number;
  /** Heavy traffic. */
  danger: string;
  /** Moderate traffic and the unavoided comparison route. */
  warning: string;
  /** Event pins and endpoint rings. */
  surface: string;
  border: string;
  /** The origin endpoint dot. */
  ink: string;
}

/** Day: the Waze blue route over a darker casing, grey for the stretch already driven. */
export const DAY_PALETTE: MapPalette = {
  night: false,
  background: '#eef0ec',
  grid: '#d6d9d3',
  routeCasing: '#1565C0',
  routeActive: '#2D8CFF',
  routeCasingDanger: '#7F1D1D',
  routeActiveDanger: 'hsl(4 76% 40%)',
  routeAlt: '#9AA5B1',
  traveled: '#9AA0A6',
  routeNaive: 'hsl(218 12% 55%)',
  puckFill: '#1A73E8',
  puckHalo: 'rgb(26 115 232 / 0.2)',
  puckStroke: '#FFFFFF',
  zoneBasic: 'hsl(330 78% 56%)',
  zoneTaharat: 'hsl(24 46% 40%)',
  zoneMachmirim: 'hsl(30 92% 52%)',
  zoneDanger: 'hsl(272 60% 52%)',
  zoneFillAlpha: 0.24,
  dangerFillAlpha: 0.32,
  danger: 'hsl(4 76% 40%)',
  warning: 'hsl(38 94% 50%)',
  surface: '#FFFFFF',
  border: 'hsl(219 33% 92%)',
  ink: 'hsl(217 34% 12%)',
};

/**
 * Night: a lighter, brighter route (a sky-blue line over a mid-blue casing) so it glows on the
 * navy map, the brighter dark-theme zone tokens with a stronger fill, and a driven stretch that is
 * visible but sits well below the route ahead.
 */
export const NIGHT_PALETTE: MapPalette = {
  night: true,
  background: '#1b2330',
  grid: '#2c3647',
  routeCasing: '#1E6FD9',
  routeActive: '#5CB8FF',
  routeCasingDanger: '#A12A22',
  routeActiveDanger: 'hsl(4 92% 69%)',
  routeAlt: '#6B7A8F',
  traveled: '#A3ACB9',
  routeNaive: 'hsl(218 10% 58%)',
  puckFill: '#3D8BFF',
  puckHalo: 'rgb(99 169 255 / 0.3)',
  puckStroke: '#FFFFFF',
  zoneBasic: 'hsl(330 80% 64%)',
  zoneTaharat: 'hsl(24 48% 52%)',
  zoneMachmirim: 'hsl(30 92% 60%)',
  zoneDanger: 'hsl(272 66% 64%)',
  zoneFillAlpha: 0.32,
  dangerFillAlpha: 0.38,
  danger: 'hsl(4 92% 69%)',
  warning: 'hsl(40 94% 60%)',
  surface: 'hsl(219 38% 15%)',
  border: 'hsl(220 32% 22%)',
  ink: 'hsl(218 48% 95%)',
};

export function mapPalette(night: boolean): MapPalette {
  return night ? NIGHT_PALETTE : DAY_PALETTE;
}

/** The colour of one stringency layer. */
export function zoneColor(palette: MapPalette, stringency: string): string {
  switch (stringency) {
    case 'basic':
      return palette.zoneBasic;
    case 'machmirim':
      return palette.zoneMachmirim;
    default:
      return palette.zoneTaharat;
  }
}

/** The palette as CSS custom properties, for the schematic map's stylesheet. */
export function paletteCssVars(palette: MapPalette): CSSProperties {
  return {
    '--map-background': palette.background,
    '--map-grid': palette.grid,
    '--map-route-casing': palette.routeCasing,
    '--map-route-active': palette.routeActive,
    '--map-route-casing-danger': palette.routeCasingDanger,
    '--map-route-active-danger': palette.routeActiveDanger,
    '--map-route-alt': palette.routeAlt,
    '--map-traveled': palette.traveled,
    '--map-route-naive': palette.routeNaive,
    '--map-puck-fill': palette.puckFill,
    '--map-puck-halo': palette.puckHalo,
    '--map-puck-stroke': palette.puckStroke,
    '--map-zone-basic': palette.zoneBasic,
    '--map-zone-taharat': palette.zoneTaharat,
    '--map-zone-machmirim': palette.zoneMachmirim,
    '--map-zone-danger': palette.zoneDanger,
    '--map-zone-fill-alpha': String(palette.zoneFillAlpha),
    '--map-danger-fill-alpha': String(palette.dangerFillAlpha),
    '--map-danger': palette.danger,
    '--map-warning': palette.warning,
    '--map-surface': palette.surface,
    '--map-border': palette.border,
    '--map-ink': palette.ink,
  } as CSSProperties;
}
