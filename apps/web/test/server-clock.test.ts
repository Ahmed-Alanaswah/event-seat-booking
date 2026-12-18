import { describe, expect, it } from 'vitest';
import { secondsUntil, ServerClock } from '@/lib/server-clock';

const iso = (ms: number) => new Date(ms).toISOString();

describe('ServerClock', () => {
  it('assumes the server answered halfway through the round trip', () => {
    let local = 10_000;
    const clock = new ServerClock(() => local);
    // Server is 5 s ahead; request took 200 ms, answered at local 1_100 = server 6_100.
    clock.record(iso(6_100), 1_000, 1_200);
    expect(clock.at(1_100)).toBe(6_100);
    local = 2_000;
    expect(clock.now()).toBe(7_000);
  });

  it('keeps the most precise sample while it is fresh', () => {
    const clock = new ServerClock(() => 0, 30_000);
    clock.record(iso(5_050), 1_000, 1_100); // 100 ms round trip, offset 4_000
    clock.record(iso(9_000), 2_000, 3_000); // 1 s round trip: less precise, ignored
    expect(clock.at(0)).toBe(4_000);
  });

  it('replaces an old sample even if the new one is slower', () => {
    const clock = new ServerClock(() => 0, 30_000);
    clock.record(iso(5_050), 1_000, 1_100);
    clock.record(iso(42_500), 40_000, 41_000); // 31 s later, offset 2_000
    expect(clock.at(0)).toBe(2_000);
  });

  it('ignores unusable samples', () => {
    const clock = new ServerClock(() => 0);
    clock.record('not a time', 0, 10);
    clock.record(iso(5_000), 10, 0);
    expect(clock.at(1_000)).toBe(1_000);
  });
});

describe('secondsUntil', () => {
  it('rounds up and never goes below zero', () => {
    expect(secondsUntil(10_000, 0)).toBe(10);
    expect(secondsUntil(10_000, 9_001)).toBe(1);
    expect(secondsUntil(10_000, 10_000)).toBe(0);
    expect(secondsUntil(10_000, 12_000)).toBe(0);
  });
});
