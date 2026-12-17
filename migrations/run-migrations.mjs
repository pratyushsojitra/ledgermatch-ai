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

async function ensureDatabaseExists(targetUrl) {
  const parsed = new URL(targetUrl);
  const dbName = parsed.pathname.replace(/^\//, '');
  if (!dbName || !/^[a-zA-Z0-9_]+$/.test(dbName)) return;

  parsed.pathname = '/postgres';
  const adminClient = new pg.Client({ connectionString: parsed.toString() });
  await adminClient.connect();
  const exists = await adminClient.query('SELECT 1 FROM pg_database WHERE datname = $1', [dbName]);
  if (exists.rowCount === 0) {
    console.log(`Creating database "${dbName}"...`);
    await adminClient.query(`CREATE DATABASE "${dbName}"`);
  }
  await adminClient.end();
}

async function main() {
  await ensureDatabaseExists(dbUrl);

  const client = new pg.Client({ connectionString: dbUrl });
  await client.connect();
  const files = readdirSync(__dirname)
    .filter((f) => f.endsWith('.sql') && !f.startsWith('004_verify'))
    .sort();

  for (const file of files) {
    console.log(`Applying ${file}...`);
    const sql = readFileSync(join(__dirname, file), 'utf8');
    await client.query(sql);
  }
  console.log('All migrations applied successfully.');
  await client.end();
}

main().catch((err) => {
  console.error('Migration failed:', err.message);
  process.exit(1);
});
