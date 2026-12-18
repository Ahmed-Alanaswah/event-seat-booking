/**
 * Event start time for display: once in the viewer's time zone, once in the venue's. For example
 * "Sun 20 June 2027, 21:00" and "Asia/Amman 20:00". The venue time repeats the date only when
 * it falls on another day there; the year appears only when it is not the current year.
 */
export interface EventTimeText {
  viewer: string;
  venue: string;
  viewerTimeZone: string;
  venueTimeZone: string;
}

/** British English writes "Sun 20 June", the format the brief uses. */
const formattingLocale = (locale: string) => (locale === 'en' ? 'en-GB' : locale);

export function formatEventTime(
  startsAt: string,
  venueTimeZone: string,
  locale: string,
  viewerTimeZone: string,
  now: Date = new Date(),
): EventTimeText {
  const instant = new Date(startsAt);
  const intlLocale = formattingLocale(locale);

  const yearIn = (timeZone: string, date: Date) =>
    new Intl.DateTimeFormat('en', { timeZone, year: 'numeric' }).format(date);
  const dayIn = (timeZone: string) =>
    new Intl.DateTimeFormat('en', { timeZone, dateStyle: 'short' }).format(instant);

  const dateOptions = (timeZone: string): Intl.DateTimeFormatOptions => ({
    timeZone,
    weekday: 'short',
    day: 'numeric',
    month: 'long',
    year: yearIn(timeZone, instant) === yearIn(timeZone, now) ? undefined : 'numeric',
  });
  const time = (timeZone: string) =>
    new Intl.DateTimeFormat(intlLocale, {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(instant);
  const date = (timeZone: string) =>
    new Intl.DateTimeFormat(intlLocale, dateOptions(timeZone)).format(instant);

  const sameDay = dayIn(viewerTimeZone) === dayIn(venueTimeZone);
  return {
    viewer: `${date(viewerTimeZone)}, ${time(viewerTimeZone)}`,
    venue: sameDay ? time(venueTimeZone) : `${date(venueTimeZone)}, ${time(venueTimeZone)}`,
    viewerTimeZone,
    venueTimeZone,
  };
}

export const viewerTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
