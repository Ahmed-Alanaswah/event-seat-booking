import { describe, expect, it } from 'vitest';
import {
  chooseSeats,
  type CandidateSeat,
} from '../../apps/server/src/modules/waitlist/seat-choice.js';

const seats = (...ids: string[]): CandidateSeat[] =>
  ids.map((seatId) => {
    const [, row, number] = seatId.split('-');
    return { seatId, row: Number(row), number: Number(number) };
  });

describe('choosing seats for a waitlist offer', () => {
  it('takes the first run of consecutive seats in one row', () => {
    const free = seats('C-1-1', 'C-1-3', 'C-1-5', 'C-4-6', 'C-4-7', 'C-6-1', 'C-6-2');
    expect(chooseSeats(free, 2)).toEqual(['C-4-6', 'C-4-7']);
    expect(chooseSeats(free, 1)).toEqual(['C-1-1']);
  });

  it('does not join the end of one row to the start of the next', () => {
    expect(chooseSeats(seats('C-1-10', 'C-2-1', 'C-3-4'), 2)).toEqual(['C-1-10', 'C-2-1']);
    expect(chooseSeats(seats('C-1-9', 'C-1-10', 'C-2-1'), 3)).toEqual(['C-1-9', 'C-1-10', 'C-2-1']);
  });

  it('falls back to the first seats in row order when no row has a long enough run', () => {
    expect(chooseSeats(seats('C-2-5', 'C-1-3', 'C-1-1'), 2)).toEqual(['C-1-1', 'C-1-3']);
    expect(chooseSeats(seats('C-2-5', 'C-1-3', 'C-1-1'), 3)).toEqual(['C-1-1', 'C-1-3', 'C-2-5']);
  });

  it('handles six seats, and rows given out of order', () => {
    const free = seats('B-9-6', 'B-9-1', 'B-9-2', 'B-9-3', 'B-9-4', 'B-9-5', 'B-2-1');
    expect(chooseSeats(free, 6)).toEqual(['B-9-1', 'B-9-2', 'B-9-3', 'B-9-4', 'B-9-5', 'B-9-6']);
  });

  it('is deterministic, so a retried pass picks the same seats', () => {
    const free = seats('A-3-3', 'A-1-2', 'A-3-4', 'A-1-7');
    expect(chooseSeats([...free].reverse(), 2)).toEqual(chooseSeats(free, 2));
  });

  it('returns nothing when there are too few seats', () => {
    expect(chooseSeats(seats('A-1-1'), 2)).toBeUndefined();
    expect(chooseSeats([], 1)).toBeUndefined();
  });
});
