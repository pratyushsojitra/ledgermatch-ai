import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadConfig } from '@ledgermatch/config';
import { createPgPool } from '@ledgermatch/infrastructure';
import { buildApiApp } from './app.js';

const rootEnv = resolve(import.meta.dirname, '../../../.env');
if (existsSync(rootEnv)) {
  process.loadEnvFile(rootEnv);
}

const cfg = loadConfig();

const pool = createPgPool(cfg.DATABASE_URL, {
  max: cfg.PG_POOL_MAX,
  sslMode: cfg.PG_SSL,
  statementTimeoutMs: cfg.STATEMENT_TIMEOUT_MS,
  idleInTransactionSessionTimeoutMs: cfg.IDLE_IN_TRANSACTION_SESSION_TIMEOUT_MS,
});

const app = await buildApiApp({
  pool,
  jwtSecret: cfg.JWT_SECRET,
  webOrigin: cfg.WEB_ORIGIN,
  nodeEnv: cfg.NODE_ENV,
  trustProxy: cfg.TRUST_PROXY,
  encryptionKeyBase64: cfg.TOKEN_ENCRYPTION_KEY_BASE64,
  encryptionKeyVersion: cfg.TOKEN_ENCRYPTION_KEY_VERSION,
  ...(cfg.GOOGLE_CLIENT_ID !== undefined ? { googleClientId: cfg.GOOGLE_CLIENT_ID } : {}),
  ...(cfg.GOOGLE_CLIENT_SECRET !== undefined ? { googleClientSecret: cfg.GOOGLE_CLIENT_SECRET } : {}),
  ...(cfg.GOOGLE_REDIRECT_URI !== undefined ? { googleRedirectUri: cfg.GOOGLE_REDIRECT_URI } : {}),
});

const port = Number(process.env.PORT ?? 4000);
app.listen({ port, host: '0.0.0.0' }).catch((err) => {
  app.log.error(err);
  process.exit(1);
});
