import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { env, isProd } from '../env.js';
import * as schema from './schema.js';

const { Pool } = pg;

/**
 * Single Postgres pool for the lifetime of the process.
 * SSL only when on a managed provider (Render, RDS) — detected by DATABASE_URL
 * containing `sslmode=require` OR being prod. Local dev runs without SSL.
 */
function shouldUseSsl(url: string): boolean {
  if (url.includes('sslmode=require')) return true;
  if (url.includes('localhost') || url.includes('127.0.0.1')) return false;
  return isProd;
}

export const pool = new Pool({
  connectionString: env.DATABASE_URL,
  ssl: shouldUseSsl(env.DATABASE_URL) ? { rejectUnauthorized: false } : undefined,
  max: 10,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 10_000,
});

export const db = drizzle(pool, { schema });

export type DB = typeof db;
export type DBSchema = typeof schema;

export async function ping(): Promise<boolean> {
  try {
    await pool.query('SELECT 1');
    return true;
  } catch {
    return false;
  }
}
