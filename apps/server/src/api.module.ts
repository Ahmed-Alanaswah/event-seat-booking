import { Module, type DynamicModule } from '@nestjs/common';
import { HealthModule } from './modules/health/health.module.js';
import type { ApiConfig } from './platform/config/config.js';
import { PlatformModule } from './platform/platform.module.js';

@Module({})
export class ApiModule {
  static register(config: ApiConfig): DynamicModule {
    return { module: ApiModule, imports: [PlatformModule.forApi(config), HealthModule] };
  }
}
