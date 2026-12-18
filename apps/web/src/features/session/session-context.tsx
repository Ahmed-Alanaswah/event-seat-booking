'use client';

import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { createApiClient, type ApiClient } from '@/lib/api-client';

interface Session {
  userId: string;
  eventId: string;
  api: ApiClient;
}

const SessionContext = createContext<Session | null>(null);

/** Who is booking which event. Everything below it is mounted again for another user. */
export function SessionProvider({
  userId,
  eventId,
  children,
}: {
  userId: string;
  eventId: string;
  children: ReactNode;
}) {
  const session = useMemo(
    () => ({ userId, eventId, api: createApiClient(userId) }),
    [userId, eventId],
  );
  return <SessionContext value={session}>{children}</SessionContext>;
}

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (session === null) throw new Error('useSession needs a SessionProvider');
  return session;
}
