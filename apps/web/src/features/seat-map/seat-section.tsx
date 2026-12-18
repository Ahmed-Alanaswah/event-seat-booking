'use client';

import type { SeatResponse, Section } from '@seat-booking/contracts';
import { ListPlus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { memo, useMemo, useRef, useState, type FocusEvent, type KeyboardEvent } from 'react';
import { nextSeatPosition, seatIdOf, type SeatPosition } from './seat-navigation';
import { appearanceOf, SeatGlyph, SEAT_STYLES, type SeatAppearance } from './seat-marker';

export interface SeatSectionProps {
  code: Section;
  /** The section's seats, ordered by row and number. */
  seats: readonly SeatResponse[];
  selected: ReadonlySet<string>;
  owned: ReadonlySet<string>;
  flagged: ReadonlySet<string>;
  /** No new seats can be picked, for example while a hold is active. */
  locked: boolean;
  direction: 'ltr' | 'rtl';
  onToggle: (seatId: string) => void;
  onJoinWaitlist: (section: Section) => void;
}

/** One section as an ARIA grid: one tab stop, arrow keys between seats. */
export const SeatSection = memo(function SeatSection({
  code,
  seats,
  selected,
  owned,
  flagged,
  locked,
  direction,
  onToggle,
  onJoinWaitlist,
}: SeatSectionProps) {
  const t = useTranslations('map');
  const tState = useTranslations('seatState');
  const gridRef = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<SeatPosition>({ row: 1, number: 1 });

  const rows = useMemo(() => {
    const byRow = new Map<number, SeatResponse[]>();
    for (const seat of seats) byRow.set(seat.row, [...(byRow.get(seat.row) ?? []), seat]);
    return [...byRow.entries()].sort(([a], [b]) => a - b);
  }, [seats]);
  const free = useMemo(() => seats.filter((seat) => seat.status === 'free').length, [seats]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const next = nextSeatPosition(active, event.key, direction, event.ctrlKey || event.metaKey);
    if (next === null) return;
    event.preventDefault();
    setActive(next);
    gridRef.current
      ?.querySelector<HTMLButtonElement>(`[data-seat="${seatIdOf(code, next)}"]`)
      ?.focus();
  };

  // Clicking or tabbing into a seat makes it the grid's tab stop.
  const onFocus = (event: FocusEvent<HTMLDivElement>) => {
    const seat = (event.target as HTMLElement).dataset.seat?.split('-');
    if (seat?.length === 3) setActive({ row: Number(seat[1]), number: Number(seat[2]) });
  };

  const headingId = `section-${code}-heading`;
  return (
    <div className="min-w-0">
      <div className="mb-2 flex items-center justify-between gap-3 px-0.5">
        <h3 id={headingId} className="font-display text-sm font-semibold">
          {t('section', { code })}
        </h3>
        {free > 0 ? (
          <span className="text-xs text-muted tabular-nums">{t('freeCount', { count: free })}</span>
        ) : (
          <button
            type="button"
            onClick={() => onJoinWaitlist(code)}
            className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-primary/10 px-2.5 py-1 text-xs font-semibold text-primary transition-colors hover:bg-primary/20"
          >
            <ListPlus aria-hidden size={14} />
            {t('fullJoinWaitlist')}
          </button>
        )}
      </div>
      <div
        ref={gridRef}
        role="grid"
        aria-labelledby={headingId}
        aria-describedby="seat-map-help"
        onKeyDown={onKeyDown}
        onFocus={onFocus}
        className="seat-grid"
      >
        {rows.map(([row, rowSeats]) => (
          <div role="row" key={row} className="flex items-center gap-[var(--seat-gap)]">
            <span
              role="rowheader"
              aria-label={t('row', { row })}
              className="w-4 shrink-0 text-center text-[10px] text-muted tabular-nums"
            >
              {row}
            </span>
            {rowSeats.map((seat) => {
              const isSelected = selected.has(seat.seatId);
              const appearance = appearanceOf(seat.status, isSelected, owned.has(seat.seatId));
              return (
                <div role="gridcell" key={seat.seatId}>
                  <SeatButton
                    seatId={seat.seatId}
                    appearance={appearance}
                    interactive={isSelected || (seat.status === 'free' && !locked)}
                    flagged={flagged.has(seat.seatId)}
                    tabbable={active.row === seat.row && active.number === seat.number}
                    label={t('seatLabel', { seat: seat.seatId, state: tState(appearance) })}
                    onToggle={onToggle}
                  />
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
});

interface SeatButtonProps {
  seatId: string;
  appearance: SeatAppearance;
  interactive: boolean;
  flagged: boolean;
  tabbable: boolean;
  label: string;
  onToggle: (seatId: string) => void;
}

const SeatButton = memo(function SeatButton({
  seatId,
  appearance,
  interactive,
  flagged,
  tabbable,
  label,
  onToggle,
}: SeatButtonProps) {
  return (
    <button
      type="button"
      data-seat={seatId}
      tabIndex={tabbable ? 0 : -1}
      aria-label={label}
      aria-pressed={appearance === 'selected'}
      aria-disabled={!interactive}
      title={seatId}
      onClick={() => {
        if (interactive) onToggle(seatId);
      }}
      className={`seat ${SEAT_STYLES[appearance]} ${interactive ? 'seat-interactive' : 'cursor-default'} ${flagged ? 'seat-flagged' : ''}`}
    >
      {/* A new key on each change replays the short entry animation, so changes are noticed. */}
      <span key={appearance} className="seat-glyph">
        <SeatGlyph appearance={appearance} size={12} />
      </span>
    </button>
  );
});
