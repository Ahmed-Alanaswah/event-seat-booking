'use client';

import { Monitor, Moon, Sun } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useSyncExternalStore } from 'react';
import { savePreference } from '@/lib/preference-cookie';
import { parseTheme, THEME_COOKIE, THEMES, type Theme } from '@/lib/theme';
import { SegmentedControl } from './segmented-control';

const ICONS = { system: Monitor, light: Sun, dark: Moon } as const;

// <html data-theme> holds the current theme. The server sets it and this switch changes it.
const readTheme = (): Theme => parseTheme(document.documentElement.dataset.theme);

function subscribe(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributeFilter: ['data-theme'] });
  return () => observer.disconnect();
}

export function ThemeSwitch() {
  const t = useTranslations('preferences');
  const theme = useSyncExternalStore(subscribe, readTheme, () => 'system' as const);
  return (
    <SegmentedControl
      label={t('theme')}
      value={theme}
      options={THEMES.map((value) => {
        const Icon = ICONS[value];
        return { value, label: t(value), content: <Icon aria-hidden size={16} /> };
      })}
      onChange={(next) => {
        savePreference(THEME_COOKIE, next);
        document.documentElement.dataset.theme = next;
      }}
    />
  );
}
