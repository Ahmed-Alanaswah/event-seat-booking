import { writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  Injectable,
  Logger,
  type BeforeApplicationShutdown,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { sql } from 'kysely';
import { WorkerConfig } from '../platform/config/config.js';
import { Database } from '../platform/database/database.js';

/**
 * Polls PostgreSQL for work until the process is told to stop.
 *
 * Phase 2 runs only the loop itself: it checks the database and reports a heartbeat. Expiring
 * holds and serving the waitlist are added to `runOnce` in Phase 4.
 */
@Injectable()
export class WorkerRunner implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly logger = new Logger(WorkerRunner.name);
  private readonly stopping = new AbortController();
  private loop: Promise<void> = Promise.resolve();

  constructor(
    private readonly config: WorkerConfig,
    private readonly database: Database,
  ) {}

  onApplicationBootstrap(): void {
    this.loop = this.run();
    this.logger.log('Started');
  }

  /** Runs before connections close, so work in progress can finish. */
  async beforeApplicationShutdown(): Promise<void> {
    this.stopping.abort();
    await this.loop;
    this.logger.log('Stopped');
  }

  private async run(): Promise<void> {
    const { signal } = this.stopping;
    while (!signal.aborted) {
      try {
        await this.runOnce();
        await writeFile(this.config.values.WORKER_HEARTBEAT_FILE, new Date().toISOString());
      } catch (error) {
        this.logger.error(`Will retry: ${error instanceof Error ? error.message : String(error)}`);
      }
      await sleep(this.config.values.WORKER_POLL_INTERVAL_MS, undefined, { signal }).catch(() => {
        // Aborted while waiting: the loop condition ends the loop.
      });
    }
  }

  private async runOnce(): Promise<void> {
    await sql`SELECT 1`.execute(this.database);
  }
}
