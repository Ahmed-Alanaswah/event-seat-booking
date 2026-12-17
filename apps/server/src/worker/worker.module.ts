import { Module, type DynamicModule } from '@nestjs/common';
import type { WorkerConfig } from '../platform/config/config.js';
import { PlatformModule } from '../platform/platform.module.js';
import { WorkerRunner } from './worker-runner.js';

@Module({})
export class WorkerModule {
  static register(config: WorkerConfig): DynamicModule {
    return {
      module: WorkerModule,
      imports: [PlatformModule.forWorker(config)],
      providers: [WorkerRunner],
    };
  }
}
