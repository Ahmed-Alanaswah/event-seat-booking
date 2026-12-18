import { getTranslations } from 'next-intl/server';
import { IdentityMenu } from '@/features/identity/identity-menu';
import { LanguageSwitch } from './language-switch';
import { ThemeSwitch } from './theme-switch';

/** On phones: brand and name on the first row, preferences below; one row from `sm` up. */
export async function SiteHeader() {
  const t = await getTranslations('app');
  return (
    <header className="z-40 border-b border-line bg-surface/90 backdrop-blur lg:sticky lg:top-0">
      <div className="mx-auto flex max-w-[90rem] flex-wrap items-center justify-between gap-x-4 gap-y-3 px-4 py-3 sm:px-6">
        <p className="order-1 flex items-center gap-2.5 font-display font-semibold">
          <span aria-hidden className="brand-mark" />
          {t('brand')}
        </p>
        <div className="order-3 flex w-full items-center justify-between gap-2 sm:order-2 sm:ms-auto sm:w-auto sm:gap-3">
          <LanguageSwitch />
          <ThemeSwitch />
        </div>
        <div className="order-2 sm:order-3">
          <IdentityMenu />
        </div>
      </div>
    </header>
  );
}
