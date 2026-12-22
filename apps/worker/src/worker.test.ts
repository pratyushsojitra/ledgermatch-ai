import { describe, it, expect, vi } from 'vitest';
import { computeJobBackoffMs } from '@ledgermatch/infrastructure';
import { processReconcileJob, processWebhookInbox } from './worker.js';

describe('Phase 3: Postgres worker queue, dedup-first, and Mailtrap inbound email', () => {
  it('computes exponential backoff with jitter around 30s, 2m, 10m', () => {
    expect(computeJobBackoffMs(1, () => 0.5)).toBe(30_000);
    expect(computeJobBackoffMs(2, () => 0.5)).toBe(120_000);
    expect(computeJobBackoffMs(3, () => 0.5)).toBe(600_000);
  });

  it('deduplicates by sha256 BEFORE calling LLM extractor', async () => {
    const queryCalls: Array<{ sql: string; params?: unknown[] | undefined }> = [];
    const mockQuery = vi.fn(async (sql: string, params?: unknown[]) => {
      queryCalls.push({ sql, params });
      if (sql.includes('i.id, i.client_id, i.status')) {
        return { rows: [{ id: 'inv-new', client_id: 'c-1', status: 'queued' }] };
      }
      if (sql.includes('FROM invoices i') && sql.includes('content_sha256')) {
        return { rows: [{ id: 'existing-inv-1' }] };
      }
      return { rows: [] };
    });
    const mockPool = {
      query: mockQuery,
      connect: vi.fn(async () => ({
        query: mockQuery,
        release: () => undefined,
      })),
    };
    const extractSpy = vi.fn();

    await processReconcileJob(
      {
        id: '1',
        tenant_id: 't-1',
        kind: 'reconcile_invoice',
        payload: {
          tenantId: 't-1',
          clientId: 'c-1',
          documentId: 'd-1',
          invoiceId: 'inv-new',
          objectKey: 'k.pdf',
          sha256Hex: 'aa'.repeat(32),
        },
        attempts: 1,
        max_attempts: 3,
      },
      {
        pool: mockPool as never,
        queue: {} as never,
        artifacts: {} as never,
        extractor: { extractFromText: extractSpy, extractFromPageImage: extractSpy } as never,
      },
    );

    expect(extractSpy).not.toHaveBeenCalled();
    expect(
      queryCalls.some(
        (c) => c.sql.includes('DUPLICATE_EXACT_SHA256') || c.params?.includes('DUPLICATE_EXACT_SHA256'),
      ),
    ).toBe(true);
  });

  it('processes Mailtrap inbound PDF attachment and enqueues reconcile_invoice job', async () => {
    const pdfMagic = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(100, 65)]);
    const mockQuery = vi.fn(async (sql: string) => {
      if (sql.includes('worker_claim_pending_webhooks') || (sql.includes('UPDATE webhook_inbox') && sql.includes('RETURNING'))) {
        return {
          rows: [
            {
              id: 'wh-1',
              provider: 'mailtrap',
              raw_body: Buffer.from(
                JSON.stringify({
                  to: 'acme@in.ledgermatch.local',
                  attachments: [
                    {
                      filename: 'bill.pdf',
                      contentType: 'application/pdf',
                      contentBase64: pdfMagic.toString('base64'),
                    },
                  ],
                }),
              ),
            },
          ],
        };
      }
      if (sql.includes('worker_lookup_client_by_alias') || sql.includes('FROM clients WHERE ingestion_alias')) {
        return { rows: [{ id: 'c-1', tenant_id: 't-1' }] };
      }
      return { rows: [] };
    });
    const mockPool = {
      query: mockQuery,
      connect: vi.fn(async () => ({
        query: mockQuery,
        release: () => undefined,
      })),
    };
    const putObject = vi.fn(async () => undefined);
    const enqueue = vi.fn(async () => 'job-1');

    const count = await processWebhookInbox(
      mockPool as never,
      { enqueue } as never,
      { putObject } as never,
    );

    expect(count).toBe(1);
    expect(putObject).toHaveBeenCalledTimes(1);
    expect(enqueue).toHaveBeenCalledWith(
      't-1',
      'reconcile_invoice',
      expect.objectContaining({ clientId: 'c-1', tenantId: 't-1' }),
    );
  });
});
