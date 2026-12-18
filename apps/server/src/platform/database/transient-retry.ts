import { setTimeout as sleep } from 'node:timers/promises';

export const MAX_ATTEMPTS = 3;

/** PostgreSQL errors after which the whole transaction can safely run again. */
const RETRYABLE_ERRORS: Record<string, string> = {
  '40001': 'serialization failure',
  '40P01': 'deadlock',
  '55P03': 'lock timeout',
};

/** Why PostgreSQL gave up on a transaction, if it can safely run again; otherwise undefined. */
export const transientReason = (error: unknown): string | undefined =>
  RETRYABLE_ERRORS[(error as { code?: unknown } | null)?.code as string];

/**
 * Every attempt failed for a transient reason. Each attempt was rolled back, so nothing was
 * written. The caller may try again later; HTTP answers 503 with Retry-After.
 */
export class TransactionContentionError extends Error {
  constructor(
    readonly reason: string,
    readonly attempts: number,
    options: { cause: unknown },
  ) {
    super(
      `Transaction gave up after ${attempts} attempts, the last one ended by a ${reason}`,
      options,
    );
    this.name = 'TransactionContentionError';
  }
}

/**
 * Runs `attempt` until it succeeds, fails for a reason that is not transient (thrown at once), or
 * has failed MAX_ATTEMPTS times for transient reasons (TransactionContentionError).
 */
export async function retryTransient<T>(
  attempt: () => Promise<T>,
  onRetry: (reason: string, attemptNumber: number) => void,
  backoffMs = (attemptNumber: number) => Math.random() * 50 * attemptNumber,
): Promise<T> {
  for (let attemptNumber = 1; ; attemptNumber++) {
    try {
      return await attempt();
    } catch (error) {
      const reason = transientReason(error);
      if (!reason) throw error;
      if (attemptNumber === MAX_ATTEMPTS) {
        throw new TransactionContentionError(reason, attemptNumber, { cause: error });
      }
      onRetry(reason, attemptNumber);
      await sleep(backoffMs(attemptNumber));
    }
  }
}
