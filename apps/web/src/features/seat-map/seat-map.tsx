'use client';

import {
  SECTIONS,
  type MeResponse,
  type SeatResponse,
  type Section,
} from '@seat-booking/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { useMemo } from 'react';
import { useMe, useSeats } from '@/features/session/queries';
import { directionOf } from '@/i18n/locales';
import { SeatLegend } from './seat-legend';
import { SeatSection } from './seat-section';

const bookedSeatIds = (me: MeResponse) => me.bookings.flatMap((booking) => booking.seatIds);
const EMPTY: readonly SeatResponse[] = [];

interface SeatMapProps {
  id: string;
  selected: ReadonlySet<string>;
  flagged: ReadonlySet<string>;
  locked: boolean;
  onToggle: (seatId: string) => void;
  onJoinWaitlist: (section: Section) => void;
}

export function SeatMap({ id, selected, flagged, locked, onToggle, onJoinWaitlist }: SeatMapProps) {
  const t = useTranslations('map');
  const direction = directionOf(useLocale());
  const seats = useSeats();
  const ownedIds = useMe(bookedSeatIds).data;
  const owned = useMemo(() => new Set(ownedIds), [ownedIds]);

  const bySection = useMemo(() => {
    const groups = new Map<string, SeatResponse[]>();
    for (const seat of seats.data ?? []) {
      groups.set(seat.section, [...(groups.get(seat.section) ?? []), seat]);
    }
    for (const group of groups.values()) group.sort((a, b) => a.row - b.row || a.number - b.number);
    return groups;
  }, [seats.data]);

  return (
    <section
      id={id}
      tabIndex={-1}
      aria-labelledby={`${id}-heading`}
      aria-busy={seats.isPending}
      className="rounded-panel border border-line bg-surface p-4 sm:p-6"
    >
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <h2 id={`${id}-heading`} className="font-display text-xl font-semibold">
          {t('heading')}
        </h2>
        <LiveStatus stale={seats.isRefetchError} />
      </div>
      <p id="seat-map-help" className="sr-only">
        {t('keyboardHelp')}
      </p>

      <div className="stage mx-auto mb-8 max-w-xl py-3 text-center font-display text-sm font-medium tracking-[0.2em] uppercase">
        {t('stage')}
      </div>

      {seats.isError && !seats.data ? (
        <p role="alert" className="py-16 text-center text-danger">
          {t('loadFailed')}
        </p>
      ) : (
        <div className="seat-map-sections flex flex-wrap justify-center gap-x-[var(--section-gap)] gap-y-8">
          {SECTIONS.map((code) =>
            seats.data ? (
              <SeatSection
                key={code}
                code={code}
                seats={bySection.get(code) ?? EMPTY}
                selected={selected}
                owned={owned}
                flagged={flagged}
                locked={locked}
                direction={direction}
                onToggle={onToggle}
                onJoinWaitlist={onJoinWaitlist}
              />
            ) : (
              <SectionSkeleton key={code} />
            ),
          )}
        </div>
      )}

      {locked && seats.data && (
        <p className="mt-6 text-center text-sm text-muted">{t('lockedHint')}</p>
      )}
      <div className="mt-8 border-t border-line pt-6">
        <SeatLegend />
      </div>
    </section>
  );
}

/**
 * The map's frame with placeholder seats, before anything is known about the user: rendered on
 * the server, so the first paint already has the layout and the translated headings.
 */
export function SeatMapPlaceholder({ id }: { id: string }) {
  const t = useTranslations('map');
  return (
    <section
      id={id}
      aria-labelledby={`${id}-heading`}
      aria-busy
      className="rounded-panel border border-line bg-surface p-4 sm:p-6"
    >
      <h2 id={`${id}-heading`} className="mb-5 font-display text-xl font-semibold">
        {t('heading')}
      </h2>
      <div className="stage mx-auto mb-8 max-w-xl py-3 text-center font-display text-sm font-medium tracking-[0.2em] uppercase">
        {t('stage')}
      </div>
      <div className="seat-map-sections flex flex-wrap justify-center gap-x-[var(--section-gap)] gap-y-8">
        {SECTIONS.map((code) => (
          <SectionSkeleton key={code} />
        ))}
      </div>
      <div className="mt-8 border-t border-line pt-6">
        <SeatLegend />
      </div>
    </section>
  );
}

function LiveStatus({ stale }: { stale: boolean }) {
  const t = useTranslations('map');
  return (
    <p
      className={`inline-flex items-center gap-2 rounded-full px-3 py-1 text-xs font-semibold ${
        stale ? 'bg-danger/10 text-danger' : 'bg-success/10 text-success'
      }`}
    >
      <span aria-hidden className={`size-2 rounded-full bg-current ${stale ? '' : 'live-dot'}`} />
      {stale ? t('reconnecting') : t('live')}
    </p>
  );
}

function SectionSkeleton() {
  return (
    <div aria-hidden className="min-w-0">
      <div className="skeleton mb-2 h-5 w-24" />
      <div className="seat-grid">
        {Array.from({ length: 10 }, (_, row) => (
          <div key={row} className="flex gap-[var(--seat-gap)] ps-5">
            {Array.from({ length: 10 }, (_, seat) => (
              <span key={seat} className="skeleton size-[var(--seat-size)] rounded-seat" />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
