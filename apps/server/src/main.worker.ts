import 'reflect-metadata';
import { ConsoleLogger, Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { loadConfig, WorkerConfig, workerConfigSchema } from './platform/config/config.js';
import { WorkerModule } from './worker/worker.module.js';

const config = new WorkerConfig(loadConfig(workerConfigSchema));

const app = await NestFactory.createApplicationContext(WorkerModule.register(config), {
  // One JSON object per line, so worker events can be filtered by field.
  logger: new ConsoleLogger({ json: true }),
});
app.enableShutdownHooks();

if (config.values.WORKER_FAULT_POINT) {
  new Logger('Worker').warn({
    event: 'fault_injection_enabled',
    instance: config.values.INSTANCE_ID,
    point: config.values.WORKER_FAULT_POINT,
    message: 'For tests only: this worker will stop at that point',
  });
}
