import type { WaitlistEntryResponse } from '@seat-booking/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import {
  call,
  cancel,
  countBy,
  hold,
  joinWaitlist,
  leaveWaitlist,
  newUser,
} from '../support/api.js';
import {
  ageHold,
  auditConsistency,
  createTestEvent,
  disposeTestData,
  holdsOf,
} from '../support/database.js';
import {
  bookAllBut,
  entryState,
  holdOrFail,
  joinOrFail,
  me,
  releasingSeats,
  sectionSeats,
  withWorkersStopped,
} from '../support/scenario.js';
import { API_INSTANCE_URLS, createPool } from '../support/stack.js';
import { waitFor } from '../support/wait.js';

const pool = createPool();
const events: string[] = [];

/** Each test gets its own event, so sections can be filled without affecting other tests. */
async function newEvent() {
  const eventId = await createTestEvent(pool);
  events.push(eventId);
  return eventId;
}

afterAll(async () => {
  for (const eventId of events) expect(await auditConsistency(pool, eventId)).toEqual([]);
  await disposeTestData(pool);
  await pool.end();
});

const statusOf = async (eventId: string, seatId: string) => {
  const seats = (await call(`/events/${eventId}/seats`, { user: newUser('viewer') })).json<
    { seatId: string; status: string }[]
  >();
  return seats.find((seat) => seat.seatId === seatId)?.status;
};

/** Waits until the workers have finished with the event: nothing left to offer. */
const settled = (eventId: string) =>
  waitFor(async () => (await releasingSeats(pool, eventId)) === 0, 'the allocation pass');

describe('waitlist API', () => {
  it('joins at the back of the queue and reports the position in GET /me', async () => {
    const eventId = await newEvent();
    const [first, second] = [newUser(), newUser()];
    const joined = await joinWaitlist(eventId, first, 'B', 2);
    expect(joined.status, joined.text).toBe(201);
    expect(joined.json()).toEqual({
      entryId: expect.stringMatching(/^[0-9a-f-]{36}$/) as unknown,
      section: 'B',
      count: 2,
      status: 'waiting',
      position: 1,
    });
    expect((await joinWaitlist(eventId, second, 'B', 1)).json()).toMatchObject({ position: 2 });
    // Another section is another queue.
    expect((await joinWaitlist(eventId, second, 'C', 1)).json()).toMatchObject({ position: 1 });

    const { entryId } = joined.json<WaitlistEntryResponse>();
    expect((await me(eventId, first)).waitlist).toEqual([
      { entryId, section: 'B', count: 2, status: 'waiting', position: 1 },
    ]);
  });

  it.each([
    ['an unknown section', { section: 'F', count: 1 }],
    ['no seats', { section: 'A', count: 0 }],
    ['seven seats', { section: 'A', count: 7 }],
    ['a count that is not an integer', { section: 'A', count: 1.5 }],
    ['a count given as text', { section: 'A', count: '2' }],
    ['no section', { count: 1 }],
  ])('answers 400 for %s', async (_case, body) => {
    const eventId = await newEvent();
    const result = await call(`/events/${eventId}/waitlist`, {
      method: 'POST',
      user: newUser(),
      body,
    });
    expect([result.status, result.errorCode()]).toEqual([400, 'INVALID_REQUEST']);
  });

  it('answers 404 for an unknown or malformed event id', async () => {
    const user = newUser();
    for (const eventId of ['00000000-0000-4000-8000-000000000000', 'not-a-uuid']) {
      const result = await joinWaitlist(eventId, user, 'A', 1);
      expect([result.status, result.errorCode()]).toEqual([404, 'EVENT_NOT_FOUND']);
    }
  });

  it('allows one waiting entry per user and section, also when joins race', async () => {
    const eventId = await newEvent();
    const user = newUser();
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        joinWaitlist(eventId, user, 'D', 1, { baseUrl: API_INSTANCE_URLS[i % 2] }),
      ),
    );
    expect(countBy(results, (r) => r.status)).toEqual({ 201: 1, 409: 5 });
    expect(results.filter((r) => r.status === 409).map((r) => r.errorCode())).toEqual(
      Array(5).fill('ALREADY_ON_WAITLIST'),
    );
  });

  it('gives racing joins from different users distinct positions in commit order', async () => {
    const eventId = await newEvent();
    const users = Array.from({ length: 20 }, () => newUser('joiner'));
    const results = await Promise.all(
      users.map((user, i) =>
        joinWaitlist(eventId, user, 'E', 1, { baseUrl: API_INSTANCE_URLS[i % 2] }),
      ),
    );
    const positions = results.map((r) => r.json<WaitlistEntryResponse>().position);
    expect([...positions].sort((a, b) => a! - b!)).toEqual(
      Array.from({ length: 20 }, (_, i) => i + 1),
    );
    const { rows } = await pool.query<{ id: string }>(
      `SELECT id FROM waitlist_entries WHERE event_id = $1 ORDER BY seq`,
      [eventId],
    );
    const byPosition = [...results]
      .map((r) => r.json<WaitlistEntryResponse>())
      .sort((a, b) => a.position! - b.position!)
      .map((entry) => entry.entryId);
    expect(byPosition).toEqual(rows.map((row) => row.id));
  });

  it('leaves the queue, moves later entries up, and refuses a second cancel', async () => {
    const eventId = await newEvent();
    const [first, second] = [newUser(), newUser()];
    const entry = await joinOrFail(eventId, first, 'A', 1);
    await joinOrFail(eventId, second, 'A', 1);

    expect((await leaveWaitlist(entry.entryId, newUser('intruder'))).errorCode()).toBe(
      'WAITLIST_ENTRY_NOT_FOUND',
    );
    const results = await Promise.all(
      Array.from({ length: 4 }, (_, i) =>
        leaveWaitlist(entry.entryId, first, { baseUrl: API_INSTANCE_URLS[i % 2] }),
      ),
    );
    expect(countBy(results, (r) => r.status)).toEqual({ 204: 1, 409: 3 });
    expect(results.find((r) => r.status === 409)?.errorCode()).toBe('WAITLIST_ENTRY_NOT_WAITING');
    expect((await me(eventId, first)).waitlist).toEqual([]);
    expect((await me(eventId, second)).waitlist[0]?.position).toBe(1);

    // Leaving does not stop the user from joining again, at the back.
    expect((await joinWaitlist(eventId, first, 'A', 1)).json()).toMatchObject({ position: 2 });
    for (const id of ['00000000-0000-4000-8000-000000000000', 'nope']) {
      expect((await leaveWaitlist(id, first)).errorCode()).toBe('WAITLIST_ENTRY_NOT_FOUND');
    }
  });
});

describe('R7: offers from released seats', () => {
  it('serves the earliest entry that fits; an earlier one that does not keeps its place', async () => {
    const eventId = await newEvent();
    await bookAllBut(eventId, 'C', ['C-2-1', 'C-2-2', 'C-2-3']);
    const holder = newUser();
    const held = await holdOrFail(eventId, holder, ['C-2-1', 'C-2-2', 'C-2-3']);
    const [big, pair, single, late] = [newUser('big'), newUser('pair'), newUser(), newUser()];
    const bigEntry = await joinOrFail(eventId, big, 'C', 4);
    const pairEntry = await joinOrFail(eventId, pair, 'C', 2);
    const singleEntry = await joinOrFail(eventId, single, 'C', 1);
    const lateEntry = await joinOrFail(eventId, late, 'C', 1);

    expect((await cancel(held.holdId, holder)).status).toBe(204);
    await settled(eventId);

    expect(await entryState(pool, bigEntry.entryId)).toEqual({ status: 'waiting', offers: [] });
    expect((await entryState(pool, pairEntry.entryId)).offers).toEqual([
      { holdId: expect.any(String) as unknown, status: 'active', seatIds: ['C-2-1', 'C-2-2'] },
    ]);
    expect((await entryState(pool, singleEntry.entryId)).offers).toMatchObject([
      { status: 'active', seatIds: ['C-2-3'] },
    ]);
    expect(await entryState(pool, lateEntry.entryId)).toEqual({ status: 'waiting', offers: [] });

    const pairView = await me(eventId, pair);
    expect(pairView.activeHold).toMatchObject({ seatIds: ['C-2-1', 'C-2-2'], fromWaitlist: true });
    expect(pairView.waitlist).toEqual([
      { entryId: pairEntry.entryId, section: 'C', count: 2, status: 'offered', position: null },
    ]);
    expect((await me(eventId, big)).waitlist[0]?.position).toBe(1);
    expect((await me(eventId, late)).waitlist[0]?.position).toBe(2);
  });

  it('prefers seats next to each other in one row, wherever they are', async () => {
    const eventId = await newEvent();
    const left = ['C-1-1', 'C-1-3', 'C-1-5', 'C-4-6', 'C-4-7'];
    await bookAllBut(eventId, 'C', left);
    const holder = newUser();
    const held = await holdOrFail(eventId, holder, ['C-1-3', 'C-4-7']);
    const entry = await joinOrFail(eventId, newUser(), 'C', 2);
    await cancel(held.holdId, holder);
    await settled(eventId);
    expect((await entryState(pool, entry.entryId)).offers[0]?.seatIds).toEqual(['C-4-6', 'C-4-7']);
  });

  it('falls back to separate seats when no row has enough together', async () => {
    const eventId = await newEvent();
    await bookAllBut(eventId, 'C', ['C-1-1', 'C-1-3', 'C-2-5']);
    const holder = newUser();
    const held = await holdOrFail(eventId, holder, ['C-2-5']);
    const entry = await joinOrFail(eventId, newUser(), 'C', 3);
    await cancel(held.holdId, holder);
    await settled(eventId);
    expect((await entryState(pool, entry.entryId)).offers[0]?.seatIds).toEqual([
      'C-1-1',
      'C-1-3',
      'C-2-5',
    ]);
  });

  it('puts the seats back on sale when no entry fits', async () => {
    const eventId = await newEvent();
    await bookAllBut(eventId, 'C', ['C-5-1', 'C-5-2']);
    const holder = newUser();
    const held = await holdOrFail(eventId, holder, ['C-5-1']);
    const entry = await joinOrFail(eventId, newUser(), 'C', 5);
    await cancel(held.holdId, holder);
    await settled(eventId);
    expect(await statusOf(eventId, 'C-5-1')).toBe('free');
    expect(await statusOf(eventId, 'C-5-2')).toBe('free');
    expect(await entryState(pool, entry.entryId)).toEqual({ status: 'waiting', offers: [] });
    expect((await hold(eventId, newUser(), ['C-5-1', 'C-5-2'])).status).toBe(201);
  });

  it('skips a user who holds seats, keeps their place, and serves them at the next release', async () => {
    const eventId = await newEvent();
    await bookAllBut(eventId, 'D', ['D-1-1', 'D-1-2']);
    const busy = newUser('busy');
    const own = await holdOrFail(eventId, busy, ['A-1-1']);
    const busyEntry = await joinOrFail(eventId, busy, 'D', 1);
    const nextEntry = await joinOrFail(eventId, newUser(), 'D', 1);
    const holder = newUser();
    const first = await holdOrFail(eventId, holder, ['D-1-1']);
    await cancel(first.holdId, holder);
    await settled(eventId);
    expect((await entryState(pool, nextEntry.entryId)).offers).toMatchObject([
      { seatIds: ['D-1-1'] },
    ]);
    expect(await entryState(pool, busyEntry.entryId)).toEqual({ status: 'waiting', offers: [] });
    expect((await me(eventId, busy)).waitlist[0]?.position).toBe(1);

    // Once they no longer hold anything, the next release in the section is theirs.
    await cancel(own.holdId, busy);
    const second = await holdOrFail(eventId, holder, ['D-1-2']);
    await cancel(second.holdId, holder);
    await settled(eventId);
    expect((await entryState(pool, busyEntry.entryId)).offers).toMatchObject([
      { seatIds: ['D-1-2'] },
    ]);
  });

  it('expires an unconfirmed offer and passes its seats to the next entry', async () => {
    const eventId = await newEvent();
    await bookAllBut(eventId, 'E', ['E-3-3']);
    const holder = newUser();
    const held = await holdOrFail(eventId, holder, ['E-3-3']);
    const [firstUser, secondUser] = [newUser(), newUser()];
    const firstEntry = await joinOrFail(eventId, firstUser, 'E', 1);
    const secondEntry = await joinOrFail(eventId, secondUser, 'E', 1);
    await cancel(held.holdId, holder);
    await settled(eventId);
    const offer = (await entryState(pool, firstEntry.entryId)).offers[0]!;

    await ageHold(pool, offer.holdId, '10 minutes');
    await waitFor(
      async () => (await entryState(pool, secondEntry.entryId)).offers.length === 1,
      'the second offer',
    );
    // The first entry had its one offer: it is not offered seats again.
    expect(await entryState(pool, firstEntry.entryId)).toEqual({
      status: 'offered',
      offers: [{ ...offer, status: 'expired' }],
    });
    expect((await me(eventId, firstUser)).activeHold).toBeNull();
    expect((await me(eventId, secondUser)).activeHold).toMatchObject({
      seatIds: ['E-3-3'],
      fromWaitlist: true,
    });
  });
});

describe('R7: waitlist priority over ordinary holds', () => {
  it('keeps free seats from an ordinary hold while a release is pending (deterministic)', async () => {
    const eventId = await newEvent();
    // One seat is free and one is held: the entry fits only by combining both.
    await bookAllBut(eventId, 'B', ['B-10-9', 'B-10-10']);
    const holder = newUser();
    const held = await holdOrFail(eventId, holder, ['B-10-9']);
    const waiting = newUser();
    const entry = await joinOrFail(eventId, waiting, 'B', 2);
    const sneaky = newUser('sneaky');

    await withWorkersStopped(pool, async () => {
      expect((await cancel(held.holdId, holder)).status).toBe(204);
      // No worker can have run: the free seat is already reserved for the waitlist.
      const attempt = await hold(eventId, sneaky, ['B-10-10']);
      expect([attempt.status, attempt.errorCode()]).toEqual([409, 'SEAT_UNAVAILABLE']);
      expect(await statusOf(eventId, 'B-10-10')).toBe('held');
      expect(await statusOf(eventId, 'B-10-9')).toBe('held');
      expect(await releasingSeats(pool, eventId)).toBe(2);
    });

    await settled(eventId);
    expect((await entryState(pool, entry.entryId)).offers).toMatchObject([
      { status: 'active', seatIds: ['B-10-9', 'B-10-10'] },
    ]);
    expect(await holdsOf(pool, eventId, sneaky)).toEqual([]);
  });

  it('never lets ordinary holds racing the worker take the seats of the first fitting entry', async () => {
    const eventId = await newEvent();
    const left = ['B-4-1', 'B-4-2', 'B-4-3', 'B-4-4'];
    await bookAllBut(eventId, 'B', left);
    const holder = newUser();
    // All four held: free seats before a release are fair game, and are not what this tests.
    const held = await holdOrFail(eventId, holder, left);
    const entry = await joinOrFail(eventId, newUser(), 'B', 4);

    const racers = Array.from({ length: 12 }, (_, i) => ({
      user: newUser('racer'),
      seat: left[i % left.length]!,
    }));
    const [cancelled, ...attempts] = await Promise.all([
      cancel(held.holdId, holder),
      ...racers.map(({ user, seat }, i) =>
        hold(eventId, user, [seat], { baseUrl: API_INSTANCE_URLS[i % 2] }),
      ),
    ]);
    expect(cancelled.status).toBe(204);
    await settled(eventId);

    // Racers before the cancel met held seats; racers after it met seats reserved for the
    // waitlist. None got a seat, and the entry got all four.
    expect(countBy(attempts, (r) => r.errorCode())).toEqual({ SEAT_UNAVAILABLE: 12 });
    expect((await entryState(pool, entry.entryId)).offers).toMatchObject([
      { status: 'active', seatIds: left },
    ]);
  });

  it('offers to the same user only once when two sections release together', async () => {
    for (let round = 0; round < 5; round++) {
      const eventId = await newEvent();
      await bookAllBut(eventId, 'D', ['D-1-1']);
      await bookAllBut(eventId, 'E', ['E-1-1']);
      const holder = newUser();
      const held = await holdOrFail(eventId, holder, ['D-1-1', 'E-1-1']);
      const both = newUser('both');
      const inD = await joinOrFail(eventId, both, 'D', 1);
      const inE = await joinOrFail(eventId, both, 'E', 1);

      await cancel(held.holdId, holder);
      await settled(eventId);

      const states = [await entryState(pool, inD.entryId), await entryState(pool, inE.entryId)];
      expect(countBy(states, (s) => s.status)).toEqual({ offered: 1, waiting: 1 });
      expect(states.flatMap((s) => s.offers)).toHaveLength(1);
      expect(countBy(await holdsOf(pool, eventId, both), (h) => h.status)).toEqual({ active: 1 });
      // The section that could not serve them went back on sale.
      const unserved = states[0]!.status === 'waiting' ? 'D-1-1' : 'E-1-1';
      expect(await statusOf(eventId, unserved)).toBe('free');
    }
  });

  it('lets two workers share one section without double offers or double seats', async () => {
    const eventId = await newEvent();
    const left = sectionSeats('A').slice(0, 30);
    await bookAllBut(eventId, 'A', left);
    const holders = Array.from({ length: 5 }, () => newUser('holder'));
    const holds = await Promise.all(
      holders.map((user, i) => holdOrFail(eventId, user, left.slice(i * 6, i * 6 + 6))),
    );
    const entries: WaitlistEntryResponse[] = [];
    for (let i = 0; i < 30; i++) entries.push(await joinOrFail(eventId, newUser('fan'), 'A', 1));

    await Promise.all(holds.map((h, i) => cancel(h.holdId, holders[i]!)));
    await waitFor(
      async () =>
        (await Promise.all(entries.map((e) => entryState(pool, e.entryId)))).every(
          (state) => state.status === 'offered',
        ),
      'all 30 offers',
      30_000,
    );
    await settled(eventId);
    const states = await Promise.all(entries.map((e) => entryState(pool, e.entryId)));
    expect(states.every((state) => state.offers.length === 1)).toBe(true);
    const offeredSeats = states.flatMap((state) => state.offers[0]!.seatIds);
    expect(new Set(offeredSeats).size).toBe(30);
    expect(new Set(offeredSeats)).toEqual(new Set(left));
  });
});
