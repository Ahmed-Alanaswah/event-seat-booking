'use client';

import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect } from 'react';
import { isolateSeatIds } from '@/components/seat-id';
import { secondsUntil, useTicker } from '@/lib/server-clock';
import type { DescribedError } from './describe-error';

export type FeedbackAction = 'hold' | 'confirm' | 'cancel' | 'join' | 'leave';
export type FeedbackMessage =
  | 'held'
  | 'confirmed'
  | 'cancelled'
  | 'expired'
  | 'offerArrived'
  | 'offerExpired'
  | 'offerCancelled'
  | 'seatsTaken'
  | 'limit'
  | 'joined'
  | 'left';

export type Feedback =
  | { tone: 'error'; action: FeedbackAction; error: DescribedError; receivedAt: number }
  | {
      tone: 'success' | 'info';
      message: FeedbackMessage;
      seats: readonly string[];
      values?: Record<string, string | number>;
    };

const TONES = {
  error: {
    icon: AlertCircle,
    className: 'border-danger/40 tint-danger text-ink',
    iconClass: 'text-danger',
  },
  success: {
    icon: CheckCircle2,
    className: 'border-success/40 tint-success text-ink',
    iconClass: 'text-success',
  },
  info: { icon: Info, className: 'border-line bg-surface text-ink', iconClass: 'text-primary' },
} as const;

const AUTO_DISMISS_MS = 6000;

/**
 * The latest outcome or error. The region is always present, so screen readers announce it.
 * Outcomes close by themselves after a few seconds; errors stay until dismissed or replaced.
 */
export function FeedbackRegion({
  feedback,
  onDismiss,
}: {
  feedback: Feedback | null;
  onDismiss: () => void;
}) {
  useEffect(() => {
    if (feedback === null || feedback.tone === 'error') return;
    const timer = setTimeout(onDismiss, AUTO_DISMISS_MS);
    return () => clearTimeout(timer);
  }, [feedback, onDismiss]);

  return (
    <div aria-live="polite">
      {feedback && <FeedbackNotice feedback={feedback} onDismiss={onDismiss} />}
    </div>
  );
}

function FeedbackNotice({ feedback, onDismiss }: { feedback: Feedback; onDismiss: () => void }) {
  const t = useTranslations('feedback');
  const tError = useTranslations('errors');
  const locale = useLocale();
  const tone = TONES[feedback.tone];
  const Icon = tone.icon;

  let title: string;
  let body: string | null;
  if (feedback.tone === 'error') {
    title = t(`failed.${feedback.action}`);
    body = tError(feedback.error.kind, {
      seats: isolateSeatIds(feedback.error.seats, locale),
    });
  } else {
    title = t(`${feedback.message}.title`);
    body = t(`${feedback.message}.body`, {
      seats: isolateSeatIds(feedback.seats, locale),
      count: feedback.seats.length,
      ...feedback.values,
    });
  }

  return (
    <div
      role={feedback.tone === 'error' ? 'alert' : 'status'}
      className={`notice-enter flex items-start gap-3 rounded-control border p-4 shadow-floating lg:shadow-none ${tone.className}`}
    >
      <Icon aria-hidden size={20} className={`mt-0.5 shrink-0 ${tone.iconClass}`} />
      <div className="min-w-0 flex-1 text-sm">
        <p className="font-semibold">{title}</p>
        {body && <p className="mt-0.5 leading-relaxed text-muted">{body}</p>}
        {feedback.tone === 'error' && feedback.error.retryAfterSeconds !== null && (
          <RetryAfter until={feedback.receivedAt + feedback.error.retryAfterSeconds * 1000} />
        )}
      </div>
      <button
        type="button"
        onClick={onDismiss}
        aria-label={t('dismiss')}
        className="-m-1 cursor-pointer rounded-md p-1 text-muted transition-colors hover:bg-sunken hover:text-ink"
      >
        <X aria-hidden size={16} />
      </button>
    </div>
  );
}

/**
 * "You can try again in 12 seconds", counting down on the viewer's own clock. Not announced on
 * every tick: the notice that contains it is announced once.
 */
export function RetryAfter({ until }: { until: number }) {
  const t = useTranslations('feedback.retry');
  const now = useTicker();
  if (now === 0) return null;
  const seconds = secondsUntil(until, now);
  return (
    <p aria-live="off" className="mt-1.5 font-semibold tabular-nums">
      {seconds > 0 ? t('wait', { seconds }) : t('ready')}
    </p>
  );
}
