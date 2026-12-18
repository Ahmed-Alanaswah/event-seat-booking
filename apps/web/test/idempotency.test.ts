import { describe, expect, it } from 'vitest';
import { ApiNetworkError, ApiRequestError } from '@/lib/api-client';
import {
  canonicalSeatIds,
  confirmIntent,
  holdIntent,
  IntentKeys,
  keyMayBeReused,
} from '@/lib/idempotency';

const answer = (status: number) => new ApiRequestError(status, null, null);

describe('keyMayBeReused', () => {
  it('reuses the key when the outcome is unknown or was not stored', () => {
    expect(keyMayBeReused(new ApiNetworkError(new TypeError('offline')))).toBe(true);
    expect(keyMayBeReused(answer(429))).toBe(true);
    expect(keyMayBeReused(answer(503))).toBe(true);
    expect(keyMayBeReused(answer(500))).toBe(true);
  });

  it('retires the key after an answer the server stores', () => {
    for (const status of [400, 404, 409, 422]) expect(keyMayBeReused(answer(status))).toBe(false);
    expect(keyMayBeReused(new Error('anything else'))).toBe(false);
  });
});

describe('IntentKeys', () => {
  const keys = () => {
    let next = 0;
    return new IntentKeys(() => `key-${++next}`);
  };

  it('sends a retried request with the key of its first attempt', () => {
    const intents = keys();
    const intent = holdIntent('event', ['A-1-1', 'A-1-2']);
    const first = intents.keyFor(intent);
    intents.settle(intent, new ApiNetworkError(new TypeError('lost')));
    expect(intents.keyFor(intent)).toBe(first);
    intents.settle(intent, answer(429));
    expect(intents.keyFor(intent)).toBe(first);
  });

  it('uses a new key once an attempt got a definite answer', () => {
    const intents = keys();
    const intent = confirmIntent('hold-1');
    const first = intents.keyFor(intent);
    intents.settle(intent, answer(409));
    const second = intents.keyFor(intent);
    expect(second).not.toBe(first);
    intents.settle(intent);
    expect(intents.keyFor(intent)).not.toBe(second);
  });

  it('treats null from TanStack Query as success', () => {
    const intents = keys();
    const first = intents.keyFor('x');
    intents.settle('x', null);
    expect(intents.keyFor('x')).not.toBe(first);
  });

  it('keeps separate keys for separate intents', () => {
    const intents = keys();
    expect(intents.keyFor(confirmIntent('a'))).not.toBe(intents.keyFor(confirmIntent('b')));
  });
});

describe('holdIntent', () => {
  it('is the same for the same seats in any order', () => {
    expect(holdIntent('e', ['B-1-2', 'A-1-1'])).toBe(holdIntent('e', ['A-1-1', 'B-1-2']));
    expect(holdIntent('e', ['A-1-1'])).not.toBe(holdIntent('e', ['A-1-1', 'A-1-2']));
    expect(holdIntent('e', ['A-1-1'])).not.toBe(holdIntent('f', ['A-1-1']));
  });
});

describe('canonicalSeatIds', () => {
  it('orders seats by section, then row, then seat number', () => {
    expect(canonicalSeatIds(['B-1-1', 'A-10-1', 'A-2-10', 'A-2-9'])).toEqual([
      'A-2-9',
      'A-2-10',
      'A-10-1',
      'B-1-1',
    ]);
  });

  it('gives the same intent for the same seats in any order', () => {
    expect(holdIntent('event', ['A-10-1', 'B-1-2'])).toBe(holdIntent('event', ['B-1-2', 'A-10-1']));
  });
});
