import { ERROR_CODES } from '@seat-booking/contracts';
import { createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';
import ar from '../messages/ar.json';
import en from '../messages/en.json';

type Tree = { [key: string]: string | Tree };

const leaves = (tree: Tree, prefix = ''): string[] =>
  Object.entries(tree).flatMap(([key, value]) =>
    typeof value === 'string' ? [`${prefix}${key}`] : leaves(value, `${prefix}${key}.`),
  );

// Every placeholder any message uses, with a value that exercises plurals.
const VALUES = {
  seats: 'A-1-1',
  count: 3,
  max: 6,
  free: 12,
  total: 500,
  minutes: 10,
  seconds: 2,
  section: 'B',
  code: 'B',
  position: 1,
  number: 2,
  row: 4,
  seat: 'B-4-7',
  state: 'x',
  time: '9:59',
  zone: 'Asia/Amman',
};

describe('messages', () => {
  it('has the same keys in English and Arabic', () => {
    expect(leaves(ar).sort()).toEqual(leaves(en).sort());
  });

  it('has a message for every API error code and both client-side failures', () => {
    for (const code of [...ERROR_CODES, 'NETWORK', 'UNKNOWN']) {
      expect(en.errors).toHaveProperty(code);
      expect(ar.errors).toHaveProperty(code);
    }
  });

  it.each([
    ['en', en],
    ['ar', ar],
  ] as const)('formats every %s message without errors', (locale, messages) => {
    const problems: string[] = [];
    const t = createTranslator({
      locale,
      messages,
      onError: (error) => problems.push(error.message),
    });
    for (const key of leaves(messages)) {
      for (const count of [0, 1, 2, 3, 11, 100]) {
        // @ts-expect-error -- keys come from the file itself
        t(key, { ...VALUES, count, seconds: count });
      }
    }
    expect(problems).toEqual([]);
  });

  it('uses Arabic plural forms', () => {
    const t = createTranslator({ locale: 'ar', messages: ar });
    expect(t('booking.hold', { count: 1 })).toBe('احجز المقعد');
    expect(t('booking.hold', { count: 2 })).toBe('احجز المقعدين');
    expect(t('booking.hold', { count: 3 })).toBe('احجز 3 مقاعد');
  });
});
