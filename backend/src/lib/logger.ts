import pino, { type LoggerOptions } from 'pino';
import { env, isDev } from '../env.js';

/**
 * Pino logger configured for prod (JSON, redacted) and dev (pretty).
 * Redaction targets every field name we treat as sensitive at the edges.
 * Pino redact paths use lodash-style paths and support wildcards.
 */
const REDACT_PATHS = [
  'password',
  '*.password',
  'newPassword',
  '*.newPassword',
  'apiKey',
  '*.apiKey',
  'token',
  '*.token',
  'refreshToken',
  '*.refreshToken',
  'authorization',
  '*.authorization',
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  'byok_key_encrypted',
  'byok_key_iv',
  'byok_key_preview',
  'byokKey',
  '*.byokKey',
  'stripe_secret_key',
  'STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET',
  'JWT_SECRET',
  'JWT_REFRESH_SECRET',
  'BYOK_ENCRYPTION_KEY',
  'RESEND_API_KEY',
  'VOLT_OPENAI_KEY',
  'VOLT_ANTHROPIC_KEY',
];

const baseOptions: LoggerOptions = {
  level: env.LOG_LEVEL,
  base: { service: 'volt-api' },
  redact: {
    paths: REDACT_PATHS,
    censor: '[REDACTED]',
    remove: false,
  },
  timestamp: pino.stdTimeFunctions.isoTime,
};

export const logger = isDev
  ? pino({
      ...baseOptions,
      transport: {
        target: 'pino-pretty',
        options: {
          colorize: true,
          translateTime: 'SYS:HH:MM:ss',
          ignore: 'pid,hostname,service',
          singleLine: false,
        },
      },
    })
  : pino(baseOptions);

export type Logger = typeof logger;
