import { useMemo } from 'react';
import type { Maneuver, RouteResult } from '@dk/shared';
import { useTranslation } from 'react-i18next';

import { Sheet } from '@/components/ui';
import { currentLanguage } from '@/i18n';
import { formatDistance } from '@/lib/format';
import { isZoneManeuver, maneuverIcon, maneuverText } from '@/lib/maneuver';

import { EVENT_EMOJI, eventLabel, type RouteEvent } from './events';
import styles from './navigation.module.css';

export interface StepListProps {
  open: boolean;
  onClose: () => void;
  route: RouteResult;
  currentIndex: number;
  /** The route's alerts (zones, cameras, rail crossings, reports). */
  events?: RouteEvent[];
  /** How far along the route the driver is, to list only what is still ahead. */
  travelledMeters?: number;
}

/**
 * The whole route as a scrollable step list, opened by tapping the next-step banner, followed by
 * what is on the route ahead, nearest first, like Waze's list under the instruction.
 */
export function StepList({
  open,
  onClose,
  route,
  currentIndex,
  events = [],
  travelledMeters = 0,
}: StepListProps) {
  const { t } = useTranslation();
  const language = currentLanguage();

  const ahead = useMemo(
    () =>
      events
        .map((event) => ({ event, distanceMeters: event.routeDistanceMeters - travelledMeters }))
        .filter((item) => item.distanceMeters >= 0)
        .sort((a, b) => a.distanceMeters - b.distanceMeters),
    [events, travelledMeters],
  );

  return (
    <Sheet open={open} onClose={onClose} title={t('navigation.stepListTitle')}>
      <ol className={styles.stepList}>
        {route.maneuvers.map((maneuver: Maneuver, index) => {
          const Icon = maneuverIcon(maneuver.action);
          const zone = isZoneManeuver(maneuver.action);
          const current = index === currentIndex;
          return (
            <li
              key={maneuver.id}
              className={`${styles.step} ${zone ? styles['step--zone'] : ''} ${
                current ? styles['step--current'] : ''
              }`}
              aria-current={current ? 'step' : undefined}
            >
              <span className={styles.stepIcon}>
                <Icon size={22} aria-hidden />
              </span>
              <span className={styles.stepText}>
                <span className={styles.stepInstruction}>
                  {maneuverText(maneuver, t, language)}
                </span>
                {current && <span className={styles.stepNow}>{t('navigation.currentStep')}</span>}
              </span>
              {maneuver.distanceMeters > 0 && (
                <span className={styles.stepDistance}>
                  {formatDistance(maneuver.distanceMeters, language)}
                </span>
              )}
            </li>
          );
        })}
      </ol>

      <h3 className={styles.onRouteTitle}>{t('navigation.onRouteTitle')}</h3>
      {ahead.length === 0 ? (
        <p className={styles.onRouteEmpty}>{t('navigation.onRouteEmpty')}</p>
      ) : (
        <ul className={styles.stepList}>
          {ahead.map(({ event, distanceMeters }) => (
            <li
              key={event.id}
              className={`${styles.step} ${event.type === 'zone' ? styles['step--zone'] : ''}`}
            >
              <span className={styles.stepIcon} aria-hidden>
                {EVENT_EMOJI[event.type]}
              </span>
              <span className={styles.stepText}>
                <span className={styles.stepInstruction}>{eventLabel(event, language, t)}</span>
              </span>
              <span className={styles.stepDistance}>{formatDistance(distanceMeters, language)}</span>
            </li>
          ))}
        </ul>
      )}
    </Sheet>
  );
}
