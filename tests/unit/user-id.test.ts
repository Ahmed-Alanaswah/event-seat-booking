import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  decodeUserIdHeader,
  encodeUserIdHeader,
  InvalidUserIdError,
  USER_ID_HEADER,
} from '@seat-booking/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const problemOf = (action: () => unknown) => {
  try {
    action();
  } catch (error) {
    if (error instanceof InvalidUserIdError) return error.problem;
    throw error;
  }
  return 'accepted';
};

describe('X-User-Id encoding', () => {
  const server = createServer((request, response) => {
    response.end(decodeUserIdHeader(request.headers['x-user-id'] as string | undefined));
  });
  beforeAll(() => new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve)));
  afterAll(() => void server.close());

  it.each(['alice', 'user-42', 'a%20b', 'a b', 'José', 'ليلى', 'عبد الله', '王芳', '🎟️ fan'])(
    'sends %s through fetch and a real HTTP server unchanged',
    async (name) => {
      const { port } = server.address() as AddressInfo;
      const response = await fetch(`http://127.0.0.1:${port}`, {
        headers: { [USER_ID_HEADER]: encodeUserIdHeader(name) },
      });
      expect(await response.text()).toBe(name.normalize('NFC'));
    },
  );

  it('explains why encoding is needed: fetch rejects a raw Arabic header', () => {
    expect(() => new Headers({ [USER_ID_HEADER]: 'ليلى' })).toThrow(TypeError);
  });

  it('leaves ASCII ids untouched, with no escape sequences to misread', () => {
    expect(encodeUserIdHeader('a%20b')).toBe('a%20b');
    expect(decodeUserIdHeader('a%20b')).not.toBe(decodeUserIdHeader('a b'));
  });

  it('counts characters rather than bytes', () => {
    expect(decodeUserIdHeader(encodeUserIdHeader('ل'.repeat(50)))).toHaveLength(50);
    expect(problemOf(() => encodeUserIdHeader('ل'.repeat(51)))).toBe('too_long');
    expect(problemOf(() => decodeUserIdHeader('a'.repeat(51)))).toBe('too_long');
  });

  it('rejects missing, blank and malformed values instead of guessing', () => {
    expect(problemOf(() => decodeUserIdHeader(undefined))).toBe('empty');
    expect(problemOf(() => decodeUserIdHeader('   '))).toBe('empty');
    expect(problemOf(() => decodeUserIdHeader('José'))).toBe('invalid_characters');
    expect(problemOf(() => decodeUserIdHeader('a\u0000b'))).toBe('invalid_characters');
  });
});
