'use client';

import { useLocale, useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { LOCALE_COOKIE, LOCALE_NAMES, LOCALES } from '@/i18n/locales';
import { savePreference } from '@/lib/preference-cookie';
import { SegmentedControl } from './segmented-control';

const OPTIONS = LOCALES.map((locale) => ({
  value: locale,
  content: LOCALE_NAMES[locale],
  lang: locale,
}));

export function LanguageSwitch() {
  const t = useTranslations('preferences');
  const router = useRouter();
  return (
    <SegmentedControl
      label={t('language')}
      value={useLocale()}
      options={OPTIONS}
      onChange={(locale) => {
        savePreference(LOCALE_COOKIE, locale);
        // The server renders the new language and direction; client state is kept.
        router.refresh();
      }}
    />
  );
}
