/** A seat that an offer may use. */
export interface CandidateSeat {
  seatId: string;
  row: number;
  number: number;
}

/**
 * Picks `count` seats for a waitlist offer (R7): the first run of consecutive seats in one row,
 * by row and then seat number; if there is none, the first `count` seats in that order.
 * Deterministic, so a retried pass makes the same choice. Undefined if there are too few seats.
 */
export function chooseSeats(candidates: CandidateSeat[], count: number): string[] | undefined {
  if (count < 1 || count > candidates.length) return undefined;
  const ordered = [...candidates].sort((a, b) => a.row - b.row || a.number - b.number);
  let runStart = 0;
  for (let i = 0; i < ordered.length; i++) {
    const previous = ordered[i - 1];
    const seat = ordered[i]!;
    if (!previous || previous.row !== seat.row || previous.number + 1 !== seat.number) {
      runStart = i;
    }
    if (i - runStart + 1 === count) return ordered.slice(runStart, i + 1).map((s) => s.seatId);
  }
  return ordered.slice(0, count).map((s) => s.seatId);
}
