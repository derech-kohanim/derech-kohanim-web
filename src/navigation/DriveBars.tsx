import type { ReactNode } from 'react';
import type { Language } from '@dk/shared';
import {
  ChevronDown,
  ChevronUp,
  Flag,
  ListOrdered,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Settings2,
  SkipBack,
  SkipForward,
  X,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Badge, Button, IconButton } from '@/components/ui';
import { formatArrival, formatDistance, formatDuration } from '@/lib/format';

import styles from './navigation.module.css';

/*
 * The drive screen's bars, compact like Waze's, so the map keeps most of the screen.
 */

/** Playback speeds of the simulator, cycled by a tap on the speed. */
export const SIMULATION_SPEEDS = [1, 2, 4, 8];

/**
 * The bottom bar: one line (mute, arrival time, then time and distance left) and a handle. A tap
 * on the line opens the actions drawer above it: the steps, the voice settings, marking a
 * problem, reporting (when enabled) and stopping.
 */
export function DriveBottomBar({
  language,
  durationRemainingSeconds,
  distanceRemainingMeters,
  delayed,
  expanded,
  onToggleExpanded,
  muteButton,
  onOpenSteps,
  onOpenVoiceSettings,
  onMarkProblem,
  onReport,
  onStop,
}: {
  language: Language;
  durationRemainingSeconds: number;
  distanceRemainingMeters: number;
  /** Traffic adds a noticeable delay: the time left is shown in the warning colour. */
  delayed: boolean;
  expanded: boolean;
  onToggleExpanded: () => void;
  /** The mute control, with its own tap and long press behaviour. */
  muteButton: ReactNode;
  onOpenSteps: () => void;
  onOpenVoiceSettings: () => void;
  onMarkProblem: () => void;
  /** Present only while in-drive reporting is enabled. */
  onReport?: () => void;
  onStop: () => void;
}) {
  const { t } = useTranslation();
  const arrival = formatArrival(durationRemainingSeconds, language);
  return (
    <div className={styles.bottomBar}>
      {expanded && (
        <div className={styles.drawer} id="drive-actions">
          <Button variant="secondary" iconStart={<ListOrdered size={20} />} onClick={onOpenSteps}>
            {t('navigation.allSteps')}
          </Button>
          <Button
            variant="secondary"
            iconStart={<Settings2 size={20} />}
            onClick={onOpenVoiceSettings}
          >
            {t('settings.voiceTitle')}
          </Button>
          <Button
            variant="secondary"
            iconStart={<Flag size={20} />}
            onClick={onMarkProblem}
            data-tour="flag"
          >
            {t('report.flagAction')}
          </Button>
          {onReport && (
            <Button variant="secondary" iconStart={<Plus size={20} />} onClick={onReport}>
              {t('navigation.report')}
            </Button>
          )}
          <Button variant="danger" iconStart={<X size={20} />} onClick={onStop}>
            {t('navigation.stop')}
          </Button>
        </div>
      )}
      <div className={styles.bottomRow}>
        {muteButton}
        <button
          type="button"
          className={styles.summary}
          onClick={onToggleExpanded}
          aria-expanded={expanded}
          aria-controls="drive-actions"
          data-tour="steps"
        >
          <span className={styles.summaryArrival} aria-label={t('navigation.arrivalAt', { time: arrival })}>
            {arrival}
          </span>
          <span className={styles.summaryRest} data-delayed={delayed}>
            {t('navigation.driveSummary', {
              time: formatDuration(durationRemainingSeconds, language),
              distance: formatDistance(distanceRemainingMeters, language),
            })}
          </span>
        </button>
        <IconButton
          label={expanded ? t('navigation.fewerActions') : t('navigation.moreActions')}
          icon={expanded ? <ChevronDown size={22} /> : <ChevronUp size={22} />}
          aria-expanded={expanded}
          aria-controls="drive-actions"
          onClick={onToggleExpanded}
        />
      </div>
    </div>
  );
}

/**
 * The simulator's controls in one short row: previous step, play or pause, next step, the
 * playback speed (a tap moves to the next speed) and restart.
 */
export function SimulationStrip({
  paused,
  speed,
  onTogglePause,
  onPreviousStep,
  onNextStep,
  onSetSpeed,
  onRestart,
}: {
  paused: boolean;
  speed: number;
  onTogglePause: () => void;
  onPreviousStep: () => void;
  onNextStep: () => void;
  onSetSpeed: (speed: number) => void;
  onRestart: () => void;
}) {
  const { t } = useTranslation();
  const nextSpeed =
    SIMULATION_SPEEDS[(SIMULATION_SPEEDS.indexOf(speed) + 1) % SIMULATION_SPEEDS.length];
  return (
    <div className={styles.simStrip} role="group" aria-label={t('navigation.simulationOn')}>
      <Badge tone="warning">{t('navigation.simulationShort')}</Badge>
      <span className={styles.simSpacer} />
      <IconButton
        label={t('navigation.previousStep')}
        icon={<SkipBack size={20} className={styles.mirrorInRtl} />}
        onClick={onPreviousStep}
      />
      <IconButton
        label={paused ? t('navigation.resume') : t('navigation.pause')}
        icon={paused ? <Play size={20} /> : <Pause size={20} />}
        onClick={onTogglePause}
      />
      <IconButton
        label={t('navigation.nextStep')}
        icon={<SkipForward size={20} className={styles.mirrorInRtl} />}
        onClick={onNextStep}
      />
      <button
        type="button"
        className={styles.simSpeed}
        aria-label={`${t('navigation.simulationSpeed')}: ${speed}x`}
        title={t('navigation.simulationSpeed')}
        onClick={() => onSetSpeed(nextSpeed)}
      >
        {speed}x
      </button>
      <IconButton label={t('navigation.restart')} icon={<RotateCcw size={20} />} onClick={onRestart} />
    </div>
  );
}
