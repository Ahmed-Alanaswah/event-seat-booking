'use client';

import type { MeResponse, SeatResponse } from '@seat-booking/contracts';
import { useQuery } from '@tanstack/react-query';
import { LIVE_POLL_MS, queryKeys } from '@/lib/query-keys';
import { serverClock } from '@/lib/server-clock';
import { useSession } from './session-context';

export function useEvent() {
  const { api, eventId } = useSession();
  return useQuery({
    queryKey: queryKeys.event(eventId),
    queryFn: ({ signal }) => api.getEvent(eventId, signal),
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
  });
}

/** All 500 seats, polled every second while the page is visible. */
export function useSeats<T = SeatResponse[]>(select?: (seats: SeatResponse[]) => T) {
  const { api, eventId, userId } = useSession();
  return useQuery({
    queryKey: queryKeys.seats(userId, eventId),
    queryFn: ({ signal }) => api.getSeats(eventId, signal),
    refetchInterval: LIVE_POLL_MS,
    select,
  });
}

/** The user's hold, bookings and waitlist entries, polled with the seats. */
export function useMe<T = MeResponse>(select?: (me: MeResponse) => T) {
  const { api, eventId, userId } = useSession();
  return useQuery({
    queryKey: queryKeys.me(userId, eventId),
    queryFn: async ({ signal }) => {
      const { data, sentAt, receivedAt } = await api.getMe(eventId, signal);
      serverClock.record(data.serverTime, sentAt, receivedAt);
      return data;
    },
    refetchInterval: LIVE_POLL_MS,
    select,
  });
}
