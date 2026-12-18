import { describe, expect, it } from 'vitest';
import { describeHoldChange } from '@/features/booking/hold-outcome';

const EXPIRES = Date.parse('2026-12-18T15:00:00Z');
const hold = (fromWaitlist = false, holdId = 'h1') => ({
  holdId,
  seatIds: ['A-1-1', 'A-1-2'],
  expiresAt: new Date(EXPIRES).toISOString(),
  fromWaitlist,
});
const BEFORE = EXPIRES - 60_000;
const AFTER = EXPIRES + 200;

describe('describeHoldChange', () => {
  it('reports a new hold, and a waitlist offer as an offer', () => {
    expect(describeHoldChange(null, hold(), [], BEFORE)?.message).toBe('held');
    expect(describeHoldChange(null, hold(true), [], BEFORE)).toEqual({
      tone: 'info',
      message: 'offerArrived',
      seats: ['A-1-1', 'A-1-2'],
    });
  });

  it('reports nothing when the hold did not change', () => {
    expect(describeHoldChange(hold(), hold(), [], BEFORE)).toBeNull();
    expect(describeHoldChange(null, null, [], BEFORE)).toBeNull();
  });

  it('reports a confirmation when the seats appear in the bookings', () => {
    const bookings = [{ bookingId: 'b1', seatIds: ['A-1-2', 'A-1-1'] }];
    expect(describeHoldChange(hold(), null, bookings, BEFORE)?.message).toBe('confirmed');
  });

  it('tells an expiry from a cancellation by the deadline', () => {
    expect(describeHoldChange(hold(), null, [], AFTER)?.message).toBe('expired');
    expect(describeHoldChange(hold(), null, [], BEFORE)?.message).toBe('cancelled');
    expect(describeHoldChange(hold(true), null, [], AFTER)?.message).toBe('offerExpired');
    expect(describeHoldChange(hold(true), null, [], BEFORE)?.message).toBe('offerCancelled');
  });

  it('reports the new hold when one replaced another', () => {
    expect(describeHoldChange(hold(), hold(true, 'h2'), [], AFTER)?.message).toBe('offerArrived');
  });
});
