import { DEMO_EVENT_ID } from '@seat-booking/contracts';
import { Redis } from 'ioredis';
import { Pool } from 'pg';

/** Addresses published by docker-compose.yml. */
export const PROXY_URL = 'http://localhost:8080';
export const API_INSTANCE_URLS = ['http://localhost:8081', 'http://localhost:8082'] as const;
export const WEB_URL = 'http://localhost:3000';
export const DATABASE_URL = 'postgres://booking:booking@localhost:55432/booking';
export const REDIS_URL = 'redis://localhost:56379';

export { DEMO_EVENT_ID };

export const createPool = () => new Pool({ connectionString: DATABASE_URL, max: 20 });
export const createRedis = () => new Redis(REDIS_URL);
