import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { AiExtractorPort } from '@ledgermatch/application';
import {
  GeminiInvoiceExtractor,
  LocalArtifactStore,
  OpenAiInvoiceExtractor,
  PgJobQueue,
} from '@ledgermatch/infrastructure';
import { processReconcileJob } from '../apps/worker/src/worker.js';
import { createIntegrationDb } from '../tests/integration/harness.js';
import {
  HOLDOUT_CASES,
  formatHoldoutMoney,
  type HoldoutCase,
} from '../evals/src/holdout-cases.js';
import { renderHoldoutInvoicePdf } from '../evals/src/holdout-pdf.js';

interface HoldoutRunResult {
  id: string;
  category: HoldoutCase['category'];
  description: string;
  layout: HoldoutCase['layout'];
  expectedStatus: string;
  expectedMatchStatus: string;
  expectedExceptionCodes: string[];
  actualStatus: string;
  actualMatchStatus: string;
  actualExceptionCodes: string[];
  passed: boolean;
  processingTimeMs: number;
  extractionMethod: string | null;
  inputTokens: number;
  outputTokens: number;
  pipelineCostMicroUsd: number;
  extractedSnapshot: {
    vendorName: string | null;
    invoiceNumber: string | null;
    invoiceDate: string | null;
    currency: string | null;
    subtotalMinor: number | null;
    taxMinor: number | null;
    totalMinor: number | null;
    lineCount: number;
  };
  errorMessage?: string;
}

async function seedPos(
  ctx: Awaited<ReturnType<typeof createIntegrationDb>>,
  tenantId: string,
  clientId: string,
  vendorCache: Map<string, string>,
  poCache: Set<string>,
  seedPosList: HoldoutCase['seedPos'],
): Promise<void> {
  if (seedPosList.length === 0) return;
  const grouped = new Map<string, HoldoutCase['seedPos']>();
  for (const l of seedPosList) {
    const arr = grouped.get(l.poNumber) ?? [];
    arr.push(l);
    grouped.set(l.poNumber, arr);
  }
  for (const [poNumber, lines] of grouped) {
    if (poCache.has(poNumber)) continue;
    const first = lines[0]!;
    const vKey = `${first.vendorName.toLowerCase()}|${first.currency}`;
    let vendorId = vendorCache.get(vKey);
    if (!vendorId) {
      const v = await ctx.seedVendor(tenantId, clientId, {
        name: first.vendorName,
        currency: first.currency,
      });
      vendorId = v.id;
      vendorCache.set(vKey, vendorId);
    }
    const po = await ctx.seedPo({
      tenantId,
      clientId,
      vendorId,
      poNumber,
      currency: first.currency,
      lines: lines.map((l) => ({
        lineNo: l.lineNo,
        itemCode: l.itemCode,
        description: l.description,
        orderedQty: l.orderedQty,
        uom: l.uom,
        unitPriceMinor: BigInt(l.unitPriceMinor),
      })),
    });
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i]!;
      await ctx.seedReceipt({
        tenantId,
        clientId,
        poId: po.poId,
        poLineId: po.lineIds[i]!,
        receivedQty: l.acceptedQty,
        acceptedQty: l.acceptedQty,
        uom: l.uom,
      });
    }
    poCache.add(poNumber);
  }
}

async function main(): Promise<void> {
  const rootDir = resolve(import.meta.dirname, '..');
  const rootEnv = resolve(rootDir, '.env');
  if (existsSync(rootEnv)) {
    process.loadEnvFile(rootEnv);
  }

  const providerOverride = process.env.BENCHMARK_AI_PROVIDER ?? process.env.AI_PROVIDER ?? 'gemini';
  let extractor: AiExtractorPort;
  let modelUsed = '';

  if (providerOverride === 'openai') {
    const apiKey = process.env.OPENAI_API_KEY;
    const model = process.env.OPENAI_EXTRACTION_MODEL;
    if (!apiKey || !model) throw new Error('OPENAI_API_KEY and OPENAI_EXTRACTION_MODEL required');
    extractor = new OpenAiInvoiceExtractor({ apiKey, model });
    modelUsed = `openai:${model}`;
  } else {
    const apiKey = process.env.GEMINI_API_KEY;
    const model = process.env.GEMINI_EXTRACTION_MODEL;
    if (!apiKey || !model) throw new Error('GEMINI_API_KEY and GEMINI_EXTRACTION_MODEL required');
    extractor = new GeminiInvoiceExtractor({ apiKey, model });
    modelUsed = `gemini:${model}`;
  }

  // Write expected results FIRST before running any case
  const expectedPath = resolve(rootDir, 'evals/holdout-expected.json');
  writeFileSync(
    expectedPath,
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        note: 'Written BEFORE running any holdout test case. Layouts: landscape_wide, letterhead_narrative, scanned_raster_pdf, multi_page_invoice_split.',
        totalCases: HOLDOUT_CASES.length,
        cases: HOLDOUT_CASES.map((c) => ({
          id: c.id,
          category: c.category,
          layout: c.layout,
          description: c.description,
          expected: c.expected,
          groundTruth: {
            vendorName: c.invoice.vendorName,
            invoiceNumber: c.invoice.invoiceNumber,
            invoiceDate: c.invoice.invoiceDate,
            currency: c.invoice.currency,
            subtotalMinor: c.invoice.subtotalMinor,
            taxMinor: c.invoice.taxMinor,
            totalMinor: c.invoice.totalMinor,
            lineCount: c.invoice.lines.length,
          },
        })),
      },
      null,
      2,
    ),
    'utf8',
  );

  const artifactDir = join(tmpdir(), `ledgermatch-holdout-${Date.now()}`);
  mkdirSync(artifactDir, { recursive: true });
  const artifacts = new LocalArtifactStore(artifactDir);
  const ctx = await createIntegrationDb();
  const results: HoldoutRunResult[] = [];
  const pdfCache = new Map<string, Buffer>();

  try {
    const tenant = await ctx.seedTenant({
      name: 'Holdout Eval Firm',
      planCode: 'enterprise',
      monthlyExtractionLimit: 500,
      autoApproveMatched: false,
      requireSecondApprover: false,
    });
    const client = await ctx.seedClient(tenant.id, {
      displayName: 'Apex Demo Client',
      defaultCurrency: 'USD',
    });

    await ctx.withTenant(tenant.id, async (c) => {
      await c.query(
        `INSERT INTO reconciliation_policies
           (tenant_id, client_id, max_price_variance_bps, max_rounding_delta_minor, allow_overbill_qty,
            allow_shipping_without_po, max_shipping_pct_of_subtotal, tax_mode, expected_tax_rate_bps, tax_tolerance_minor)
         VALUES ($1, $2, 50, 2, false, false, 1000, 'rate', 800, 2)`,
        [tenant.id, client.id],
      );
    });

    const queue = new PgJobQueue(ctx.asApp());
    const vendorCache = new Map<string, string>();
    const poCache = new Set<string>();

    console.log(`\nRunning 20-Case Unseen Layout Holdout Evaluation (${modelUsed})...\n`);

    for (const tc of HOLDOUT_CASES) {
      await seedPos(ctx, tenant.id, client.id, vendorCache, poCache, tc.seedPos);

      let pdfBuf: Buffer;
      if (tc.reusePdfFromCaseId) {
        const prev = pdfCache.get(tc.reusePdfFromCaseId);
        if (!prev) throw new Error(`Missing PDF buffer for ${tc.reusePdfFromCaseId}`);
        pdfBuf = prev;
      } else {
        pdfBuf = renderHoldoutInvoicePdf({
          layout: tc.layout,
          vendorName: tc.invoice.vendorName,
          vendorAddress: tc.invoice.vendorAddress,
          invoiceNumber: tc.invoice.invoiceNumber,
          invoiceDate: tc.invoice.invoiceDate,
          dueDate: tc.invoice.dueDate,
          currency: tc.invoice.currency,
          poNumberHeader: tc.invoice.poNumberHeader,
          subtotalFormatted: formatHoldoutMoney(tc.invoice.subtotalMinor, tc.invoice.currency),
          taxLabel: tc.invoice.taxLabel,
          taxFormatted: formatHoldoutMoney(tc.invoice.taxMinor, tc.invoice.currency),
          totalFormatted: formatHoldoutMoney(tc.invoice.totalMinor, tc.invoice.currency),
          lines: tc.invoice.lines.map((l) => ({
            lineNo: l.lineNo,
            itemCode: l.itemCode,
            description: l.description,
            qty: l.qty,
            uom: l.uom,
            unitPriceFormatted: formatHoldoutMoney(l.unitPriceMinor, tc.invoice.currency),
            lineTotalFormatted: formatHoldoutMoney(l.lineTotalMinor, tc.invoice.currency),
            poNumber: l.poNumber,
          })),
        });
      }
      pdfCache.set(tc.id, pdfBuf);

      const docId = randomUUID();
      const invId = randomUUID();
      const shaHex = createHash('sha256').update(pdfBuf).digest('hex');
      const objectKey = `tenants/${tenant.id}/clients/${client.id}/${docId}.pdf`;
      await artifacts.putObject(objectKey, pdfBuf);

      await ctx.withTenant(tenant.id, async (c) => {
        await c.query(
          `INSERT INTO documents (id, tenant_id, client_id, source_kind, original_filename, media_type, byte_size, content_sha256, object_key, ingestion_state)
           VALUES ($1, $2, $3, 'upload', $4, 'application/pdf', $5, $6, $7, 'queued')`,
          [docId, tenant.id, client.id, `${tc.id}.pdf`, pdfBuf.length, Buffer.from(shaHex, 'hex'), objectKey],
        );
        await c.query(
          `INSERT INTO invoices (id, tenant_id, client_id, document_id, status, match_status)
           VALUES ($1, $2, $3, $4, 'queued', 'not_started')`,
          [invId, tenant.id, client.id, docId],
        );
      });

      await queue.enqueue(tenant.id, 'reconcile_invoice', {
        tenantId: tenant.id,
        clientId: client.id,
        documentId: docId,
        invoiceId: invId,
        objectKey,
        sha256Hex: shaHex,
      });

      const claimed = await queue.claimNextJob('holdout-worker-1');
      if (!claimed) throw new Error(`Failed to claim job for ${tc.id}`);

      const startMs = performance.now();
      let errorMessage: string | undefined;
      try {
        await processReconcileJob(claimed, {
          pool: ctx.asApp(),
          queue,
          artifacts,
          extractor,
        });
        await queue.completeJob(claimed.id);
      } catch (err) {
        errorMessage = err instanceof Error ? err.message : String(err);
        await queue.failJob(claimed.id, errorMessage, false);
      }
      const elapsedMs = Math.round(performance.now() - startMs);

      const dbState = await ctx.withTenant(tenant.id, async (c) => {
        const invRes = await c.query<{
          status: string;
          match_status: string;
          invoice_number: string | null;
          invoice_date: string | null;
          currency: string | null;
          subtotal_minor: string | null;
          tax_minor: string | null;
          total_minor: string | null;
          vendor_name: string | null;
        }>(
          `SELECT i.status, i.match_status, i.invoice_number, i.invoice_date::text, i.currency,
                  i.subtotal_minor::text, i.tax_minor::text, i.total_minor::text, v.name AS vendor_name
           FROM invoices i
           LEFT JOIN vendors v ON v.id = i.vendor_id
           WHERE i.id = $1`,
          [invId],
        );
        const excRes = await c.query<{ exception_code: string }>(
          `SELECT exception_code FROM reconciliation_exceptions
           WHERE invoice_id = $1 AND status = 'open'
           ORDER BY created_at ASC`,
          [invId],
        );
        const lineRes = await c.query<{ line_no: number }>(
          `SELECT line_no FROM invoice_line_items WHERE invoice_id = $1`,
          [invId],
        );
        const runRes = await c.query<{
          method: string;
          input_tokens: number;
          output_tokens: number;
          cost_microusd: string;
        }>(
          `SELECT method, input_tokens, output_tokens, cost_microusd::text
           FROM extraction_runs WHERE document_id = $1 LIMIT 1`,
          [docId],
        );
        return {
          inv: invRes.rows[0]!,
          exceptions: excRes.rows.map((r: { exception_code: string }) => r.exception_code),
          lineCount: lineRes.rows.length,
          run: runRes.rows[0] ?? null,
        };
      });

      const actualExceptions = [...new Set<string>(dbState.exceptions)].sort();
      const expectedExceptions = [...new Set<string>(tc.expected.exceptionCodes)].sort();
      const statusMatched = dbState.inv.status === tc.expected.status;
      const exceptionMatched =
        expectedExceptions.length === 0
          ? actualExceptions.length === 0
          : expectedExceptions.every((code) => actualExceptions.includes(code)) &&
            actualExceptions.every((code) => expectedExceptions.includes(code));
      const passed = !errorMessage && statusMatched && exceptionMatched;

      results.push({
        id: tc.id,
        category: tc.category,
        description: tc.description,
        layout: tc.layout,
        expectedStatus: tc.expected.status,
        expectedMatchStatus: tc.expected.matchStatus,
        expectedExceptionCodes: expectedExceptions,
        actualStatus: dbState.inv.status,
        actualMatchStatus: dbState.inv.match_status,
        actualExceptionCodes: actualExceptions,
        passed,
        processingTimeMs: elapsedMs,
        extractionMethod: dbState.run?.method ?? null,
        inputTokens: dbState.run?.input_tokens ?? 0,
        outputTokens: dbState.run?.output_tokens ?? 0,
        pipelineCostMicroUsd: dbState.run ? Number(dbState.run.cost_microusd) : 0,
        extractedSnapshot: {
          vendorName: dbState.inv.vendor_name,
          invoiceNumber: dbState.inv.invoice_number,
          invoiceDate: dbState.inv.invoice_date ? dbState.inv.invoice_date.slice(0, 10) : null,
          currency: dbState.inv.currency,
          subtotalMinor: dbState.inv.subtotal_minor !== null ? Number(dbState.inv.subtotal_minor) : null,
          taxMinor: dbState.inv.tax_minor !== null ? Number(dbState.inv.tax_minor) : null,
          totalMinor: dbState.inv.total_minor !== null ? Number(dbState.inv.total_minor) : null,
          lineCount: dbState.lineCount,
        },
        ...(errorMessage ? { errorMessage } : {}),
      });

      console.log(
        `[${passed ? 'PASS' : 'FAIL'}] ${tc.id} (${tc.category}/${tc.layout}) -> status=${dbState.inv.status} method=${dbState.run?.method ?? 'none'} exceptions=[${actualExceptions.join(',')}] (${elapsedMs}ms)`,
      );
    }

    const failed = results.filter((r) => !r.passed);
    const totalIn = results.reduce((s, r) => s + r.inputTokens, 0);
    const totalOut = results.reduce((s, r) => s + r.outputTokens, 0);
    const totalCost = results.reduce((s, r) => s + r.pipelineCostMicroUsd, 0);
    const avgMs = Math.round(results.reduce((s, r) => s + r.processingTimeMs, 0) / results.length);

    const summary = {
      runAt: new Date().toISOString(),
      modelUsed,
      totalCases: results.length,
      passed: results.length - failed.length,
      failed: failed.length,
      byLayout: (['landscape_wide', 'letterhead_narrative', 'scanned_raster_pdf', 'multi_page_invoice_split'] as const).map(
        (layout) => {
          const sub = results.filter((r) => r.layout === layout);
          return {
            layout,
            passed: sub.filter((r) => r.passed).length,
            total: sub.length,
          };
        },
      ),
      avgProcessingTimeMs: avgMs,
      totalInputTokens: totalIn,
      totalOutputTokens: totalOut,
      pipelineRecordedCostUsd: Number((totalCost / 1_000_000).toFixed(6)),
      failures: failed,
    };

    writeFileSync(
      resolve(rootDir, 'evals/holdout-results.json'),
      JSON.stringify({ summary, cases: results }, null, 2),
      'utf8',
    );

    console.log('\n=== HOLDOUT SUMMARY ===');
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    await ctx.teardown();
    rmSync(artifactDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
