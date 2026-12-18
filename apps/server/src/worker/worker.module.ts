import { Module, type DynamicModule } from '@nestjs/common';
import { HoldExpiry } from '../modules/holds/hold-expiry.js';
import { OfferAllocator } from '../modules/waitlist/offer-allocation.js';
import type { WorkerConfig } from '../platform/config/config.js';
import { IdempotencyCleanup } from '../platform/idempotency/idempotency-cleanup.js';
import { PlatformModule } from '../platform/platform.module.js';
import { WorkerRunner } from './worker-runner.js';

@Module({})
export class WorkerModule {
  static register(config: WorkerConfig): DynamicModule {
    return {
      module: WorkerModule,
      imports: [PlatformModule.forWorker(config)],
      providers: [WorkerRunner, HoldExpiry, OfferAllocator, IdempotencyCleanup],
    };
  }
}
