import 'reflect-metadata';
import { ConsoleLogger, Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { loadConfig, WorkerConfig, workerConfigSchema } from './platform/config/config.js';
import { WorkerModule } from './worker/worker.module.js';

const config = new WorkerConfig(loadConfig(workerConfigSchema));

const app = await NestFactory.createApplicationContext(WorkerModule.register(config), {
  logger: new ConsoleLogger({ prefix: config.values.INSTANCE_ID }),
});
app.enableShutdownHooks();

if (config.values.WORKER_FAULT_POINT) {
  new Logger('Worker').warn(
    `Fault injection is on (${config.values.WORKER_FAULT_POINT}). For tests only: this worker will stop there.`,
  );
}
