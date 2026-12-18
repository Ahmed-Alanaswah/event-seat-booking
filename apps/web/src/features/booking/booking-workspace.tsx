'use client';

import type { MeResponse, Section } from '@seat-booking/contracts';
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { EventHero } from '@/features/event/event-hero';
import { describeError } from '@/features/feedback/describe-error';
import { FeedbackRegion, type Feedback, type FeedbackAction } from '@/features/feedback/feedback';
import { SeatMap } from '@/features/seat-map/seat-map';
import { reconcileSelection, toggleSeat, type Selection } from '@/features/seat-map/selection';
import { useMe, useSeats } from '@/features/session/queries';
import { WaitlistCard } from '@/features/waitlist/waitlist-card';
import { serverClock } from '@/lib/server-clock';
import { BookingHistory } from './booking-history';
import { HoldCard } from './hold-card';
import { describeHoldChange } from './hold-outcome';
import { MobileActionBar, OfferBanner } from './mobile-action-bar';
import { SelectionCard } from './selection-card';
import { useBookingMutations } from './use-booking-mutations';

const NO_SEATS: ReadonlySet<string> = new Set();
const SEAT_MAP_ID = 'seat-map';
type Hold = MeResponse['activeHold'];

/** The booking page for one user: seat map, hold, waitlist and bookings. */
export function BookingWorkspace() {
  const seats = useSeats();
  const me = useMe();
  const mutations = useBookingMutations();
  const hold = me.data?.activeHold ?? null;

  const [selection, setSelection] = useState<Selection>([]);
  const [flagged, setFlagged] = useState<ReadonlySet<string>>(NO_SEATS);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [blockedUntil, setBlockedUntil] = useState<number | null>(null);
  const [waitlistSection, setWaitlistSection] = useState<Section | null>(null);

  // Seats picked earlier may have been taken by someone else since.
  const [checkedSeats, setCheckedSeats] = useState(seats.data);
  if (seats.data !== checkedSeats) {
    setCheckedSeats(seats.data);
    if (seats.data && selection.length > 0) {
      const statuses = new Map(seats.data.map((seat) => [seat.seatId, seat.status]));
      const { kept, lost } = reconcileSelection(selection, (id) => statuses.get(id));
      if (kept !== selection) setSelection(kept);
      if (lost.length > 0) setFeedback({ tone: 'info', message: 'seatsTaken', seats: lost });
    }
  }

  // The hold changed: held, confirmed, cancelled, expired or offered, here or elsewhere. The
  // first snapshot only sets the baseline, so reloading the page announces nothing.
  // The latest snapshot is kept, not the first one, so the outcome is judged on current data.
  const [seenHold, setSeenHold] = useState<Hold | undefined>(me.data ? hold : undefined);
  if (me.data && hold !== seenHold) {
    setSeenHold(hold);
    if (seenHold !== undefined && hold?.holdId !== seenHold?.holdId) {
      const outcome = describeHoldChange(seenHold, hold, me.data.bookings, serverClock.now());
      if (outcome) setFeedback(outcome);
    }
  }

  // Read in event handlers only, so seat callbacks stay stable and the map is not re-rendered.
  const selectionRef = useRef(selection);
  useLayoutEffect(() => {
    selectionRef.current = selection;
  });
  // One write at a time; set before the request so a double click cannot send it twice.
  const writing = useRef(false);

  const toggle = useCallback((seatId: string) => {
    const result = toggleSeat(selectionRef.current, seatId);
    setFlagged(NO_SEATS);
    if (result.limitReached) {
      setFeedback({ tone: 'info', message: 'limit', seats: [] });
      return;
    }
    selectionRef.current = result.selection;
    setSelection(result.selection);
  }, []);

  const fail = (action: FeedbackAction, error: unknown) => {
    const described = describeError(error);
    const receivedAt = Date.now();
    setFeedback({ tone: 'error', action, error: described, receivedAt });
    if (action === 'hold' && described.retryAfterSeconds !== null) {
      setBlockedUntil(receivedAt + described.retryAfterSeconds * 1000);
    }
    if (described.kind === 'SEAT_UNAVAILABLE') {
      const taken = new Set(described.seats);
      setFlagged(taken);
      setSelection((current) => current.filter((seatId) => !taken.has(seatId)));
    }
  };

  function write<V>(
    action: FeedbackAction,
    mutate: (
      variables: V,
      options: { onError: (e: unknown) => void; onSettled: () => void },
    ) => void,
    variables: V,
  ) {
    if (writing.current) return;
    writing.current = true;
    setFeedback(null);
    mutate(variables, {
      onError: (error) => fail(action, error),
      onSettled: () => {
        writing.current = false;
      },
    });
  }

  const holdSeats = () => {
    if (selection.length > 0) write('hold', mutations.createHold.mutate, { seatIds: selection });
  };
  const confirm = () => {
    if (hold) write('confirm', mutations.confirmHold.mutate, { holdId: hold.holdId });
  };
  const cancel = () => {
    if (hold) write('cancel', mutations.cancelHold.mutate, hold);
  };
  const joinWaitlist = (section: Section, count: number) =>
    write(
      'join',
      (variables: { section: Section; count: number }, options) =>
        mutations.joinWaitlist.mutate(variables, {
          ...options,
          onSuccess: (entry) =>
            setFeedback({
              tone: 'success',
              message: 'joined',
              seats: [],
              values: { section: entry.section, position: entry.position ?? 1, count: entry.count },
            }),
        }),
      { section, count },
    );
  const leaveWaitlist = (entryId: string) =>
    write(
      'leave',
      (variables: { entryId: string }, options) =>
        mutations.leaveWaitlist.mutate(variables, {
          ...options,
          onSuccess: () => setFeedback({ tone: 'success', message: 'left', seats: [] }),
        }),
      { entryId },
    );

  const dismissFeedback = useCallback(() => setFeedback(null), []);

  const requestWaitlist = useCallback((section: Section) => {
    setWaitlistSection(section);
    const card = document.getElementById('waitlist');
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    card?.scrollIntoView({ behavior: still ? 'auto' : 'smooth', block: 'start' });
    card?.focus({ preventScroll: true });
  }, []);

  const locked = hold !== null || mutations.createHold.isPending;
  const selectedSet = useMemo(() => new Set(selection), [selection]);

  return (
    <>
      <main id="main" className="mx-auto max-w-[90rem] px-4 pt-6 pb-32 sm:px-6 lg:pb-16">
        <EventHero />
        {hold?.fromWaitlist && <OfferBanner hold={hold} />}
        <div className="mt-6 grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
          <SeatMap
            id={SEAT_MAP_ID}
            selected={selectedSet}
            flagged={flagged}
            locked={locked}
            onToggle={toggle}
            onJoinWaitlist={requestWaitlist}
          />
          <aside
            id="booking-panel"
            tabIndex={-1}
            aria-labelledby="booking-heading"
            className="space-y-4 lg:sticky lg:top-20"
          >
            <div className="max-lg:fixed max-lg:inset-x-3 max-lg:bottom-24 max-lg:z-30">
              <FeedbackRegion feedback={feedback} onDismiss={dismissFeedback} />
            </div>
            <div
              className={`rounded-panel border bg-surface p-5 sm:p-6 ${
                hold ? 'border-mine-line/50 shadow-floating' : 'border-line'
              }`}
            >
              {hold ? (
                <HoldCard
                  key={hold.holdId}
                  hold={hold}
                  confirming={mutations.confirmHold.isPending}
                  cancelling={mutations.cancelHold.isPending}
                  onConfirm={confirm}
                  onCancel={cancel}
                />
              ) : (
                <SelectionCard
                  selection={selection}
                  holding={mutations.createHold.isPending}
                  blockedUntil={blockedUntil}
                  onHold={holdSeats}
                  onRemove={toggle}
                  onClear={() => setSelection([])}
                />
              )}
            </div>
          </aside>
        </div>
        <div className="mt-6 grid items-start gap-6 lg:grid-cols-2">
          <WaitlistCard
            requestedSection={waitlistSection}
            joining={mutations.joinWaitlist.isPending}
            leavingEntryId={
              mutations.leaveWaitlist.isPending
                ? (mutations.leaveWaitlist.variables?.entryId ?? null)
                : null
            }
            onJoin={joinWaitlist}
            onLeave={leaveWaitlist}
          />
          <BookingHistory />
        </div>
      </main>
      <MobileActionBar
        hold={hold}
        selectionCount={selection.length}
        holding={mutations.createHold.isPending}
        confirming={mutations.confirmHold.isPending}
        blockedUntil={blockedUntil}
        onHold={holdSeats}
        onConfirm={confirm}
      />
    </>
  );
}
