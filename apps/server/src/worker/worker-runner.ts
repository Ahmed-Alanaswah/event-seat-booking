import { writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  Injectable,
  type BeforeApplicationShutdown,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { sql } from 'kysely';
import { HoldExpiry } from '../modules/holds/hold-expiry.js';
import { OfferAllocator } from '../modules/waitlist/offer-allocation.js';
import { WorkerConfig } from '../platform/config/config.js';
import { Database } from '../platform/database/database.js';
import { IdempotencyCleanup } from '../platform/idempotency/idempotency-cleanup.js';
import { WorkerLog } from './worker-log.js';

const EXPIRY_BATCH = 50;
const OFFERS_PER_SECTION_PER_LOOP = 10;

/**
 * The worker loop: expire due holds, serve the waitlists of sections with released seats, and
 * now and then delete old idempotency keys. Several workers run it at once; see "Workers" in
 * docs/architecture/coordination.md for why that is safe.
 */
@Injectable()
export class WorkerRunner implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly log: WorkerLog;
  private readonly stopping = new AbortController();
  private loop: Promise<void> = Promise.resolve();
  private lastCleanup = 0;

  constructor(
    private readonly config: WorkerConfig,
    private readonly database: Database,
    private readonly expiry: HoldExpiry,
    private readonly allocator: OfferAllocator,
    private readonly cleanup: IdempotencyCleanup,
  ) {
    this.log = new WorkerLog(WorkerRunner.name, config.values.INSTANCE_ID);
  }

  onApplicationBootstrap(): void {
    this.log.info('worker_started', {
      pollIntervalMs: this.config.values.WORKER_POLL_INTERVAL_MS,
      faultPoint: this.config.values.WORKER_FAULT_POINT,
    });
    this.loop = this.reportBacklog().then(() => this.run());
  }

  /** SIGTERM: finish the current unit of work, then stop. Connections close afterwards. */
  async beforeApplicationShutdown(signal?: string): Promise<void> {
    this.log.info('worker_stopping', { signal });
    this.stopping.abort();
    await this.loop;
    this.log.info('worker_stopped', { signal });
  }

  /**
   * Work left by a crash, or by a time with no worker running, is ordinary pending work: the
   * loop picks it up. This line only records how much there was at startup.
   */
  private async reportBacklog(): Promise<void> {
    try {
      const { rows } = await sql<{ overdueHolds: number; releasingSections: number }>`
        SELECT
          (SELECT count(*)::int FROM holds
           WHERE status = 'active' AND expires_at <= now()) AS "overdueHolds",
          (SELECT count(*)::int FROM (SELECT DISTINCT event_id, section FROM seats
           WHERE status = 'releasing') AS pending) AS "releasingSections"`.execute(this.database);
      this.log.info('worker_backlog', { ...rows[0] });
    } catch (error) {
      this.log.error('worker_backlog_failed', error);
    }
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
        this.log.error('worker_loop_failed', error);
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
    const expired: string[] = [];
    for (const { id } of shuffle(rows)) {
      if (this.stopped) break;
      try {
        if (await this.expiry.expire(id)) expired.push(id);
      } catch (error) {
        this.log.error('hold_expiry_failed', error, { holdId: id, willRetry: true });
      }
    }
    if (expired.length > 0) {
      this.log.info('holds_expired', { count: expired.length, holdIds: expired });
    }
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
            this.log.info('offer_created', {
              eventId,
              section,
              entryId: result.entryId,
              holdId: result.holdId,
              seatIds: result.seatIds,
            });
            continue;
          }
          if (result.kind === 'released' && result.seats > 0) {
            this.log.info('seats_released_to_sale', { eventId, section, seats: result.seats });
          }
        } catch (error) {
          this.log.error('allocation_failed', error, { eventId, section, willRetry: true });
        }
        break;
      }
    }
    return full;
  }

  private async cleanUpKeys(): Promise<void> {
    const interval = this.config.values.WORKER_CLEANUP_INTERVAL_MS;
    if (this.stopped || Date.now() - this.lastCleanup < interval) return;
    this.lastCleanup = Date.now();
    try {
      const deleted = await this.cleanup.deleteExpired();
      if (deleted > 0) this.log.info('idempotency_keys_deleted', { count: deleted });
    } catch (error) {
      this.log.error('idempotency_cleanup_failed', error, { willRetry: true });
    }
  }
}

/** Spreads two workers over different units of work. Order never affects correctness. */
function shuffle<T>(items: T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j]!, copy[i]!];
  }
  return copy;
}
