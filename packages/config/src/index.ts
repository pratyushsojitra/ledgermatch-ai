import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  DATABASE_URL: z.string().url(),
  MIGRATION_DATABASE_URL: z.string().url().optional(),
  JWT_SECRET: z.string().min(32),
  TOKEN_ENCRYPTION_KEY_BASE64: z.string().min(40),
  TOKEN_ENCRYPTION_KEY_VERSION: z.string().default('v1'),
  WEB_ORIGIN: z.string().url().default('http://localhost:3000'),
  TRUST_PROXY: z.string().default('false'),

  PG_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  PG_SSL: z.enum(['disable', 'require', 'verify-full']).default('disable'),
  STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(15000),
  IDLE_IN_TRANSACTION_SESSION_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(30000),

  ARTIFACT_STORE: z.enum(['local', 'r2']).default('local'),
  ARTIFACT_LOCAL_DIR: z.string().min(1).default('./.data/artifacts'),
  R2_ENDPOINT: z.string().optional(),
  R2_BUCKET: z.string().optional(),
  R2_ACCESS_KEY_ID: z.string().optional(),
  R2_SECRET_ACCESS_KEY: z.string().optional(),

  AI_PROVIDER: z.enum(['mock', 'openai', 'gemini']).default('mock'),
  OPENAI_API_KEY: z.string().optional(),
  OPENAI_EXTRACTION_MODEL: z.string().optional(),
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_EXTRACTION_MODEL: z.string().optional(),
  AI_ALLOW_FREE_TIER_IN_PROD: z.coerce.boolean().default(false),

  EMAIL_PROVIDER: z.enum(['console', 'resend']).default('console'),
  EMAIL_API_KEY: z.string().optional(),
  EMAIL_FROM: z.string().email().default('alerts@ledgermatch.local'),
  SUPPORT_EMAIL: z.string().email().default('support@ledgermatch.app'),

  QBO_CLIENT_ID: z.string().optional(),
  QBO_CLIENT_SECRET: z.string().optional(),
  QBO_REDIRECT_URI: z.string().optional(),
  QBO_WEBHOOK_VERIFIER_TOKEN: z.string().optional(),
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  GOOGLE_REDIRECT_URI: z.string().optional(),
  MAILTRAP_WEBHOOK_SECRET: z.string().optional(),
  DODO_WEBHOOK_SECRET: z.string().optional(),

  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(1),
  WORKER_MAX_RSS_MB: z.coerce.number().int().min(256).max(16384).default(1536),
  RETENTION_DAYS: z.coerce.number().int().min(7).max(3650).default(90),
});

export type AppConfig = z.infer<typeof envSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.parse(env);
  if (parsed.NODE_ENV === 'production') {
    if (
      parsed.JWT_SECRET.includes('replace_with') ||
      parsed.JWT_SECRET.includes('dev') ||
      parsed.TOKEN_ENCRYPTION_KEY_BASE64 === 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='
    ) {
      throw new Error('Weak or default JWT_SECRET / TOKEN_ENCRYPTION_KEY_BASE64 is forbidden in production');
    }
    if (parsed.AI_PROVIDER !== 'mock' && !parsed.AI_ALLOW_FREE_TIER_IN_PROD) {
      // Production financial data requires paid / zero-data-retention tier unless explicitly overridden
      if (parsed.GEMINI_API_KEY && parsed.GEMINI_API_KEY.startsWith('AIzaSy_FREE')) {
        throw new Error('Free-tier AI keys are forbidden in production');
      }
    }
    if (parsed.EMAIL_PROVIDER === 'console') {
      throw new Error('EMAIL_PROVIDER=console is forbidden in production (set EMAIL_PROVIDER=resend + EMAIL_API_KEY)');
    }
    if (parsed.EMAIL_PROVIDER === 'resend' && !parsed.EMAIL_API_KEY) {
      throw new Error('EMAIL_API_KEY is required when EMAIL_PROVIDER=resend');
    }
  }
  return parsed;
}
