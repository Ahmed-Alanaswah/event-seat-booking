'use client';

import { useQueryClient } from '@tanstack/react-query';
import { LogOut, UserRound, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRef } from 'react';
import { Button } from '@/components/button';
import { queryKeys } from '@/lib/query-keys';
import { IdentityForm } from './identity-form';
import { clearUserId, saveUserId, useUserId } from './identity-store';

/** Drops every cached answer of the previous user before the name changes. */
export function useSwitchUser() {
  const queryClient = useQueryClient();
  return {
    switchTo: (userId: string) => {
      queryClient.removeQueries({ queryKey: queryKeys.allUsers() });
      saveUserId(userId);
    },
    forget: () => {
      queryClient.removeQueries({ queryKey: queryKeys.allUsers() });
      clearUserId();
    },
  };
}

export function IdentityMenu() {
  const t = useTranslations('identity');
  const userId = useUserId();
  const dialog = useRef<HTMLDialogElement>(null);
  const { switchTo, forget } = useSwitchUser();
  if (!userId) return null;

  const close = () => dialog.current?.close();
  return (
    <>
      <button
        type="button"
        onClick={() => dialog.current?.showModal()}
        aria-haspopup="dialog"
        className="flex min-h-10 max-w-52 cursor-pointer items-center gap-2 rounded-full border border-line bg-surface ps-1 pe-3 text-sm font-medium transition-colors hover:bg-sunken"
      >
        <span
          aria-hidden
          className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary/15 font-display font-semibold text-primary uppercase"
        >
          {[...userId][0]}
        </span>
        <span className="sr-only">{t('signedInAs')}</span>
        <bdi className="truncate">{userId}</bdi>
      </button>

      <dialog
        ref={dialog}
        aria-labelledby="identity-dialog-title"
        className="dialog m-auto w-[min(26rem,calc(100vw-2rem))] rounded-panel border border-line bg-surface p-0 text-ink shadow-floating"
      >
        <div className="p-6">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 id="identity-dialog-title" className="font-display text-lg font-semibold">
                {t('switchTitle')}
              </h2>
              <p className="mt-1 text-sm text-muted">{t('switchBody')}</p>
            </div>
            <button
              type="button"
              onClick={close}
              aria-label={t('close')}
              className="-m-1 cursor-pointer rounded-md p-1 text-muted hover:bg-sunken hover:text-ink"
            >
              <X aria-hidden size={18} />
            </button>
          </div>
          <p className="mt-4 flex items-center gap-2 rounded-control bg-sunken px-3 py-2 text-sm">
            <UserRound aria-hidden size={16} className="text-muted" />
            {t('current')} <bdi className="font-semibold">{userId}</bdi>
          </p>
          <div className="mt-5">
            <IdentityForm
              key={userId}
              submitLabel={t('switch')}
              onSubmit={(next) => {
                close();
                if (next !== userId) switchTo(next);
              }}
            />
          </div>
          <Button
            variant="ghost"
            size="sm"
            icon={<LogOut aria-hidden size={16} />}
            className="mt-3 w-full"
            onClick={() => {
              close();
              forget();
            }}
          >
            {t('forget')}
          </Button>
        </div>
      </dialog>
    </>
  );
}
