import { Controller, Get } from '@nestjs/common';
import type { HealthResponse } from '@seat-booking/contracts';
import { HealthService } from './health.service.js';

@Controller('health')
export class HealthController {
  constructor(private readonly health: HealthService) {}

  /** Always 200, as the assignment specifies. Read the body for the state of each dependency. */
  @Get()
  check(): Promise<HealthResponse> {
    return this.health.check();
  }
}
