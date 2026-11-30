import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema.ts';

declare global {
  var _postgresPool: Pool | undefined;
}

const TRANSIENT_SQL_CODES = new Set([
  '57P01',
  '57P02',
  '57P03',
  '08000',
  '08003',
  '08006',
  'ECONNRESET',
  'EPIPE',
  'ETIMEDOUT',
]);

function isTransientSqlDisconnect(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { message?: string; code?: string };
  const msg = String(e.message || '');
  const code = String(e.code || '');
  return (
    TRANSIENT_SQL_CODES.has(code) ||
    /connection terminated unexpectedly/i.test(msg) ||
    /econnreset|broken pipe|socket hang up|connection ended/i.test(msg)
  );
}

export const createPool = () => {
  if (!global._postgresPool) {
    const pool = new Pool({
      host: process.env.SQL_HOST,
      user: process.env.SQL_USER,
      password: process.env.SQL_PASSWORD,
      database: process.env.SQL_DB_NAME,
      max: 10,
      idleTimeoutMillis: 10000,
      connectionTimeoutMillis: 20000,
      keepAlive: true,
      keepAliveInitialDelayMillis: 5000,
      allowExitOnIdle: false,
    });

    pool.on('error', (err) => {
      // pg-pool automatically evicts dead idle clients; avoid dumping raw client/socket objects on expected idle resets
      if (!isTransientSqlDisconnect(err)) {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn('SQL pool idle client warning:', msg);
      }
    });

    const originalQuery = pool.query.bind(pool) as (...args: unknown[]) => unknown;
    (pool as unknown as { query: (...args: unknown[]) => unknown }).query = (
      ...args: unknown[]
    ) => {
      const hasCallback = typeof args[args.length - 1] === 'function';
      if (hasCallback) {
        return originalQuery(...args);
      }
      return (originalQuery(...args) as Promise<unknown>).catch(async (err: unknown) => {
        if (!isTransientSqlDisconnect(err)) {
          throw err;
        }
        await new Promise((resolve) => setTimeout(resolve, 150));
        return originalQuery(...args);
      });
    };

    global._postgresPool = pool;
  }
  return global._postgresPool;
};

const pool = createPool();

export const db = drizzle(pool, { schema });
