/**
 * Everything that depends on who is asking sits under ["user", userId], so one user's cached
 * answers can never be shown to another, and switching names drops them all at once.
 */
export const queryKeys = {
  event: (eventId: string) => ['event', eventId] as const,
  allUsers: () => ['user'] as const,
  user: (userId: string) => ['user', userId] as const,
  seats: (userId: string, eventId: string) => ['user', userId, 'seats', eventId] as const,
  me: (userId: string, eventId: string) => ['user', userId, 'me', eventId] as const,
};

/** How often seats and the user's own state are polled. The brief asks for 2 seconds at most. */
export const LIVE_POLL_MS = 1000;
