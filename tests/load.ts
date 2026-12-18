import { randomInt, randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import type {
  BookingResponse,
  HealthResponse,
  HoldResponse,
  SeatResponse,
} from '@seat-booking/contracts';
import type { Pool } from 'pg';
import {
  call,
  confirm,
  countBy,
  hold,
  testUser,
  testUsers,
  type ApiResult,
} from './support/api.js';
import { auditConsistency, createTestEvent, disposeTestData } from './support/database.js';
import { compose, WORKERS } from './support/scenario.js';
import { createPool, createRedis } from './support/stack.js';

const USER_COUNT = 1_000;
const USERS_PER_WAVE = 100;
const WAVE_INTERVAL_MS = 100;
const REQUEST_TIMEOUT_MS = 20_000;

type Operation = 'hold' | 'confirm';
type FailureKind = 'capacity' | 'serverOrTransport' | 'other';
interface RequestSample {
  operation: Operation;
  latencyMs: number;
  instance: string | null;
  failure?: { kind: FailureKind; code: string };
}

async function checkStack() {
  const services = new Set(compose('ps', '--status', 'running', '--services').trim().split(/\s+/));
  for (const service of ['postgres', 'redis', 'nginx', 'api-1', 'api-2', ...WORKERS]) {
    if (!services.has(service))
      throw new Error(`Start the Compose stack first: ${service} is down`);
  }
  for (const worker of WORKERS) compose('exec', '-T', worker, 'sh', 'worker-health.sh');
  const response = await call('/health', { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  const health = response.json<HealthResponse>();
  if (response.status !== 200 || health.database !== 'up' || health.redis !== 'up') {
    throw new Error(`PostgreSQL or Redis is unavailable: ${response.text}`);
  }
}

function chooseSeats(available: string[]): string[] {
  const shuffled = [...available];
  const count = randomInt(1, 5);
  for (let index = 0; index < count; index++) {
    const other = randomInt(index, shuffled.length);
    [shuffled[index], shuffled[other]] = [shuffled[other]!, shuffled[index]!];
  }
  return shuffled.slice(0, count);
}

function responseFailure(operation: Operation, response: ApiResult): RequestSample['failure'] {
  if (response.status === (operation === 'hold' ? 201 : 200)) return;
  let code: string | undefined;
  try {
    code = response.errorCode();
  } catch {
    // Proxies may return a non-JSON error body.
  }
  const capacity = operation === 'hold' && response.status === 409 && code === 'SEAT_UNAVAILABLE';
  return {
    kind: capacity ? 'capacity' : response.status >= 500 ? 'serverOrTransport' : 'other',
    code: code ?? `HTTP_${response.status}`,
  };
}

async function measure<T>(
  samples: RequestSample[],
  operation: Operation,
  request: (signal: AbortSignal) => Promise<ApiResult>,
  parse: (result: ApiResult) => T,
): Promise<T | undefined> {
  const start = performance.now();
  const sample: RequestSample = { operation, latencyMs: 0, instance: null };
  try {
    const response = await request(AbortSignal.timeout(REQUEST_TIMEOUT_MS));
    sample.instance = response.instance;
    const failure = responseFailure(operation, response);
    if (failure) {
      sample.failure = failure;
      return;
    }
    try {
      return parse(response);
    } catch {
      sample.failure = { kind: 'other', code: 'INVALID_RESPONSE' };
    }
  } catch (error) {
    const timedOut = error instanceof Error && error.name === 'TimeoutError';
    sample.failure = { kind: 'serverOrTransport', code: timedOut ? 'TIMEOUT' : 'NETWORK_ERROR' };
  } finally {
    sample.latencyMs = performance.now() - start;
    samples.push(sample);
  }
}

async function bookingCounts(pool: Pool, eventId: string) {
  const { rows } = await pool.query<{
    bookedSeats: number;
    bookings: number;
    doubleBookings: number;
  }>(
    `WITH bookings_per_seat AS (
       SELECT claim.seat_id, count(*) AS bookings
       FROM bookings AS booking
       JOIN hold_seats AS claim ON claim.event_id = booking.event_id AND claim.hold_id = booking.hold_id
       WHERE booking.event_id = $1
       GROUP BY claim.seat_id
     )
     SELECT (SELECT count(*)::int FROM seats WHERE event_id = $1 AND status = 'booked') AS "bookedSeats",
            (SELECT count(*)::int FROM bookings WHERE event_id = $1) AS bookings,
            count(*) FILTER (WHERE bookings > 1)::int AS "doubleBookings"
     FROM bookings_per_seat`,
    [eventId],
  );
  return rows[0]!;
}

async function run() {
  const totalStart = performance.now();
  await checkStack();
  const pool = createPool();
  let eventId: string | undefined;
  let printReport: (() => void) | undefined;
  try {
    eventId = await createTestEvent(pool);
    console.log(`Load event ${eventId} (${USER_COUNT} users)`);
    const runId = randomUUID();
    const map = await call(`/events/${eventId}/seats`, {
      user: `load-${runId}-map`,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (map.status !== 200) throw new Error(`Opening seat map failed: ${map.text}`);
    const available = map
      .json<SeatResponse[]>()
      .filter((seat) => seat.status === 'free')
      .map((seat) => seat.seatId);
    if (available.length !== 500) throw new Error('Expected 500 free seats in the load event');

    const loadEvent = eventId;
    const samples: RequestSample[] = [];
    const startTimes: number[] = [];
    const loadStart = performance.now();
    const flows = await Promise.all(
      Array.from({ length: USER_COUNT }, async (_, index) => {
        await setTimeout(Math.floor(index / USERS_PER_WAVE) * WAVE_INTERVAL_MS);
        const user = testUser(`load-${runId}-${index + 1}`);
        startTimes.push(performance.now());
        const seatIds = chooseSeats(available);
        const held = await measure(
          samples,
          'hold',
          (signal) => hold(loadEvent, user, seatIds, { signal, idempotencyKey: randomUUID() }),
          (response) => {
            const result = response.json<HoldResponse>();
            if (!result.holdId) throw new Error('Missing hold ID');
            return result;
          },
        );
        if (!held) return { held: false, confirmed: false, seats: 0 };
        const booked = await measure(
          samples,
          'confirm',
          (signal) => confirm(held.holdId, user, { signal, idempotencyKey: randomUUID() }),
          (response) => {
            const result = response.json<BookingResponse>();
            if (!result.bookingId || !Array.isArray(result.seatIds))
              throw new Error('Missing booking data');
            return result;
          },
        );
        return { held: true, confirmed: Boolean(booked), seats: booked?.seatIds.length ?? 0 };
      }),
    );
    const workloadMs = performance.now() - loadStart;
    const db = await bookingCounts(pool, eventId);
    const audit = await auditConsistency(pool, eventId);
    const latencies = samples.map(({ latencyMs }) => latencyMs).sort((a, b) => a - b);
    const failures = samples.flatMap(({ failure }) => (failure ? [failure] : []));
    const failureCodes = (kind: FailureKind) =>
      countBy(
        failures.filter((failure) => failure.kind === kind),
        ({ code }) => code,
      );
    const counts = countBy(samples, ({ operation }) => operation);
    const instances = countBy(samples, ({ instance }) => instance ?? 'no-instance-header');
    const successfulHolds = flows.filter(({ held }) => held).length;
    const successfulConfirmations = flows.filter(({ confirmed }) => confirmed).length;
    const launchWindowMs = Math.max(...startTimes) - Math.min(...startTimes);
    const report = {
      users: startTimes.length,
      launchWindowMs: Math.round(launchWindowMs),
      requests: { total: samples.length, holds: counts.hold, confirmations: counts.confirm ?? 0 },
      successfulHolds,
      successfulConfirmations,
      bookedSeats: db.bookedSeats,
      doubleBookings: db.doubleBookings,
      failedRequests: {
        total: failures.length,
        capacity: failureCodes('capacity'),
        serverOrTransport: failureCodes('serverOrTransport'),
        other: failureCodes('other'),
      },
      p95RequestMs: Math.round(latencies[Math.ceil(latencies.length * 0.95) - 1]!),
      workloadMs: Math.round(workloadMs),
      apiInstances: instances,
      workersRunningAtStart: WORKERS,
      databaseAudit: audit,
    };
    printReport = () => {
      const totalExecutionMs = Math.round(performance.now() - totalStart);
      console.log(JSON.stringify({ ...report, totalExecutionMs }, null, 2));
    };

    if (
      audit.length ||
      db.doubleBookings ||
      db.bookings !== successfulConfirmations ||
      db.bookedSeats !== flows.reduce((sum, { seats }) => sum + seats, 0)
    ) {
      throw new Error('Database audit or API-to-database reconciliation failed');
    }
    if (
      successfulConfirmations === 0 ||
      !instances['api-1'] ||
      !instances['api-2'] ||
      launchWindowMs >= 60_000 ||
      failures.some(({ kind }) => kind !== 'capacity')
    ) {
      throw new Error('Load run did not meet its traffic or reliability checks');
    }

    const redis = createRedis();
    try {
      await redis.del(...testUsers().map((user) => `rate-limit:holds:${user}`));
    } finally {
      redis.disconnect();
    }
    await disposeTestData(pool);
    console.log(`Removed load event ${eventId} and its test data`);
  } catch (error) {
    if (eventId) console.error(`Load event ${eventId} retained for inspection`);
    throw error;
  } finally {
    try {
      await pool.end();
    } finally {
      printReport?.();
    }
  }
}

try {
  await run();
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
