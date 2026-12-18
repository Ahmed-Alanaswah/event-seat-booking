'use client';

import { useTranslations } from 'next-intl';
import { secondsUntil, serverClock, useTicker } from '@/lib/server-clock';

const HOLD_SECONDS = 600;
const URGENT_SECONDS = 60;

/** Seconds left on a hold, by the database clock. Re-renders only itself. */
export function useSecondsLeft(expiresAt: string): number | null {
  const now = useTicker();
  return now === 0 ? null : secondsUntil(Date.parse(expiresAt), serverClock.at(now));
}

const formatClock = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

/**
 * A live mm:ss countdown, with a progress bar unless compact. With `announce`, screen readers hear
 * once that a minute is left; only one countdown on the page should announce.
 */
export function Countdown({
  expiresAt,
  compact = false,
  announce = false,
}: {
  expiresAt: string;
  compact?: boolean;
  announce?: boolean;
}) {
  const t = useTranslations('hold');
  const seconds = useSecondsLeft(expiresAt);
  const urgent = seconds !== null && seconds <= URGENT_SECONDS;
  const share = seconds === null ? 1 : Math.min(1, seconds / HOLD_SECONDS);

  const clock = (
    <span
      role="timer"
      aria-label={seconds === null ? undefined : t('timeLeft', { time: formatClock(seconds) })}
      dir="ltr"
      className={`font-display font-semibold tabular-nums ${urgent ? 'text-danger' : ''} ${
        compact ? 'text-lg' : 'text-4xl tracking-tight'
      }`}
    >
      {seconds === null ? '–:––' : formatClock(seconds)}
    </span>
  );

  return (
    <div>
      {compact ? (
        clock
      ) : (
        <>
          <div className="flex items-baseline justify-between gap-3">
            {clock}
            <span className="text-sm text-muted">{seconds === 0 ? t('expiring') : t('left')}</span>
          </div>
          <div aria-hidden className="mt-3 h-1.5 overflow-hidden rounded-full bg-sunken">
            <div
              className={`h-full rounded-full transition-[width] duration-1000 ease-linear ${
                urgent ? 'bg-danger' : 'bg-mine'
              }`}
              style={{ width: `${share * 100}%` }}
            />
          </div>
        </>
      )}
      {announce && (
        <span aria-live="polite" className="sr-only">
          {urgent && seconds > 0 ? t('oneMinuteWarning') : ''}
        </span>
      )}
    </div>
  );
}
