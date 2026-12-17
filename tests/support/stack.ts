import { Pool } from 'pg';

/** Addresses published by docker-compose.yml. */
export const PROXY_URL = 'http://localhost:8080';
export const API_INSTANCE_URLS = ['http://localhost:8081', 'http://localhost:8082'];
export const WEB_URL = 'http://localhost:3000';
export const DATABASE_URL = 'postgres://booking:booking@localhost:55432/booking';

export const DEMO_EVENT_ID = '5ea7b00c-2027-4620-a000-000000000001';

export const createPool = () => new Pool({ connectionString: DATABASE_URL });
