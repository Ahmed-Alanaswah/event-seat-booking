import 'reflect-metadata';
import { ConsoleLogger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { loadConfig, WorkerConfig, workerConfigSchema } from './platform/config/config.js';
import { WorkerModule } from './worker/worker.module.js';

const config = new WorkerConfig(loadConfig(workerConfigSchema));

const app = await NestFactory.createApplicationContext(WorkerModule.register(config), {
  logger: new ConsoleLogger({ prefix: config.values.INSTANCE_ID }),
});
app.enableShutdownHooks();
