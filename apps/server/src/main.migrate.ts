import { createEvent } from './modules/events/create-event.js';
import { DEMO_EVENT } from './modules/events/demo-event.js';
import { loadConfig, migrateConfigSchema } from './platform/config/config.js';
import { Database } from './platform/database/database.js';
import { migrateToLatest } from './platform/database/migrate.js';

// Runs once before the API and the workers start, then exits.

const { DATABASE_URL } = loadConfig(migrateConfigSchema);
const db = new Database({
  url: DATABASE_URL,
  poolSize: 2,
  applicationName: 'migrate',
  lockTimeoutMs: 60_000,
});

try {
  const applied = await migrateToLatest(db);
  console.log(applied.length > 0 ? `Applied: ${applied.join(', ')}` : 'No pending migrations');

  const { created } = await createEvent(db, DEMO_EVENT);
  console.log(created ? `Created "${DEMO_EVENT.name}"` : `"${DEMO_EVENT.name}" already exists`);
} finally {
  await db.destroy();
}
