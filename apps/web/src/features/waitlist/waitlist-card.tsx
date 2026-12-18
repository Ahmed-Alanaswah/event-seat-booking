'use client';

import { MAX_SEATS_PER_HOLD, SECTIONS, type Section } from '@seat-booking/contracts';
import { BellRing, Minus, Plus, Users } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useId, useState, type FormEvent } from 'react';
import { Button } from '@/components/button';
import { useMe } from '@/features/session/queries';

interface WaitlistCardProps {
  /** A section the user asked to wait for from the seat map; changes remount the form. */
  requestedSection: Section | null;
  joining: boolean;
  leavingEntryId: string | null;
  onJoin: (section: Section, count: number) => void;
  onLeave: (entryId: string) => void;
}

export function WaitlistCard({
  requestedSection,
  joining,
  leavingEntryId,
  onJoin,
  onLeave,
}: WaitlistCardProps) {
  const t = useTranslations('waitlist');
  const me = useMe();
  const entries = me.data?.waitlist;
  const waitingIn = new Set(
    entries?.filter((entry) => entry.status === 'waiting').map((entry) => entry.section),
  );

  return (
    <section
      id="waitlist"
      tabIndex={-1}
      aria-labelledby="waitlist-heading"
      aria-busy={me.isPending}
      className="rounded-panel border border-line bg-surface p-5 sm:p-6"
    >
      <h2 id="waitlist-heading" className="font-display text-lg font-semibold">
        {t('heading')}
      </h2>
      <p className="mt-1 text-sm leading-relaxed text-muted">{t('intro')}</p>

      {entries === undefined ? (
        <div aria-hidden className="skeleton mt-4 h-14" />
      ) : (
        entries.length > 0 && (
          <ul className="mt-4 space-y-2">
            {entries.map((entry) => (
              <li
                key={entry.entryId}
                className="panel-enter flex flex-wrap items-center justify-between gap-3 rounded-control border border-line bg-canvas/60 px-4 py-3"
              >
                <div className="flex items-center gap-3">
                  {entry.status === 'offered' ? (
                    <BellRing aria-hidden size={18} className="text-mine-line" />
                  ) : (
                    <Users aria-hidden size={18} className="text-primary" />
                  )}
                  <div>
                    <p className="text-sm font-semibold">
                      {t('entry', { section: entry.section, count: entry.count })}
                    </p>
                    <p className="text-xs text-muted">
                      {entry.status === 'waiting' && entry.position !== null
                        ? t('position', { position: entry.position })
                        : t('offered')}
                    </p>
                  </div>
                </div>
                {entry.status === 'waiting' && (
                  <Button
                    variant="ghost"
                    size="sm"
                    busy={leavingEntryId === entry.entryId}
                    disabled={leavingEntryId !== null}
                    onClick={() => onLeave(entry.entryId)}
                  >
                    {t('leave')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )
      )}

      <JoinForm
        key={requestedSection ?? 'none'}
        initialSection={requestedSection ?? firstNotWaiting(waitingIn)}
        waitingIn={waitingIn}
        joining={joining}
        onJoin={onJoin}
      />
    </section>
  );
}

const firstNotWaiting = (waitingIn: ReadonlySet<Section>): Section =>
  SECTIONS.find((section) => !waitingIn.has(section)) ?? 'A';

function JoinForm({
  initialSection,
  waitingIn,
  joining,
  onJoin,
}: {
  initialSection: Section;
  waitingIn: ReadonlySet<Section>;
  joining: boolean;
  onJoin: (section: Section, count: number) => void;
}) {
  const t = useTranslations('waitlist');
  const tMap = useTranslations('map');
  const id = useId();
  const [section, setSection] = useState<Section>(initialSection);
  const [count, setCount] = useState(2);
  const alreadyWaiting = waitingIn.has(section);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!joining && !alreadyWaiting) onJoin(section, count);
  };

  return (
    <form onSubmit={submit} className="mt-5 grid gap-4 border-t border-line pt-5 sm:grid-cols-2">
      <div>
        <label htmlFor={`${id}-section`} className="text-sm font-medium">
          {t('sectionLabel')}
        </label>
        <select
          id={`${id}-section`}
          value={section}
          onChange={(event) => setSection(event.target.value as Section)}
          className="field mt-1.5 w-full"
        >
          {SECTIONS.map((code) => (
            <option key={code} value={code}>
              {waitingIn.has(code)
                ? t('sectionJoined', { section: tMap('section', { code }) })
                : tMap('section', { code })}
            </option>
          ))}
        </select>
      </div>
      <div>
        <span id={`${id}-count`} className="text-sm font-medium">
          {t('countLabel')}
        </span>
        <div
          role="group"
          aria-labelledby={`${id}-count`}
          className="mt-1.5 flex items-center gap-2"
        >
          <button
            type="button"
            aria-label={t('fewer')}
            disabled={count <= 1}
            onClick={() => setCount((value) => Math.max(1, value - 1))}
            className="stepper"
          >
            <Minus aria-hidden size={16} />
          </button>
          <output aria-live="polite" className="w-8 text-center text-lg font-semibold tabular-nums">
            {count}
          </output>
          <button
            type="button"
            aria-label={t('more')}
            disabled={count >= MAX_SEATS_PER_HOLD}
            onClick={() => setCount((value) => Math.min(MAX_SEATS_PER_HOLD, value + 1))}
            className="stepper"
          >
            <Plus aria-hidden size={16} />
          </button>
        </div>
      </div>
      <div className="sm:col-span-2">
        <Button
          type="submit"
          variant="secondary"
          busy={joining}
          disabled={alreadyWaiting}
          className="w-full"
        >
          {alreadyWaiting ? t('alreadyWaiting') : t('join', { count })}
        </Button>
      </div>
    </form>
  );
}
