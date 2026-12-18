'use client';

import type { MeResponse } from '@seat-booking/contracts';
import { Gift, TimerReset } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/button';
import { SeatChips } from '@/components/seat-id';
import { Countdown, useSecondsLeft } from './countdown';

export type ActiveHold = NonNullable<MeResponse['activeHold']>;

interface HoldCardProps {
  hold: ActiveHold;
  confirming: boolean;
  cancelling: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/** The user's active hold, or a waitlist offer, with its countdown and actions. */
export function HoldCard({ hold, confirming, cancelling, onConfirm, onCancel }: HoldCardProps) {
  const t = useTranslations('hold');
  const offer = hold.fromWaitlist;
  const Icon = offer ? Gift : TimerReset;
  return (
    <div className="panel-enter">
      <div className="flex items-start gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-mine/20 text-mine-line">
          <Icon aria-hidden size={20} />
        </span>
        <div>
          <h2 id="booking-heading" className="font-display text-lg font-semibold">
            {offer ? t('offerTitle') : t('title')}
          </h2>
          <p className="text-sm text-muted">
            {t(offer ? 'offerBody' : 'body', { count: hold.seatIds.length })}
          </p>
        </div>
      </div>
      <div className="mt-4">
        <SeatChips seatIds={hold.seatIds} tone="mine" />
      </div>
      <div className="mt-5">
        <Countdown expiresAt={hold.expiresAt} announce />
      </div>
      <HoldActions
        hold={hold}
        confirming={confirming}
        cancelling={cancelling}
        onConfirm={onConfirm}
        onCancel={onCancel}
      />
    </div>
  );
}

function HoldActions({ hold, confirming, cancelling, onConfirm, onCancel }: HoldCardProps) {
  const t = useTranslations('hold');
  const seconds = useSecondsLeft(hold.expiresAt);
  const over = seconds === 0;
  const busy = confirming || cancelling;
  return (
    <div className="mt-5 grid gap-2 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
      <Button
        variant={hold.fromWaitlist ? 'mine' : 'primary'}
        busy={confirming}
        disabled={over || busy}
        onClick={onConfirm}
      >
        {t('confirm')}
      </Button>
      <Button variant="secondary" busy={cancelling} disabled={over || busy} onClick={onCancel}>
        {hold.fromWaitlist ? t('decline') : t('cancel')}
      </Button>
    </div>
  );
}
