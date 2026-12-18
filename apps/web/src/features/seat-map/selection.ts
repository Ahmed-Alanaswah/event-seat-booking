import { MAX_SEATS_PER_HOLD, type SeatStatus } from '@seat-booking/contracts';

/** Seats the user has picked but not yet held, in the order they were picked. */
export type Selection = readonly string[];

export interface ToggleResult {
  selection: Selection;
  limitReached: boolean;
}

/** Adds or removes a seat. A seventh seat is refused, and the selection stays as it was. */
export function toggleSeat(selection: Selection, seatId: string): ToggleResult {
  if (selection.includes(seatId)) {
    return { selection: selection.filter((id) => id !== seatId), limitReached: false };
  }
  if (selection.length >= MAX_SEATS_PER_HOLD) return { selection, limitReached: true };
  return { selection: [...selection, seatId], limitReached: false };
}

/**
 * Checks the selection against the latest seat statuses. Free seats stay selected. Seats now held
 * by this user ("mine") leave quietly: they are in the user's hold. Seats someone else has taken
 * since they were picked, or that are missing from the map, are reported as lost.
 */
export function reconcileSelection(
  selection: Selection,
  statusOf: (seatId: string) => SeatStatus | undefined,
): { kept: Selection; lost: string[] } {
  const kept: string[] = [];
  const lost: string[] = [];
  for (const seatId of selection) {
    const status = statusOf(seatId);
    if (status === 'free') kept.push(seatId);
    else if (status !== 'mine') lost.push(seatId);
  }
  return { kept: kept.length === selection.length ? selection : kept, lost };
}
