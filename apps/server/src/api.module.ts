import { Module, type DynamicModule } from '@nestjs/common';
import { EventsModule } from './modules/events/events.module.js';
import { HealthModule } from './modules/health/health.module.js';
import { HoldsModule } from './modules/holds/holds.module.js';
import { ProfileModule } from './modules/profile/profile.module.js';
import { WaitlistModule } from './modules/waitlist/waitlist.module.js';
import type { ApiConfig } from './platform/config/config.js';
import { PlatformModule } from './platform/platform.module.js';

@Module({})
export class ApiModule {
  static register(config: ApiConfig): DynamicModule {
    return {
      module: ApiModule,
      imports: [
        PlatformModule.forApi(config),
        HealthModule,
        EventsModule,
        HoldsModule,
        ProfileModule,
        WaitlistModule,
      ],
    };
  }
}
