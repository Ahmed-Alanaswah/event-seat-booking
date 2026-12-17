import { createHoldRequestSchema, joinWaitlistRequestSchema } from '@seat-booking/contracts';
import { describe, expect, it } from 'vitest';

const holdIsValid = (seatIds: unknown) => createHoldRequestSchema.safeParse({ seatIds }).success;

describe('hold request', () => {
  it('accepts 1 to 6 different seats', () => {
    expect(holdIsValid(['A-1-1'])).toBe(true);
    expect(holdIsValid(['A-1-1', 'B-4-7', 'C-10-10', 'D-2-2', 'E-9-10', 'E-10-1'])).toBe(true);
  });

  it.each([
    ['no seats', []],
    ['seven seats', [1, 2, 3, 4, 5, 6, 7].map((n) => `A-1-${n}`)],
    ['a repeated seat', ['A-1-1', 'A-1-1']],
    ['an unknown section', ['F-1-1']],
    ['row 0', ['A-0-1']],
    ['row 11', ['A-11-1']],
    ['a padded number', ['A-01-1']],
    ['a missing list', undefined],
  ])('rejects %s', (_case, seatIds) => {
    expect(holdIsValid(seatIds)).toBe(false);
  });
});

describe('waitlist request', () => {
  it('needs a known section and a whole count from 1 to 6', () => {
    const isValid = (body: unknown) => joinWaitlistRequestSchema.safeParse(body).success;
    expect(isValid({ section: 'B', count: 2 })).toBe(true);
    expect(isValid({ section: 'F', count: 2 })).toBe(false);
    expect(isValid({ section: 'B', count: 0 })).toBe(false);
    expect(isValid({ section: 'B', count: 7 })).toBe(false);
    expect(isValid({ section: 'B', count: 1.5 })).toBe(false);
  });
});
