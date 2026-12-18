import { ROWS_PER_SECTION, SEATS_PER_ROW } from '@seat-booking/contracts';

export interface SeatPosition {
  row: number;
  number: number;
}

/**
 * Where the focus moves inside a section's grid for a key press, or null if the key is not a
 * grid key. Rows run from the stage outwards, seat numbers along the reading direction, so in
 * right-to-left layouts the left arrow goes to the next seat number. Movement stops at the edges.
 */
export function nextSeatPosition(
  from: SeatPosition,
  key: string,
  direction: 'ltr' | 'rtl',
  ctrlKey = false,
): SeatPosition | null {
  const forward = direction === 'ltr' ? 'ArrowRight' : 'ArrowLeft';
  const backward = direction === 'ltr' ? 'ArrowLeft' : 'ArrowRight';
  const clamp = (value: number, max: number) => Math.min(max, Math.max(1, value));
  const at = (row: number, number: number) => ({
    row: clamp(row, ROWS_PER_SECTION),
    number: clamp(number, SEATS_PER_ROW),
  });

  switch (key) {
    case forward:
      return at(from.row, from.number + 1);
    case backward:
      return at(from.row, from.number - 1);
    case 'ArrowDown':
      return at(from.row + 1, from.number);
    case 'ArrowUp':
      return at(from.row - 1, from.number);
    case 'Home':
      return ctrlKey ? at(1, 1) : at(from.row, 1);
    case 'End':
      return ctrlKey ? at(ROWS_PER_SECTION, SEATS_PER_ROW) : at(from.row, SEATS_PER_ROW);
    case 'PageUp':
      return at(1, from.number);
    case 'PageDown':
      return at(ROWS_PER_SECTION, from.number);
    default:
      return null;
  }
}

export const seatIdOf = (section: string, { row, number }: SeatPosition) =>
  `${section}-${row}-${number}`;
