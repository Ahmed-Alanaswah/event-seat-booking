import { Check, X } from 'lucide-react';

/** How a seat can look. "selected" exists only in the browser; the rest come from the API. */
export const SEAT_APPEARANCES = ['free', 'selected', 'held', 'booked', 'mine'] as const;
export type SeatAppearance = (typeof SEAT_APPEARANCES)[number];

// Every state has its own shape as well as its own color.
const STYLES: Record<SeatAppearance, string> = {
  free: 'border-seat-free-line bg-seat-free',
  selected: 'border-primary bg-primary text-on-primary',
  held: 'border-seat-held-line bg-seat-held seat-hatch',
  booked: 'border-seat-booked bg-seat-booked text-on-seat-booked',
  mine: 'border-mine-line bg-mine text-on-mine',
};

export function SeatMarker({ appearance }: { appearance: SeatAppearance }) {
  return (
    <span
      aria-hidden
      className={`flex size-6 items-center justify-center rounded-seat border-[1.5px] ${STYLES[appearance]}`}
    >
      {appearance === 'selected' && <Check size={14} strokeWidth={3} />}
      {appearance === 'booked' && <X size={14} strokeWidth={3} />}
      {appearance === 'mine' && <span className="size-2 rounded-full bg-current" />}
    </span>
  );
}
