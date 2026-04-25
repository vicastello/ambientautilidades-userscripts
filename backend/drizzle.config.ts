import 'dotenv/config';
import { defineConfig } from 'drizzle-kit';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  // drizzle-kit will read this at CLI time. Fall back so `db:generate`
  // (no DB needed) works without a configured connection string.
  // Migrate / push will still fail loudly without a real URL.
  // eslint-disable-next-line no-console
  console.warn('[drizzle] DATABASE_URL is not set — only generate works offline');
}

export default defineConfig({
  schema: './src/db/schema.ts',
  out: './drizzle/migrations',
  dialect: 'postgresql',
  dbCredentials: {
    url: databaseUrl ?? 'postgres://postgres:postgres@localhost:5432/volt',
  },
  strict: true,
  verbose: true,
});
