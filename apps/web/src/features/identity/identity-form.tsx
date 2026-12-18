'use client';

import { InvalidUserIdError, MAX_USER_ID_LENGTH, parseUserId } from '@seat-booking/contracts';
import { useTranslations } from 'next-intl';
import { useId, useState, type FormEvent } from 'react';
import { Button } from '@/components/button';

interface IdentityFormProps {
  initialName?: string;
  submitLabel: string;
  onSubmit: (userId: string) => void;
  autoFocus?: boolean;
}

/** A name field checked by the same rules the API applies to X-User-Id. */
export function IdentityForm({
  initialName = '',
  submitLabel,
  onSubmit,
  autoFocus,
}: IdentityFormProps) {
  const t = useTranslations('identity');
  const id = useId();
  const [name, setName] = useState(initialName);
  const [problem, setProblem] = useState<InvalidUserIdError['problem'] | null>(null);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    try {
      onSubmit(parseUserId(name));
    } catch (error) {
      if (!(error instanceof InvalidUserIdError)) throw error;
      setProblem(error.problem);
    }
  };

  const length = [...name].length;
  return (
    <form onSubmit={submit} noValidate className="space-y-3">
      <div>
        <div className="flex items-baseline justify-between">
          <label htmlFor={`${id}-name`} className="text-sm font-medium">
            {t('label')}
          </label>
          <span
            className={`text-xs tabular-nums ${length > MAX_USER_ID_LENGTH ? 'text-danger' : 'text-muted'}`}
          >
            {length}/{MAX_USER_ID_LENGTH}
          </span>
        </div>
        <input
          id={`${id}-name`}
          name="name"
          value={name}
          onChange={(event) => {
            setName(event.target.value);
            setProblem(null);
          }}
          autoComplete="nickname"
          autoFocus={autoFocus}
          aria-invalid={problem !== null}
          aria-describedby={`${id}-hint ${problem ? `${id}-error` : ''}`}
          placeholder={t('placeholder')}
          className="field mt-1.5 w-full text-base"
        />
        <p id={`${id}-hint`} className="mt-1.5 text-xs text-muted">
          {t('hint')}
        </p>
        {problem && (
          <p id={`${id}-error`} role="alert" className="mt-1.5 text-sm font-medium text-danger">
            {t(`problem.${problem}`, { max: MAX_USER_ID_LENGTH })}
          </p>
        )}
      </div>
      <Button type="submit" className="w-full">
        {submitLabel}
      </Button>
    </form>
  );
}
