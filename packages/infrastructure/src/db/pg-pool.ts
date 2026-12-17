import pg from 'pg';

const { Pool } = pg;

export function createPgPool(connectionString: string): pg.Pool {
  return new Pool({
    connectionString,
    max: 10,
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
