import { Injectable } from '@nestjs/common';
import { TransactionRunner } from '../../platform/database/transaction-runner.js';
import { FaultInjector } from '../../platform/testing/fault-injection.js';
import { lockSections } from '../seats/section-locks.js';
import { releaseHoldSeats } from '../seats/seat-release.js';
import { endHold, findHoldOwner } from './hold-queries.js';

/**
 * Ends a hold that has passed its deadline, in its own transaction. Used by the workers, and by
 * any operation that meets an overdue hold whose sections it has not locked.
 */
@Injectable()
export class HoldExpiry {
  constructor(
    private readonly transactions: TransactionRunner,
    private readonly faults: FaultInjector,
  ) {}

  /** True if this call expired the hold; false if it was not due or had already ended. */
  expire(holdId: string): Promise<boolean> {
    return this.transactions.run(async (trx) => {
      // A hold's seats never change, so its sections can be read before any lock is taken.
      const owner = await findHoldOwner(trx, holdId);
      if (!owner) return false;
      await lockSections(trx, owner.eventId, owner.sections);
      // Rechecks status and deadline under the locks: a confirm or cancel may have won.
      if (!(await endHold(trx, holdId, 'expired'))) return false;
      await this.faults.reach('expiry-after-first-write');
      await releaseHoldSeats(trx, owner.eventId, holdId);
      return true;
    });
  }
}
