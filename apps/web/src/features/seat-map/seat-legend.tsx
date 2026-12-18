import { useTranslations } from 'next-intl';
import { SEAT_APPEARANCES, SeatMarker } from './seat-marker';

export function SeatLegend() {
  const t = useTranslations('seatState');
  return (
    <ul
      aria-label={t('legend')}
      className="flex flex-wrap justify-center gap-x-5 gap-y-3 text-sm text-muted"
    >
      {SEAT_APPEARANCES.map((appearance) => (
        <li key={appearance} className="flex items-center gap-2">
          <SeatMarker appearance={appearance} />
          {t(appearance)}
        </li>
      ))}
    </ul>
  );
}
