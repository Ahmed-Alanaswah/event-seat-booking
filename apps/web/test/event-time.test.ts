import { describe, expect, it } from 'vitest';
import { formatEventTime } from '@/features/event/event-time';

// The seeded event: 20 June 2027, 20:00 in Amman, which is 17:00 UTC.
const STARTS_AT = '2027-06-20T17:00:00.000Z';
const IN_2026 = new Date('2026-12-18T12:00:00Z');
const IN_2027 = new Date('2027-01-10T12:00:00Z');

describe('formatEventTime', () => {
  it('shows the viewer time and the venue time in brackets', () => {
    const text = formatEventTime(STARTS_AT, 'Asia/Amman', 'en', 'Europe/London', IN_2027);
    expect(text.viewer).toMatch(/Sun.*20 June.*18:00/);
    expect(text.venue).toBe('20:00');
    expect(text.venueTimeZone).toBe('Asia/Amman');
    expect(text.viewerTimeZone).toBe('Europe/London');
  });

  it('adds the year only when the event is not in the current year', () => {
    expect(formatEventTime(STARTS_AT, 'Asia/Amman', 'en', 'Asia/Amman', IN_2026).viewer).toContain(
      '2027',
    );
    expect(
      formatEventTime(STARTS_AT, 'Asia/Amman', 'en', 'Asia/Amman', IN_2027).viewer,
    ).not.toContain('2027');
  });

  it('repeats the date in venue time when it falls on another day there', () => {
    const tokyo = formatEventTime(STARTS_AT, 'Asia/Amman', 'en', 'Asia/Tokyo', IN_2027);
    expect(tokyo.viewer).toMatch(/Mon.*21 June.*02:00/);
    expect(tokyo.venue).toMatch(/Sun.*20 June.*20:00/);
  });

  it('formats Arabic with the Arabic locale', () => {
    const text = formatEventTime(STARTS_AT, 'Asia/Amman', 'ar', 'Asia/Amman', IN_2027);
    expect(text.viewer).toContain('يونيو');
    expect(text.viewer).not.toBe(
      formatEventTime(STARTS_AT, 'Asia/Amman', 'en', 'Asia/Amman', IN_2027).viewer,
    );
  });
});
