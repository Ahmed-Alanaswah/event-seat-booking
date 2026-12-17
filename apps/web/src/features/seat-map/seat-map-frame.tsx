import { ROWS_PER_SECTION, SEATS_PER_ROW, SECTIONS } from '@seat-booking/contracts';
import { useTranslations } from 'next-intl';
import { SeatLegend } from './seat-legend';

/** The venue layout: stage, five sections and legend. Interactive seats arrive in Phase 5. */
export function SeatMapFrame({ id }: { id: string }) {
  const t = useTranslations('map');
  return (
    <section
      id={id}
      tabIndex={-1}
      aria-labelledby={`${id}-heading`}
      className="rounded-panel border border-line bg-surface p-4 sm:p-6"
    >
      <h2 id={`${id}-heading`} className="sr-only">
        {t('heading')}
      </h2>
      <div className="mx-auto mb-8 max-w-xl rounded-b-[50%] border-b-4 border-ink bg-sunken py-3 text-center font-display text-sm font-medium">
        {t('stage')}
      </div>
      <div className="flex flex-wrap justify-center gap-x-4 gap-y-8">
        {SECTIONS.map((code) => (
          <div key={code}>
            <h3 className="mb-2 text-center text-sm font-semibold">{t('section', { code })}</h3>
            <div aria-hidden className="grid grid-cols-10 gap-[3px]">
              {Array.from({ length: ROWS_PER_SECTION * SEATS_PER_ROW }, (_, index) => (
                <span key={index} className="size-5 rounded-seat bg-sunken sm:size-6" />
              ))}
            </div>
          </div>
        ))}
      </div>
      <p className="my-8 text-center text-sm text-muted">{t('preparing')}</p>
      <SeatLegend />
    </section>
  );
}
