import { MAX_SEATS_PER_HOLD } from '@seat-booking/contracts';
import { Armchair } from 'lucide-react';
import { useTranslations } from 'next-intl';

export function BookingPanel() {
  const t = useTranslations('booking');
  return (
    <aside
      aria-labelledby="booking-heading"
      className="rounded-panel border border-line bg-surface p-6 lg:sticky lg:top-6"
    >
      <h2 id="booking-heading" className="font-display text-lg font-semibold">
        {t('heading')}
      </h2>
      <Armchair aria-hidden size={28} strokeWidth={1.5} className="mt-6 text-muted" />
      <p className="mt-3 font-medium">{t('emptyTitle')}</p>
      <p className="mt-1 text-sm leading-relaxed text-muted">
        {t('emptyBody', { max: MAX_SEATS_PER_HOLD })}
      </p>
    </aside>
  );
}
