import type { HoldResponse } from '@seat-booking/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hold, newUser } from '../support/api.js';
import {
  auditConsistency,
  createTestEvent,
  disposeTestData,
  lockSection,
} from '../support/database.js';
import {
  docker,
  lockedElsewhere,
  startTestWorker,
  startWorkers,
  stopWorkers,
  workerEvents,
  workersIdle,
} from '../support/scenario.js';
import { API_INSTANCE_URLS, createPool } from '../support/stack.js';
import { sleep, waitFor } from '../support/wait.js';

/**
 * The real cleanup code, run by a real worker process whose cleanup interval is 200 ms instead of
 * a minute. The normal workers are stopped meanwhile, so every deletion in this file is that
 * worker's. Requests go to the real API.
 */
const CLEANUP_INTERVAL_MS = 200;
const pool = createPool();
let eventId: string;
let cleaner: string;

beforeAll(async () => {
  eventId = await createTestEvent(pool);
  await waitFor(() => workersIdle(pool), 'the workers to finish pending work', 30_000);
  stopWorkers();
  cleaner = startTestWorker({
    INSTANCE_ID: 'worker-cleanup-test',
    WORKER_CLEANUP_INTERVAL_MS: String(CLEANUP_INTERVAL_MS),
  });
  await waitFor(
    () => Promise.resolve(workerEvents(cleaner).some((e) => e.event === 'worker_started')),
    'the cleanup worker to start',
    30_000,
  );
});
afterAll(async () => {
  docker('rm', '-f', cleaner);
  startWorkers();
  expect(await auditConsistency(pool, eventId)).toEqual([]);
  await disposeTestData(pool);
  await pool.end();
});

/** Inserts keys whose age is measured by the PostgreSQL clock, e.g. '25 hours'. */
async function insertKeys(user: string, keys: string[], age: string) {
  await pool.query(
    `INSERT INTO idempotency_keys (user_id, key, fingerprint, status_code, response_body, created_at)
     SELECT $1, key, 'old request', 200, '{}', clock_timestamp() - $3::interval
     FROM unnest($2::text[]) AS key`,
    [user, keys, age],
  );
}

async function keyRow(user: string, key: string) {
  const { rows } = await pool.query<{ young: boolean; response: string | null }>(
    `SELECT created_at > clock_timestamp() - interval '24 hours' AS young,
            response_body AS response
     FROM idempotency_keys WHERE user_id = $1 AND key = $2`,
    [user, key],
  );
  return rows[0];
}

const gone = async (user: string, key: string) => (await keyRow(user, key)) === undefined;

/** Waits for at least two more cleanup runs, measured by time. */
const twoCleanupRuns = () => sleep(CLEANUP_INTERVAL_MS * 3);

describe('idempotency key cleanup', () => {
  it('deletes in bounded batches: at most 5,000 keys per run', async () => {
    const user = newUser('bulk');
    const keys = Array.from({ length: 5_600 }, (_, i) => `bulk-${i}`);
    const since = workerEvents(cleaner).length;
    await insertKeys(user, keys, '25 hours');
    await waitFor(
      async () =>
        Number(
          (
            await pool.query<{ count: string }>(
              'SELECT count(*) FROM idempotency_keys WHERE user_id = $1',
              [user],
            )
          ).rows[0]!.count,
        ) === 0,
      'all 5,600 keys to be deleted',
    );
    const runs = workerEvents(cleaner)
      .slice(since)
      .filter((e) => e.event === 'idempotency_keys_deleted')
      .map((e) => e.count as number);
    // A run stops after 10 batches of 500. Other keys turning 24 hours old may share a run.
    expect(Math.max(...runs)).toBe(5_000);
    expect(runs.reduce((sum, count) => sum + count, 0)).toBeGreaterThanOrEqual(5_600);
  });

  it('uses the PostgreSQL clock: keeps a key until it is 24 hours old, then deletes it', async () => {
    const user = newUser('edge');
    await insertKeys(user, ['old'], '24 hours 1 second');
    await insertKeys(user, ['nearly'], '23 hours 59 minutes 57 seconds');
    await waitFor(() => gone(user, 'old'), 'the old key to be deleted');
    expect(await keyRow(user, 'nearly')).toBeDefined();
    await waitFor(() => gone(user, 'nearly'), 'the key to reach 24 hours and be deleted', 8_000);
  });

  it('never deletes a key that a request is reclaiming at that moment', async () => {
    const user = newUser('reclaim');
    // Young, so the cleaner ignores it, until this transaction ages it while holding its row.
    await insertKeys(user, ['reused'], '1 hour');
    const ager = await pool.connect();
    await ager.query('BEGIN');
    await ager.query(
      `UPDATE idempotency_keys SET created_at = clock_timestamp() - interval '25 hours'
       WHERE user_id = $1 AND key = 'reused'`,
      [user],
    );
    const section = await lockSection(pool, eventId, 'A');
    let request: ReturnType<typeof hold> | undefined;
    try {
      // The request queues for the key row behind the ager; at the commit it gets the row
      // first, finds it older than 24 hours, takes it over, and then waits for the section.
      request = hold(eventId, user, ['A-1-1'], {
        idempotencyKey: 'reused',
        baseUrl: API_INSTANCE_URLS[0],
      });
      await waitFor(async () => (await lockWaiters()).length === 1, 'the request to queue');
      await ager.query('COMMIT');
      // Now only the request can hold the key row, and it waits for the section.
      await waitFor(
        () =>
          lockedElsewhere(
            pool,
            `SELECT 1 FROM idempotency_keys WHERE user_id = $1 AND key = 'reused'`,
            [user],
          ),
        'the request to take over the key',
      );
      expect(await lockWaiters()).toHaveLength(1);
      // The committed row is older than 24 hours: only the request's lock protects it. A control
      // key inserted now and deleted proves the cleaner ran while the request held the row.
      const control = newUser('control');
      await insertKeys(control, ['k'], '25 hours');
      await waitFor(() => gone(control, 'k'), 'the cleaner to be running');
      expect(await keyRow(user, 'reused')).toEqual({ young: false, response: '{}' });
    } finally {
      await section.release();
      ager.release();
    }

    const result = await request;
    expect(result.status, result.text).toBe(201);
    // Taken over by the request: young again, holding the new response. The cleaner keeps it.
    await twoCleanupRuns();
    expect(await keyRow(user, 'reused')).toEqual({ young: true, response: result.text });
    const replay = await hold(eventId, user, ['A-1-1'], { idempotencyKey: 'reused' });
    expect([replay.status, replay.text]).toEqual([201, result.text]);
  });

  it('serves a key deleted first as a new request, not as the old one', async () => {
    const user = newUser('deleted');
    await insertKeys(user, ['gone-first'], '25 hours');
    await waitFor(() => gone(user, 'gone-first'), 'the cleaner to delete the key');
    const result = await hold(eventId, user, ['A-2-1'], { idempotencyKey: 'gone-first' });
    expect(result.status, result.text).toBe(201);
    expect(result.json<HoldResponse>().seatIds).toEqual(['A-2-1']);
    await twoCleanupRuns();
    expect(await keyRow(user, 'gone-first')).toEqual({ young: true, response: result.text });
  });

  it('serves a request that waited for a delete of its key as a new request', async () => {
    // A transaction deletes the key the way the cleanup does and commits while the request
    // waits for it. The cleaner cannot be paused mid-delete, so this stands in for it.
    const user = newUser('racing');
    await insertKeys(user, ['racing'], '1 hour');
    const deleter = await pool.connect();
    await deleter.query('BEGIN');
    await deleter.query(`DELETE FROM idempotency_keys WHERE user_id = $1 AND key = 'racing'`, [
      user,
    ]);
    const request = hold(eventId, user, ['A-3-1'], {
      idempotencyKey: 'racing',
      baseUrl: API_INSTANCE_URLS[1],
    });
    try {
      await waitFor(async () => (await lockWaiters()).length === 1, 'the request to wait');
      await deleter.query('COMMIT');
    } finally {
      deleter.release();
    }
    const result = await request;
    expect(result.status, result.text).toBe(201);
    expect(await keyRow(user, 'racing')).toEqual({ young: true, response: result.text });
  });
});

/** API connections waiting for a lock. */
async function lockWaiters(): Promise<string[]> {
  const { rows } = await pool.query<{ name: string }>(
    `SELECT application_name AS name FROM pg_stat_activity
     WHERE wait_event_type = 'Lock' AND application_name LIKE 'api-%'`,
  );
  return rows.map((row) => row.name);
}
