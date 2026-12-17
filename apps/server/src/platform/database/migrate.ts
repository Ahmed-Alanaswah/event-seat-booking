import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { sql } from 'kysely';
import { Migrator, type Migration, type MigrationProvider } from 'kysely/migration';
import type { Database } from './database.js';

const MIGRATIONS_DIRECTORY = path.resolve(import.meta.dirname, '../../../migrations');

class SqlFileProvider implements MigrationProvider {
  async getMigrations(): Promise<Record<string, Migration>> {
    const files = (await readdir(MIGRATIONS_DIRECTORY)).filter((file) => file.endsWith('.sql'));
    const migrations = await Promise.all(
      files.map(async (file) => {
        const statements = await readFile(path.join(MIGRATIONS_DIRECTORY, file), 'utf8');
        const migration: Migration = {
          up: async (db) => void (await sql.raw(statements).execute(db)),
        };
        return [path.basename(file, '.sql'), migration] as const;
      }),
    );
    return Object.fromEntries(migrations);
  }
}

/**
 * Applies pending migrations in one transaction and returns their names. The migrator takes a
 * database lock, so two runs at the same time are safe.
 */
export async function migrateToLatest(db: Database): Promise<string[]> {
  const migrator = new Migrator({ db, provider: new SqlFileProvider() });
  const { error, results = [] } = await migrator.migrateToLatest();
  if (error) {
    const failed = results.find((result) => result.status === 'Error');
    throw new Error(`Migration ${failed?.migrationName ?? ''} failed`, { cause: error });
  }
  return results.map((result) => result.migrationName);
}
