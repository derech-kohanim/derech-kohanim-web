import { useEffect, useMemo, useRef, useState } from 'react';
import type { LatLng, NavFeedbackRating } from '@dk/shared';
import {
  ArrowUp,
  AudioLines,
  OctagonAlert,
  ThumbsDown,
  ThumbsUp,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useSearchParams } from 'react-router-dom';

import { CertaintyIndicator } from '@/components/certainty/CertaintyIndicator';
import { MapCanvas } from '@/components/map/MapCanvas';
import { MapControls } from '@/components/map/MapControls';
import { DEFAULT_CAMERA, type MapCamera } from '@/components/map/types';
import { drivingZoom } from '@/components/map/zoom';
import { StatusBanner } from '@/components/status/StatusBanner';
import { api } from '@/api';
import { Badge, Button, Dialog, IconButton, Input, useToast } from '@/components/ui';
import { env } from '@/env';
import { analytics } from '@/lib/analytics';
import { useConnectivity } from '@/lib/useConnectivity';
import { currentLanguage } from '@/i18n';
import { formatDistance } from '@/lib/format';
import { maneuverIcon, maneuverText } from '@/lib/maneuver';
import { useVisibleZones } from '@/lib/useVisibleZones';
import { referenceBounds } from '@/lib/zoneFilter';
import { EVENT_EMOJI, eventLabel, type RouteEventType } from '@/navigation/events';
import { ReportSheet } from '@/navigation/ReportSheet';
import { DriveBottomBar, SimulationStrip } from '@/navigation/DriveBars';
import {
  LANES_SHOW_WITHIN_METERS,
  LaneRow,
  SecondTurn,
  StreetPill,
  THEN_SHOW_WITHIN_METERS,
  useLongPress,
} from '@/navigation/DriveHud';
import {
  isOverLimit,
  SPEEDING_ALERT_MARGIN_KMH,
  SPEEDING_MARGIN_KMH,
  Speedometer,
  speedLimitAt,
} from '@/navigation/Speedometer';
import { StepList } from '@/navigation/StepList';
import { AlertThrottle } from '@/navigation/tripwire';
import { ManeuverAnnouncer, spokenRung } from '@/navigation/maneuverAnnouncer';
import { useNavigationRun } from '@/navigation/useNavigationRun';
import { useRouteEventBundle } from '@/navigation/useRouteEventBundle';
import { useRouteEvents } from '@/navigation/useRouteEvents';
import { usePreferences } from '@/state/PreferencesProvider';
import { useTrip } from '@/state/TripProvider';
import {
  assembleAlertPhrase,
  assembleManeuverPhrase,
  assembleReroutePhrase,
  assembleZonePhrase,
  type AlertPhraseKind,
} from '@/voice/phrase';
import { voiceEngine } from '@/voice/VoiceEngine';
import { useTour } from '@/tour/Tour';
import type { ReportContext } from '@/screens/Report';
import { VoiceSettings } from '@/voice/VoiceSettings';

import navStyles from '@/navigation/navigation.module.css';
import styles from './screens.module.css';

/** While following, the car sits this fraction of the map height below the middle. */
const DRIVER_BELOW_CENTER = 0.25;
/** A traffic delay longer than this colours the time left in the bottom bar. */
const TRAFFIC_DELAY_NOTICE_SECONDS = 60;
/** Below this speed the heading is too unreliable to send with a reroute. */
const REROUTE_HEADING_MIN_MPS = 2;
/** In-drive reporting is temporarily hidden. Flip to re-enable the "+" button and its sheet. */
const REPORTING_ENABLED = false;
/** How long overview stays framed before snapping back to follow, while the vehicle is moving. */
const OVERVIEW_AUTO_RETURN_MS = 10_000;
/** Above this speed (~7 km/h) the driver is under way, so overview should not linger. */
const OVERVIEW_MOVING_MPS = 2;
/** Repeat the "you are inside a zone" warning at most this often while it stays true. */
const ZONE_INSIDE_REPEAT_MS = 60_000;
/** Re-announce an approaching zone only after this long, e.g. after leaving and re-approaching. */
const ZONE_AHEAD_REPEAT_MS = 120_000;
/** While off route with no connection, repeat "return to the route" this often. */
const RETURN_TO_ROUTE_REPEAT_MS = 30_000;
/** A GPS loss is announced at most this often, so a flapping signal does not nag. */
const GPS_ALERT_REPEAT_MS = 60_000;
/** While well over the limit, repeat the speeding alert at most this often. */
const SPEEDING_REPEAT_MS = 60_000;
/** A road alert (camera, crossing) is spoken once per event; this only guards a re-render storm. */
const ROAD_ALERT_REPEAT_MS = 10 * 60_000;

/**
 * Good/bad end-of-trip rating. A thumbs-down reveals an optional free-text field so the driver
 * can say what went wrong. Rating stays lifted in the screen so both the arrival and the early
 * stop dialogs can submit it before leaving.
 */
function FeedbackFields({
  rating,
  onRate,
  text,
  onText,
}: {
  rating: NavFeedbackRating | null;
  onRate: (rating: NavFeedbackRating) => void;
  text: string;
  onText: (text: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className={styles.feedback}>
      <span className={styles.feedbackPrompt}>{t('navigation.feedbackPrompt')}</span>
      <div className={styles.feedbackChoices}>
        <button
          type="button"
          className={styles.feedbackChoice}
          data-selected={rating === 'good'}
          aria-pressed={rating === 'good'}
          onClick={() => onRate('good')}
        >
          <ThumbsUp size={24} aria-hidden />
          {t('navigation.feedbackGood')}
        </button>
        <button
          type="button"
          className={styles.feedbackChoice}
          data-selected={rating === 'bad'}
          aria-pressed={rating === 'bad'}
          onClick={() => onRate('bad')}
        >
          <ThumbsDown size={24} aria-hidden />
          {t('navigation.feedbackBad')}
        </button>
      </div>
      {rating === 'bad' && (
        <Input
          value={text}
          onChange={(event) => onText(event.target.value)}
          placeholder={t('navigation.feedbackProblemPlaceholder')}
          autoFocus
        />
      )}
    </div>
  );
}

export function Navigation() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const toast = useToast();
  const [params] = useSearchParams();
  const simulated = params.get('simulate') === '1';
  const language = currentLanguage();

  const { preferences, update } = usePreferences();
  const { route, zones, dangerZones, destination, recomputeFrom, hydrateFromCache } = useTrip();
  // The local tripwire checks the full loaded layers, so it keeps alerting with no connection.
  // Danger zones are included only while the driver asked to avoid them.
  const tripwireZones = useMemo(
    () =>
      zones
        ? {
            zones: zones.features,
            dangerZones: preferences.avoidDangerZones ? dangerZones?.features ?? [] : [],
          }
        : null,
    [zones, dangerZones, preferences.avoidDangerZones],
  );
  const run = useNavigationRun(route, simulated, tripwireZones);
  // Spoken texts are the same for every voice; only the server's recorded speaker differs.
  const vt = t;
  /** Per-situation repeat limits for every spoken alert on this screen. */
  const alertThrottle = useRef(new AlertThrottle());

  /** Speaks a one-clip road or status alert, at most once per `intervalMs` for its key. */
  function speakAlert(
    kind: AlertPhraseKind,
    key: string,
    intervalMs: number,
    options: { limitKmh?: number } = {},
  ) {
    if (!alertThrottle.current.shouldFire(key, intervalMs)) return;
    voiceEngine.announce({
      id: `${key}-${Date.now()}`,
      groupId: `alert-${kind}`,
      phrase: assembleAlertPhrase(kind, vt, options),
      priority: 'zone',
    });
  }
  const online = useConnectivity();
  const [recalculating, setRecalculating] = useState(false);

  const [camera, setCamera] = useState<MapCamera>(DEFAULT_CAMERA);
  const [overview, setOverview] = useState(false);
  const [stepsOpen, setStepsOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  /** Problems the driver flagged with one tap during the drive, offered for a report at the end. */
  const [marks, setMarks] = useState<{ location: LatLng | null; at: number }[]>([]);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [voiceDialogOpen, setVoiceDialogOpen] = useState(false);
  // Mute: a short tap toggles the voice, a long press opens the voice settings.
  const muteLongPress = useLongPress(() => setVoiceDialogOpen(true));
  // The bottom bar's actions drawer (steps, voice, mark a problem, stop).
  const [actionsOpen, setActionsOpen] = useState(false);
  const [feedbackRating, setFeedbackRating] = useState<NavFeedbackRating | null>(null);
  const [feedbackText, setFeedbackText] = useState('');

  const { bundle, events, submitReport } = useRouteEventBundle(route);
  const { approaching } = useRouteEvents(events, run.travelledMeters);

  // A reload mid-drive loses the in-memory route. Before bouncing home, try to restore the route
  // (and its zones + voice) from the offline cache, so a refresh or a connectivity blip resumes
  // the drive instead of dropping it. Runs once on mount; a restore populates `route` in context.
  useEffect(() => {
    if (route) return;
    let active = true;
    void hydrateFromCache().then((restored) => {
      if (active && !restored) navigate('/', { replace: true });
    });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    voiceEngine.setEnabled(preferences.voiceEnabled);
  }, [preferences.voiceEnabled]);

  // Report a completed drive once, when the run reaches its destination.
  useEffect(() => {
    if (run.status === 'arrived') analytics.event('navigation_arrived');
  }, [run.status]);

  // The drive is recorded on the server as a navigation session, so the admin console sees real
  // drives. Best effort: no network, or a route the server will not start a session on, never
  // affects the drive. One session per drive; a reroute keeps it.
  const session = useRef<{ id: string | null; ended: boolean }>({ id: null, ended: false });
  const hasRoute = route != null;
  useEffect(() => {
    if (!route) return;
    const current = { id: null as string | null, ended: false };
    session.current = current;
    api
      .startNavigation(route.id, simulated)
      .then((created) => {
        current.id = created.id;
        // The screen closed while the session was being created: close it right away.
        if (current.ended) void api.endNavigation(created.id, false).catch(() => undefined);
      })
      .catch(() => undefined);
    return () => endSession(current, false);
    // One session per drive: keyed on there being a route, not on its id (reroutes keep it).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasRoute, simulated]);
  useEffect(() => {
    if (run.status === 'arrived') endSession(session.current, true);
  }, [run.status]);

  useEffect(() => {
    // Surfacing the assembled phrase makes the voice path verifiable without audio hardware.
    if (env.mock || import.meta.env.DEV) {
      voiceEngine.onAnnounce = (text, channel) => console.info(`[voice:${channel}] ${text}`);
    }
    return () => {
      voiceEngine.reset();
      voiceEngine.onAnnounce = undefined;
    };
  }, []);

  const maneuver = route?.maneuvers[run.currentManeuverIndex] ?? null;
  // The step being driven now (the one before the upcoming manoeuvre), for the street pill.
  const currentStep = route?.maneuvers[Math.max(0, run.currentManeuverIndex - 1)] ?? null;
  const next = route?.maneuvers[run.currentManeuverIndex + 1] ?? null;

  // Draw only the zones the driving camera is showing, so country-wide data stays performant while
  // driving and an overview or a pinch out still fills in the zones it uncovers. The route
  // corridor is the fallback frame, used until the map reports its first viewport.
  const fallbackBounds = useMemo(
    () => referenceBounds([destination?.location ?? null], [route?.geometry ?? null], 0.05),
    [destination, route],
  );
  const nearbyZones = useVisibleZones(zones?.features, dangerZones?.features, fallbackBounds);

  // The driving zone alert stays glanceable: the name is in the banner, the city and the short
  // reason (the halachic why) go on the secondary line.
  const alertZone = run.zoneAlert?.zone ?? null;
  const zoneReason = alertZone
    ? [alertZone.city, alertZone.description].filter(Boolean).join(' · ')
    : '';

  const instruction = useMemo(
    () => (maneuver ? maneuverText(maneuver, t, language) : ''),
    [maneuver, t, language],
  );

  // While auto zoom is on the driving speed picks the zoom, so entering navigation pulls the
  // camera in from the route overview by itself and eases out again at speed. A deliberate zoom
  // pins it until the driver recentres.
  const drivingCamera: MapCamera = useMemo(
    () => (camera.autoZoom ? { ...camera, zoom: drivingZoom(run.speedMps) } : camera),
    [camera, run.speedMps],
  );

  // A zone warning outranks the driving instruction, on screen and in the ear. Being inside a
  // zone repeats at a steady pace while it stays true; an approach is announced once per
  // approach, so a slow crawl towards a zone does not repeat it on every tick.
  const zoneAlertKey = run.zoneAlert
    ? `${run.zoneAlert.inside ? 'inside' : 'ahead'}:${run.zoneAlert.zone.name}`
    : null;
  useEffect(() => {
    if (!run.zoneAlert || !zoneAlertKey) return;
    const interval = run.zoneAlert.inside ? ZONE_INSIDE_REPEAT_MS : ZONE_AHEAD_REPEAT_MS;
    if (!alertThrottle.current.shouldFire(zoneAlertKey, interval)) return;
    const zoneName = language === 'he' ? run.zoneAlert.zone.nameHe : run.zoneAlert.zone.name;
    voiceEngine.announce({
      id: `${zoneAlertKey}-${Date.now()}`,
      groupId: `zone-${zoneName}`,
      phrase: assembleZonePhrase(zoneName, !run.zoneAlert.inside, vt),
      priority: 'zone',
    });
    // Keyed on the situation, not on the countdown distance.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoneAlertKey, language, vt]);

  // The spoken instruction is assembled from the manoeuvre fields, independent of the banner.
  // Each manoeuvre is said at most three times (early, near, now) at speed-dependent distances,
  // the same rules as the Android app, instead of once per rung of the distance ladder.
  const announcer = useRef(new ManeuverAnnouncer());
  useEffect(() => {
    announcer.current.reset();
  }, [route?.id]);
  useEffect(() => {
    if (!maneuver || run.status !== 'navigating') return;
    const stage = announcer.current.decide(maneuver.id, run.distanceToManeuverMeters, run.speedMps);
    if (stage === null) return;
    const spoken = stage === 3 ? 0 : spokenRung(run.distanceToManeuverMeters);
    const { phrase } = assembleManeuverPhrase(maneuver, spoken, language, vt);
    voiceEngine.announce({
      id: `${maneuver.id}-${stage}`,
      groupId: maneuver.id,
      phrase,
      priority: 'maneuver',
    });
  }, [maneuver, run.distanceToManeuverMeters, run.speedMps, run.status, language, vt]);

  /** Speaks the current instruction again on demand, at the live distance. */
  function repeatInstruction() {
    if (!maneuver) return;
    voiceEngine.unlock();
    const { phrase } = assembleManeuverPhrase(
      maneuver,
      run.distanceToManeuverMeters,
      language,
      vt,
    );
    voiceEngine.announce({
      id: `repeat-${maneuver.id}-${Date.now()}`,
      groupId: maneuver.id,
      phrase,
      priority: 'maneuver',
    });
  }

  // The instruction card: a tap opens the steps, a long press says the instruction again.
  const cardLongPress = useLongPress(() => repeatInstruction());

  // As soon as the vehicle passes a manoeuvre, flush any instruction still being spoken for a
  // manoeuvre already behind us, so fast progress cannot leave the voice lagging.
  useEffect(() => {
    voiceEngine.dropStale(maneuver?.id ?? null);
  }, [run.currentManeuverIndex, maneuver]);

  // Off-route: online, recompute from the live position and announce it. Offline there is no
  // way to recompute, so the driver is guided back to the route instead (below), and the
  // recompute runs as soon as the connection returns if the vehicle is still off route.
  useEffect(() => {
    if (!run.offRoute || recalculating || !online) return;
    const from = run.position ?? destination?.location ?? null;
    if (!from) return;
    setRecalculating(true);
    voiceEngine.announce({
      id: `reroute-${Date.now()}`,
      groupId: 'reroute',
      phrase: assembleReroutePhrase(vt),
      priority: 'zone',
    });
    // Moving: send the heading so the new route does not open with a U-turn.
    const heading = run.speedMps >= REROUTE_HEADING_MIN_MPS ? run.heading : undefined;
    void recomputeFrom(from, heading).finally(() => setRecalculating(false));
    // Intentionally keyed only on the off-route flag and connectivity: the guard above prevents
    // re-entry while a recompute is in flight, and a fresh route clears the flag in the run hook.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run.offRoute, online]);

  // Offline and off route: point back to the nearest part of the route and say so, repeating
  // at a steady pace; when the vehicle rejoins, confirm it once.
  const returning = !simulated && run.offRoute && !online && run.rejoin !== null;
  const wasReturning = useRef(false);
  useEffect(() => {
    if (returning) {
      wasReturning.current = true;
      speakAlert('return_to_route', 'return_to_route', RETURN_TO_ROUTE_REPEAT_MS);
      return;
    }
    if (wasReturning.current && !run.offRoute) {
      wasReturning.current = false;
      alertThrottle.current.reset('return_to_route');
      speakAlert('back_on_route', 'back_on_route', 0);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [returning, run.offRoute, run.rejoin?.distanceMeters]);

  // GPS lost and restored, spoken for a real drive only. The restore is said only after a loss.
  const gpsLost = !simulated && run.gpsLost;
  const hadGpsLoss = useRef(false);
  useEffect(() => {
    if (gpsLost) {
      hadGpsLoss.current = true;
      speakAlert('gps_lost', 'gps_lost', GPS_ALERT_REPEAT_MS);
    } else if (hadGpsLoss.current) {
      hadGpsLoss.current = false;
      speakAlert('gps_recovered', 'gps_recovered', 0);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gpsLost]);

  // Overview is a glance, not a mode: if the driver frames the whole route while actually under
  // way, snap back to follow after a short beat so guidance resumes on its own. When stopped
  // (speed at/below the threshold) they are likely studying the route, so leave overview in place;
  // this effect re-runs as speed changes, so it arms once they start moving again. Turning overview
  // off (manually or by recentring) drops the timer via the cleanup, avoiding any fight/flicker.
  useEffect(() => {
    if (!overview || run.speedMps <= OVERVIEW_MOVING_MPS) return;
    const timer = setTimeout(() => {
      // Mirror the recenter action: resume following and hand zoom back to the speed-driven camera.
      setOverview(false);
      setCamera((current) => ({ ...current, follow: true, autoZoom: true }));
    }, OVERVIEW_AUTO_RETURN_MS);
    return () => clearTimeout(timer);
  }, [overview, run.speedMps]);

  function patchCamera(patch: Partial<MapCamera>) {
    setCamera((current) => ({ ...current, ...patch }));
    if (patch.follow) setOverview(false);
  }

  // Fire-and-forget so a slow or failing feedback POST can never keep the driver on this screen:
  // the request runs with its own toast, and navigation home happens immediately either way.
  function leaveWithFeedback() {
    if (route && feedbackRating) {
      const text = feedbackRating === 'bad' ? feedbackText.trim() : '';
      analytics.event('feedback_submitted', { rating: feedbackRating });
      void api
        .submitNavFeedback({
          routeId: route.id,
          rating: feedbackRating,
          text: text || undefined,
        })
        .then(() => toast.show(t('navigation.feedbackThanks'), 'success'))
        .catch(() => toast.show(t('navigation.feedbackFailed'), 'danger'));
    }
    navigate('/');
  }

  function closeConfirmEnd() {
    setConfirmEnd(false);
    setFeedbackRating(null);
    setFeedbackText('');
  }

  function report(type: RouteEventType) {
    const location: LatLng | null = run.position ?? destination?.location ?? null;
    if (!route || !location) return;
    void submitReport({ routeId: route.id, type, location }, run.travelledMeters + 1);
    toast.show(t('navigation.reportSent'), 'success');
  }

  // Speed cameras and rail crossings: spoken once as each comes within its approach window.
  const approachingRoadAlert =
    approaching &&
    (approaching.event.type === 'speed_camera' || approaching.event.type === 'rail_crossing')
      ? approaching.event
      : null;
  useEffect(() => {
    if (!approachingRoadAlert) return;
    speakAlert(
      approachingRoadAlert.type === 'speed_camera' ? 'speed_camera' : 'rail_crossing',
      `event-${approachingRoadAlert.id}`,
      ROAD_ALERT_REPEAT_MS,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [approachingRoadAlert?.id]);

  // The limit comes from the route (the engine's road data), not from the basemap, so it works
  // the same over the Google map.
  const liveSpeedKmh = Math.round(run.speedMps * 3.6);
  const limitKmh = speedLimitAt(route?.speedLimits, run.routeVertexIndex)?.kmh ?? null;
  const speeding = isOverLimit(liveSpeedKmh, limitKmh, SPEEDING_MARGIN_KMH);
  const speedingBadly = isOverLimit(liveSpeedKmh, limitKmh, SPEEDING_ALERT_MARGIN_KMH);
  useEffect(() => {
    if (!speedingBadly || limitKmh === null) return;
    speakAlert('speeding', 'speeding', SPEEDING_REPEAT_MS, { limitKmh });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [speedingBadly, limitKmh]);

  // Never explain the screen to someone driving: a simulation, or standing still. Called before
  // the early return below, so the hook order does not change once a restored route arrives.
  const tour = useTour('drive', simulated || liveSpeedKmh < 3);

  if (!route) return null;

  const Icon = maneuverIcon(maneuver?.action ?? 'continue');
  const zoneActive = run.zoneAlert !== null;
  const speedKmh = liveSpeedKmh;

  /** Offered when the drive ends, on arrival or early, if the driver flagged problems. */
  const markedCard =
    marks.length > 0 ? (
      <div className={styles.markedCard}>
        <span>{t('report.markedPrompt', { count: marks.length })}</span>
        <div className={styles.routeActions}>
          <Button
            variant="outline"
            onClick={() => {
              const first = marks[0];
              setMarks([]);
              navigate('/report', {
                state: {
                  kind: 'route',
                  routeId: route.id,
                  location: first.location ?? undefined,
                  marked: true,
                } satisfies ReportContext,
              });
            }}
          >
            {t('report.markedDescribe')}
          </Button>
          <Button variant="ghost" onClick={() => setMarks([])}>
            {t('report.markedLater')}
          </Button>
        </div>
      </div>
    ) : null;

  // The top card says what comes next: a zone warning outranks the way back to the route, which
  // outranks the driving instruction.
  const showInstruction = !zoneActive && !returning;
  const cardDistance = zoneActive
    ? run.zoneAlert!.distanceMeters
    : returning
      ? run.rejoin!.distanceMeters
      : run.distanceToManeuverMeters;
  const cardText = zoneActive
    ? t(run.zoneAlert!.inside ? 'navigation.insideZone' : 'maneuver.zone_enter', {
        zone: language === 'he' ? run.zoneAlert!.zone.nameHe : run.zoneAlert!.zone.name,
      })
    : returning
      ? t('navigation.returnToRoute')
      : recalculating
        ? t('navigation.recalculating')
        : instruction;
  const following = drivingCamera.follow && !overview;

  return (
    <div className={styles.navRoot}>
      {tour}
      <div className={navStyles.topCard} data-zone={zoneActive} data-tour="banner">
        <div className={navStyles.topCardRow}>
          {/* A tap opens the steps and what is on the route; a long press repeats the
              instruction aloud. */}
          <button
            type="button"
            className={navStyles.topCardMain}
            onClick={() => {
              if (cardLongPress.consumeLongPress()) return;
              setStepsOpen(true);
            }}
            onPointerDown={cardLongPress.onPointerDown}
            onPointerUp={cardLongPress.onPointerUp}
            onPointerLeave={cardLongPress.onPointerLeave}
            onPointerCancel={cardLongPress.onPointerCancel}
            onContextMenu={cardLongPress.onContextMenu}
            aria-haspopup="dialog"
            aria-label={`${formatDistance(cardDistance, language)} ${cardText}. ${t('navigation.repeatHint')}`}
          >
            <span className={navStyles.topCardIcon}>
              {zoneActive ? (
                <OctagonAlert size={36} aria-hidden />
              ) : returning ? (
                <ArrowUp
                  size={36}
                  aria-hidden
                  style={{
                    transform: `rotate(${(run.rejoin!.bearingDegrees - run.heading).toFixed(0)}deg)`,
                  }}
                />
              ) : (
                <Icon size={36} aria-hidden />
              )}
            </span>
            <span className={navStyles.topCardDistance}>
              {formatDistance(cardDistance, language)}
            </span>
            <span className={navStyles.topCardText}>{cardText}</span>
          </button>
          {showInstruction && maneuver && (
            <button
              type="button"
              className={navStyles.topCardRepeat}
              onClick={repeatInstruction}
              aria-label={t('navigation.repeatInstruction')}
              title={t('navigation.repeatInstruction')}
            >
              <AudioLines size={22} aria-hidden />
            </button>
          )}
        </div>

        {maneuver?.lanes &&
          maneuver.lanes.length > 0 &&
          showInstruction &&
          run.distanceToManeuverMeters <= LANES_SHOW_WITHIN_METERS && (
            <LaneRow lanes={maneuver.lanes} />
          )}

        {next && showInstruction && next.distanceMeters <= THEN_SHOW_WITHIN_METERS && (
          <SecondTurn next={next} language={language} />
        )}

        {zoneActive && zoneReason && <div className={navStyles.zoneReason}>{zoneReason}</div>}
      </div>

      {/* Connectivity/GPS status sits right under the instruction card, so a lost fix or dropped
          connection is seen without taking the eyes off the guidance. GPS is only meaningful for
          a real drive, never a simulation. */}
      <StatusBanner
        online={online}
        gpsLost={!simulated && run.gpsLost}
        className={styles.navStatusBanner}
      />

      <div className={`${styles.navMap} dk-no-select`}>
        <MapCanvas
          zones={nearbyZones.zones}
          dangerZones={nearbyZones.danger}
          onVisibleBoundsChange={nearbyZones.onVisibleBoundsChange}
          origin={null}
          destination={destination?.location ?? null}
          route={route.geometry}
          vehicle={run.position}
          vehicleHeading={run.heading}
          verifiedClean={route.verifiedClean}
          focusOnVehicle
          followOffset={DRIVER_BELOW_CENTER}
          disablePoi
          camera={drivingCamera}
          onCameraChange={patchCamera}
          traffic={bundle?.traffic ?? []}
          events={events}
        />
        <div className={styles.navStatusStrip}>
          {/* A clean route needs no badge; only the exceptions are announced. */}
          {(!route.verifiedClean || zoneActive) && (
            <CertaintyIndicator
              state={route.verifiedClean ? 'zoneAhead' : 'unverified'}
              variant="compact"
            />
          )}
          <Badge tone="neutral" className={styles.navBadge}>
            {t(`stringency.${preferences.stringency}`)}
          </Badge>
        </div>

        <MapControls
          camera={drivingCamera}
          onChange={patchCamera}
          overview={overview}
          onToggleOverview={() => {
            setOverview((value) => !value);
            setCamera((current) => ({ ...current, follow: overview }));
          }}
        />

        {/* The road being driven, just under the car while following, as Waze shows it. */}
        <StreetPill
          street={currentStep?.street ?? null}
          roadRef={currentStep?.roadRef ?? null}
          underCar={following}
        />

        {speeding && <div className={navStyles.speedingFrame} aria-hidden />}

        {(speedKmh > 0 || limitKmh !== null) && (
          <div className={navStyles.navSpeedo} data-tour="speed">
            <Speedometer speedKmh={speedKmh} limitKmh={limitKmh} />
          </div>
        )}
      </div>

      {approaching && !zoneActive && (
        <div
          className={`${navStyles.eventAlert} ${
            approaching.event.type === 'closure' || approaching.event.type === 'accident'
              ? navStyles['eventAlert--danger']
              : ''
          }`}
          role="status"
        >
          <span className={navStyles.eventAlertIcon} aria-hidden>
            {EVENT_EMOJI[approaching.event.type]}
          </span>
          <span className={navStyles.eventAlertText}>
            <span className={navStyles.eventAlertLabel}>
              {eventLabel(approaching.event, language, t)}
            </span>
            <span className={navStyles.eventAlertDistance}>
              {formatDistance(Math.max(0, approaching.distanceMeters), language)}
            </span>
          </span>
        </div>
      )}

      {simulated && (
        <SimulationStrip
          paused={run.paused}
          speed={run.speed}
          onTogglePause={() => run.setPaused(!run.paused)}
          onPreviousStep={() => run.jumpToManeuver(run.currentManeuverIndex - 1)}
          onNextStep={() => run.jumpToManeuver(run.currentManeuverIndex + 1)}
          onSetSpeed={run.setSpeed}
          onRestart={run.restart}
        />
      )}

      <DriveBottomBar
        language={language}
        durationRemainingSeconds={run.durationRemainingSeconds}
        distanceRemainingMeters={run.distanceRemainingMeters}
        delayed={(bundle?.delaySeconds ?? 0) > TRAFFIC_DELAY_NOTICE_SECONDS}
        expanded={actionsOpen}
        onToggleExpanded={() => setActionsOpen((open) => !open)}
        muteButton={
          <IconButton
            label={`${
              preferences.voiceEnabled ? t('navigation.muteVoice') : t('navigation.unmuteVoice')
            }. ${t('navigation.voiceLongPress')}`}
            icon={preferences.voiceEnabled ? <Volume2 size={22} /> : <VolumeX size={22} />}
            data-tour="voice"
            onPointerDown={muteLongPress.onPointerDown}
            onPointerUp={muteLongPress.onPointerUp}
            onPointerLeave={muteLongPress.onPointerLeave}
            onPointerCancel={muteLongPress.onPointerCancel}
            onContextMenu={muteLongPress.onContextMenu}
            onClick={() => {
              if (muteLongPress.consumeLongPress()) return;
              update({ voiceEnabled: !preferences.voiceEnabled });
            }}
          />
        }
        onOpenSteps={() => {
          setActionsOpen(false);
          setStepsOpen(true);
        }}
        onOpenVoiceSettings={() => {
          setActionsOpen(false);
          setVoiceDialogOpen(true);
        }}
        onMarkProblem={() => {
          const point = run.position ?? null;
          setMarks((current) => [...current, { location: point, at: Date.now() }]);
          setActionsOpen(false);
          toast.show(t('report.flagged'), 'info');
        }}
        onReport={
          REPORTING_ENABLED
            ? () => {
                setActionsOpen(false);
                setReportOpen(true);
              }
            : undefined
        }
        onStop={() => {
          setActionsOpen(false);
          setConfirmEnd(true);
        }}
      />

      <StepList
        open={stepsOpen}
        onClose={() => setStepsOpen(false)}
        route={route}
        currentIndex={run.currentManeuverIndex}
        events={events}
        travelledMeters={run.travelledMeters}
      />
      {REPORTING_ENABLED && (
        <ReportSheet open={reportOpen} onClose={() => setReportOpen(false)} onReport={report} />
      )}

      <Dialog
        open={voiceDialogOpen}
        onClose={() => setVoiceDialogOpen(false)}
        title={t('settings.voiceTitle')}
        actions={<Button onClick={() => setVoiceDialogOpen(false)}>{t('common.close')}</Button>}
      >
        <VoiceSettings />
      </Dialog>

      <Dialog
        open={confirmEnd}
        onClose={closeConfirmEnd}
        title={t('navigation.stopConfirm')}
        actions={
          <>
            <Button variant="outline" onClick={closeConfirmEnd}>
              {t('common.cancel')}
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                analytics.event('navigation_stopped');
                leaveWithFeedback();
              }}
            >
              {t('navigation.stop')}
            </Button>
          </>
        }
      >
        {markedCard}
        <FeedbackFields
          rating={feedbackRating}
          onRate={setFeedbackRating}
          text={feedbackText}
          onText={setFeedbackText}
        />
      </Dialog>

      <Dialog
        open={run.status === 'arrived'}
        onClose={leaveWithFeedback}
        title={t('navigation.arrivedTitle')}
        actions={
          <Button size="large" onClick={leaveWithFeedback}>
            {t('navigation.finish')}
          </Button>
        }
      >
        <div className={styles.arrivedCard}>
          {route.verifiedClean
            ? t('navigation.arrivedBody')
            : t('navigation.arrivedBodyUnverified')}
        </div>
        {markedCard}
        <FeedbackFields
          rating={feedbackRating}
          onRate={setFeedbackRating}
          text={feedbackText}
          onText={setFeedbackText}
        />
      </Dialog>
    </div>
  );
}

function endSession(session: { id: string | null; ended: boolean }, arrived: boolean): void {
  if (session.ended) return;
  session.ended = true;
  if (session.id) void api.endNavigation(session.id, arrived).catch(() => undefined);
}
