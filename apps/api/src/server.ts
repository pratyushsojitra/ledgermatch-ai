import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import {
  checkPgHealth,
  createPgPool,
  GeminiInvoiceExtractor,
  OpenAiInvoiceExtractor,
  PostgresAuthRepository,
  PostgresIntegrationsRepository,
  PostgresReconciliationRepository,
} from '@ledgermatch/infrastructure';
import { registerErrorHandlers } from './plugins/error-handler.js';
import { registerAuthRoutes } from './routes/auth.routes.js';
import { registerIntegrationRoutes } from './routes/integrations.routes.js';
import { registerReconciliationRoutes } from './routes/reconciliation.routes.js';
import { registerWebhookRoutes } from './routes/webhook.routes.js';

const rootEnv = resolve(import.meta.dirname, '../../../.env');
if (existsSync(rootEnv)) {
  process.loadEnvFile(rootEnv);
}

const app = Fastify({
  logger: true,
  bodyLimit: 1024 * 1024,
  routerOptions: {
    maxParamLength: 100,
    ignoreTrailingSlash: false,
  },
});

const JWT_SECRET = process.env.JWT_SECRET ?? 'dev_only_secret_replace_with_32_plus_chars_in_prod';
const WEB_ORIGIN = process.env.WEB_ORIGIN ?? 'http://localhost:3000';
const DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/ledgermatch';

const pool = createPgPool(DATABASE_URL);
const authRepo = new PostgresAuthRepository(pool);
const reconciliationRepo = new PostgresReconciliationRepository(pool);
const integrationsRepo = new PostgresIntegrationsRepository(pool);
const geminiKey = process.env.GEMINI_API_KEY;
const extractor = geminiKey
  ? new GeminiInvoiceExtractor({
      apiKey: geminiKey,
      model: process.env.GEMINI_EXTRACTION_MODEL ?? 'gemini-3.5-flash-lite',
    })
  : new OpenAiInvoiceExtractor({
      ...(process.env.OPENAI_API_KEY !== undefined ? { apiKey: process.env.OPENAI_API_KEY } : {}),
      model: process.env.OPENAI_EXTRACTION_MODEL ?? 'gpt-6-luna',
    });

await app.register(helmet, { contentSecurityPolicy: false });
await app.register(cors, { origin: WEB_ORIGIN, credentials: true });
await app.register(rateLimit, { max: 120, timeWindow: '1 minute' });
await app.register(cookie);
await app.register(multipart, { limits: { fileSize: 15 * 1024 * 1024, files: 1 } });

registerErrorHandlers(app);

// Preserve raw body for cryptographic webhook signature verification
app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_req, body, done) => {
  done(null, body);
});

app.get('/health', async () => {
  const db = await checkPgHealth(pool);
  return { status: 'ok', service: 'ledgermatch-api', db };
});

await registerAuthRoutes(app, { authRepo, jwtSecret: JWT_SECRET });
await registerReconciliationRoutes(app, {
  repo: reconciliationRepo,
  extractor,
  jwtSecret: JWT_SECRET,
});
await registerIntegrationRoutes(app, {
  integrationsRepo,
  jwtSecret: JWT_SECRET,
  qboClientId: process.env.QBO_CLIENT_ID ?? '',
  qboRedirectUri: process.env.QBO_REDIRECT_URI ?? 'http://localhost:4000/v1/qbo/callback',
});
await registerWebhookRoutes(app, {
  integrationsRepo,
  qboVerifierToken: process.env.QBO_WEBHOOK_VERIFIER_TOKEN ?? '',
  mailtrapSecret: process.env.MAILTRAP_WEBHOOK_SECRET ?? '',
  dodoSecret: process.env.DODO_WEBHOOK_SECRET ?? '',
});

const port = Number(process.env.PORT ?? 4000);
app.listen({ port, host: '0.0.0.0' }).catch((err) => {
  app.log.error(err);
  process.exit(1);
});
