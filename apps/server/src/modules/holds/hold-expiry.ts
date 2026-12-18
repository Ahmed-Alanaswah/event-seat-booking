import { Injectable } from '@nestjs/common';
import { TransactionRunner } from '../../platform/database/transaction-runner.js';
import { lockSections } from '../seats/section-locks.js';
import { releaseHoldSeats } from '../seats/seat-release.js';
import { endHold, findHoldOwner } from './hold-queries.js';

/**
 * Ends a hold that has passed its deadline, in its own transaction. Used by the workers, and by
 * any operation that meets an overdue hold whose sections it has not locked.
 */
@Injectable()
export class HoldExpiry {
  constructor(private readonly transactions: TransactionRunner) {}

  /** True if this call expired the hold; false if it was not due or had already ended. */
  expire(holdId: string): Promise<boolean> {
    return this.transactions.run(async (trx) => {
      const owner = await findHoldOwner(trx, holdId);
      if (!owner) return false;
      await lockSections(trx, owner.eventId, owner.sections);
      if (!(await endHold(trx, holdId, 'expired'))) return false;
      await releaseHoldSeats(trx, owner.eventId, holdId);
      return true;
    });
  }
}
