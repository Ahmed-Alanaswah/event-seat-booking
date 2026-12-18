import { Module } from '@nestjs/common';
import { IdempotentExecutor } from '../../platform/idempotency/idempotency.js';
import { HoldRateLimiter } from '../../platform/rate-limit/hold-rate-limiter.js';
import { HoldExpiry } from './hold-expiry.js';
import { HoldsController } from './holds.controller.js';
import { HoldsService } from './holds.service.js';

@Module({
  controllers: [HoldsController],
  providers: [HoldsService, HoldExpiry, IdempotentExecutor, HoldRateLimiter],
  exports: [HoldExpiry],
})
export class HoldsModule {}
