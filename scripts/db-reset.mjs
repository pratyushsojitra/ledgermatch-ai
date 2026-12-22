import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootEnv = resolve(__dirname, '../.env');
if (existsSync(rootEnv)) {
  process.loadEnvFile(rootEnv);
}

const dbUrl =
  process.env.MIGRATION_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgres://postgres:postgres@localhost:5432/ledgermatch';

const parsed = new URL(dbUrl);
const dbName = parsed.pathname.replace(/^\//, '');
if (!dbName || !/^[a-zA-Z0-9_]+$/.test(dbName)) {
  throw new Error(`Invalid database name: ${dbName}`);
}
parsed.pathname = '/postgres';

const admin = new pg.Client({ connectionString: parsed.toString() });
await admin.connect();
try {
  await admin.query(
    'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()',
    [dbName],
  );
  await admin.query(`DROP DATABASE IF EXISTS "${dbName}"`);
  await admin.query(`CREATE DATABASE "${dbName}"`);
} finally {
  await admin.end();
}

execFileSync(process.execPath, [resolve(__dirname, '../migrations/run-migrations.mjs')], {
  stdio: 'inherit',
});
