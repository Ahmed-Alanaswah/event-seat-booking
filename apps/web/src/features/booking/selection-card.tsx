'use client';

import { MAX_SEATS_PER_HOLD } from '@seat-booking/contracts';
import { Armchair, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/button';
import { SeatId } from '@/components/seat-id';
import { secondsUntil, useTicker } from '@/lib/server-clock';

interface SelectionCardProps {
  selection: readonly string[];
  holding: boolean;
  /** Local time until which the API asked us to wait (Retry-After), or null. */
  blockedUntil: number | null;
  onHold: () => void;
  onRemove: (seatId: string) => void;
  onClear: () => void;
}

export function SelectionCard({
  selection,
  holding,
  blockedUntil,
  onHold,
  onRemove,
  onClear,
}: SelectionCardProps) {
  const t = useTranslations('booking');
  if (selection.length === 0) {
    return (
      <div>
        <h2 id="booking-heading" className="font-display text-lg font-semibold">
          {t('heading')}
        </h2>
        <div className="mt-5 flex flex-col items-center rounded-control border border-dashed border-line px-4 py-7 text-center">
          <Armchair aria-hidden size={28} strokeWidth={1.5} className="text-muted" />
          <p className="mt-3 font-medium">{t('emptyTitle')}</p>
          <p className="mt-1 text-sm leading-relaxed text-muted">
            {t('emptyBody', { max: MAX_SEATS_PER_HOLD })}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div>
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="booking-heading" className="font-display text-lg font-semibold">
          {t('heading')}
        </h2>
        <span className="text-sm text-muted tabular-nums">
          {t('selectedCount', { count: selection.length, max: MAX_SEATS_PER_HOLD })}
        </span>
      </div>
      <ul className="mt-4 flex flex-wrap gap-1.5">
        {selection.map((seatId) => (
          <li key={seatId} className="chip-enter">
            <button
              type="button"
              onClick={() => onRemove(seatId)}
              aria-label={t('remove', { seat: seatId })}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-primary/30 bg-primary/10 py-1 ps-3 pe-2 text-sm transition-colors hover:bg-primary/20"
            >
              <SeatId id={seatId} />
              <X aria-hidden size={14} className="text-muted" />
            </button>
          </li>
        ))}
      </ul>
      <div className="mt-5 flex flex-col gap-2">
        <HoldButton
          holding={holding}
          blockedUntil={blockedUntil}
          onHold={onHold}
          count={selection.length}
        />
        <Button variant="ghost" size="sm" onClick={onClear} disabled={holding}>
          {t('clear')}
        </Button>
      </div>
      <p className="mt-3 text-xs leading-relaxed text-muted">{t('holdNote')}</p>
    </div>
  );
}

/** The Hold button. Waits out a Retry-After by itself, so the countdown re-renders only it. */
export function HoldButton({
  holding,
  blockedUntil,
  onHold,
  count,
  className,
}: {
  holding: boolean;
  blockedUntil: number | null;
  onHold: () => void;
  count: number;
  className?: string;
}) {
  const t = useTranslations('booking');
  const now = useTicker();
  const wait = blockedUntil === null || now === 0 ? 0 : secondsUntil(blockedUntil, now);
  return (
    <Button busy={holding} disabled={wait > 0} onClick={onHold} className={className}>
      {wait > 0 ? t('holdWait', { seconds: wait }) : t('hold', { count })}
    </Button>
  );
}
