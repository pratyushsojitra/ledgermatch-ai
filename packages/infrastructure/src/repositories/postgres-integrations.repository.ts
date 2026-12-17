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
      `INSERT INTO webhook_inbox
         (provider, provider_event_id, event_type, source, raw_body, headers, signature_verified, process_status)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, true, 'received')
       ON CONFLICT (provider, provider_event_id) DO NOTHING`,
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

  async getBillingStatus(tenantId: string) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [tenantId]);
      const subRes = await client.query(
        `SELECT plan_code, subscription_status, current_period_end
         FROM billing_subscriptions WHERE tenant_id = $1 ORDER BY updated_at DESC LIMIT 1`,
        [tenantId],
      );
      await client.query('COMMIT');
      return (
        (subRes.rows[0] as Record<string, unknown> | undefined) ?? {
          plan_code: 'pilot',
          subscription_status: 'trialing',
          current_period_end: null,
        }
      );
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }
}
