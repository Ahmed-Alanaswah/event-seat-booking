import { Global, Module, type DynamicModule, type OnApplicationShutdown } from '@nestjs/common';
import { ApiConfig, WorkerConfig } from './config/config.js';
import { Database } from './database/database.js';
import { TransactionRunner } from './database/transaction-runner.js';
import { RedisClient } from './redis/redis-client.js';
import { FaultInjector } from './testing/fault-injection.js';

class ConnectionCloser implements OnApplicationShutdown {
  constructor(
    private readonly database: Database,
    private readonly redis?: RedisClient,
  ) {}

  async onApplicationShutdown(): Promise<void> {
    this.redis?.disconnect();
    await this.database.destroy();
  }
}

/** Configuration and connections. The worker does not use Redis, so it does not connect to it. */
@Global()
@Module({})
export class PlatformModule {
  static forApi(config: ApiConfig): DynamicModule {
    const database = new Database({
      url: config.values.DATABASE_URL,
      poolSize: config.values.DATABASE_POOL_SIZE,
      applicationName: config.values.INSTANCE_ID,
      lockTimeoutMs: config.values.DATABASE_LOCK_TIMEOUT_MS,
    });
    const redis = new RedisClient(config.values.REDIS_URL);
    return {
      module: PlatformModule,
      providers: [
        { provide: ApiConfig, useValue: config },
        { provide: Database, useValue: database },
        { provide: RedisClient, useValue: redis },
        TransactionRunner,
        { provide: FaultInjector, useValue: new FaultInjector(undefined) },
        { provide: ConnectionCloser, useValue: new ConnectionCloser(database, redis) },
      ],
      exports: [ApiConfig, Database, RedisClient, TransactionRunner, FaultInjector],
    };
  }

  static forWorker(config: WorkerConfig): DynamicModule {
    const database = new Database({
      url: config.values.DATABASE_URL,
      poolSize: config.values.DATABASE_POOL_SIZE,
      applicationName: config.values.INSTANCE_ID,
      lockTimeoutMs: config.values.DATABASE_LOCK_TIMEOUT_MS,
    });
    return {
      module: PlatformModule,
      providers: [
        { provide: WorkerConfig, useValue: config },
        { provide: Database, useValue: database },
        TransactionRunner,
        {
          provide: FaultInjector,
          useValue: new FaultInjector(config.values.WORKER_FAULT_POINT),
        },
        { provide: ConnectionCloser, useValue: new ConnectionCloser(database) },
      ],
      exports: [WorkerConfig, Database, TransactionRunner, FaultInjector],
    };
  }
}
