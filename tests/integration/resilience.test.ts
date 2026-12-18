import { execFileSync } from 'node:child_process';
import type { HoldResponse } from '@seat-booking/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { confirm, hold, newUser } from '../support/api.js';
import {
  auditConsistency,
  createTestEvent,
  disposeTestData,
  holdsOf,
  lockSection,
} from '../support/database.js';
import { API_INSTANCE_URLS, createPool, PROXY_URL } from '../support/stack.js';

/** Breaks parts of the running stack on purpose, and restores them before it ends. */
const pool = createPool();
let eventId: string;

const compose = (...args: string[]) =>
  execFileSync('docker', ['compose', ...args], { cwd: '..', encoding: 'utf8', stdio: 'pipe' });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check: () => Promise<boolean>, what: string, timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check().catch(() => false)) return;
    await sleep(250);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

const healthy = (url: string) => async () => (await fetch(`${url}/health`)).ok;

async function proxyReachesBothInstances() {
  const seen = new Set<string | null>();
  for (let i = 0; i < 6; i++) {
    seen.add((await fetch(`${PROXY_URL}/health`)).headers.get('x-instance-id'));
  }
  return seen.has('api-1') && seen.has('api-2');
}

beforeAll(async () => {
  eventId = await createTestEvent(pool);
});
afterAll(async () => {
  compose('start', 'redis');
  await waitFor(proxyReachesBothInstances, 'nginx to reach both instances');
  expect(await auditConsistency(pool, eventId)).toEqual([]);
  await disposeTestData(pool);
  await pool.end();
});

describe('an API instance crashes in the middle of a hold', () => {
  it('commits nothing, and the retried request succeeds exactly once', async () => {
    const user = newUser();
    const lock = await lockSection(pool, eventId, 'A');
    const attempt = hold(eventId, user, ['A-1-1'], {
      idempotencyKey: 'crash-key',
      baseUrl: API_INSTANCE_URLS[0],
    });
    await sleep(500);
    // SIGKILL inside the container: no shutdown hooks run, and Docker restarts it.
    compose('exec', '-T', 'api-1', 'sh', '-c', 'kill -9 $(pidof node)');
    await expect(attempt).rejects.toThrow();
    await lock.release();

    await waitFor(healthy(API_INSTANCE_URLS[0]), 'api-1 to restart');
    expect(await holdsOf(pool, eventId, user)).toEqual([]);
    const { rows } = await pool.query('SELECT 1 FROM idempotency_keys WHERE user_id = $1', [user]);
    expect(rows).toEqual([]);

    const retried = await hold(eventId, user, ['A-1-1'], {
      idempotencyKey: 'crash-key',
      baseUrl: API_INSTANCE_URLS[1],
    });
    expect(retried.status).toBe(201);
    expect(await holdsOf(pool, eventId, user)).toHaveLength(1);
  });
});

describe('Redis is down', () => {
  it('refuses new holds with 503, but still confirms and replays', async () => {
    const user = newUser();
    const created = await hold(eventId, user, ['B-1-1'], { idempotencyKey: 'before-outage' });
    expect(created.status).toBe(201);

    compose('stop', 'redis');
    try {
      const refused = await hold(eventId, newUser(), ['B-2-1']);
      expect([refused.status, refused.errorCode()]).toEqual([503, 'SERVICE_UNAVAILABLE']);
      const replay = await hold(eventId, user, ['B-1-1'], { idempotencyKey: 'before-outage' });
      expect(replay.text).toBe(created.text);
      expect((await confirm(created.json<HoldResponse>().holdId, user)).status).toBe(200);
    } finally {
      compose('start', 'redis');
    }
    await waitFor(
      async () => (await hold(eventId, newUser(), ['B-3-1'])).status === 201,
      'holds to work again after Redis restarts',
    );
  });
});
