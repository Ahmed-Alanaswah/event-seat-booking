import { getTranslations } from 'next-intl/server';
import { SiteHeader } from '@/components/site-header';
import { BookingPanel } from '@/features/booking/booking-panel';
import { SeatMapFrame } from '@/features/seat-map/seat-map-frame';

const SEAT_MAP_ID = 'seat-map';

export default async function BookingPage() {
  const t = await getTranslations();
  return (
    <>
      <a
        href={`#${SEAT_MAP_ID}`}
        className="sr-only focus:not-sr-only focus:absolute focus:start-4 focus:top-4 focus:z-10 focus:rounded-control focus:bg-surface focus:px-4 focus:py-2"
      >
        {t('app.skipToMap')}
      </a>
      <SiteHeader />
      <main className="mx-auto max-w-7xl px-4 pb-16 sm:px-6">
        <h1 className="py-8 font-display text-4xl font-semibold tracking-tight text-balance sm:py-10 sm:text-5xl">
          {t('event.name')}
        </h1>
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
          <SeatMapFrame id={SEAT_MAP_ID} />
          <BookingPanel />
        </div>
      </main>
    </>
  );
}
