import { Injectable } from '@nestjs/common';
import type { DependencyStatus, HealthResponse } from '@seat-booking/contracts';
import { sql } from 'kysely';
import { ApiConfig } from '../../platform/config/config.js';
import { Database } from '../../platform/database/database.js';
import { RedisClient } from '../../platform/redis/redis-client.js';

const CHECK_TIMEOUT_MS = 1_000;

@Injectable()
export class HealthService {
  constructor(
    private readonly config: ApiConfig,
    private readonly database: Database,
    private readonly redis: RedisClient,
  ) {}

  async check(): Promise<HealthResponse> {
    const [database, redis] = await Promise.all([
      statusOf(sql`SELECT 1`.execute(this.database)),
      statusOf(this.redis.ping()),
    ]);
    return {
      status: database === 'up' && redis === 'up' ? 'ok' : 'degraded',
      database,
      redis,
      instance: this.config.values.INSTANCE_ID,
    };
  }
}

async function statusOf(check: Promise<unknown>): Promise<DependencyStatus> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('Health check timed out')), CHECK_TIMEOUT_MS);
  });
  try {
    await Promise.race([check, timeout]);
    return 'up';
  } catch {
    return 'down';
  } finally {
    clearTimeout(timer);
  }
}
