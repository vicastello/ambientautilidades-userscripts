import 'dotenv/config';
import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'staging', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().positive().default(8787),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),

  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  SKIP_MIGRATE: z.coerce.boolean().default(false),

  JWT_SECRET: z.string().min(16, 'JWT_SECRET must be at least 16 chars'),
  JWT_REFRESH_SECRET: z.string().min(16, 'JWT_REFRESH_SECRET must be at least 16 chars'),
  JWT_ACCESS_TTL: z.string().default('15m'),
  JWT_REFRESH_TTL_DAYS: z.coerce.number().int().positive().default(90),

  // 64 hex chars (32 bytes) for AES-256-GCM.
  BYOK_ENCRYPTION_KEY: z.string().regex(/^[0-9a-fA-F]{64}$/, 'BYOK_ENCRYPTION_KEY must be 64 hex chars'),

  VOLT_OPENAI_KEY: z.string().optional().default(''),
  VOLT_OPENAI_MODEL: z.string().optional().default(''),
  VOLT_ANTHROPIC_KEY: z.string().optional().default(''),
  SIGNUP_FREE_CREDITS: z.coerce.number().int().nonnegative().default(50),

  STRIPE_SECRET_KEY: z.string().optional().default(''),
  STRIPE_WEBHOOK_SECRET: z.string().optional().default(''),
  STRIPE_PRICE_STARTER: z.string().optional().default(''),
  STRIPE_PRICE_PRO: z.string().optional().default(''),
  STRIPE_PRICE_SCALE: z.string().optional().default(''),
  STRIPE_LOOKUP_KEY_STARTER: z.string().default('volt_starter_monthly'),
  STRIPE_LOOKUP_KEY_PRO: z.string().default('volt_pro_monthly'),
  STRIPE_LOOKUP_KEY_SCALE: z.string().default('volt_scale_monthly'),

  RESEND_API_KEY: z.string().optional().default(''),
  RESEND_FROM: z.string().optional().default('Volt <no-reply@voltbr.com>'),
  ADMIN_FEEDBACK_EMAILS: z.string().optional().default(''),

  APP_URL: z.string().url().default('http://localhost:5173'),
  CORS_ORIGIN: z
    .string()
    .default('chrome-extension://*,http://localhost:5173,http://localhost:8787'),

  SENTRY_DSN: z.string().optional().default(''),
  SEED_ON_BOOT: z.coerce.boolean().default(false),

  /** Token compartilhado entre app.voltbr.com e api.voltbr.com pra rota /oauth/migrate
   *  importar usuários da DB principal. Sem isso, /oauth/migrate fica desabilitado. */
  VOLT_SERVICE_TOKEN: z.string().optional().default(''),
});

export type Env = z.infer<typeof envSchema>;

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  // Print every issue to stderr, then bail. This runs before pino is up.
  // eslint-disable-next-line no-console
  console.error('[env] invalid environment configuration:');
  for (const issue of parsed.error.issues) {
    // eslint-disable-next-line no-console
    console.error(`  - ${issue.path.join('.') || '_'}: ${issue.message}`);
  }
  process.exit(1);
}

export const env: Env = parsed.data;

/**
 * Hard-fail when required production envs are missing despite passing zod.
 * Used to keep dev permissive (placeholder Stripe / Resend) while enforcing
 * a real config in prod.
 */
export function assertProductionEnv(): void {
  if (env.NODE_ENV !== 'production') return;
  const required: Array<[keyof Env, string]> = [
    ['STRIPE_SECRET_KEY', 'Stripe billing requires STRIPE_SECRET_KEY'],
    ['STRIPE_WEBHOOK_SECRET', 'Stripe webhooks require STRIPE_WEBHOOK_SECRET'],
    ['VOLT_OPENAI_KEY', 'Volt-managed chat requires VOLT_OPENAI_KEY'],
    ['RESEND_API_KEY', 'Transactional email requires RESEND_API_KEY'],
  ];
  const missing = required.filter(([k]) => !env[k]);
  if (missing.length > 0) {
    // eslint-disable-next-line no-console
    console.error('[env] missing production secrets:');
    for (const [k, msg] of missing) {
      // eslint-disable-next-line no-console
      console.error(`  - ${String(k)}: ${msg}`);
    }
    process.exit(1);
  }
}

export const isProd = env.NODE_ENV === 'production';
export const isDev = env.NODE_ENV === 'development';
