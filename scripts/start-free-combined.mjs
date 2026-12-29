#!/usr/bin/env node
/**
 * Free-tier combined runtime supervisor for Render Free Web Service (512 MB RAM).
 * Keeps 100% of API + Worker + DB Queue features active inside one web container.
 * Optional boot tasks:
 *   - AUTO_MIGRATE_ON_BOOT=true   -> runs migrations/run-migrations.mjs idempotently
 *   - AUTO_SEED_DEMO_ON_BOOT=true -> runs scripts/seed-demo.mjs idempotently (needs DEMO_EMAIL + DEMO_PASSWORD)
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const rootDir = resolve(import.meta.dirname, '..');
const rootEnv = resolve(rootDir, '.env');
if (existsSync(rootEnv)) {
  process.loadEnvFile(rootEnv);
}

if (process.env.AUTO_MIGRATE_ON_BOOT === 'true' && process.env.MIGRATION_DATABASE_URL) {
  console.log('[start:free] Running database migrations...');
  execFileSync(process.execPath, [resolve(rootDir, 'migrations/run-migrations.mjs')], {
    cwd: rootDir,
    stdio: 'inherit',
    env: process.env,
  });
}

if (
  process.env.AUTO_SEED_DEMO_ON_BOOT === 'true' &&
  process.env.DEMO_EMAIL &&
  process.env.DEMO_PASSWORD
) {
  console.log('[start:free] Seeding demo workspace idempotently...');
  execFileSync(process.execPath, [resolve(rootDir, 'scripts/seed-demo.mjs')], {
    cwd: rootDir,
    stdio: 'inherit',
    env: process.env,
  });
}

const apiEntry = resolve(rootDir, 'apps/api/dist/server.js');
const workerEntry = resolve(rootDir, 'apps/worker/dist/worker.js');

const apiProc = spawn(process.execPath, ['--max-old-space-size=256', apiEntry], {
  cwd: rootDir,
  stdio: 'inherit',
  env: process.env,
});

const workerProc = spawn(process.execPath, ['--max-old-space-size=192', workerEntry], {
  cwd: rootDir,
  stdio: 'inherit',
  env: {
    ...process.env,
    WORKER_MAX_RSS_MB: process.env.WORKER_MAX_RSS_MB || '400',
  },
});

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  apiProc.kill(signal);
  workerProc.kill(signal);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

apiProc.on('exit', (code) => {
  if (!shuttingDown) {
    console.error(`[start:free] API exited with code ${code}; stopping worker.`);
    shutdown('SIGTERM');
    process.exit(code ?? 1);
  }
});

workerProc.on('exit', (code) => {
  if (!shuttingDown) {
    console.error(`[start:free] Worker exited unexpectedly with code ${code}; shutting down.`);
    shutdown('SIGTERM');
    process.exit(code ?? 1);
  }
});
