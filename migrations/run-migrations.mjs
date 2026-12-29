import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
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

function makeClientConfig(connectionString) {
  const sslMode = process.env.PG_SSL || '';
  const needsSsl =
    sslMode === 'require' ||
    sslMode === 'verify-full' ||
    connectionString.includes('sslmode=require') ||
    connectionString.includes('sslmode=verify-full');
  if (!needsSsl) return { connectionString };
  return {
    connectionString,
    ssl: { rejectUnauthorized: sslMode === 'verify-full' },
  };
}

async function ensureDatabaseExists(targetUrl) {
  // Try connecting directly to target DB first (standard on Neon, Supabase, and Render Postgres).
  const directClient = new pg.Client(makeClientConfig(targetUrl));
  try {
    await directClient.connect();
    await directClient.query('SELECT 1');
    await directClient.end();
    return;
  } catch (err) {
    await directClient.end().catch(() => {});
    if (err?.code !== '3D000') {
      throw err;
    }
  }

  const parsed = new URL(targetUrl);
  const dbName = parsed.pathname.replace(/^\//, '');
  if (!dbName || !/^[a-zA-Z0-9_]+$/.test(dbName)) return;

  parsed.pathname = '/postgres';
  const adminClient = new pg.Client(makeClientConfig(parsed.toString()));
  await adminClient.connect();
  const exists = await adminClient.query('SELECT 1 FROM pg_database WHERE datname = $1', [dbName]);
  if (exists.rowCount === 0) {
    console.log(`Creating database "${dbName}"...`);
    await adminClient.query(`CREATE DATABASE "${dbName}"`);
  }
  await adminClient.end();
}

async function ensureRolesExist(client) {
  const isProd = process.env.NODE_ENV === 'production';
  const appPw = process.env.LEDGERMATCH_APP_PASSWORD || (isProd ? '' : 'ledgermatch_dev_pw');
  const whPw = process.env.LEDGERMATCH_WEBHOOK_PASSWORD || (isProd ? '' : 'ledgermatch_dev_pw');
  if (!appPw || !whPw) {
    throw new Error('LEDGERMATCH_APP_PASSWORD and LEDGERMATCH_WEBHOOK_PASSWORD are required in production');
  }
  const esc = (s) => s.replaceAll("'", "''");
  const syncExistingPw = Boolean(
    process.env.LEDGERMATCH_APP_PASSWORD || process.env.LEDGERMATCH_WEBHOOK_PASSWORD,
  );
  await client.query(`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ledgermatch_app') THEN
        CREATE ROLE ledgermatch_app WITH LOGIN PASSWORD '${esc(appPw)}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
      ${syncExistingPw ? `ELSE\n        ALTER ROLE ledgermatch_app WITH LOGIN PASSWORD '${esc(appPw)}';` : ''}
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ledgermatch_webhook_ingest') THEN
        CREATE ROLE ledgermatch_webhook_ingest WITH LOGIN PASSWORD '${esc(whPw)}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
      ${syncExistingPw ? `ELSE\n        ALTER ROLE ledgermatch_webhook_ingest WITH LOGIN PASSWORD '${esc(whPw)}';` : ''}
      END IF;
    END $$;
  `);
}

async function verifyRls() {
  const client = new pg.Client(makeClientConfig(dbUrl));
  await client.connect();
  try {
    const sql = readFileSync(join(__dirname, '004_verify_rls.sql'), 'utf8');
    await client.query(sql);
    console.log('RLS verification passed.');
  } finally {
    await client.end();
  }
}

async function main() {
  if (process.argv.includes('--verify-rls')) {
    await verifyRls();
    return;
  }

  await ensureDatabaseExists(dbUrl);

  const client = new pg.Client(makeClientConfig(dbUrl));
  await client.connect();
  try {
    await ensureRolesExist(client);

    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);

    const appliedRes = await client.query('SELECT filename FROM schema_migrations');
    const applied = new Set(appliedRes.rows.map((r) => r.filename));

    const files = readdirSync(__dirname)
      .filter((f) => f.endsWith('.sql') && !f.startsWith('004_verify'))
      .sort();

    for (const file of files) {
      if (applied.has(file)) {
        continue;
      }
      console.log(`Applying ${file}...`);
      const sql = readFileSync(join(__dirname, file), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [file]);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
    }
    console.log('All migrations applied successfully.');
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error('Migration failed:', err.message);
  process.exit(1);
});
