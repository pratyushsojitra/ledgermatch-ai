import pg from 'pg';

const { Pool } = pg;

export interface PgPoolOptions {
  max?: number;
  sslMode?: 'disable' | 'require' | 'verify-full';
  statementTimeoutMs?: number;
  idleInTransactionSessionTimeoutMs?: number;
}

export function createPgPool(connectionString: string, opts: PgPoolOptions = {}): pg.Pool {
  const ssl =
    opts.sslMode === 'require'
      ? { rejectUnauthorized: false }
      : opts.sslMode === 'verify-full'
        ? { rejectUnauthorized: true }
        : undefined;

  return new Pool({
    connectionString,
    max: opts.max ?? 10,
    ...(ssl ? { ssl } : {}),
    statement_timeout: opts.statementTimeoutMs ?? 15_000,
    idle_in_transaction_session_timeout: opts.idleInTransactionSessionTimeoutMs ?? 30_000,
  });
}

export async function checkPgHealth(pool: pg.Pool): Promise<'connected' | 'disconnected'> {
  try {
    await pool.query('SELECT 1');
    return 'connected';
  } catch {
    return 'disconnected';
  }
}
