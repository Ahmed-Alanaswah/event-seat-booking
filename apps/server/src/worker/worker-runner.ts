import { writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  Injectable,
  Logger,
  type BeforeApplicationShutdown,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { sql } from 'kysely';
import { HoldExpiry } from '../modules/holds/hold-expiry.js';
import { OfferAllocator } from '../modules/waitlist/offer-allocation.js';
import { WorkerConfig } from '../platform/config/config.js';
import { Database } from '../platform/database/database.js';
import { IdempotencyCleanup } from '../platform/idempotency/idempotency-cleanup.js';

const EXPIRY_BATCH = 50;
const OFFERS_PER_SECTION_PER_LOOP = 10;
const CLEANUP_INTERVAL_MS = 60_000;

/**
 * The worker loop: expire due holds, serve the waitlists of sections with released seats, and
 * now and then delete old idempotency keys. Several workers run it at once; see "Workers" in
 * docs/architecture/coordination.md for why that is safe.
 */
@Injectable()
export class WorkerRunner implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly logger = new Logger(WorkerRunner.name);
  private readonly stopping = new AbortController();
  private loop: Promise<void> = Promise.resolve();
  private lastCleanup = 0;

  constructor(
    private readonly config: WorkerConfig,
    private readonly database: Database,
    private readonly expiry: HoldExpiry,
    private readonly allocator: OfferAllocator,
    private readonly cleanup: IdempotencyCleanup,
  ) {}

  onApplicationBootstrap(): void {
    this.loop = this.run();
    this.logger.log('Started');
  }

  /** SIGTERM: finish the current unit of work, then stop. Connections close afterwards. */
  async beforeApplicationShutdown(): Promise<void> {
    this.stopping.abort();
    await this.loop;
    this.logger.log('Stopped');
  }

  private get stopped(): boolean {
    return this.stopping.signal.aborted;
  }

  private async run(): Promise<void> {
    const { signal } = this.stopping;
    while (!signal.aborted) {
      let moreWork = false;
      try {
        moreWork = await this.runOnce();
        await writeFile(this.config.values.WORKER_HEARTBEAT_FILE, new Date().toISOString());
      } catch (error) {
        this.logger.error(`Loop failed, will retry: ${describe(error)}`);
      }
      if (moreWork) continue;
      await sleep(this.config.values.WORKER_POLL_INTERVAL_MS, undefined, { signal }).catch(() => {
        // Aborted while waiting: the loop condition ends the loop.
      });
    }
  }

  /** True if a batch limit was reached, so there is probably more to do at once. */
  private async runOnce(): Promise<boolean> {
    const expiryFull = await this.expireDueHolds();
    const allocationFull = await this.serveWaitlists();
    await this.cleanUpKeys();
    return expiryFull || allocationFull;
  }

  private async expireDueHolds(): Promise<boolean> {
    // No locks here: each hold is expired in its own transaction, sections first.
    const { rows } = await sql<{ id: string }>`
      SELECT id FROM holds WHERE status = 'active' AND expires_at <= now()
      ORDER BY expires_at LIMIT ${EXPIRY_BATCH}`.execute(this.database);
    let expired = 0;
    for (const { id } of shuffle(rows)) {
      if (this.stopped) break;
      try {
        if (await this.expiry.expire(id)) expired++;
      } catch (error) {
        this.logger.error(`Could not expire hold ${id}, will retry: ${describe(error)}`);
      }
    }
    if (expired > 0) this.logger.log(`Expired ${expired} ${expired === 1 ? 'hold' : 'holds'}`);
    return rows.length === EXPIRY_BATCH;
  }

  private async serveWaitlists(): Promise<boolean> {
    let full = false;
    for (const { eventId, section } of shuffle(await this.allocator.pendingSections())) {
      for (let pass = 0; ; pass++) {
        if (this.stopped) return false;
        if (pass === OFFERS_PER_SECTION_PER_LOOP) {
          full = true;
          break;
        }
        try {
          const result = await this.allocator.runPass(eventId, section);
          if (result.kind === 'offered') {
            this.logger.log(
              `Offered ${result.seatIds.join(', ')} to waitlist entry ${result.entryId} (hold ${result.holdId})`,
            );
            continue;
          }
          if (result.kind === 'released' && result.seats > 0) {
            this.logger.log(`Section ${section}: ${result.seats} seats back on sale (${eventId})`);
          }
        } catch (error) {
          this.logger.error(`Could not serve section ${section} (${eventId}): ${describe(error)}`);
        }
        break;
      }
    }
    return full;
  }

  private async cleanUpKeys(): Promise<void> {
    if (this.stopped || Date.now() - this.lastCleanup < CLEANUP_INTERVAL_MS) return;
    this.lastCleanup = Date.now();
    try {
      const deleted = await this.cleanup.deleteExpired();
      if (deleted > 0) this.logger.log(`Deleted ${deleted} idempotency keys older than 24 hours`);
    } catch (error) {
      this.logger.error(`Idempotency key cleanup failed, will retry: ${describe(error)}`);
    }
  }
}

const describe = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Spreads two workers over different units of work. Order never affects correctness. */
function shuffle<T>(items: T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j]!, copy[i]!];
  }
  return copy;
}
