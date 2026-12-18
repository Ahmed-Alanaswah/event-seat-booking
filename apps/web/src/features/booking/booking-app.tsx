'use client';

import { useUserId } from '@/features/identity/identity-store';
import { Welcome } from '@/features/identity/welcome';
import { SeatMapPlaceholder } from '@/features/seat-map/seat-map';
import { SessionProvider } from '@/features/session/session-context';
import { BookingWorkspace } from './booking-workspace';

/**
 * Asks for a name first, then shows the booking page for it. The workspace is keyed by the name,
 * so switching users starts from a clean state: no selection, error or request of the last user.
 */
export function BookingApp({ eventId }: { eventId: string }) {
  const userId = useUserId();
  if (userId === undefined) return <AppSkeleton />;
  if (userId === null) return <Welcome />;
  return (
    <SessionProvider key={userId} userId={userId} eventId={eventId}>
      <BookingWorkspace />
    </SessionProvider>
  );
}

/** The first paint, on the server and until the saved name has been read in the browser. */
function AppSkeleton() {
  return (
    <main id="main" aria-busy className="mx-auto max-w-[90rem] px-4 pt-6 pb-16 sm:px-6">
      <div className="skeleton h-48 rounded-panel" />
      <div className="mt-6 grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <SeatMapPlaceholder id="seat-map" />
        <div className="skeleton h-72 rounded-panel" />
      </div>
    </main>
  );
}
