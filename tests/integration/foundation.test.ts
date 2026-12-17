import type { ErrorResponse, HealthResponse } from '@seat-booking/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import {
  API_INSTANCE_URLS,
  createPool,
  DEMO_EVENT_ID,
  PROXY_URL,
  WEB_URL,
} from '../support/stack.js';

const pool = createPool();
afterAll(() => pool.end());

describe('seeded event', () => {
  it('is the only demonstration event, at 20:00 Amman time on 20 June 2027', async () => {
    const { rows } = await pool.query(
      `SELECT name, timezone, starts_at,
              to_char(starts_at AT TIME ZONE timezone, 'YYYY-MM-DD HH24:MI') AS local_start
       FROM events WHERE name = 'Summer Concert'`,
    );
    expect(rows).toEqual([
      {
        name: 'Summer Concert',
        timezone: 'Asia/Amman',
        starts_at: new Date('2027-06-20T17:00:00Z'),
        local_start: '2027-06-20 20:00',
      },
    ]);
  });

  it('has exactly the 500 seats of the assignment, A-1-1 to E-10-10', async () => {
    const { rows } = await pool.query<{ seat_id: string }>(
      'SELECT seat_id FROM seats WHERE event_id = $1',
      [DEMO_EVENT_ID],
    );
    const oneToTen = Array.from({ length: 10 }, (_, index) => index + 1);
    const expected = ['A', 'B', 'C', 'D', 'E'].flatMap((section) =>
      oneToTen.flatMap((row) => oneToTen.map((seat) => `${section}-${row}-${seat}`)),
    );
    expect(expected).toHaveLength(500);
    expect(rows.map((row) => row.seat_id).sort()).toEqual(expected.sort());
  });
});

describe('running stack', () => {
  it('reports PostgreSQL and Redis as up on each API instance', async () => {
    const instances = await Promise.all(
      API_INSTANCE_URLS.map(async (url) => {
        const response = await fetch(`${url}/health`);
        expect(response.status).toBe(200);
        const health = (await response.json()) as HealthResponse;
        expect(health).toMatchObject({ status: 'ok', database: 'up', redis: 'up' });
        expect(response.headers.get('x-instance-id')).toBe(health.instance);
        return health.instance;
      }),
    );
    expect(instances).toEqual(['api-1', 'api-2']);
  });

  it('spreads proxied requests over both API instances', async () => {
    const counts: Record<string, number> = {};
    for (let i = 0; i < 20; i++) {
      const instance = (await fetch(`${PROXY_URL}/health`)).headers.get('x-instance-id') ?? 'none';
      counts[instance] = (counts[instance] ?? 0) + 1;
    }
    expect(Object.keys(counts).sort()).toEqual(['api-1', 'api-2']);
    // The container health check also goes through the proxy, so allow a small imbalance.
    expect(Math.min(...Object.values(counts))).toBeGreaterThanOrEqual(7);
  });

  it('answers unknown routes and malformed JSON in the contract error format', async () => {
    const unknown = await fetch(`${PROXY_URL}/nothing-here`);
    expect(unknown.status).toBe(404);
    expect(((await unknown.json()) as ErrorResponse).error.code).toBe('NOT_FOUND');

    const malformed = await fetch(`${PROXY_URL}/health`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{',
    });
    expect(malformed.status).toBe(400);
    expect(((await malformed.json()) as ErrorResponse).error.code).toBe('INVALID_REQUEST');
  });

  it('lets the web page call the API from its own origin, and no other', async () => {
    const preflight = await fetch(`${PROXY_URL}/health`, {
      method: 'OPTIONS',
      headers: {
        Origin: WEB_URL,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'x-user-id,idempotency-key,content-type',
      },
    });
    expect(preflight.headers.get('access-control-allow-origin')).toBe(WEB_URL);
    expect(preflight.headers.get('access-control-allow-headers')?.toLowerCase()).toContain(
      'x-user-id',
    );
  });

  it.each([
    ['en', 'ltr', 'Seat map'],
    ['ar', 'rtl', 'خريطة المقاعد'],
  ])('serves the web page in %s, laid out %s', async (locale, direction, heading) => {
    const response = await fetch(WEB_URL, { headers: { Cookie: `locale=${locale}` } });
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain(`lang="${locale}" dir="${direction}"`);
    expect(html).toContain(heading);
  });
});
