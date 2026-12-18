import type { SeatStatus } from '@seat-booking/contracts';
import { Check, X } from 'lucide-react';

/**
 * How a seat can look. "selected" exists only in the browser, and "owned" is a booked seat that
 * appears in the user's own bookings; the rest are the API statuses.
 */
export const SEAT_APPEARANCES = ['free', 'selected', 'held', 'booked', 'mine', 'owned'] as const;
export type SeatAppearance = (typeof SEAT_APPEARANCES)[number];

export function appearanceOf(
  status: SeatStatus,
  selected: boolean,
  owned: boolean,
): SeatAppearance {
  if (status === 'booked' && owned) return 'owned';
  if (status === 'free' && selected) return 'selected';
  return status;
}

// Every state has its own shape as well as its own color.
export const SEAT_STYLES: Record<SeatAppearance, string> = {
  free: 'border-seat-free-line bg-seat-free',
  selected: 'border-primary bg-primary text-on-primary',
  held: 'border-seat-held-line bg-seat-held seat-hatch',
  booked: 'border-seat-booked bg-seat-booked text-on-seat-booked',
  mine: 'border-mine-line bg-mine text-on-mine',
  owned: 'border-mine-line bg-mine text-on-mine',
};

export function SeatGlyph({
  appearance,
  size = 14,
}: {
  appearance: SeatAppearance;
  size?: number;
}) {
  switch (appearance) {
    case 'selected':
    case 'owned':
      return <Check aria-hidden size={size} strokeWidth={3} />;
    case 'booked':
      return <X aria-hidden size={size} strokeWidth={3} />;
    case 'mine':
      return <span aria-hidden className="size-2 rounded-full bg-current" />;
    default:
      return null;
  }
}

export function SeatMarker({ appearance }: { appearance: SeatAppearance }) {
  return (
    <span
      aria-hidden
      className={`flex size-6 items-center justify-center rounded-seat border-[1.5px] ${SEAT_STYLES[appearance]}`}
    >
      <SeatGlyph appearance={appearance} />
    </span>
  );
}
