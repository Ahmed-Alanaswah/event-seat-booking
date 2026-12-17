import 'reflect-metadata';
import { ConsoleLogger, Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { USER_ID_HEADER } from '@seat-booking/contracts';
import type { NextFunction, Request, Response } from 'express';
import { ApiModule } from './api.module.js';
import { ApiConfig, apiConfigSchema, loadConfig } from './platform/config/config.js';
import { ApiErrorFilter } from './platform/http/api-error.filter.js';

const config = new ApiConfig(loadConfig(apiConfigSchema));
const { INSTANCE_ID, PORT, CORS_ORIGIN } = config.values;

const app = await NestFactory.create(ApiModule.register(config), {
  logger: new ConsoleLogger({ prefix: INSTANCE_ID }),
});

// Shows which instance answered, so tests can prove that both took part.
app.use((_request: Request, response: Response, next: NextFunction) => {
  response.setHeader('X-Instance-Id', INSTANCE_ID);
  next();
});
app.enableCors({
  origin: CORS_ORIGIN,
  methods: ['GET', 'POST', 'DELETE'],
  allowedHeaders: ['Content-Type', USER_ID_HEADER, 'Idempotency-Key'],
  exposedHeaders: ['Retry-After'],
  maxAge: 600,
});
app.useGlobalFilters(new ApiErrorFilter());
app.enableShutdownHooks();

await app.listen(PORT);
new Logger('Api').log(`Listening on port ${PORT}`);
