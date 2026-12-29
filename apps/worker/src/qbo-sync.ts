import type pg from 'pg';
import {
  decryptSecret,
  encryptSecret,
  withWorkerTenant,
  type ClaimedJob,
} from '@ledgermatch/infrastructure';

export interface QboSyncDeps {
  pool: pg.Pool;
  qboClientId: string;
  qboClientSecret: string;
  encryptionKeyBase64: string;
  encryptionKeyVersion: string;
  qboApiBaseUrl?: string;
}

export async function processQboSyncJob(job: ClaimedJob, deps: QboSyncDeps): Promise<void> {
  const payload = job.payload as {
    tenantId: string;
    clientId: string;
    invoiceId: string;
    requestId?: string;
    idempotencyKey?: string;
  };
  const requestId = payload.requestId ?? payload.idempotencyKey ?? job.id;

  const prep = await withWorkerTenant(deps.pool, payload.tenantId, async (tx) => {
    const connRes = await tx.query<{
      id: string;
      realm_id: string;
      access_token_ciphertext: Buffer;
      refresh_token_ciphertext: Buffer;
      encryption_key_version: string;
      access_expires_at: string;
    }>(
      `SELECT id, realm_id, access_token_ciphertext, refresh_token_ciphertext,
              encryption_key_version, access_expires_at::text
       FROM qbo_connections
       WHERE tenant_id = $1 AND client_id = $2 AND connection_status = 'active'
       LIMIT 1`,
      [payload.tenantId, payload.clientId],
    );
    const conn = connRes.rows[0];
    if (!conn) {
      throw new Error('QBO_NOT_CONNECTED');
    }

    const invRes = await tx.query<{
      id: string;
      invoice_number: string;
      invoice_date: string;
      currency: string;
      total_minor: string;
      vendor_name: string | null;
      minor_exponent: number | null;
    }>(
      `SELECT i.id, i.invoice_number, i.invoice_date::text, i.currency, i.total_minor::text,
              v.name AS vendor_name, ic.minor_exponent
       FROM invoices i
       LEFT JOIN vendors v ON v.id = i.vendor_id AND v.tenant_id = i.tenant_id
       LEFT JOIN iso_currencies ic ON ic.code = i.currency
       WHERE i.id = $1 AND i.tenant_id = $2`,
      [payload.invoiceId, payload.tenantId],
    );
    const inv = invRes.rows[0];
    if (!inv) {
      throw new Error('INVOICE_NOT_FOUND');
    }

    return { conn, inv };
  });

  const { conn, inv } = prep;
  let accessToken = decryptSecret(
    { ciphertext: conn.access_token_ciphertext, keyVersion: conn.encryption_key_version },
    deps.encryptionKeyBase64,
  );
  const refreshToken = decryptSecret(
    { ciphertext: conn.refresh_token_ciphertext, keyVersion: conn.encryption_key_version },
    deps.encryptionKeyBase64,
  );

  // Automatic refresh-token rotation when near/past expiry
  if (new Date(conn.access_expires_at).getTime() <= Date.now() + 60_000) {
    const basic = Buffer.from(`${deps.qboClientId}:${deps.qboClientSecret}`).toString('base64');
    const tokController = new AbortController();
    const tokTimer = setTimeout(() => tokController.abort(), 15_000);
    let tokRes: Response;
    try {
      tokRes = await fetch('https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer', {
        method: 'POST',
        headers: {
          Authorization: `Basic ${basic}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        signal: tokController.signal,
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: refreshToken,
        }),
      });
    } finally {
      clearTimeout(tokTimer);
    }
    if (!tokRes.ok) {
      throw new Error(`QBO_REFRESH_FAILED_${tokRes.status}`);
    }
    const tokJson = (await tokRes.json()) as {
      access_token: string;
      refresh_token?: string;
      expires_in?: number;
    };
    accessToken = tokJson.access_token;
    const encAccess = encryptSecret(accessToken, deps.encryptionKeyBase64, deps.encryptionKeyVersion);
    const encRefresh = encryptSecret(
      tokJson.refresh_token ?? refreshToken,
      deps.encryptionKeyBase64,
      deps.encryptionKeyVersion,
    );
    await withWorkerTenant(deps.pool, payload.tenantId, async (tx) => {
      await tx.query(
        `UPDATE qbo_connections
         SET access_token_ciphertext = $2,
             refresh_token_ciphertext = $3,
             encryption_key_version = $4,
             access_expires_at = now() + ($5::text || ' seconds')::interval,
             last_refresh_at = now(),
             updated_at = now()
         WHERE id = $1 AND tenant_id = $6`,
        [
          conn.id,
          encAccess.ciphertext,
          encRefresh.ciphertext,
          deps.encryptionKeyVersion,
          String(tokJson.expires_in ?? 3600),
          payload.tenantId,
        ],
      );
    });
  }

  const baseUrl = deps.qboApiBaseUrl ?? 'https://quickbooks.api.intuit.com';
  const billUrl = `${baseUrl}/v3/company/${encodeURIComponent(conn.realm_id)}/bill?requestid=${encodeURIComponent(requestId)}`;

  const exp = Number(inv.minor_exponent ?? 2);
  const scale = 10n ** BigInt(exp);
  const minor = BigInt(inv.total_minor);
  const sign = minor < 0n ? '-' : '';
  const abs = minor < 0n ? -minor : minor;
  const whole = abs / scale;
  const frac = exp > 0 ? `.${(abs % scale).toString().padStart(exp, '0')}` : '';
  const amountMajor = Number(`${sign}${whole.toString()}${frac}`);

  const txnDate = (inv.invoice_date ?? new Date().toISOString()).slice(0, 10);

  const billPayload = {
    DocNumber: inv.invoice_number,
    TxnDate: txnDate,
    Line: [
      {
        DetailType: 'AccountBasedExpenseLineDetail',
        Amount: amountMajor,
        AccountBasedExpenseLineDetail: {
          AccountRef: { name: 'Accounts Payable / Expenses' },
        },
      },
    ],
    VendorRef: { name: inv.vendor_name || 'Vendor' },
  };

  const billController = new AbortController();
  const billTimer = setTimeout(() => billController.abort(), 20_000);
  let res: Response;
  try {
    res = await fetch(billUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      signal: billController.signal,
      body: JSON.stringify(billPayload),
    });
  } finally {
    clearTimeout(billTimer);
  }

  if (res.status === 401 || res.status === 429 || res.status >= 500) {
    await withWorkerTenant(deps.pool, payload.tenantId, async (tx) => {
      await tx.query(
        `UPDATE qbo_sync_records
         SET status = 'retryable_error',
             attempts = attempts + 1,
             last_error_code = $3,
             last_error_message = $4,
             updated_at = now()
         WHERE tenant_id = $1 AND invoice_id = $2`,
        [payload.tenantId, payload.invoiceId, `HTTP_${res.status}`, `QBO_HTTP_${res.status}`],
      );
    });
    throw new Error(`QBO_RETRYABLE_${res.status}`);
  }

  if (!res.ok) {
    const errText = (await res.text()).slice(0, 200);
    await withWorkerTenant(deps.pool, payload.tenantId, async (tx) => {
      await tx.query(
        `UPDATE qbo_sync_records
         SET status = 'permanent_error',
             attempts = attempts + 1,
             last_error_code = $3,
             last_error_message = $4,
             updated_at = now()
         WHERE tenant_id = $1 AND invoice_id = $2`,
        [payload.tenantId, payload.invoiceId, `HTTP_${res.status}`, errText],
      );
    });
    return;
  }

  const data = (await res.json()) as { Bill?: { Id?: string } };
  const billId = data.Bill?.Id ?? null;
  await withWorkerTenant(deps.pool, payload.tenantId, async (tx) => {
    await tx.query(
      `UPDATE qbo_sync_records
       SET status = 'succeeded', qbo_entity_id = $3, attempts = attempts + 1, updated_at = now()
       WHERE tenant_id = $1 AND invoice_id = $2`,
      [payload.tenantId, payload.invoiceId, billId],
    );
    await tx.query(
      `UPDATE invoices
       SET status = 'synced', qbo_bill_id = COALESCE($3, qbo_bill_id), updated_at = now()
       WHERE tenant_id = $1 AND id = $2`,
      [payload.tenantId, payload.invoiceId, billId],
    );
  });
}
