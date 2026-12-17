import { sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

export interface TenantUserContext {
  readonly tenantId: string;
  readonly membershipId: string;
}

/**
 * Executes work inside a transaction with transaction-local PostgreSQL RLS context.
 * Uses set_config(..., true) so pooled connections never leak tenant/membership state.
 */
export async function withTenantUser<T>(
  db: NodePgDatabase,
  ctx: TenantUserContext,
  work: (tx: NodePgDatabase) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.current_tenant_id', ${ctx.tenantId}, true)`);
    await tx.execute(sql`select set_config('app.current_membership_id', ${ctx.membershipId}, true)`);
    await tx.execute(sql`select set_config('app.actor_scope', 'user', true)`);
    return work(tx as unknown as NodePgDatabase);
  });
}

/**
 * Executes background worker logic inside a transaction with system actor scope.
 * Only call after resolving tenantId from a trusted persisted database record.
 */
export async function withTenantSystem<T>(
  db: NodePgDatabase,
  tenantId: string,
  work: (tx: NodePgDatabase) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.current_tenant_id', ${tenantId}, true)`);
    await tx.execute(sql`select set_config('app.actor_scope', 'system', true)`);
    return work(tx as unknown as NodePgDatabase);
  });
}
