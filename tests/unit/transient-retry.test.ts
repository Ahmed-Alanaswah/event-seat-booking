import { describe, expect, it } from 'vitest';
import {
  MAX_ATTEMPTS,
  retryTransient,
  TransactionContentionError,
} from '../../apps/server/src/platform/database/transient-retry.js';

const pgError = (code: string) => Object.assign(new Error(`postgres ${code}`), { code });

/** Runs retryTransient with no backoff, failing with the given errors in turn. */
function run(errors: Error[]) {
  let calls = 0;
  const retries: string[] = [];
  const result = retryTransient(
    () => {
      const error = errors[calls++];
      return error ? Promise.reject(error) : Promise.resolve('done');
    },
    (reason) => retries.push(reason),
    () => 0,
  );
  return { result, calls: () => calls, retries };
}

describe('transaction retries', () => {
  it.each([
    ['40001', 'serialization failure'],
    ['40P01', 'deadlock'],
    ['55P03', 'lock timeout'],
  ])('retries a transient %s and succeeds on a later attempt', async (code, reason) => {
    const attempt = run([pgError(code)]);
    await expect(attempt.result).resolves.toBe('done');
    expect(attempt.calls()).toBe(2);
    expect(attempt.retries).toEqual([reason]);
  });

  it('gives up after the last attempt with a contention error that keeps the cause', async () => {
    const last = pgError('55P03');
    const attempt = run([pgError('55P03'), pgError('40P01'), last]);
    const error: unknown = await attempt.result.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TransactionContentionError);
    expect(error).toMatchObject({ reason: 'lock timeout', attempts: MAX_ATTEMPTS, cause: last });
    expect(attempt.calls()).toBe(MAX_ATTEMPTS);
  });

  it.each([
    ['a unique violation', pgError('23505')],
    ['a check violation', pgError('23514')],
    ['a connection failure', pgError('08006')],
    ['an error without a code', new Error('bug')],
  ])('throws %s at once, without retrying', async (_case, permanent) => {
    const attempt = run([permanent]);
    await expect(attempt.result).rejects.toBe(permanent);
    expect(attempt.calls()).toBe(1);
    expect(attempt.retries).toEqual([]);
  });
});
