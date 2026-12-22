import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { Pool } from 'pg';

export interface DbExecutor {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

export interface DbClient extends DbExecutor {
  transaction<T>(work: (tx: DbExecutor) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === '23505';
}

const __dirname = dirname(fileURLToPath(import.meta.url));
const SCHEMA_SQL = readFileSync(join(__dirname, 'schema.sql'), 'utf-8');

export async function createDbClient(databaseUrl?: string): Promise<DbClient> {
  if (databaseUrl) {
    const pool = new Pool({ connectionString: databaseUrl });
    await pool.query(SCHEMA_SQL);
    return {
      async query<T = Record<string, unknown>>(sql: string, params?: unknown[]) {
        const res = await pool.query(sql, params);
        return { rows: res.rows as T[] };
      },
      async transaction<T>(work: (tx: DbExecutor) => Promise<T>) {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          const result = await work({
            async query<R>(sql: string, params?: unknown[]) {
              const res = await client.query(sql, params);
              return { rows: res.rows as R[] };
            },
          });
          await client.query('COMMIT');
          return result;
        } catch (error) {
          await client.query('ROLLBACK');
          throw error;
        } finally {
          client.release();
        }
      },
      async close() {
        await pool.end();
      },
    };
  }

  const pglite = new PGlite();
  await pglite.exec(SCHEMA_SQL);
  return {
    async query<T = Record<string, unknown>>(sql: string, params?: unknown[]) {
      const res = await pglite.query<T>(sql, params);
      return { rows: res.rows };
    },
    transaction<T>(work: (tx: DbExecutor) => Promise<T>) {
      return pglite.transaction(async (tx) => work(tx));
    },
    async close() {
      await pglite.close();
    },
  };
}
