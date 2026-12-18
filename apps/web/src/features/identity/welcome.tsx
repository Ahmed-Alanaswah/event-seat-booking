'use client';

import { MAX_SEATS_PER_HOLD } from '@seat-booking/contracts';
import { Armchair, Clock3, ListChecks } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { IdentityForm } from './identity-form';
import { useSwitchUser } from './identity-menu';

/** Shown until the browser has a name to book with. */
export function Welcome() {
  const t = useTranslations('welcome');
  const { switchTo } = useSwitchUser();
  const steps = [
    { icon: Armchair, text: t('stepChoose', { max: MAX_SEATS_PER_HOLD }) },
    { icon: Clock3, text: t('stepHold') },
    { icon: ListChecks, text: t('stepConfirm') },
  ];
  return (
    <main
      id="main"
      className="mx-auto grid max-w-5xl gap-8 px-4 py-10 sm:px-6 sm:py-16 lg:grid-cols-[1.1fr_1fr] lg:items-center"
    >
      <div className="panel-enter">
        <p className="text-xs font-semibold tracking-[0.14em] text-primary uppercase">
          {t('eyebrow')}
        </p>
        <h1 className="mt-3 font-display text-4xl font-semibold tracking-tight text-balance sm:text-5xl">
          {t('title')}
        </h1>
        <p className="mt-4 max-w-prose text-lg leading-relaxed text-muted">{t('body')}</p>
        <ol className="mt-8 space-y-4">
          {steps.map(({ icon: Icon, text }, index) => (
            <li key={index} className="flex items-center gap-3">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
                <Icon aria-hidden size={18} />
              </span>
              <span className="font-medium">{text}</span>
            </li>
          ))}
        </ol>
      </div>
      <section
        aria-labelledby="welcome-form-title"
        className="panel-enter hero-glow rounded-panel border border-line bg-surface p-6 shadow-floating sm:p-8"
      >
        <h2 id="welcome-form-title" className="font-display text-xl font-semibold">
          {t('formTitle')}
        </h2>
        <p className="mt-1 mb-6 text-sm text-muted">{t('formBody')}</p>
        <IdentityForm submitLabel={t('submit')} onSubmit={switchTo} autoFocus />
      </section>
    </main>
  );
}
