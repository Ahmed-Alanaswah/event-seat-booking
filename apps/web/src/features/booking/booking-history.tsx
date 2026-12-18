'use client';

import { Ticket } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { SeatChips } from '@/components/seat-id';
import { useMe } from '@/features/session/queries';

export function BookingHistory() {
  const t = useTranslations('history');
  const me = useMe();
  const bookings = me.data?.bookings;
  const seatCount = bookings?.reduce((sum, booking) => sum + booking.seatIds.length, 0) ?? 0;

  return (
    <section
      aria-labelledby="history-heading"
      aria-busy={me.isPending}
      className="rounded-panel border border-line bg-surface p-5 sm:p-6"
    >
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="history-heading" className="font-display text-lg font-semibold">
          {t('heading')}
        </h2>
        {bookings && bookings.length > 0 && (
          <span className="text-sm text-muted">{t('total', { count: seatCount })}</span>
        )}
      </div>
      {bookings === undefined ? (
        <div aria-hidden className="mt-4 space-y-2">
          <div className="skeleton h-14" />
          <div className="skeleton h-14" />
        </div>
      ) : bookings.length === 0 ? (
        <div className="mt-4 flex items-center gap-3 rounded-control border border-dashed border-line px-4 py-5 text-sm text-muted">
          <Ticket aria-hidden size={20} strokeWidth={1.5} />
          {t('empty')}
        </div>
      ) : (
        <ol className="mt-4 space-y-2">
          {[...bookings].reverse().map((booking, index) => (
            <li
              key={booking.bookingId}
              className="panel-enter flex flex-wrap items-center justify-between gap-3 rounded-control border border-line bg-canvas/60 px-4 py-3"
            >
              <div className="min-w-0">
                <p className="text-sm font-semibold">
                  {t('booking', { number: bookings.length - index })}
                </p>
                <p className="text-xs text-muted">
                  {t('reference')} <bdi dir="ltr">{booking.bookingId.slice(0, 8)}</bdi>
                </p>
              </div>
              <SeatChips seatIds={booking.seatIds} tone="mine" />
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
