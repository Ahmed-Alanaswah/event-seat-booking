import { z } from 'zod';
import { FAULT_POINTS } from '../testing/fault-injection.js';

const port = z.coerce.number().int().min(1).max(65535);
const postgresUrl = z.url({ protocol: /^postgres(ql)?$/ });

export const migrateConfigSchema = z.object({
  DATABASE_URL: postgresUrl,
});

export const workerConfigSchema = z.object({
  DATABASE_URL: postgresUrl,
  DATABASE_POOL_SIZE: z.coerce.number().int().min(1).default(5),
  DATABASE_LOCK_TIMEOUT_MS: z.coerce.number().int().min(100).default(2_000),
  INSTANCE_ID: z.string().min(1),
  /** Touched after every successful loop. The container health check reads its age. */
  WORKER_HEARTBEAT_FILE: z.string().min(1),
  WORKER_POLL_INTERVAL_MS: z.coerce.number().int().min(50).default(250),
  /** How often expired idempotency keys are deleted. Tests shorten it on a test-only worker. */
  WORKER_CLEANUP_INTERVAL_MS: z.coerce.number().int().min(100).default(60_000),
  /** Tests only: see platform/testing/fault-injection.ts. Empty means none. */
  WORKER_FAULT_POINT: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.enum(FAULT_POINTS).optional(),
  ),
});

export const apiConfigSchema = z.object({
  PORT: port.default(3000),
  DATABASE_URL: postgresUrl,
  DATABASE_POOL_SIZE: z.coerce.number().int().min(1).default(20),
  DATABASE_LOCK_TIMEOUT_MS: z.coerce.number().int().min(100).default(2_000),
  REDIS_URL: z.url({ protocol: /^rediss?$/ }),
  INSTANCE_ID: z.string().min(1),
  CORS_ORIGIN: z.url(),
});

/** Reads and validates the environment, so a bad value stops the process at startup. */
export function loadConfig<Schema extends z.ZodType>(
  schema: Schema,
  env: NodeJS.ProcessEnv = process.env,
): z.output<Schema> {
  const result = schema.safeParse(env);
  if (!result.success) {
    // Names and reasons only: values may contain credentials.
    throw new Error(`Invalid environment:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}

export class WorkerConfig {
  constructor(readonly values: z.output<typeof workerConfigSchema>) {}
}

export class ApiConfig {
  constructor(readonly values: z.output<typeof apiConfigSchema>) {}
}
