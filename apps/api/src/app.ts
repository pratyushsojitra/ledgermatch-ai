import { createHash, timingSafeEqual } from 'node:crypto';
import { isAbsolute, resolve } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import type pg from 'pg';
import {
  checkPgHealth,
  createArtifactStore,
  GeminiInvoiceExtractor,
  OpenAiInvoiceExtractor,
  PgJobQueue,
  PostgresAuthRepository,
  PostgresIntegrationsRepository,
  PostgresReconciliationRepository,
  type ArtifactStore,
} from '@ledgermatch/infrastructure';
import { createEmailProviderFromEnv, type EmailProvider } from './auth/email-provider.js';
import { makeRequireAuth, makeRequireTotpStepUp } from './plugins/auth-guard.js';
import { registerErrorHandlers } from './plugins/error-handler.js';
import { registerAuthRoutes } from './routes/auth.routes.js';
import { registerIntegrationRoutes } from './routes/integrations.routes.js';
import { registerReconciliationRoutes } from './routes/reconciliation.routes.js';
import { registerWebhookRoutes } from './routes/webhook.routes.js';

export interface BuildApiAppDeps {
  pool: pg.Pool;
  jwtSecret: string;
  webOrigin: string;
  nodeEnv?: string;
  trustProxy?: string | boolean;
  encryptionKeyBase64: string;
  encryptionKeyVersion?: string;
  artifacts?: ArtifactStore;
  qboClientId?: string;
  qboClientSecret?: string;
  qboRedirectUri?: string;
  qboVerifierToken?: string;
  googleClientId?: string;
  googleClientSecret?: string;
  googleRedirectUri?: string;
  mailtrapSecret?: string;
  dodoSecret?: string;
  allowLegacySignedSessions?: boolean;
  emailProvider?: EmailProvider;
}

export async function buildApiApp(deps: BuildApiAppDeps): Promise<FastifyInstance> {
  const nodeEnv = deps.nodeEnv ?? process.env.NODE_ENV ?? 'development';
  const trustProxy = deps.trustProxy ?? false;
  const webOrigin = new URL(deps.webOrigin).origin;

  const app = Fastify({
    logger: nodeEnv !== 'test',
    trustProxy: trustProxy === 'true' ? true : trustProxy === 'false' ? false : trustProxy,
    bodyLimit: 1024 * 1024,
    routerOptions: {
      maxParamLength: 100,
      ignoreTrailingSlash: false,
    },
  });

  const authRepo = new PostgresAuthRepository(deps.pool);
  const reconciliationRepo = new PostgresReconciliationRepository(deps.pool);
  const integrationsRepo = new PostgresIntegrationsRepository(deps.pool);
  const jobQueue = new PgJobQueue(deps.pool);
  const rawArtifactDir = process.env.ARTIFACT_LOCAL_DIR ?? './.data/artifacts';
  const resolvedArtifactDir = isAbsolute(rawArtifactDir)
    ? rawArtifactDir
    : resolve(import.meta.dirname, '../../..', rawArtifactDir);
  const artifacts =
    deps.artifacts ??
    createArtifactStore({
      ARTIFACT_STORE: process.env.ARTIFACT_STORE ?? 'local',
      ARTIFACT_LOCAL_DIR: resolvedArtifactDir,
      R2_ENDPOINT: process.env.R2_ENDPOINT,
      R2_BUCKET: process.env.R2_BUCKET,
      R2_ACCESS_KEY_ID: process.env.R2_ACCESS_KEY_ID,
      R2_SECRET_ACCESS_KEY: process.env.R2_SECRET_ACCESS_KEY,
    });

  const geminiKey = process.env.GEMINI_API_KEY;
  const extractor = geminiKey
    ? new GeminiInvoiceExtractor({
        apiKey: geminiKey,
        model: process.env.GEMINI_EXTRACTION_MODEL ?? 'gemini-2.5-flash',
      })
    : new OpenAiInvoiceExtractor({
        ...(process.env.OPENAI_API_KEY !== undefined ? { apiKey: process.env.OPENAI_API_KEY } : {}),
        model: process.env.OPENAI_EXTRACTION_MODEL ?? 'gpt-4o-mini',
      });

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:'],
        connectSrc: ["'self'", webOrigin],
        frameAncestors: ["'none'"],
      },
    },
  });
  await app.register(cors, { origin: webOrigin, credentials: true });
  await app.register(rateLimit, { max: 120, timeWindow: '1 minute' });
  await app.register(cookie);
  await app.register(multipart, { limits: { fileSize: 15 * 1024 * 1024, files: 1 } });

  registerErrorHandlers(app);

  // Preserve raw body for cryptographic webhook signature verification
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_req, body, done) => {
    done(null, body);
  });

  app.get('/health', async () => {
    const db = await checkPgHealth(deps.pool);
    return { status: 'ok', service: 'ledgermatch-api', db };
  });

  app.get('/metrics', async (req, reply) => {
    const metricsToken = process.env.METRICS_TOKEN;
    if (metricsToken) {
      const auth = req.headers.authorization ?? '';
      const prefix = 'Bearer ';
      const da = createHash('sha256').update(auth.startsWith(prefix) ? auth.slice(prefix.length) : '', 'utf8').digest();
      const db = createHash('sha256').update(metricsToken, 'utf8').digest();
      if (!auth.startsWith(prefix) || !timingSafeEqual(da, db)) {
        return reply.code(401).send({ error: 'UNAUTHORIZED_METRICS' });
      }
    } else if (nodeEnv === 'production') {
      return reply.code(404).send();
    }

    const res = await deps.pool
      .query<{ depth: string; oldest_age_sec: string }>(
        `SELECT count(*)::text AS depth,
                COALESCE(EXTRACT(EPOCH FROM (now() - min(available_at))), 0)::int::text AS oldest_age_sec
         FROM jobs WHERE status = 'queued'`,
      )
      .catch(() => ({ rows: [{ depth: '0', oldest_age_sec: '0' }] }));
    const depth = Number(res.rows[0]?.depth ?? '0');
    const oldestAgeSec = Number(res.rows[0]?.oldest_age_sec ?? '0');
    reply.header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
    return (
      [
        '# HELP ledgermatch_queue_depth Number of queued jobs',
        '# TYPE ledgermatch_queue_depth gauge',
        `ledgermatch_queue_depth ${depth}`,
        '# HELP ledgermatch_oldest_queued_job_age_seconds Age of oldest queued job in seconds',
        '# TYPE ledgermatch_oldest_queued_job_age_seconds gauge',
        `ledgermatch_oldest_queued_job_age_seconds ${oldestAgeSec}`,
      ].join('\n') + '\n'
    );
  });

  const requireAuth = makeRequireAuth(deps.jwtSecret, {
    pool: deps.pool,
    webOrigin,
    nodeEnv,
    ...(deps.allowLegacySignedSessions !== undefined
      ? { allowLegacySignedSessions: deps.allowLegacySignedSessions }
      : {}),
  });
  const requireTotpStepUp = makeRequireTotpStepUp(deps.pool, deps.encryptionKeyBase64);

  const resolvedEmailProvider = deps.emailProvider ?? createEmailProviderFromEnv();

  await registerAuthRoutes(app, {
    pool: deps.pool,
    authRepo,
    jwtSecret: deps.jwtSecret,
    webOrigin,
    nodeEnv,
    encryptionKeyBase64: deps.encryptionKeyBase64,
    encryptionKeyVersion: deps.encryptionKeyVersion ?? process.env.TOKEN_ENCRYPTION_KEY_VERSION ?? 'v1',
    emailProvider: resolvedEmailProvider,
    requireAuth,
    googleClientId: deps.googleClientId ?? process.env.GOOGLE_CLIENT_ID ?? '',
    googleClientSecret: deps.googleClientSecret ?? process.env.GOOGLE_CLIENT_SECRET ?? '',
    googleRedirectUri:
      deps.googleRedirectUri ?? process.env.GOOGLE_REDIRECT_URI ?? `${webOrigin}/v1/auth/google/callback`,
  });

  await registerReconciliationRoutes(app, {
    pool: deps.pool,
    repo: reconciliationRepo,
    extractor,
    artifacts,
    jobQueue,
    requireAuth,
    requireTotpStepUp,
    emailProvider: resolvedEmailProvider,
    consumeUploadQuota: (tenantId) => integrationsRepo.consumeUploadQuota(tenantId),
  });

  await registerIntegrationRoutes(app, {
    pool: deps.pool,
    integrationsRepo,
    jwtSecret: deps.jwtSecret,
    requireAuth,
    requireTotpStepUp,
    qboClientId: deps.qboClientId ?? process.env.QBO_CLIENT_ID ?? '',
    qboClientSecret: deps.qboClientSecret ?? process.env.QBO_CLIENT_SECRET ?? '',
    qboRedirectUri:
      deps.qboRedirectUri ?? process.env.QBO_REDIRECT_URI ?? 'http://localhost:4000/v1/qbo/callback',
    encryptionKeyBase64: deps.encryptionKeyBase64,
    encryptionKeyVersion: deps.encryptionKeyVersion ?? process.env.TOKEN_ENCRYPTION_KEY_VERSION ?? 'v1',
  });

  // Register webhooks in an isolated Fastify plugin scope (cryptographically signed, not cookie/CSRF authenticated)
  await app.register(async (webhookApp) => {
    await registerWebhookRoutes(webhookApp, {
      integrationsRepo,
      qboVerifierToken: deps.qboVerifierToken ?? process.env.QBO_WEBHOOK_VERIFIER_TOKEN ?? '',
      mailtrapSecret: deps.mailtrapSecret ?? process.env.MAILTRAP_WEBHOOK_SECRET ?? '',
      dodoSecret: deps.dodoSecret ?? process.env.DODO_WEBHOOK_SECRET ?? '',
    });
  });

  return app;
}
