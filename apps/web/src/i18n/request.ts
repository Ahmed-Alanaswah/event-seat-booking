import { cookies } from 'next/headers';
import { getRequestConfig } from 'next-intl/server';
import { LOCALE_COOKIE, parseLocale } from './locales';

/** The language comes from a cookie, so the server renders the right text and direction. */
export default getRequestConfig(async () => {
  const locale = parseLocale((await cookies()).get(LOCALE_COOKIE)?.value);
  const { default: messages } = (await import(`../../messages/${locale}.json`)) as {
    default: Messages;
  };
  return { locale, messages };
});

type Messages = typeof import('../../messages/en.json');
