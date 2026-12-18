'use client';

import type { MeResponse, SeatResponse, SeatStatus, Section } from '@seat-booking/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useSession } from '@/features/session/session-context';
import { ApiNetworkError } from '@/lib/api-client';
import { confirmIntent, holdIntent, IntentKeys } from '@/lib/idempotency';
import { queryKeys } from '@/lib/query-keys';

/** Holds and confirms are retried twice after a network error, with the same key. */
const retryUnknownOutcome = (failureCount: number, error: unknown) =>
  failureCount < 2 && error instanceof ApiNetworkError;
const retryDelay = (attempt: number) => 400 * 2 ** attempt;

/**
 * The booking and waitlist writes for the current user.
 *
 * Every write runs in one mutation scope, so two never overlap. On success the cached seats and
 * profile are updated at once from the answer, after cancelling any poll still in flight: a poll
 * sent before the write could otherwise land afterwards and show the old state. Then both are
 * fetched again.
 */
export function useBookingMutations() {
  const { api, eventId, userId } = useSession();
  const queryClient = useQueryClient();
  const [keys] = useState(() => new IntentKeys());

  const meKey = queryKeys.me(userId, eventId);
  const seatsKey = queryKeys.seats(userId, eventId);
  const scope = { id: `booking:${userId}:${eventId}` };

  async function applyToCache(
    updateMe: (me: MeResponse) => MeResponse,
    seatIds: readonly string[] = [],
    status?: SeatStatus,
  ) {
    await Promise.all([
      queryClient.cancelQueries({ queryKey: meKey }),
      queryClient.cancelQueries({ queryKey: seatsKey }),
    ]);
    queryClient.setQueryData<MeResponse>(meKey, (me) => me && updateMe(me));
    if (status !== undefined) {
      const changed = new Set(seatIds);
      queryClient.setQueryData<SeatResponse[]>(seatsKey, (seats) =>
        seats?.map((seat) => (changed.has(seat.seatId) ? { ...seat, status } : seat)),
      );
    }
  }
  const refresh = () => queryClient.invalidateQueries({ queryKey: queryKeys.user(userId) });

  const createHold = useMutation({
    scope,
    mutationFn: ({ seatIds }: { seatIds: readonly string[] }) =>
      api.createHold(eventId, [...seatIds], keys.keyFor(holdIntent(eventId, seatIds))),
    retry: retryUnknownOutcome,
    retryDelay,
    onSettled: (_data, error, { seatIds }) => keys.settle(holdIntent(eventId, seatIds), error),
    onSuccess: async (hold) => {
      await applyToCache(
        (me) => ({
          ...me,
          activeHold: {
            holdId: hold.holdId,
            seatIds: hold.seatIds,
            expiresAt: hold.expiresAt,
            fromWaitlist: false,
          },
        }),
        hold.seatIds,
        'mine',
      );
      void refresh();
    },
    onError: () => void refresh(),
  });

  const confirmHold = useMutation({
    scope,
    mutationFn: ({ holdId }: { holdId: string }) =>
      api.confirmHold(holdId, keys.keyFor(confirmIntent(holdId))),
    retry: retryUnknownOutcome,
    retryDelay,
    onSettled: (_data, error, { holdId }) => keys.settle(confirmIntent(holdId), error),
    onSuccess: async (booking) => {
      await applyToCache(
        (me) => ({
          ...me,
          activeHold: null,
          bookings: me.bookings.some((known) => known.bookingId === booking.bookingId)
            ? me.bookings
            : [...me.bookings, booking],
        }),
        booking.seatIds,
        'booked',
      );
      void refresh();
    },
    onError: () => void refresh(),
  });

  // Cancelling needs no key: repeating it cannot release anything twice.
  const cancelHold = useMutation({
    scope,
    mutationFn: ({ holdId }: { holdId: string; seatIds: readonly string[] }) =>
      api.cancelHold(holdId),
    onSuccess: async (_none, { holdId }) => {
      await applyToCache((me) =>
        me.activeHold?.holdId === holdId ? { ...me, activeHold: null } : me,
      );
      void refresh();
    },
    onError: () => void refresh(),
  });

  const joinWaitlist = useMutation({
    scope,
    mutationFn: ({ section, count }: { section: Section; count: number }) =>
      api.joinWaitlist(eventId, section, count),
    onSuccess: async (entry) => {
      await applyToCache((me) => ({
        ...me,
        waitlist: me.waitlist.some((known) => known.entryId === entry.entryId)
          ? me.waitlist
          : [...me.waitlist, entry],
      }));
      void refresh();
    },
    onError: () => void refresh(),
  });

  const leaveWaitlist = useMutation({
    scope,
    mutationFn: ({ entryId }: { entryId: string }) => api.leaveWaitlist(entryId),
    onSuccess: async (_none, { entryId }) => {
      await applyToCache((me) => ({
        ...me,
        waitlist: me.waitlist.filter((entry) => entry.entryId !== entryId),
      }));
      void refresh();
    },
    onError: () => void refresh(),
  });

  return { createHold, confirmHold, cancelHold, joinWaitlist, leaveWaitlist };
}

export type BookingMutations = ReturnType<typeof useBookingMutations>;
