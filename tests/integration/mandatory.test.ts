import type { HoldResponse } from '@seat-booking/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cancel, countBy, hold, newUser, type ApiResult } from '../support/api.js';
import {
  auditConsistency,
  createTestEvent,
  disposeTestData,
  holdsOf,
} from '../support/database.js';
import { API_INSTANCE_URLS, createPool } from '../support/stack.js';

const pool = createPool();
let eventId: string;

beforeAll(async () => {
  eventId = await createTestEvent(pool);
});
afterAll(async () => {
  expect(await auditConsistency(pool, eventId)).toEqual([]);
  await disposeTestData(pool);
  await pool.end();
});

describe('T1: 200 users want the same seat at the same moment', () => {
  it('gives it to exactly one of them, through both API instances', async () => {
    const users = Array.from({ length: 200 }, () => newUser('t1'));
    const results = await Promise.all(users.map((user) => hold(eventId, user, ['B-4-7'])));

    expect(countBy(results, (result) => result.status)).toEqual({ 201: 1, 409: 199 });
    expect(new Set(results.filter((r) => r.status === 409).map((r) => r.errorCode()))).toEqual(
      new Set(['SEAT_UNAVAILABLE']),
    );

    const byInstance = countBy(results, (result) => result.instance);
    console.log('T1 requests per API instance:', byInstance);
    expect(Object.keys(byInstance).sort()).toEqual(['api-1', 'api-2']);

    const winner = results.find((result) => result.status === 201)!.json<HoldResponse>();
    const { rows } = await pool.query(
      `SELECT hold_id FROM hold_seats WHERE event_id = $1 AND seat_id = 'B-4-7' AND is_open`,
      [eventId],
    );
    expect(rows).toEqual([{ hold_id: winner.holdId }]);
  });
});

describe('T4: one user sends 15 hold requests within one minute', () => {
  it('accepts exactly 10 across both instances and rejects 5 with Retry-After', async () => {
    const user = newUser('t4');
    const results: (ApiResult & { sentAt: number })[] = [];
    const started = Date.now();
    for (let i = 0; i < 15; i++) {
      // Alternate between the instances directly: through round-robin, the cancels would
      // land every hold request on the same instance.
      const baseUrl = API_INSTANCE_URLS[i % 2];
      const sentAt = Date.now();
      const result = await hold(eventId, user, [`C-1-${(i % 10) + 1}`], { baseUrl });
      results.push({ ...result, sentAt });
      // Cancel at once, so that R2 (one active hold) cannot be the reason for a refusal.
      if (result.status === 201) {
        const cancelled = await cancel(result.json<HoldResponse>().holdId, user, { baseUrl });
        expect(cancelled.status).toBe(204);
      }
    }
    expect(Date.now() - started).toBeLessThan(60_000);

    expect(results.map((result) => result.status)).toEqual([
      ...Array<number>(10).fill(201),
      ...Array<number>(5).fill(429),
    ]);
    const accepted = results.filter((result) => result.status === 201);
    console.log(
      'T4 accepted requests per API instance:',
      countBy(accepted, (r) => r.instance),
    );
    expect(countBy(accepted, (r) => r.instance)).toEqual({ 'api-1': 5, 'api-2': 5 });
    expect(new Set(results.map((r) => r.instance))).toEqual(new Set(['api-1', 'api-2']));

    // Retry-After is the time until the first accepted request leaves the 60-second window.
    for (const rejected of results.slice(10)) {
      expect(rejected.errorCode()).toBe('RATE_LIMITED');
      const retryAfter = Number(rejected.headers.get('retry-after'));
      const expected = Math.ceil((results[0]!.sentAt + 60_000 - rejected.sentAt) / 1000);
      expect(Number.isInteger(retryAfter)).toBe(true);
      expect(Math.abs(retryAfter - expected)).toBeLessThanOrEqual(1);
    }
    expect(await holdsOf(pool, eventId, user)).toHaveLength(10);
  });

  it('admits exactly 10 of 15 requests sent at the same moment to both instances', async () => {
    const user = newUser('t4-burst');
    const results = await Promise.all(
      Array.from({ length: 15 }, (_, i) =>
        hold(eventId, user, [`D-2-${(i % 10) + 1}`], { baseUrl: API_INSTANCE_URLS[i % 2] }),
      ),
    );
    expect(countBy(results, (r) => r.status)).toEqual({ 201: 1, 409: 9, 429: 5 });
    expect(new Set(results.filter((r) => r.status === 409).map((r) => r.errorCode()))).toEqual(
      new Set(['ACTIVE_HOLD_EXISTS']),
    );
    expect(await holdsOf(pool, eventId, user)).toHaveLength(1);
  });
});

describe('T5: the same hold request twice with the same Idempotency-Key', () => {
  it('creates one hold and answers both times identically', async () => {
    const user = newUser('t5');
    const first = await hold(eventId, user, ['E-5-5', 'E-5-6'], { idempotencyKey: 't5-key' });
    const second = await hold(eventId, user, ['E-5-5', 'E-5-6'], { idempotencyKey: 't5-key' });

    expect(first.status).toBe(201);
    expect(second.status).toBe(first.status);
    expect(second.text).toBe(first.text);
    expect(await holdsOf(pool, eventId, user)).toHaveLength(1);
  });

  it('stays correct when the duplicates arrive together at both instances', async () => {
    const user = newUser('t5-burst');
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        hold(eventId, user, ['E-7-1'], {
          idempotencyKey: 't5-burst-key',
          baseUrl: API_INSTANCE_URLS[i % 2],
        }),
      ),
    );
    expect(new Set(results.map((r) => r.status))).toEqual(new Set([201]));
    expect(new Set(results.map((r) => r.text)).size).toBe(1);
    expect(new Set(results.map((r) => r.instance))).toEqual(new Set(['api-1', 'api-2']));
    expect(await holdsOf(pool, eventId, user)).toHaveLength(1);
  });
});
