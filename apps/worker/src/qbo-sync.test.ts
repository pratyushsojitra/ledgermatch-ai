import { describe, it, expect, vi, afterEach } from 'vitest';
import { encryptSecret } from '@ledgermatch/infrastructure';
import { processQboSyncJob } from './qbo-sync.js';

describe('Phase 4: QBO Bill sync worker', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('syncs approved invoice to QBO Bill with requestid idempotency', async () => {
    const keyB64 = Buffer.alloc(32, 7).toString('base64');
    const encAccess = encryptSecret('access-tok', keyB64, 'v1');
    const encRefresh = encryptSecret('refresh-tok', keyB64, 'v1');
    const queries: Array<{ sql: string; params?: unknown[] | undefined }> = [];

    const mockQuery = vi.fn(async (sql: string, params?: unknown[]) => {
      queries.push({ sql, params });
      if (sql.includes('FROM qbo_connections')) {
        return {
          rows: [
            {
              id: 'conn-1',
              realm_id: 'realm-999',
              access_token_ciphertext: encAccess.ciphertext,
              refresh_token_ciphertext: encRefresh.ciphertext,
              encryption_key_version: 'v1',
              access_expires_at: new Date(Date.now() + 3600_000).toISOString(),
            },
          ],
        };
      }
      if (sql.includes('FROM invoices i')) {
        return {
          rows: [
            {
              id: 'inv-1',
              invoice_number: 'INV-100',
              invoice_date: '2026-01-15',
              currency: 'USD',
              total_minor: '25000',
              vendor_name: 'Acme',
              minor_exponent: 2,
            },
          ],
        };
      }
      return { rows: [] };
    });
    const mockPool = {
      query: mockQuery,
      connect: vi.fn(async () => ({ query: mockQuery, release: () => undefined })),
    };

    const fetchSpy = vi.fn(async () =>
      new Response(JSON.stringify({ Bill: { Id: 'qbo-bill-42' } }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchSpy);

    await processQboSyncJob(
      {
        id: '10',
        tenant_id: 't-1',
        kind: 'qbo_sync',
        payload: { tenantId: 't-1', clientId: 'c-1', invoiceId: 'inv-1', idempotencyKey: 'idem-123' },
        attempts: 1,
        max_attempts: 3,
      },
      {
        pool: mockPool as never,
        qboClientId: 'cid',
        qboClientSecret: 'csec',
        encryptionKeyBase64: keyB64,
        encryptionKeyVersion: 'v1',
      },
    );

    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining('requestid=idem-123'),
      expect.objectContaining({ method: 'POST' }),
    );
    const successUpdate = queries.find((q) => q.sql.includes("status = 'succeeded'"));
    expect(successUpdate?.params).toContain('qbo-bill-42');
  });
});
