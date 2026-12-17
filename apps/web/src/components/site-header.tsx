import { getTranslations } from 'next-intl/server';
import { LanguageSwitch } from './language-switch';
import { ThemeSwitch } from './theme-switch';

export async function SiteHeader() {
  const t = await getTranslations('app');
  return (
    <header className="border-b border-line bg-surface">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-x-6 gap-y-3 px-4 py-3 sm:px-6">
        <p className="font-display font-semibold">{t('brand')}</p>
        <div className="flex flex-wrap items-center gap-3">
          <LanguageSwitch />
          <ThemeSwitch />
        </div>
      </div>
    </header>
  );
}
