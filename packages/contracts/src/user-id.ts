/**
 * X-User-Id on the wire is the UTF-8 encoding of the user's name.
 *
 * Browsers only accept header values made of characters up to U+00FF, so fetch() throws on an
 * Arabic name. `encodeUserIdHeader` returns a string with one character per UTF-8 byte, which
 * fetch() sends unchanged. ASCII names are sent as they are, and `curl -H 'X-User-Id: ليلى'`
 * from a UTF-8 terminal produces the same bytes, so ordinary clients need no special handling.
 *
 * Identity policy, the same for the browser and for any other client:
 *
 * - The id is exactly the decoded text. HTTP itself drops spaces and tabs around a header value,
 *   and `parseUserId` drops the same two characters, so a client sees what the server sees.
 * - Nothing else is changed: no Unicode normalization, no case folding, no other trimming. Two
 *   different code point sequences are two different users, even when they look the same
 *   (é as one code point, or as e plus a combining accent).
 * - Refused rather than changed: empty, malformed UTF-8, control characters, any other Unicode
 *   whitespace at either end, and more than 50 code points.
 *
 * Two different ids can therefore never collide: UTF-8 is a one-to-one encoding, there is no
 * escape character to misread, and nothing is rewritten after decoding.
 */
export const USER_ID_HEADER = 'X-User-Id';
export const MAX_USER_ID_LENGTH = 50;

export type UserIdProblem = 'empty' | 'too_long' | 'invalid_characters' | 'surrounding_whitespace';

export class InvalidUserIdError extends Error {
  constructor(readonly problem: UserIdProblem) {
    super(
      {
        empty: `${USER_ID_HEADER} is required`,
        too_long: `${USER_ID_HEADER} must be at most ${MAX_USER_ID_LENGTH} characters`,
        invalid_characters: `${USER_ID_HEADER} must be valid UTF-8 without control characters`,
        surrounding_whitespace: `${USER_ID_HEADER} must not start or end with whitespace`,
      }[problem],
    );
    this.name = 'InvalidUserIdError';
  }
}

/** The optional whitespace (OWS) that HTTP removes around every header value: space and tab. */
const HTTP_OWS = /^[ \t]+|[ \t]+$/g;

export function parseUserId(raw: string): string {
  const userId = raw.replace(HTTP_OWS, '');
  if (userId === '') throw new InvalidUserIdError('empty');
  if (/\p{Cc}|\p{Cs}/u.test(userId)) throw new InvalidUserIdError('invalid_characters');
  if (/^\p{White_Space}|\p{White_Space}$/u.test(userId)) {
    throw new InvalidUserIdError('surrounding_whitespace');
  }
  if ([...userId].length > MAX_USER_ID_LENGTH) throw new InvalidUserIdError('too_long');
  return userId;
}

/** For clients. Sends the name's own code points, unchanged: see the policy above. */
export function encodeUserIdHeader(name: string): string {
  const bytes = new TextEncoder().encode(parseUserId(name));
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
