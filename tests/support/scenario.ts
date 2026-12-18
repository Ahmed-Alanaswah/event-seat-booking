import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type {
  HealthResponse,
  HoldResponse,
  MeResponse,
  WaitlistEntryResponse,
} from '@seat-booking/contracts';
import type { Pool } from 'pg';
import { call, confirm, hold, joinWaitlist, newUser } from './api.js';
import { waitFor } from './wait.js';

const PROJECT_ROOT = fileURLToPath(new URL('../..', import.meta.url));

export const compose = (...args: string[]) =>
  execFileSync('docker', ['compose', ...args], {
    cwd: PROJECT_ROOT,
    encoding: 'utf8',
    stdio: 'pipe',
  });

export const docker = (...args: string[]) =>
  execFileSync('docker', args, { encoding: 'utf8', stdio: 'pipe' });

/** Both API instances must be reachable through nginx and have their dependencies ready. */
export async function proxyHasTwoReadyInstances(): Promise<boolean> {
  const ready = new Set<string>();
  for (let i = 0; i < 6; i++) {
    const response = await call('/health', { signal: AbortSignal.timeout(2_000) });
    if (response.status !== 200 || !response.instance) continue;
    const { database, redis } = response.json<HealthResponse>();
    if (database === 'up' && redis === 'up') ready.add(response.instance);
    if (ready.has('api-1') && ready.has('api-2')) return true;
  }
  return false;
}

/** Every seat id of a section, in row and seat order. */
export const sectionSeats = (section: string) =>
  Array.from({ length: 100 }, (_, i) => `${section}-${Math.floor(i / 10) + 1}-${(i % 10) + 1}`);

/** Books the given seats through the API, six at a time, each group by a new user. */
export async function bookSeats(eventId: string, seatIds: string[]): Promise<void> {
  for (let i = 0; i < seatIds.length; i += 6) {
    const user = newUser('filler');
    const held = await hold(eventId, user, seatIds.slice(i, i + 6));
    if (held.status !== 201) throw new Error(`Could not hold filler seats: ${held.text}`);
    const booked = await confirm(held.json<HoldResponse>().holdId, user);
    if (booked.status !== 200) throw new Error(`Could not book filler seats: ${booked.text}`);
  }
}

/** Books every seat of the section except `left`, so that only those can ever be offered. */
export const bookAllBut = (eventId: string, section: string, left: string[]) =>
  bookSeats(
    eventId,
    sectionSeats(section).filter((seat) => !left.includes(seat)),
  );

export async function holdOrFail(eventId: string, user: string, seatIds: string[]) {
  const result = await hold(eventId, user, seatIds);
  if (result.status !== 201) throw new Error(`Hold failed: ${result.text}`);
  return result.json<HoldResponse>();
}

export async function joinOrFail(eventId: string, user: string, section: string, count: number) {
  const result = await joinWaitlist(eventId, user, section, count);
  if (result.status !== 201) throw new Error(`Join failed: ${result.text}`);
  return result.json<WaitlistEntryResponse>();
}

export const me = async (eventId: string, user: string) =>
  (await call(`/me?eventId=${eventId}`, { user })).json<MeResponse>();

export interface EntryState {
  status: string;
  offers: { holdId: string; status: string; seatIds: string[] }[];
}

/** An entry and every hold ever offered for it, straight from PostgreSQL. */
export async function entryState(pool: Pool, entryId: string): Promise<EntryState> {
  const entry = await pool.query<{ status: string }>(
    'SELECT status FROM waitlist_entries WHERE id = $1',
    [entryId],
  );
  const offers = await pool.query<{ holdId: string; status: string; seatIds: string[] }>(
    `SELECT hold.id AS "holdId", hold.status,
            array_agg(claim.seat_id ORDER BY claim.position) AS "seatIds"
     FROM holds AS hold JOIN hold_seats AS claim ON claim.hold_id = hold.id
     WHERE hold.waitlist_entry_id = $1 GROUP BY hold.id`,
    [entryId],
  );
  return { status: entry.rows[0]!.status, offers: offers.rows };
}

/** Seats of an event that are still waiting for an allocation pass. */
export async function releasingSeats(pool: Pool, eventId: string): Promise<number> {
  const { rows } = await pool.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM seats WHERE event_id = $1 AND status = 'releasing'`,
    [eventId],
  );
  return rows[0]!.count;
}

/** True when no worker has anything left to do anywhere: no due hold, no releasing seat. */
export async function workersIdle(pool: Pool): Promise<boolean> {
  const { rows } = await pool.query<{ pending: number }>(
    `SELECT (SELECT count(*) FROM holds WHERE status = 'active' AND expires_at <= clock_timestamp())
          + (SELECT count(*) FROM seats WHERE status = 'releasing') AS pending`,
  );
  return Number(rows[0]!.pending) === 0;
}

export const WORKERS = ['worker-1', 'worker-2'] as const;

export function stopWorkers(): void {
  compose('stop', ...WORKERS);
}

export function startWorkers(): void {
  compose('up', '-d', '--wait', ...WORKERS);
}

/** Runs `work` with both normal workers stopped, and always starts them again. */
export async function withWorkersStopped<T>(pool: Pool, work: () => Promise<T>): Promise<T> {
  // Let them finish everything else first, so nothing unrelated is left waiting meanwhile.
  await waitFor(() => workersIdle(pool), 'the workers to finish pending work', 30_000);
  stopWorkers();
  try {
    return await work();
  } finally {
    startWorkers();
  }
}

/**
 * Starts one more real worker process from the test-only `worker-fault` service (Compose profile
 * `fault-injection`), with extra environment such as WORKER_FAULT_POINT. Returns the container.
 */
export function startTestWorker(environment: Record<string, string>): string {
  const container = `worker-test-${randomUUID().slice(0, 8)}`;
  const variables = Object.entries(environment).flatMap(([name, value]) => [
    '-e',
    `${name}=${value}`,
  ]);
  compose(
    '--profile',
    'fault-injection',
    'run',
    '-d',
    '--no-deps',
    '--name',
    container,
    ...variables,
    'worker-fault',
  );
  return container;
}

/** The structured events (the `message` of each JSON log line) a worker container has logged. */
export function workerEvents(container: string): Record<string, unknown>[] {
  return docker('logs', container)
    .split('\n')
    .filter((line) => line.startsWith('{'))
    .map((line) => (JSON.parse(line) as { message?: unknown }).message)
    .filter(
      (message): message is Record<string, unknown> =>
        typeof message === 'object' && message !== null,
    );
}

/** True if another transaction holds a lock on the rows `query` selects (tested with NOWAIT). */
export async function lockedElsewhere(
  pool: Pool,
  query: string,
  params: unknown[],
): Promise<boolean> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`${query} FOR NO KEY UPDATE NOWAIT`, params);
    return false;
  } catch (error) {
    if ((error as { code?: string }).code === '55P03') return true;
    throw error;
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
}
