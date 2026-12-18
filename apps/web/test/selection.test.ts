import type { SeatStatus } from '@seat-booking/contracts';
import { describe, expect, it } from 'vitest';
import { reconcileSelection, toggleSeat } from '@/features/seat-map/selection';
import { nextSeatPosition } from '@/features/seat-map/seat-navigation';

describe('toggleSeat', () => {
  it('adds and removes seats in the order they were picked', () => {
    let selection = toggleSeat([], 'A-1-2').selection;
    selection = toggleSeat(selection, 'A-1-1').selection;
    expect(selection).toEqual(['A-1-2', 'A-1-1']);
    expect(toggleSeat(selection, 'A-1-2').selection).toEqual(['A-1-1']);
  });

  it('refuses a seventh seat and leaves the selection as it was', () => {
    const six = ['A-1-1', 'A-1-2', 'A-1-3', 'A-1-4', 'A-1-5', 'A-1-6'];
    const result = toggleSeat(six, 'A-1-7');
    expect(result.limitReached).toBe(true);
    expect(result.selection).toBe(six);
    expect(toggleSeat(six, 'A-1-6')).toEqual({ selection: six.slice(0, 5), limitReached: false });
  });
});

describe('reconcileSelection', () => {
  const statuses = (map: Record<string, SeatStatus>) => (id: string) => map[id];

  it('keeps the same array when nothing changed, so React sees no update', () => {
    const selection = ['A-1-1', 'A-1-2'];
    const result = reconcileSelection(selection, statuses({ 'A-1-1': 'free', 'A-1-2': 'free' }));
    expect(result.kept).toBe(selection);
    expect(result.lost).toEqual([]);
  });

  it('reports seats someone else took and drops seats that are now in my hold', () => {
    const result = reconcileSelection(
      ['A-1-1', 'A-1-2', 'A-1-3', 'A-1-4', 'Z-9-9'],
      statuses({ 'A-1-1': 'free', 'A-1-2': 'held', 'A-1-3': 'booked', 'A-1-4': 'mine' }),
    );
    expect(result.kept).toEqual(['A-1-1']);
    expect(result.lost).toEqual(['A-1-2', 'A-1-3', 'Z-9-9']);
  });
});

describe('nextSeatPosition', () => {
  const from = { row: 5, number: 5 };

  it('follows the reading direction for left and right', () => {
    expect(nextSeatPosition(from, 'ArrowRight', 'ltr')).toEqual({ row: 5, number: 6 });
    expect(nextSeatPosition(from, 'ArrowLeft', 'ltr')).toEqual({ row: 5, number: 4 });
    expect(nextSeatPosition(from, 'ArrowLeft', 'rtl')).toEqual({ row: 5, number: 6 });
    expect(nextSeatPosition(from, 'ArrowRight', 'rtl')).toEqual({ row: 5, number: 4 });
  });

  it('moves between rows and jumps to the ends', () => {
    expect(nextSeatPosition(from, 'ArrowDown', 'ltr')).toEqual({ row: 6, number: 5 });
    expect(nextSeatPosition(from, 'ArrowUp', 'rtl')).toEqual({ row: 4, number: 5 });
    expect(nextSeatPosition(from, 'Home', 'ltr')).toEqual({ row: 5, number: 1 });
    expect(nextSeatPosition(from, 'End', 'ltr')).toEqual({ row: 5, number: 10 });
    expect(nextSeatPosition(from, 'Home', 'ltr', true)).toEqual({ row: 1, number: 1 });
    expect(nextSeatPosition(from, 'End', 'rtl', true)).toEqual({ row: 10, number: 10 });
    expect(nextSeatPosition(from, 'PageUp', 'ltr')).toEqual({ row: 1, number: 5 });
    expect(nextSeatPosition(from, 'PageDown', 'ltr')).toEqual({ row: 10, number: 5 });
  });

  it('stops at the edges and ignores other keys', () => {
    expect(nextSeatPosition({ row: 1, number: 10 }, 'ArrowUp', 'ltr')).toEqual({
      row: 1,
      number: 10,
    });
    expect(nextSeatPosition({ row: 1, number: 10 }, 'ArrowRight', 'ltr')).toEqual({
      row: 1,
      number: 10,
    });
    expect(nextSeatPosition(from, 'Enter', 'ltr')).toBeNull();
  });
});
