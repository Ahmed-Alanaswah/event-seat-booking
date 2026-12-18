import { connect } from 'node:net';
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

/** What curl sends from a UTF-8 terminal: the name's UTF-8 bytes, one header character each. */
const rawUtf8 = (name: string) => Buffer.from(name, 'utf8').toString('latin1');

const composed = 'José';
const decomposed = 'José';

describe('X-User-Id encoding', () => {
  const server = createServer((request, response) => {
    try {
      response.end(`ok:${decodeUserIdHeader(request.headers['x-user-id'] as string | undefined)}`);
    } catch (error) {
      response.end(`refused:${(error as InvalidUserIdError).problem}`);
    }
  });
  const port = () => (server.address() as AddressInfo).port;
  beforeAll(() => new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve)));
  afterAll(() => void server.close());

  /** Sends exactly these header bytes, as a client other than a browser could. */
  const sendRaw = (headerBytes: Buffer) =>
    new Promise<string>((resolve, reject) => {
      const socket = connect(port(), '127.0.0.1', () => {
        socket.write(
          Buffer.concat([
            Buffer.from('GET / HTTP/1.1\r\nHost: x\r\nConnection: close\r\nX-User-Id:'),
            headerBytes,
            Buffer.from('\r\n\r\n'),
          ]),
        );
      });
      const chunks: Buffer[] = [];
      socket.on('data', (chunk: Buffer) => chunks.push(chunk));
      socket.on('end', () => resolve(Buffer.concat(chunks).toString('utf8').split('\r\n\r\n')[1]!));
      socket.on('error', reject);
    });

  it.each([
    'alice',
    'user-42',
    'a%20b',
    'a b',
    composed,
    decomposed,
    'ليلى',
    'عبد الله',
    '王芳',
    '🎟️ fan',
  ])('sends %s through fetch and a real HTTP server exactly as typed', async (name) => {
    const response = await fetch(`http://127.0.0.1:${port()}`, {
      headers: { [USER_ID_HEADER]: encodeUserIdHeader(name) },
    });
    expect(await response.text()).toBe(`ok:${name}`);
  });

  it('gives the browser and a direct client the same bytes for the same name', async () => {
    for (const name of ['alice', composed, decomposed, 'ليلى', '🎟️ fan']) {
      expect(encodeUserIdHeader(name)).toBe(rawUtf8(name));
      expect(await sendRaw(Buffer.from(` ${name}`, 'utf8'))).toBe(`ok:${name}`);
    }
  });

  it('explains why encoding is needed: fetch rejects a raw Arabic header', () => {
    expect(() => new Headers({ [USER_ID_HEADER]: 'ليلى' })).toThrow(TypeError);
  });

  it('keeps canonically equivalent but different sequences apart', () => {
    expect(composed.normalize('NFC')).toBe(decomposed.normalize('NFC'));
    expect(encodeUserIdHeader(composed)).not.toBe(encodeUserIdHeader(decomposed));
    expect(decodeUserIdHeader(rawUtf8(composed))).toBe(composed);
    expect(decodeUserIdHeader(rawUtf8(decomposed))).toBe(decomposed);
  });

  it('never confuses an id with its own encoding or an escaped form', () => {
    // é sent as UTF-8 is two bytes, which read as Latin-1 are "Ã©": a different, valid name.
    const mojibake = rawUtf8(composed);
    expect(mojibake).toBe('JosÃ©');
    expect(decodeUserIdHeader(encodeUserIdHeader(mojibake))).toBe(mojibake);
    expect(decodeUserIdHeader(encodeUserIdHeader(mojibake))).not.toBe(composed);
    expect(encodeUserIdHeader('a%20b')).toBe('a%20b');
    expect(decodeUserIdHeader('a%20b')).not.toBe(decodeUserIdHeader('a b'));
  });

  it('drops only the spaces and tabs that HTTP itself drops, on both sides', async () => {
    expect(await sendRaw(Buffer.from(' \talice \t'))).toBe('ok:alice');
    expect(decodeUserIdHeader(encodeUserIdHeader(' \talice\t '))).toBe('alice');
  });

  it.each([
    ['no-break space', ' '],
    ['ideographic space', '　'],
    ['em space', ' '],
    ['line separator', ' '],
  ])('refuses a %s at either end instead of trimming it into another user', async (_case, ws) => {
    for (const name of [`alice${ws}`, `${ws}alice`]) {
      expect(problemOf(() => encodeUserIdHeader(name))).toBe('surrounding_whitespace');
      expect(problemOf(() => decodeUserIdHeader(rawUtf8(name)))).toBe('surrounding_whitespace');
      expect(await sendRaw(Buffer.from(name, 'utf8'))).toBe('refused:surrounding_whitespace');
    }
    // Inside a name it is an ordinary character, and a different one from a space.
    expect(decodeUserIdHeader(rawUtf8(`a${ws}b`))).toBe(`a${ws}b`);
    expect(decodeUserIdHeader(rawUtf8(`a${ws}b`))).not.toBe('a b');
  });

  it('counts code points rather than bytes, up to 50', () => {
    expect(decodeUserIdHeader(encodeUserIdHeader('ل'.repeat(50)))).toHaveLength(50);
    expect([...decodeUserIdHeader(encodeUserIdHeader('🎟'.repeat(50)))]).toHaveLength(50);
    expect(problemOf(() => encodeUserIdHeader('ل'.repeat(51)))).toBe('too_long');
    expect(problemOf(() => decodeUserIdHeader('a'.repeat(51)))).toBe('too_long');
    expect(problemOf(() => decodeUserIdHeader(rawUtf8('🎟'.repeat(51))))).toBe('too_long');
  });

  it('rejects missing, blank and malformed values instead of guessing', () => {
    expect(problemOf(() => decodeUserIdHeader(undefined))).toBe('empty');
    expect(problemOf(() => decodeUserIdHeader('   '))).toBe('empty');
    expect(problemOf(() => decodeUserIdHeader('\t'))).toBe('empty');
    expect(problemOf(() => encodeUserIdHeader(''))).toBe('empty');
    expect(problemOf(() => decodeUserIdHeader('José'))).toBe('invalid_characters');
    expect(problemOf(() => decodeUserIdHeader('a\u0000b'))).toBe('invalid_characters');
    expect(problemOf(() => encodeUserIdHeader('a\ud800b'))).toBe('invalid_characters');
  });
});
