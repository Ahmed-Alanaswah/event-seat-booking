'use client';

import { Gift } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/button';
import { SeatChips } from '@/components/seat-id';
import { Countdown, useSecondsLeft } from './countdown';
import type { ActiveHold } from './hold-card';
import { HoldButton } from './selection-card';

interface MobileActionBarProps {
  hold: ActiveHold | null;
  selectionCount: number;
  holding: boolean;
  confirming: boolean;
  blockedUntil: number | null;
  onHold: () => void;
  onConfirm: () => void;
}

/**
 * On phones and tablets the booking panel sits below the 500 seats, so the next step stays in
 * reach at the bottom of the screen. Hidden where the panel is beside the map.
 */
export function MobileActionBar({
  hold,
  selectionCount,
  holding,
  confirming,
  blockedUntil,
  onHold,
  onConfirm,
}: MobileActionBarProps) {
  const t = useTranslations('booking');
  if (!hold && selectionCount === 0) return null;
  return (
    <div
      role="region"
      aria-label={t('quickActions')}
      className="bar-enter fixed inset-x-0 bottom-0 z-20 border-t border-line bg-surface/95 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] shadow-floating backdrop-blur lg:hidden"
    >
      <div className="mx-auto flex max-w-2xl items-center justify-between gap-4">
        {hold ? (
          <>
            <div className="min-w-0">
              <p className="text-xs text-muted">
                {hold.fromWaitlist ? t('offerLeft') : t('holdLeft')}
              </p>
              <Countdown expiresAt={hold.expiresAt} compact />
            </div>
            <div className="flex gap-2">
              <a
                href="#booking-panel"
                className="inline-flex min-h-11 items-center rounded-control px-3 text-sm font-semibold text-primary"
              >
                {t('details')}
              </a>
              <ConfirmButton hold={hold} confirming={confirming} onConfirm={onConfirm} />
            </div>
          </>
        ) : (
          <>
            <p className="text-sm font-semibold">{t('selectedShort', { count: selectionCount })}</p>
            <HoldButton
              holding={holding}
              blockedUntil={blockedUntil}
              onHold={onHold}
              count={selectionCount}
            />
          </>
        )}
      </div>
    </div>
  );
}

function ConfirmButton({
  hold,
  confirming,
  onConfirm,
}: {
  hold: ActiveHold;
  confirming: boolean;
  onConfirm: () => void;
}) {
  const t = useTranslations('hold');
  const over = useSecondsLeft(hold.expiresAt) === 0;
  return (
    <Button
      variant={hold.fromWaitlist ? 'mine' : 'primary'}
      busy={confirming}
      disabled={over}
      onClick={onConfirm}
    >
      {t('confirm')}
    </Button>
  );
}

/** The notice that a waitlist offer has arrived, above the map where it cannot be missed. */
export function OfferBanner({ hold }: { hold: ActiveHold }) {
  const t = useTranslations('hold');
  return (
    <div
      role="status"
      className="panel-enter mt-6 flex flex-wrap items-center justify-between gap-4 rounded-panel border border-mine-line/50 bg-mine/12 px-5 py-4"
    >
      <div className="flex items-center gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-mine text-on-mine">
          <Gift aria-hidden size={20} />
        </span>
        <div>
          <p className="font-display font-semibold">{t('offerBanner')}</p>
          <div className="mt-1">
            <SeatChips seatIds={hold.seatIds} tone="mine" />
          </div>
        </div>
      </div>
      <div className="flex items-center gap-4">
        <Countdown expiresAt={hold.expiresAt} compact />
        <a
          href="#booking-panel"
          className="inline-flex min-h-10 items-center rounded-control bg-mine px-4 text-sm font-semibold text-on-mine"
        >
          {t('reviewOffer')}
        </a>
      </div>
    </div>
  );
}
