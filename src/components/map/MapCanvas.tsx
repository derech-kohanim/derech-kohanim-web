import { lazy, Suspense, useEffect } from 'react';

import { env } from '@/env';
import { useMapLook } from '@/state/MapLookProvider';

import { SchematicMap } from './SchematicMap';
import type { MapCanvasProps } from './types';

const GoogleMapCanvas = lazy(() =>
  import('./GoogleMapCanvas').then((module) => ({ default: module.GoogleMapCanvas })),
);

/** One entry point: the Google map when a key exists, the schematic map otherwise. */
export function MapCanvas(props: MapCanvasProps) {
  // The automatic day/night switch follows sunrise and sunset where the map is.
  const { noteLocation } = useMapLook();
  const sunReference = props.vehicle ?? props.center ?? props.origin ?? props.destination ?? null;
  useEffect(() => {
    if (sunReference) noteLocation(sunReference);
  }, [noteLocation, sunReference]);

  if (!env.googleMapsKey) return <SchematicMap {...props} />;

  return (
    <Suspense fallback={<SchematicMap {...props} />}>
      <GoogleMapCanvas {...props} />
    </Suspense>
  );
}

export type { MapCanvasProps };
