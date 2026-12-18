import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { cancel, newUser } from '../support/api.js';
import {
  ageHold,
  auditConsistency,
  createTestEvent,
  disposeTestData,
} from '../support/database.js';
import {
  bookAllBut,
  compose,
  docker,
  entryState,
  holdOrFail,
  joinOrFail,
  releasingSeats,
  startWorkers,
  stopWorkers,
  workersIdle,
} from '../support/scenario.js';
import { createPool } from '../support/stack.js';
import { sleep, waitFor } from '../support/wait.js';

/**
 * T3 and R10: a real worker process is stopped at a fault point and killed with SIGKILL, then
 * the normal workers are started and must finish the work with no manual repair. The normal
 * workers are stopped while the fault worker runs, so they cannot hide what the crash left
 * behind. Fault points exist only in the "worker-fault" service (compose profile
 * "fault-injection"); see "Workers" in docs/architecture/coordination.md.
 */
const pool = createPool();
let faultWorker: string | undefined;

beforeAll(async () => {
  await waitFor(() => workersIdle(pool), 'the workers to finish pending work', 30_000);
});
afterEach(() => {
  if (faultWorker) docker('rm', '-f', faultWorker);
  faultWorker = undefined;
  startWorkers();
});
afterAll(async () => {
  expect(await auditConsistency(pool)).toEqual([]);
  await disposeTestData(pool);
  await pool.end();
});

/** Starts the real worker program with a fault point, and waits until it stops there. */
async function startFaultWorker(point: string): Promise<void> {
  faultWorker = `worker-fault-${randomUUID().slice(0, 8)}`;
  compose(
    '--profile',
    'fault-injection',
    'run',
    '-d',
    '--no-deps',
    '--name',
    faultWorker,
    '-e',
    `WORKER_FAULT_POINT=${point}`,
    'worker-fault',
  );
  await waitFor(
    () => Promise.resolve(docker('logs', faultWorker!).includes(`Fault point reached: ${point}`)),
    `the fault worker to reach ${point}`,
    30_000,
  );
}

/** The fault worker's open transaction, as PostgreSQL sees it. */
async function faultTransactions(): Promise<string[]> {
  const { rows } = await pool.query<{ state: string }>(
    `SELECT state FROM pg_stat_activity WHERE application_name = 'worker-fault'
     AND xact_start IS NOT NULL`,
  );
  return rows.map((row) => row.state);
}

/** True if another transaction holds the row lock: proves the paused worker is on this test's row. */
async function lockedElsewhere(query: string, params: unknown[]): Promise<boolean> {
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

const sectionLocked = (eventId: string, section: string) =>
  lockedElsewhere('SELECT 1 FROM sections WHERE event_id = $1 AND code = $2', [eventId, section]);

/** SIGKILL, then waits until PostgreSQL has dropped the dead process's connections. */
async function killFaultWorker(): Promise<void> {
  docker('kill', '--signal', 'KILL', faultWorker!);
  expect(docker('inspect', '-f', '{{.State.ExitCode}}', faultWorker!).trim()).toBe('137');
  await waitFor(
    async () =>
      (await pool.query(`SELECT 1 FROM pg_stat_activity WHERE application_name = 'worker-fault'`))
        .rows.length === 0,
    'PostgreSQL to drop the killed connections',
  );
}

/** An event whose section C has only `seats` left, held by someone, and a waitlist for them. */
async function releaseScenario(seats: string[], wants: number[]) {
  const eventId = await createTestEvent(pool);
  await bookAllBut(eventId, 'C', seats);
  const holder = newUser('holder');
  const held = await holdOrFail(eventId, holder, seats);
  const entries = [];
  for (const count of wants)
    entries.push(await joinOrFail(eventId, newUser('waiting'), 'C', count));
  stopWorkers();
  expect((await cancel(held.holdId, holder)).status).toBe(204);
  expect(await releasingSeats(pool, eventId)).toBe(seats.length);
  return { eventId, entries };
}

async function holdsWithoutClaims(eventId: string): Promise<number> {
  const { rows } = await pool.query(
    `SELECT 1 FROM holds AS hold WHERE event_id = $1
       AND NOT EXISTS (SELECT 1 FROM hold_seats WHERE hold_id = hold.id)`,
    [eventId],
  );
  return rows.length;
}

async function entryHolds(entryId: string): Promise<number> {
  const { rows } = await pool.query('SELECT 1 FROM holds WHERE waitlist_entry_id = $1', [entryId]);
  return rows.length;
}

describe('T3: allocation worker killed mid-transaction', () => {
  it('after its first write and before commit: rolled back, then offered exactly once', async () => {
    const { eventId, entries } = await releaseScenario(['C-3-4', 'C-3-5'], [2]);
    const [entry] = entries;

    await startFaultWorker('allocation-after-first-write');
    // The offer's hold row exists inside the open transaction, and is invisible outside it.
    expect(await faultTransactions()).toEqual(['idle in transaction']);
    expect(await sectionLocked(eventId, 'C')).toBe(true);
    expect(await entryHolds(entry!.entryId)).toBe(0);

    await killFaultWorker();
    expect(await entryState(pool, entry!.entryId)).toEqual({ status: 'waiting', offers: [] });
    expect(await entryHolds(entry!.entryId)).toBe(0);
    expect(await releasingSeats(pool, eventId)).toBe(2);

    startWorkers();
    await waitFor(async () => (await releasingSeats(pool, eventId)) === 0, 'the restarted pass');
    expect(await entryState(pool, entry!.entryId)).toMatchObject({
      status: 'offered',
      offers: [{ status: 'active', seatIds: ['C-3-4', 'C-3-5'] }],
    });
    expect(await entryHolds(entry!.entryId)).toBe(1);
    expect(await holdsWithoutClaims(eventId)).toBe(0);
    expect(await auditConsistency(pool, eventId)).toEqual([]);
  });

  it('before its first write: nothing to undo, offered exactly once after the restart', async () => {
    const { eventId, entries } = await releaseScenario(['C-7-1'], [1]);
    await startFaultWorker('allocation-before-first-write');
    expect(await faultTransactions()).toEqual(['idle in transaction']);
    expect(await sectionLocked(eventId, 'C')).toBe(true);
    await killFaultWorker();
    expect(await entryState(pool, entries[0]!.entryId)).toEqual({ status: 'waiting', offers: [] });

    startWorkers();
    await waitFor(async () => (await releasingSeats(pool, eventId)) === 0, 'the restarted pass');
    expect((await entryState(pool, entries[0]!.entryId)).offers).toMatchObject([
      { status: 'active', seatIds: ['C-7-1'] },
    ]);
    expect(await auditConsistency(pool, eventId)).toEqual([]);
  });

  it('after a commit, before the rest of the work: keeps the offer and finishes the rest', async () => {
    const { eventId, entries } = await releaseScenario(['C-8-1', 'C-8-2'], [1, 1]);
    const [first, second] = entries;
    await startFaultWorker('allocation-after-commit');
    // The first pass committed; the worker died before the second.
    expect(await faultTransactions()).toEqual([]);
    expect(await sectionLocked(eventId, 'C')).toBe(false);
    await killFaultWorker();
    expect((await entryState(pool, first!.entryId)).offers).toMatchObject([
      { status: 'active', seatIds: ['C-8-1'] },
    ]);
    expect(await entryState(pool, second!.entryId)).toEqual({ status: 'waiting', offers: [] });
    expect(await releasingSeats(pool, eventId)).toBe(1);

    startWorkers();
    await waitFor(async () => (await releasingSeats(pool, eventId)) === 0, 'the restarted pass');
    expect((await entryState(pool, first!.entryId)).offers).toHaveLength(1);
    expect((await entryState(pool, second!.entryId)).offers).toMatchObject([
      { status: 'active', seatIds: ['C-8-2'] },
    ]);
    expect(await auditConsistency(pool, eventId)).toEqual([]);
  });

  it('while it is stuck, the normal workers skip the section and offer nothing twice', async () => {
    const { eventId, entries } = await releaseScenario(['C-9-9', 'C-9-10'], [2]);
    await startFaultWorker('allocation-after-first-write');
    expect(await sectionLocked(eventId, 'C')).toBe(true);
    startWorkers();
    // Several loops of both workers, all meeting the locked section.
    await sleep(2_000);
    expect(await entryHolds(entries[0]!.entryId)).toBe(0);
    expect(await releasingSeats(pool, eventId)).toBe(2);

    await killFaultWorker();
    await waitFor(async () => (await releasingSeats(pool, eventId)) === 0, 'the normal workers');
    expect(await entryState(pool, entries[0]!.entryId)).toMatchObject({
      status: 'offered',
      offers: [{ status: 'active', seatIds: ['C-9-9', 'C-9-10'] }],
    });
    expect(await auditConsistency(pool, eventId)).toEqual([]);
  });
});

describe('R10: expiry worker killed mid-transaction', () => {
  it('after ending the hold and before releasing its seats: rolled back, then expired once', async () => {
    const eventId = await createTestEvent(pool);
    const user = newUser();
    const created = await holdOrFail(eventId, user, ['A-4-1', 'B-4-1']);
    stopWorkers();
    await ageHold(pool, created.holdId, '10 minutes');

    await startFaultWorker('expiry-after-first-write');
    expect(await faultTransactions()).toEqual(['idle in transaction']);
    // Paused on this hold: its row carries the uncommitted end, and its sections are locked.
    expect(await lockedElsewhere('SELECT 1 FROM holds WHERE id = $1', [created.holdId])).toBe(true);
    expect(await sectionLocked(eventId, 'A')).toBe(true);
    expect(await sectionLocked(eventId, 'B')).toBe(true);
    await killFaultWorker();
    const { rows: before } = await pool.query<{ status: string }>(
      'SELECT status FROM holds WHERE id = $1',
      [created.holdId],
    );
    expect(before).toEqual([{ status: 'active' }]);

    startWorkers();
    await waitFor(
      async () =>
        (
          await pool.query(`SELECT 1 FROM holds WHERE id = $1 AND status = 'expired'`, [
            created.holdId,
          ])
        ).rows.length === 1,
      'the expiry',
    );
    const { rows: seats } = await pool.query<{ status: string; hold_id: string | null }>(
      `SELECT status, hold_id FROM seats WHERE event_id = $1 AND seat_id IN ('A-4-1', 'B-4-1')`,
      [eventId],
    );
    expect(seats).toEqual([
      { status: 'free', hold_id: null },
      { status: 'free', hold_id: null },
    ]);
    expect(await auditConsistency(pool, eventId)).toEqual([]);
  });
});
