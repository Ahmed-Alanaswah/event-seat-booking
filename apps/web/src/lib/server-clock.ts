import { useSyncExternalStore } from 'react';

/**
 * The database clock as seen from the browser. Hold deadlines are set by the database, so the
 * countdown uses the difference between its clock and the viewer's, measured on every /me answer.
 */
export class ServerClock {
  private offsetMs = 0;
  private bestRoundTripMs = Number.POSITIVE_INFINITY;
  private sampledAt = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly localNow: () => number = Date.now,
    private readonly maxSampleAgeMs = 30_000,
  ) {}

  /**
   * Takes the server time from an answer. The answer was produced somewhere between sending and
   * receiving, so the midpoint is the best guess, and the fastest round trip the most precise one.
   * Older samples give way after a while, in case either clock has moved.
   */
  record(serverTime: string, sentAt: number, receivedAt: number): void {
    const server = Date.parse(serverTime);
    if (!Number.isFinite(server) || receivedAt < sentAt) return;
    const roundTrip = receivedAt - sentAt;
    const stale = receivedAt - this.sampledAt > this.maxSampleAgeMs;
    if (roundTrip > this.bestRoundTripMs && !stale) return;
    this.offsetMs = server - (sentAt + roundTrip / 2);
    this.bestRoundTripMs = roundTrip;
    this.sampledAt = receivedAt;
  }

  /** Server time at the given local time. */
  at(localTime: number): number {
    return localTime + this.offsetMs;
  }

  now(): number {
    return this.at(this.localNow());
  }
}

export const serverClock = new ServerClock();

/** Whole seconds left until `deadline`, never negative. */
export const secondsUntil = (deadline: number, now: number) =>
  Math.max(0, Math.ceil((deadline - now) / 1000));

const TICK_MS = 250;
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;
let tickedAt = 0;

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (timer === undefined) {
    tickedAt = Date.now();
    timer = setInterval(() => {
      tickedAt = Date.now();
      for (const notify of listeners) notify();
    }, TICK_MS);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      clearInterval(timer);
      timer = undefined;
    }
  };
}

/**
 * The local time, updated four times a second. Only components that call it re-render on each
 * tick, so a countdown leaves the seat map alone. Zero until the first subscriber is attached,
 * and during server rendering.
 */
export const useTicker = (): number =>
  useSyncExternalStore(
    subscribe,
    () => (timer === undefined ? 0 : tickedAt),
    () => 0,
  );
