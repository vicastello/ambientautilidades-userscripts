/**
 * DB client — dual driver.
 *
 * Em local dev (DATABASE_URL aponta pra postgres://localhost ou similar):
 *   usa `pg.Pool` + `drizzle-orm/node-postgres`. Compatível com Postgres local.
 *
 * Em prod / serverless (DATABASE_URL aponta pra *.neon.tech):
 *   usa `@neondatabase/serverless` (HTTP) + `drizzle-orm/neon-http`.
 *   Não há connection pool — cada query vira HTTP request, perfeito pra Vercel
 *   functions sem warm state. Latência menor, sem exhaustion de pool.
 *
 * A interface exportada (`db`, `ping`, `pool`) é estável independente do driver.
 */

import { isProd } from '../env.js';
import { env } from '../env.js';
import * as schema from './schema.js';

type DrizzleDb = {
  // Apenas o método que precisamos pra ping; o resto vem via index signature.
  execute: (...args: unknown[]) => Promise<unknown>;
} & Record<string, unknown>;

interface DbBundle {
  db: DrizzleDb;
  // `pool.end()` é no-op no driver HTTP — só relevante pro pg.Pool em dev.
  pool: { end?: () => Promise<void> };
  driver: 'neon-http' | 'pg-pool';
}

function detectDriver(url: string): 'neon-http' | 'pg-pool' {
  if (/neon\.tech|pooler\.supabase\.com/.test(url)) return 'neon-http';
  if (process.env.VERCEL === '1') return 'neon-http';
  return 'pg-pool';
}

function shouldUseSsl(url: string): boolean {
  if (url.includes('sslmode=require')) return true;
  if (url.includes('localhost') || url.includes('127.0.0.1')) return false;
  return isProd;
}

async function buildBundle(): Promise<DbBundle> {
  const driver = detectDriver(env.DATABASE_URL);

  if (driver === 'neon-http') {
    // Usar Neon serverless POOL (WebSocket) em vez de HTTP — HTTP driver
    // não suporta `db.transaction(...)` que o chat.ts usa pra inserir
    // mensagens + debitar créditos atomicamente.
    const [{ Pool, neonConfig }, { drizzle }] = await Promise.all([
      import('@neondatabase/serverless'),
      import('drizzle-orm/neon-serverless'),
    ]);
    // Necessário em Node 20+ (serverless funcs) — Neon SDK normalmente
    // detecta runtime, mas seta explicitamente pra evitar surpresa.
    if (typeof process !== 'undefined' && process.versions?.node) {
      const ws = (await import('ws')).default;
      (neonConfig as { webSocketConstructor?: unknown }).webSocketConstructor = ws;
    }
    const pool = new Pool({ connectionString: env.DATABASE_URL });
    const drizzleDb = drizzle(pool, { schema }) as unknown as DrizzleDb;
    return {
      db: drizzleDb,
      pool: { end: () => pool.end() },
      driver,
    };
  }

  const [{ default: pg }, { drizzle }] = await Promise.all([
    import('pg'),
    import('drizzle-orm/node-postgres'),
  ]);
  const { Pool } = pg;
  const pool = new Pool({
    connectionString: env.DATABASE_URL,
    ssl: shouldUseSsl(env.DATABASE_URL) ? { rejectUnauthorized: false } : undefined,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  });
  const drizzleDb = drizzle(pool, { schema }) as unknown as DrizzleDb;
  return {
    db: drizzleDb,
    pool: { end: () => pool.end() },
    driver,
  };
}

const bundle = await buildBundle();

export const db = bundle.db as unknown as ReturnType<
  typeof import('drizzle-orm/node-postgres').drizzle<typeof schema>
>;
export const pool = bundle.pool;

export type DB = typeof db;
export type DBSchema = typeof schema;

export async function ping(): Promise<boolean> {
  try {
    // SELECT 1 — funciona idêntico nos dois drivers via tag `sql`.
    const { sql } = await import('drizzle-orm');
    await db.execute(sql`SELECT 1`);
    return true;
  } catch {
    return false;
  }
}
