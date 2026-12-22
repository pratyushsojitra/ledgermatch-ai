import type pg from 'pg';

export interface TenantDb {
  readonly tenantId: string;
  query<R extends pg.QueryResultRow = pg.QueryResultRow>(
    sql: string,
    params?: unknown[],
  ): Promise<pg.QueryResult<R>>;
}

/**
 * Executes worker operations inside a transaction with transaction-local PostgreSQL RLS context:
 * - app.current_tenant_id = tenantId
 * - app.actor_scope = 'system'
 * Guarantees pooled connections never leak tenant state and fail-closed RLS is always satisfied.
 */
export async function withWorkerTenant<T>(
  pool: pg.Pool,
  tenantId: string,
  work: (tx: TenantDb) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [tenantId]);
    await client.query(`SELECT set_config('app.actor_scope', 'system', true)`);
    const tx: TenantDb = {
      tenantId,
      query: (sql, params) => client.query(sql, params),
    };
    const result = await work(tx);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
