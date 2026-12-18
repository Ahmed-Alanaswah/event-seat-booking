'use client';

import { MAX_SEATS_PER_HOLD, type SeatResponse } from '@seat-booking/contracts';
import { CalendarDays, Clock3, Ticket, Users } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useMemo, type ReactNode } from 'react';
import { isolateLtr } from '@/components/seat-id';
import { describeError } from '@/features/feedback/describe-error';
import { useEvent, useSeats } from '@/features/session/queries';
import { formatEventTime, viewerTimeZone } from './event-time';

const HOLD_MINUTES = 10;
const countFree = (seats: SeatResponse[]) => ({
  free: seats.filter((seat) => seat.status === 'free').length,
  total: seats.length,
});

export function EventHero() {
  const t = useTranslations('event');
  const tError = useTranslations('errors');
  const locale = useLocale();
  const event = useEvent();
  const availability = useSeats(countFree).data;

  const time = useMemo(
    () =>
      event.data &&
      formatEventTime(event.data.startsAt, event.data.timezone, locale, viewerTimeZone()),
    [event.data, locale],
  );

  return (
    <section
      aria-labelledby="event-name"
      aria-busy={event.isPending}
      className="hero-glow relative grid gap-7 overflow-hidden rounded-panel border border-line bg-surface px-5 py-7 sm:px-8 sm:py-8 xl:grid-cols-[minmax(0,1fr)_minmax(0,42rem)] xl:items-end"
    >
      <div>
        <p className="text-xs font-semibold tracking-[0.14em] text-primary uppercase">
          {t('eyebrow')}
        </p>
        {event.data && time ? (
          <>
            <h1
              id="event-name"
              className="mt-2 font-display text-4xl font-semibold tracking-tight text-balance sm:text-5xl"
            >
              {event.data.name}
            </h1>
            <p className="mt-4 flex flex-wrap items-center gap-x-2 gap-y-1 text-lg font-medium">
              <CalendarDays aria-hidden size={20} className="shrink-0 text-primary" />
              <span>{time.viewer}</span>
              <span className="text-muted">
                (<bdi dir="ltr">{time.venueTimeZone}</bdi> {time.venue})
              </span>
            </p>
            <p className="mt-1 text-sm text-muted">
              {t('yourTimeZone', { zone: isolateLtr(time.viewerTimeZone) })}
            </p>
          </>
        ) : event.isError ? (
          <div role="alert" className="mt-3">
            <h1 id="event-name" className="font-display text-3xl font-semibold">
              {t('loadFailed')}
            </h1>
            <p className="mt-2 text-muted">
              {tError(describeError(event.error).kind, { seats: '' })}
            </p>
          </div>
        ) : (
          <div aria-hidden className="mt-3 space-y-3">
            <div className="skeleton h-11 w-72 max-w-full" />
            <div className="skeleton h-6 w-96 max-w-full" />
          </div>
        )}
      </div>

      <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Fact icon={<Users aria-hidden size={18} />} label={t('available')}>
          {availability ? (
            t('availableCount', { free: availability.free, total: availability.total })
          ) : (
            <span className="skeleton inline-block h-5 w-24 align-middle" />
          )}
        </Fact>
        <Fact icon={<Clock3 aria-hidden size={18} />} label={t('holdLabel')}>
          {t('holdValue', { minutes: HOLD_MINUTES })}
        </Fact>
        <Fact icon={<Ticket aria-hidden size={18} />} label={t('limitLabel')}>
          {t('limitValue', { max: MAX_SEATS_PER_HOLD })}
        </Fact>
      </dl>
    </section>
  );
}

function Fact({ icon, label, children }: { icon: ReactNode; label: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-3 rounded-control border border-line/70 bg-canvas/60 px-4 py-3">
      <span className="text-primary">{icon}</span>
      <div className="min-w-0">
        <dt className="text-xs text-muted">{label}</dt>
        <dd className="font-semibold tabular-nums">{children}</dd>
      </div>
    </div>
  );
}
