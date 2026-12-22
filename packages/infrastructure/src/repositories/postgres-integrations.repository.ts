import { createHash, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { encryptSecret } from '../security/token-cipher.js';

export class PostgresIntegrationsRepository {
  constructor(private readonly pool: pg.Pool) {}

  async getQboStatus(tenantId: string, membershipId: string, clientId: string) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [tenantId]);
      await client.query(`SELECT set_config('app.actor_scope', 'system', true)`);
      await client.query(`SELECT set_config('app.current_membership_id', $1, true)`, [membershipId]);
      const res = await client.query(
        `SELECT realm_id, connection_status, access_expires_at, last_refresh_at
         FROM qbo_connections WHERE tenant_id = $1 AND client_id = $2 LIMIT 1`,
        [tenantId, clientId],
      );
      await client.query('COMMIT');
      return (res.rows[0] as Record<string, unknown> | undefined) ?? null;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async saveQboConnection(input: {
    tenantId: string;
    membershipId: string;
    clientId: string;
    realmId: string;
    accessToken: string;
    refreshToken: string;
    expiresInSeconds: number;
    encryptionKeyBase64: string;
    keyVersion: string;
  }) {
    const encAccess = encryptSecret(input.accessToken, input.encryptionKeyBase64, input.keyVersion);
    const encRefresh = encryptSecret(
      input.refreshToken,
      input.encryptionKeyBase64,
      input.keyVersion,
    );

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [input.tenantId]);
      await client.query(`SELECT set_config('app.current_membership_id', $1, true)`, [
        input.membershipId,
      ]);

      await client.query(
        `INSERT INTO qbo_connections
           (tenant_id, client_id, realm_id, access_token_ciphertext, refresh_token_ciphertext,
            encryption_key_version, access_expires_at, scopes, connection_status, last_refresh_at)
         VALUES ($1, $2, $3, $4, $5, $6, now() + ($7 || ' seconds')::interval, $8, 'active', now())
         ON CONFLICT (tenant_id, client_id, realm_id)
         DO UPDATE SET
           access_token_ciphertext = EXCLUDED.access_token_ciphertext,
           refresh_token_ciphertext = EXCLUDED.refresh_token_ciphertext,
           encryption_key_version = EXCLUDED.encryption_key_version,
           access_expires_at = EXCLUDED.access_expires_at,
           connection_status = 'active',
           token_version = qbo_connections.token_version + 1,
           last_refresh_at = now()`,
        [
          input.tenantId,
          input.clientId,
          input.realmId,
          encAccess.ciphertext,
          encRefresh.ciphertext,
          input.keyVersion,
          String(input.expiresInSeconds),
          ['com.intuit.quickbooks.accounting'],
        ],
      );

      await client.query(
        `UPDATE clients SET qbo_realm_id = $1 WHERE tenant_id = $2 AND id = $3`,
        [input.realmId, input.tenantId, input.clientId],
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async disconnectQboConnection(tenantId: string, membershipId: string, clientId: string) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [tenantId]);
      await client.query(`SELECT set_config('app.current_membership_id', $1, true)`, [membershipId]);
      await client.query(
        `UPDATE qbo_connections SET connection_status = 'revoked', updated_at = now()
         WHERE tenant_id = $1 AND client_id = $2`,
        [tenantId, clientId],
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Queues an idempotent QBO bill sync record (request_id <= 50 chars per Intuit spec).
   * Only approved invoices can be synced.
   */
  async queueQboBillSync(
    tenantId: string,
    membershipId: string,
    userId: string,
    invoiceId: string,
    idempotencyKey: string,
  ) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [tenantId]);
      await client.query(`SELECT set_config('app.actor_scope', 'system', true)`);
      await client.query(`SELECT set_config('app.current_membership_id', $1, true)`, [membershipId]);

      const invRes = await client.query(
        `SELECT id, client_id, status FROM invoices WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
        [tenantId, invoiceId],
      );
      const inv = invRes.rows[0] as { id: string; client_id: string; status: string } | undefined;
      if (!inv) {
        throw new Error('INVOICE_NOT_FOUND');
      }
      if (inv.status !== 'approved') {
        throw new Error('ONLY_APPROVED_INVOICES_CAN_SYNC');
      }

      const connRes = await client.query(
        `SELECT id, connection_status FROM qbo_connections WHERE tenant_id = $1 AND client_id = $2 LIMIT 1`,
        [tenantId, inv.client_id],
      );
      if (!connRes.rows[0]) {
        throw new Error('QBO_NOT_CONNECTED');
      }

      // Deterministic request_id <= 50 chars
      const requestId = createHash('sha256')
        .update(`${tenantId}|${invoiceId}|${idempotencyKey}`)
        .digest('hex')
        .slice(0, 48);

      const syncId = randomUUID();
      await client.query(
        `INSERT INTO qbo_sync_records (id, tenant_id, client_id, invoice_id, operation, request_id, status)
         VALUES ($1, $2, $3, $4, 'create_bill', $5, 'pending')
         ON CONFLICT (tenant_id, client_id, request_id) DO NOTHING`,
        [syncId, tenantId, inv.client_id, invoiceId, requestId],
      );

      await client.query(
        `INSERT INTO jobs (tenant_id, kind, payload, priority)
         VALUES ($1, 'qbo_sync', $2::jsonb, 50)`,
        [
          tenantId,
          JSON.stringify({ tenantId, clientId: inv.client_id, invoiceId, syncRecordId: syncId, requestId }),
        ],
      );

      const auditHash = createHash('sha256').update(`${invoiceId}|qbo_sync|${requestId}`).digest();
      await client.query(
        `INSERT INTO reconciliation_audit_logs
           (tenant_id, client_id, actor_type, actor_id, aggregate_type, aggregate_id, action, after_state, event_hash)
         VALUES ($1, $2, 'user', $3, 'invoice', $4, 'qbo_sync_queued', $5::jsonb, $6)`,
        [tenantId, inv.client_id, userId, invoiceId, JSON.stringify({ requestId }), auditHash],
      );

      await client.query('COMMIT');
      return { syncRecordId: syncId, requestId, status: 'pending' };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async recordVerifiedWebhook(input: {
    provider: 'qbo' | 'mailtrap' | 'dodo';
    providerEventId: string;
    eventType: string;
    source: string;
    rawBody: Buffer;
    headers: Record<string, unknown>;
  }) {
    await this.pool.query(
      `SELECT api_record_verified_webhook($1, $2, $3, $4, $5, $6::jsonb)`,
      [
        input.provider,
        input.providerEventId,
        input.eventType,
        input.source,
        input.rawBody,
        JSON.stringify(input.headers),
      ],
    );
  }

  async getBillingUsage(tenantId: string) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [tenantId]);
      await client.query(`SELECT set_config('app.actor_scope', 'system', true)`);

      const tenantRes = await client.query<{
        plan_code: string;
        pilot_docs_used: number;
        pilot_docs_limit: number;
        trial_ends_at: string;
        monthly_extractions_used: number;
        monthly_extraction_limit: number;
      }>(
        `SELECT plan_code, pilot_docs_used, pilot_docs_limit, trial_ends_at::text,
                monthly_extractions_used, monthly_extraction_limit
         FROM tenants WHERE id = $1`,
        [tenantId],
      );
      const t = tenantRes.rows[0];
      if (!t) throw new Error('TENANT_NOT_FOUND');

      const subRes = await client.query<{
        provider_customer_id: string;
        provider_subscription_id: string;
        plan_code: string;
        subscription_status: string;
        current_period_end: string | null;
        cancel_at_period_end: boolean;
        grace_period_ends_at: string | null;
      }>(
        `SELECT provider_customer_id, provider_subscription_id, plan_code, subscription_status,
                current_period_end::text, cancel_at_period_end, grace_period_ends_at::text
         FROM billing_subscriptions WHERE tenant_id = $1 ORDER BY updated_at DESC LIMIT 1`,
        [tenantId],
      );

      const entRes = await client.query<{
        docs_per_month: number;
        max_clients: number;
        max_users: number;
        extractions_per_month: number;
      }>(
        `SELECT docs_per_month, max_clients, max_users, extractions_per_month
         FROM plan_entitlements WHERE plan_code = $1`,
        [t.plan_code],
      );

      const countsRes = await client.query<{ docs_month: string; clients_cnt: string; users_cnt: string }>(
        `SELECT
           (SELECT count(*)::text FROM documents WHERE tenant_id = $1 AND created_at >= date_trunc('month', now() AT TIME ZONE 'UTC')) AS docs_month,
           (SELECT count(*)::text FROM clients WHERE tenant_id = $1 AND archived_at IS NULL) AS clients_cnt,
           (SELECT count(*)::text FROM tenant_memberships WHERE tenant_id = $1 AND status = 'active') AS users_cnt`,
        [tenantId],
      );
      await client.query('COMMIT');

      const sub = subRes.rows[0] ?? null;
      const ent = entRes.rows[0] ?? {
        docs_per_month: t.pilot_docs_limit,
        max_clients: 2,
        max_users: 3,
        extractions_per_month: t.monthly_extraction_limit,
      };
      const counts = countsRes.rows[0] ?? { docs_month: '0', clients_cnt: '0', users_cnt: '0' };

      return {
        plan_code: t.plan_code,
        subscription_status: sub?.subscription_status ?? (t.plan_code === 'pilot' ? 'trialing' : 'inactive'),
        current_period_end: sub?.current_period_end ?? null,
        cancel_at_period_end: sub?.cancel_at_period_end ?? false,
        grace_period_ends_at: sub?.grace_period_ends_at ?? null,
        pilot_docs_used: t.pilot_docs_used,
        pilot_docs_limit: t.pilot_docs_limit,
        trial_ends_at: t.trial_ends_at,
        entitlements: ent,
        usage: {
          docs_this_month: Number(counts.docs_month),
          clients: Number(counts.clients_cnt),
          users: Number(counts.users_cnt),
          extractions_this_month: t.monthly_extractions_used,
        },
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async getBillingStatus(tenantId: string) {
    return this.getBillingUsage(tenantId);
  }

  async getDodoCustomerId(tenantId: string): Promise<string | null> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [tenantId]);
      await client.query(`SELECT set_config('app.actor_scope', 'system', true)`);
      const res = await client.query<{ provider_customer_id: string }>(
        `SELECT provider_customer_id FROM billing_subscriptions WHERE tenant_id = $1 ORDER BY updated_at DESC LIMIT 1`,
        [tenantId],
      );
      await client.query('COMMIT');
      return res.rows[0]?.provider_customer_id ?? null;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async consumeUploadQuota(
    tenantId: string,
  ): Promise<{ allowed: true } | { allowed: false; code: 'PILOT_LIMIT_REACHED' | 'TRIAL_EXPIRED' | 'SUBSCRIPTION_INACTIVE' | 'PLAN_DOC_LIMIT_REACHED' }> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [tenantId]);
      await client.query(`SELECT set_config('app.actor_scope', 'system', true)`);

      const tRes = await client.query<{
        plan_code: string;
        pilot_docs_used: number;
        pilot_docs_limit: number;
        trial_expired: boolean;
      }>(
        `SELECT plan_code, pilot_docs_used, pilot_docs_limit, (trial_ends_at <= now()) AS trial_expired
         FROM tenants WHERE id = $1 FOR UPDATE`,
        [tenantId],
      );
      const t = tRes.rows[0];
      if (!t) {
        await client.query('ROLLBACK');
        return { allowed: false, code: 'SUBSCRIPTION_INACTIVE' };
      }

      if (t.plan_code === 'pilot') {
        if (t.trial_expired) {
          await client.query('ROLLBACK');
          return { allowed: false, code: 'TRIAL_EXPIRED' };
        }
        const upd = await client.query(
          `UPDATE tenants SET pilot_docs_used = pilot_docs_used + 1, updated_at = now()
           WHERE id = $1 AND pilot_docs_used < pilot_docs_limit
           RETURNING pilot_docs_used`,
          [tenantId],
        );
        if (upd.rowCount === 0) {
          await client.query('ROLLBACK');
          return { allowed: false, code: 'PILOT_LIMIT_REACHED' };
        }
        await client.query('COMMIT');
        return { allowed: true };
      }

      const subRes = await client.query<{ subscription_status: string; in_grace: boolean }>(
        `SELECT subscription_status,
                (grace_period_ends_at IS NOT NULL AND grace_period_ends_at > now()) AS in_grace
         FROM billing_subscriptions WHERE tenant_id = $1 ORDER BY updated_at DESC LIMIT 1`,
        [tenantId],
      );
      const sub = subRes.rows[0];
      const subActive =
        sub &&
        (sub.subscription_status === 'active' ||
          sub.subscription_status === 'trialing' ||
          (sub.subscription_status === 'past_due' && sub.in_grace));
      if (!subActive) {
        await client.query('ROLLBACK');
        return { allowed: false, code: 'SUBSCRIPTION_INACTIVE' };
      }

      const entRes = await client.query<{ docs_per_month: number }>(
        `SELECT docs_per_month FROM plan_entitlements WHERE plan_code = $1`,
        [t.plan_code],
      );
      const limit = entRes.rows[0]?.docs_per_month ?? 100;
      const cntRes = await client.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt FROM documents WHERE tenant_id = $1 AND created_at >= date_trunc('month', now() AT TIME ZONE 'UTC')`,
        [tenantId],
      );
      if (Number(cntRes.rows[0]?.cnt ?? '0') >= limit) {
        await client.query('ROLLBACK');
        return { allowed: false, code: 'PLAN_DOC_LIMIT_REACHED' };
      }

      await client.query('COMMIT');
      return { allowed: true };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async createPendingDodoCheckout(tenantId: string, planCode: string, checkoutSessionId: string) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [tenantId]);
      await client.query(
        `INSERT INTO billing_subscriptions
           (tenant_id, provider, plan_code, subscription_status, dodo_checkout_session_id)
         VALUES ($1, 'dodo', $2, 'pending', $3)
         ON CONFLICT (dodo_checkout_session_id) WHERE dodo_checkout_session_id IS NOT NULL
         DO UPDATE SET plan_code = EXCLUDED.plan_code, updated_at = now()`,
        [tenantId, planCode, checkoutSessionId],
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }
}
