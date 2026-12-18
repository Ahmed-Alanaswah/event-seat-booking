import 'reflect-metadata';
import { ConsoleLogger, Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { USER_ID_HEADER } from '@seat-booking/contracts';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import { ApiModule } from './api.module.js';
import { CREATE_HOLD_PATH } from './modules/holds/holds.controller.js';
import { ApiConfig, apiConfigSchema, loadConfig } from './platform/config/config.js';
import { ApiErrorFilter } from './platform/http/api-error.filter.js';
import { admitBeforeParsing, HoldRateLimiter } from './platform/rate-limit/hold-rate-limiter.js';

const config = new ApiConfig(loadConfig(apiConfigSchema));
const { INSTANCE_ID, PORT, CORS_ORIGIN } = config.values;

const app = await NestFactory.create<NestExpressApplication>(ApiModule.register(config), {
  logger: new ConsoleLogger({ prefix: INSTANCE_ID }),
  // Registered below, after the rate limiter: see admitBeforeParsing.
  bodyParser: false,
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
// Middleware runs in the order it is registered here.
app.use(admitBeforeParsing(app.get(HoldRateLimiter), CREATE_HOLD_PATH));
app.useBodyParser('json');
app.useBodyParser('urlencoded', { extended: true });
app.useGlobalFilters(new ApiErrorFilter());
app.enableShutdownHooks();

await app.listen(PORT);
new Logger('Api').log(`Listening on port ${PORT}`);
