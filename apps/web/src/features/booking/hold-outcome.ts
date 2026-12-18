import type { BookingResponse, MeResponse } from '@seat-booking/contracts';
import type { FeedbackMessage } from '@/features/feedback/feedback';

type Hold = NonNullable<MeResponse['activeHold']>;

export interface HoldOutcome {
  tone: 'success' | 'info';
  message: FeedbackMessage;
  seats: readonly string[];
}

/**
 * What happened when the user's active hold changed between two snapshots of /me. The answer
 * comes from the data, not from which button was pressed, so it is the same whether the change
 * was made here, in another tab, or by a worker (an expiry or a waitlist offer).
 */
export function describeHoldChange(
  previous: Hold | null,
  current: Hold | null,
  bookings: readonly BookingResponse[],
  serverNow: number,
): HoldOutcome | null {
  if (current !== null && current.holdId !== previous?.holdId) {
    return current.fromWaitlist
      ? { tone: 'info', message: 'offerArrived', seats: current.seatIds }
      : { tone: 'success', message: 'held', seats: current.seatIds };
  }
  if (previous === null || current !== null) return null;

  const booked = new Set(bookings.flatMap((booking) => booking.seatIds));
  if (previous.seatIds.every((seat) => booked.has(seat))) {
    return { tone: 'success', message: 'confirmed', seats: previous.seatIds };
  }
  // /me stops listing a hold the moment its deadline passes, so a hold that vanished at or after
  // its deadline expired; one that vanished earlier was cancelled.
  const expired = serverNow >= Date.parse(previous.expiresAt) - 1000;
  const message: FeedbackMessage = previous.fromWaitlist
    ? expired
      ? 'offerExpired'
      : 'offerCancelled'
    : expired
      ? 'expired'
      : 'cancelled';
  return { tone: 'info', message, seats: previous.seatIds };
}
