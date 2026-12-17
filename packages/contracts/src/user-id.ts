/**
 * X-User-Id on the wire is the UTF-8 encoding of the user's name.
 *
 * Browsers only accept header values made of characters up to U+00FF, so fetch() throws on an
 * Arabic name. `encodeUserIdHeader` returns a string with one character per UTF-8 byte, which
 * fetch() sends unchanged. ASCII names are sent as they are, and `curl -H 'X-User-Id: ليلى'`
 * from a UTF-8 terminal produces the same bytes, so ordinary clients need no special handling.
 *
 * Two different names can never collide: UTF-8 is a one-to-one encoding, there is no escape
 * character to misread, and malformed bytes are rejected rather than replaced.
 */
export const USER_ID_HEADER = 'X-User-Id';
export const MAX_USER_ID_LENGTH = 50;

export type UserIdProblem = 'empty' | 'too_long' | 'invalid_characters';

export class InvalidUserIdError extends Error {
  constructor(readonly problem: UserIdProblem) {
    super(
      {
        empty: `${USER_ID_HEADER} is required`,
        too_long: `${USER_ID_HEADER} must be at most ${MAX_USER_ID_LENGTH} characters`,
        invalid_characters: `${USER_ID_HEADER} must be valid UTF-8 without control characters`,
      }[problem],
    );
    this.name = 'InvalidUserIdError';
  }
}

/** Leading and trailing spaces are dropped, as HTTP itself does with header values. */
export function parseUserId(raw: string): string {
  const userId = raw.trim();
  if (userId === '') throw new InvalidUserIdError('empty');
  if (/\p{Cc}|\p{Cs}/u.test(userId)) throw new InvalidUserIdError('invalid_characters');
  if ([...userId].length > MAX_USER_ID_LENGTH) throw new InvalidUserIdError('too_long');
  return userId;
}

/** For clients. Unicode-normalizes first, so the same typed name always gives the same id. */
export function encodeUserIdHeader(name: string): string {
  const bytes = new TextEncoder().encode(parseUserId(name.normalize('NFC')));
  return Array.from(bytes, (byte) => String.fromCharCode(byte)).join('');
}

/** For the server. Expects the header as Node.js exposes it: one character per byte. */
export function decodeUserIdHeader(header: string | undefined): string {
  const bytes = Uint8Array.from(header ?? '', (char) => char.charCodeAt(0));
  let decoded: string;
  try {
    decoded = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new InvalidUserIdError('invalid_characters');
  }
  return parseUserId(decoded);
}
