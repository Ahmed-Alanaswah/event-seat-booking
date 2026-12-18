import { DEMO_EVENT_ID } from '@seat-booking/contracts';
import { getTranslations } from 'next-intl/server';
import { SiteHeader } from '@/components/site-header';
import { BookingApp } from '@/features/booking/booking-app';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `?event=<id>` opens another event, such as a test event; the seeded event is the default. */
export default async function BookingPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const t = await getTranslations('app');
  const { event } = await searchParams;
  const eventId =
    typeof event === 'string' && UUID.test(event) ? event.toLowerCase() : DEMO_EVENT_ID;
  return (
    <>
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:start-4 focus:top-4 focus:z-50 focus:rounded-control focus:bg-surface focus:px-4 focus:py-2 focus:shadow-floating"
      >
        {t('skipToContent')}
      </a>
      <SiteHeader />
      <BookingApp eventId={eventId} />
    </>
  );
}
