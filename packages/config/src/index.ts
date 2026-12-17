import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  JWT_SECRET: z.string().min(32),
  TOKEN_ENCRYPTION_KEY_BASE64: z.string().min(40),
  TOKEN_ENCRYPTION_KEY_VERSION: z.string().default('v1'),
  OPENAI_API_KEY: z.string().optional(),
  OPENAI_EXTRACTION_MODEL: z.string().default('gpt-6-luna'),
  QBO_WEBHOOK_VERIFIER_TOKEN: z.string().optional(),
  MAILTRAP_WEBHOOK_SECRET: z.string().optional(),
  DODO_WEBHOOK_SECRET: z.string().optional(),
});

export type AppConfig = z.infer<typeof envSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  return envSchema.parse(env);
}
