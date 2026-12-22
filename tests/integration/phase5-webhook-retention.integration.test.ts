import { createHash, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createIntegrationDb, type IntegrationContext } from './harness.js';
import { processWebhookInbox, runRetentionCleanup } from '../../apps/worker/src/worker.js';
import { LocalArtifactStore, PgJobQueue } from '@ledgermatch/infrastructure';

describe('Phase 5: Webhook ingest role, Dodo grace period, and batched retention', () => {
  let ctx: IntegrationContext;
  let artifacts: LocalArtifactStore;

  beforeAll(async () => {
    ctx = await createIntegrationDb();
    artifacts = new LocalArtifactStore(join(tmpdir(), `lm-it-p5-${Date.now()}`));
  });

  afterAll(async () => {
    await ctx.teardown();
  });

  it('ingests Mailtrap & Dodo webhooks via ledgermatch_webhook_ingest and processes them in worker', async () => {
    const t = await ctx.seedTenant({ name: 'Webhook Tenant' });
    const c = await ctx.seedClient(t.id, { ingestionAlias: 'ap-wh@in.ledgermatch.local' });

    await ctx.withTenant(t.id, async (db) => {
      await db.query(
        `INSERT INTO billing_subscriptions (tenant_id, provider, provider_customer_id, provider_subscription_id, plan_code, subscription_status, current_period_end)
         VALUES ($1, 'dodo', 'cust_1', 'sub_dodo_1', 'growth', 'active', now() + interval '15 days')`,
        [t.id],
      );
    });

    const whPool = ctx.asWebhookIngest();
    const pdfMagic = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(80, 65)]);

    await whPool.query(
      `INSERT INTO webhook_inbox (provider, tenant_id, client_id, provider_event_id, event_type, source, raw_body, signature_verified, process_status)
       VALUES ('mailtrap', $1, $2, $3, 'mailtrap.inbound', 'mailtrap', $4, true, 'received')`,
      [
        t.id,
        c.id,
        'evt-mt-1',
        Buffer.from(
          JSON.stringify({
            to: 'ap-wh@in.ledgermatch.local',
            attachments: [{ filename: 'email.pdf', contentType: 'application/pdf', contentBase64: pdfMagic.toString('base64') }],
          }),
        ),
      ],
    );

    await whPool.query(
      `INSERT INTO webhook_inbox (provider, tenant_id, provider_event_id, event_type, source, raw_body, signature_verified, process_status)
       VALUES ('dodo', $1, $2, 'subscription.cancelled', 'dodo', $3, true, 'received')`,
      [
        t.id,
        'evt-dodo-1',
        Buffer.from(
          JSON.stringify({
            type: 'subscription.cancelled',
            data: { subscription_id: 'sub_dodo_1', tenant_id: '00000000-0000-0000-0000-000000000000' },
          }),
        ),
      ],
    );

    const queue = new PgJobQueue(ctx.asApp());
    const processed = await processWebhookInbox(ctx.asApp(), queue, artifacts);
    expect(processed).toBe(2);

    const subRow = await ctx.withTenant(t.id, async (db) => {
      const r = await db.query<{ subscription_status: string; cancel_at_period_end: boolean }>(
        'SELECT subscription_status, cancel_at_period_end FROM billing_subscriptions WHERE provider_subscription_id = $1',
        ['sub_dodo_1'],
      );
      return r.rows[0];
    });
    // Grace period: still active until period end, cancel_at_period_end = true
    expect(subRow?.subscription_status).toBe('active');
    expect(subRow?.cancel_at_period_end).toBe(true);
  });

  it('retention deletes >100 expired documents in loops while preserving audit logs', async () => {
    const t = await ctx.seedTenant({ name: 'Retention Tenant' });
    const c = await ctx.seedClient(t.id);

    await ctx.withTenant(t.id, async (db) => {
      for (let i = 0; i < 105; i++) {
        const docId = randomUUID();
        const key = `tenants/${t.id}/clients/${c.id}/${docId}.pdf`;
        await artifacts.putObject(key, Buffer.from(`pdf-${i}`), 'application/pdf');
        await db.query(
          `INSERT INTO documents (id, tenant_id, client_id, source_kind, original_filename, media_type, byte_size, content_sha256, object_key, ingestion_state, received_at)
           VALUES ($1, $2, $3, 'upload', 'old.pdf', 'application/pdf', 10, $4, $5, 'extracted', now() - interval '120 days')`,
          [docId, t.id, c.id, createHash('sha256').update(docId).digest(), key],
        );
      }
      await db.query(
        `INSERT INTO reconciliation_audit_logs (tenant_id, client_id, actor_type, actor_id, aggregate_type, aggregate_id, action, event_hash)
         VALUES ($1, $2, 'system', 'worker', 'invoice', $3, 'keep_audit', $4)`,
        [t.id, c.id, randomUUID(), createHash('sha256').update('audit').digest()],
      );
    });

    const deleted = await runRetentionCleanup(ctx.asApp(), artifacts, 90);
    expect(deleted).toBe(105);

    const counts = await ctx.withTenant(t.id, async (db) => {
      const docs = await db.query<{ cnt: string }>('SELECT count(*)::text AS cnt FROM documents');
      const audits = await db.query<{ cnt: string }>('SELECT count(*)::text AS cnt FROM reconciliation_audit_logs');
      return { docs: Number(docs.rows[0]!.cnt), audits: Number(audits.rows[0]!.cnt) };
    });
    expect(counts.docs).toBe(0);
    expect(counts.audits).toBe(1);
  });
});
