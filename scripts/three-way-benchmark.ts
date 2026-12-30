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
  BENCHMARK_CASES,
  formatCaseMoney,
  type BenchmarkCase,
  type BenchmarkCategory,
} from '../evals/src/benchmark-cases.js';
import { renderSyntheticInvoicePdf } from '../evals/src/benchmark-pdf.js';

interface CaseRunResult {
  id: string;
  category: BenchmarkCategory;
  description: string;
  layout: string;
  expectedStatus: string;
  expectedMatchStatus: string;
  expectedExceptionCodes: string[];
  actualStatus: string;
  actualMatchStatus: string;
  actualExceptionCodes: string[];
  statusMatched: boolean;
  exceptionMatched: boolean;
  passed: boolean;
  processingTimeMs: number;
  llmInvoked: boolean;
  extractionMethod: string | null;
  modelName: string | null;
  inputTokens: number;
  outputTokens: number;
  pipelineCostMicroUsd: number;
  fieldAccuracy: {
    evaluated: boolean;
    vendorName: boolean;
    invoiceNumber: boolean;
    invoiceDate: boolean;
    currency: boolean;
    subtotalMinor: boolean;
    taxMinor: boolean;
    totalMinor: boolean;
    lineCount: boolean;
    lineAmounts: boolean;
    poLinkOrRef: boolean;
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
  };
  errorMessage?: string;
}

function normText(s: string | null | undefined): string {
  return (s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function normAlnum(s: string | null | undefined): string {
  return (s ?? '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

async function seedCasePosAndReceipts(
  ctx: Awaited<ReturnType<typeof createIntegrationDb>>,
  tenantId: string,
  clientId: string,
  vendorCache: Map<string, string>,
  poCache: Set<string>,
  seedPos: BenchmarkCase['seedPos'],
): Promise<void> {
  if (seedPos.length === 0) return;

  const groupedByPo = new Map<string, BenchmarkCase['seedPos']>();
  for (const line of seedPos) {
    const arr = groupedByPo.get(line.poNumber) ?? [];
    arr.push(line);
    groupedByPo.set(line.poNumber, arr);
  }

  for (const [poNumber, lines] of groupedByPo) {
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
    if (!apiKey || !model) {
      throw new Error('OPENAI_API_KEY and OPENAI_EXTRACTION_MODEL are required when provider=openai');
    }
    extractor = new OpenAiInvoiceExtractor({ apiKey, model });
    modelUsed = `openai:${model}`;
  } else {
    const apiKey = process.env.GEMINI_API_KEY;
    const model = process.env.GEMINI_EXTRACTION_MODEL;
    if (!apiKey || !model) {
      throw new Error('GEMINI_API_KEY and GEMINI_EXTRACTION_MODEL are required to run real LLM benchmark');
    }
    extractor = new GeminiInvoiceExtractor({ apiKey, model });
    modelUsed = `gemini:${model}`;
  }

  // Write down pre-run expected outcomes BEFORE running any case
  const expectedManifestPath = resolve(rootDir, 'evals/benchmark-expected.json');
  writeFileSync(
    expectedManifestPath,
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        policy: {
          maxPriceVarianceBps: 50,
          maxRoundingDeltaMinor: 2,
          allowOverbillQty: false,
          taxMode: 'rate',
          expectedTaxRateBps: 800,
          taxToleranceMinor: 2,
        },
        totalCases: BENCHMARK_CASES.length,
        cases: BENCHMARK_CASES.map((c) => ({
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

  const artifactDir = join(tmpdir(), `ledgermatch-benchmark-${Date.now()}`);
  mkdirSync(artifactDir, { recursive: true });
  const artifacts = new LocalArtifactStore(artifactDir);

  const ctx = await createIntegrationDb();
  const results: CaseRunResult[] = [];
  const pdfBuffersByCase = new Map<string, Buffer>();

  try {
    const tenant = await ctx.seedTenant({
      name: 'Benchmark Firm',
      planCode: 'enterprise',
      monthlyExtractionLimit: 500,
      autoApproveMatched: false,
      requireSecondApprover: false,
    });
    const client = await ctx.seedClient(tenant.id, {
      displayName: 'Apex Demo Client',
      defaultCurrency: 'USD',
    });

    // Configure real DB reconciliation policy (8.00% tax check, 0.50% max price variance)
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

    console.log(`\nRunning LedgerMatch 3-Way Match Benchmark (${BENCHMARK_CASES.length} cases) using ${modelUsed}...\n`);

    for (const testCase of BENCHMARK_CASES) {
      await seedCasePosAndReceipts(ctx, tenant.id, client.id, vendorCache, poCache, testCase.seedPos);

      let pdfBuf: Buffer;
      if (testCase.reusePdfFromCaseId) {
        const prev = pdfBuffersByCase.get(testCase.reusePdfFromCaseId);
        if (!prev) {
          throw new Error(`Missing prior PDF buffer for ${testCase.reusePdfFromCaseId}`);
        }
        pdfBuf = prev;
      } else {
        pdfBuf = renderSyntheticInvoicePdf({
          layout: testCase.layout,
          vendorName: testCase.invoice.vendorName,
          vendorAddress: testCase.invoice.vendorAddress,
          invoiceNumber: testCase.invoice.invoiceNumber,
          invoiceDate: testCase.invoice.invoiceDate,
          dueDate: testCase.invoice.dueDate,
          currency: testCase.invoice.currency,
          poNumberHeader: testCase.invoice.poNumberHeader,
          subtotalFormatted: formatCaseMoney(testCase.invoice.subtotalMinor, testCase.invoice.currency),
          taxLabel: testCase.invoice.taxLabel,
          taxFormatted: formatCaseMoney(testCase.invoice.taxMinor, testCase.invoice.currency),
          totalFormatted: formatCaseMoney(testCase.invoice.totalMinor, testCase.invoice.currency),
          lines: testCase.invoice.lines.map((l) => ({
            lineNo: l.lineNo,
            itemCode: l.itemCode,
            description: l.description,
            qty: l.qty,
            uom: l.uom,
            unitPriceFormatted: formatCaseMoney(l.unitPriceMinor, testCase.invoice.currency),
            lineTotalFormatted: formatCaseMoney(l.lineTotalMinor, testCase.invoice.currency),
            poNumber: l.poNumber,
          })),
        });
      }
      pdfBuffersByCase.set(testCase.id, pdfBuf);

      const docId = randomUUID();
      const invId = randomUUID();
      const shaHex = createHash('sha256').update(pdfBuf).digest('hex');
      const objectKey = `tenants/${tenant.id}/clients/${client.id}/${docId}.pdf`;
      await artifacts.putObject(objectKey, pdfBuf);

      await ctx.withTenant(tenant.id, async (c) => {
        await c.query(
          `INSERT INTO documents (id, tenant_id, client_id, source_kind, original_filename, media_type, byte_size, content_sha256, object_key, ingestion_state)
           VALUES ($1, $2, $3, 'upload', $4, 'application/pdf', $5, $6, $7, 'queued')`,
          [docId, tenant.id, client.id, `${testCase.id}.pdf`, pdfBuf.length, Buffer.from(shaHex, 'hex'), objectKey],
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

      const claimed = await queue.claimNextJob('benchmark-worker-1');
      if (!claimed) {
        throw new Error(`Failed to claim queued job for ${testCase.id}`);
      }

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
        const lineRes = await c.query<{
          line_no: number;
          quantity: string;
          unit_price_minor: string;
          line_total_minor: string;
          po_line_item_id: string | null;
        }>(
          `SELECT line_no, quantity::text, unit_price_minor::text, line_total_minor::text, po_line_item_id
           FROM invoice_line_items
           WHERE invoice_id = $1
           ORDER BY line_no ASC`,
          [invId],
        );
        const runRes = await c.query<{
          method: string;
          model_name: string;
          input_tokens: number;
          output_tokens: number;
          cost_microusd: string;
        }>(
          `SELECT method, model_name, input_tokens, output_tokens, cost_microusd::text
           FROM extraction_runs
           WHERE document_id = $1
           LIMIT 1`,
          [docId],
        );
        return {
          inv: invRes.rows[0]!,
          exceptions: excRes.rows.map((r: { exception_code: string }) => r.exception_code),
          lines: lineRes.rows,
          run: runRes.rows[0] ?? null,
        };
      });

      const actualExceptions = [...new Set<string>(dbState.exceptions)].sort();
      const expectedExceptions = [...new Set<string>(testCase.expected.exceptionCodes)].sort();
      const statusMatched = dbState.inv.status === testCase.expected.status;
      const exceptionMatched =
        expectedExceptions.length === 0
          ? actualExceptions.length === 0
          : expectedExceptions.every((code) => actualExceptions.includes(code)) &&
            actualExceptions.every((code) => expectedExceptions.includes(code));
      const passed = !errorMessage && statusMatched && exceptionMatched;

      const llmInvoked = dbState.run !== null;
      const extSubtotal = dbState.inv.subtotal_minor !== null ? Number(dbState.inv.subtotal_minor) : null;
      const extTax = dbState.inv.tax_minor !== null ? Number(dbState.inv.tax_minor) : null;
      const extTotal = dbState.inv.total_minor !== null ? Number(dbState.inv.total_minor) : null;

      const lineAmountsOk =
        dbState.lines.length === testCase.invoice.lines.length &&
        testCase.invoice.lines.every((expL, idx) => {
          const actL = dbState.lines[idx];
          if (!actL) return false;
          return (
            Number(actL.quantity) === Number(expL.qty) &&
            Number(actL.unit_price_minor) === expL.unitPriceMinor &&
            Number(actL.line_total_minor) === expL.lineTotalMinor
          );
        });

      const poLinkOk =
        dbState.lines.length > 0 &&
        dbState.lines.every((l: { po_line_item_id: string | null }) => l.po_line_item_id !== null);

      const caseRes: CaseRunResult = {
        id: testCase.id,
        category: testCase.category,
        description: testCase.description,
        layout: testCase.layout,
        expectedStatus: testCase.expected.status,
        expectedMatchStatus: testCase.expected.matchStatus,
        expectedExceptionCodes: expectedExceptions,
        actualStatus: dbState.inv.status,
        actualMatchStatus: dbState.inv.match_status,
        actualExceptionCodes: actualExceptions,
        statusMatched,
        exceptionMatched,
        passed,
        processingTimeMs: elapsedMs,
        llmInvoked,
        extractionMethod: dbState.run?.method ?? null,
        modelName: dbState.run?.model_name ?? null,
        inputTokens: dbState.run?.input_tokens ?? 0,
        outputTokens: dbState.run?.output_tokens ?? 0,
        pipelineCostMicroUsd: dbState.run ? Number(dbState.run.cost_microusd) : 0,
        fieldAccuracy: {
          evaluated: llmInvoked,
          vendorName: normText(dbState.inv.vendor_name) === normText(testCase.invoice.vendorName),
          invoiceNumber: normAlnum(dbState.inv.invoice_number) === normAlnum(testCase.invoice.invoiceNumber),
          invoiceDate: (dbState.inv.invoice_date ?? '').slice(0, 10) === testCase.invoice.invoiceDate,
          currency: (dbState.inv.currency ?? '').toUpperCase() === testCase.invoice.currency.toUpperCase(),
          subtotalMinor: extSubtotal === testCase.invoice.subtotalMinor,
          taxMinor: extTax === testCase.invoice.taxMinor,
          totalMinor: extTotal === testCase.invoice.totalMinor,
          lineCount: dbState.lines.length === testCase.invoice.lines.length,
          lineAmounts: lineAmountsOk,
          poLinkOrRef: poLinkOk,
          extractedSnapshot: {
            vendorName: dbState.inv.vendor_name,
            invoiceNumber: dbState.inv.invoice_number,
            invoiceDate: dbState.inv.invoice_date ? dbState.inv.invoice_date.slice(0, 10) : null,
            currency: dbState.inv.currency,
            subtotalMinor: extSubtotal,
            taxMinor: extTax,
            totalMinor: extTotal,
            lineCount: dbState.lines.length,
          },
        },
        ...(errorMessage ? { errorMessage } : {}),
      };

      results.push(caseRes);
      const badge = passed ? 'PASS' : 'FAIL';
      console.log(
        `[${badge}] ${testCase.id} (${testCase.category}/${testCase.layout}) -> status=${dbState.inv.status} exceptions=[${actualExceptions.join(',')}] (${elapsedMs}ms, in=${caseRes.inputTokens}, out=${caseRes.outputTokens})`,
      );
    }

    // Compute Aggregate Report
    const correctCases = results.filter((r) => r.category === 'correct');
    const errorCases = results.filter((r) => r.category !== 'correct');
    const falsePositives = correctCases.filter((r) => !r.passed);

    const byErrorType = (['duplicate_charge', 'price_variance', 'tax_mismatch'] as const).map((cat) => {
      const subset = results.filter((r) => r.category === cat);
      const caught = subset.filter((r) => r.passed).length;
      return {
        category: cat,
        caught,
        total: subset.length,
        ratePct: subset.length > 0 ? Number(((caught / subset.length) * 100).toFixed(1)) : 0,
      };
    });

    const totalErrorsCaught = errorCases.filter((r) => r.passed).length;
    const sha256SkippedCases = results.filter(
      (r) => r.actualStatus === 'duplicate' && r.actualExceptionCodes.includes('DUPLICATE_EXACT_SHA256'),
    );
    const llmAttemptedCases = results.filter(
      (r) => !(r.actualStatus === 'duplicate' && r.actualExceptionCodes.includes('DUPLICATE_EXACT_SHA256')),
    );
    const llmApiOrSchemaErrors = llmAttemptedCases.filter((r) => Boolean(r.errorMessage));
    const llmPersistedCases = results.filter((r) => r.fieldAccuracy.evaluated);
    const llmExtractedFullCases = llmPersistedCases.filter(
      (r) => r.fieldAccuracy.extractedSnapshot.totalMinor !== null,
    );
    const pct = (count: number, total: number) =>
      total > 0 ? Number(((count / total) * 100).toFixed(1)) : 0;

    const fieldStats = {
      llmAttemptedCases: llmAttemptedCases.length,
      sha256DedupSkippedCases: sha256SkippedCases.length,
      llmApiOrSchemaErrors: llmApiOrSchemaErrors.length,
      persistedExtractionRuns: llmPersistedCases.length,
      completedAllStagesCount: llmExtractedFullCases.length,
      vendorNamePctOfAttempted: pct(llmAttemptedCases.filter((r) => r.fieldAccuracy.vendorName).length, llmAttemptedCases.length),
      invoiceNumberPctOfAttempted: pct(llmAttemptedCases.filter((r) => r.fieldAccuracy.invoiceNumber).length, llmAttemptedCases.length),
      invoiceDatePctOfAttempted: pct(llmAttemptedCases.filter((r) => r.fieldAccuracy.invoiceDate).length, llmAttemptedCases.length),
      currencyPctOfAttempted: pct(llmAttemptedCases.filter((r) => r.fieldAccuracy.currency).length, llmAttemptedCases.length),
      subtotalMinorPctOfAttempted: pct(llmAttemptedCases.filter((r) => r.fieldAccuracy.subtotalMinor).length, llmAttemptedCases.length),
      taxMinorPctOfAttempted: pct(llmAttemptedCases.filter((r) => r.fieldAccuracy.taxMinor).length, llmAttemptedCases.length),
      totalMinorPctOfAttempted: pct(llmAttemptedCases.filter((r) => r.fieldAccuracy.totalMinor).length, llmAttemptedCases.length),
      lineCountPctOfAttempted: pct(llmAttemptedCases.filter((r) => r.fieldAccuracy.lineCount).length, llmAttemptedCases.length),
      lineAmountsPctOfAttempted: pct(llmAttemptedCases.filter((r) => r.fieldAccuracy.lineAmounts).length, llmAttemptedCases.length),
      allCoreFieldsExactPctOfAttempted: pct(
        llmAttemptedCases.filter(
          (r) =>
            r.fieldAccuracy.vendorName &&
            r.fieldAccuracy.invoiceNumber &&
            r.fieldAccuracy.invoiceDate &&
            r.fieldAccuracy.currency &&
            r.fieldAccuracy.subtotalMinor &&
            r.fieldAccuracy.taxMinor &&
            r.fieldAccuracy.totalMinor &&
            r.fieldAccuracy.lineAmounts,
        ).length,
        llmAttemptedCases.length,
      ),
      allCoreFieldsExactPctOfSchemaValidGrounded: pct(
        llmExtractedFullCases.filter(
          (r) =>
            r.fieldAccuracy.vendorName &&
            r.fieldAccuracy.invoiceNumber &&
            r.fieldAccuracy.invoiceDate &&
            r.fieldAccuracy.currency &&
            r.fieldAccuracy.subtotalMinor &&
            r.fieldAccuracy.taxMinor &&
            r.fieldAccuracy.totalMinor &&
            r.fieldAccuracy.lineAmounts,
        ).length,
        llmExtractedFullCases.length,
      ),
    };

    const totalMs = results.reduce((s, r) => s + r.processingTimeMs, 0);
    const llmMs = llmAttemptedCases.reduce((s, r) => s + r.processingTimeMs, 0);
    const totalInputTokens = results.reduce((s, r) => s + r.inputTokens, 0);
    const totalOutputTokens = results.reduce((s, r) => s + r.outputTokens, 0);
    const totalPipelineCostMicroUsd = results.reduce((s, r) => s + r.pipelineCostMicroUsd, 0);
    const failedCases = results.filter((r) => !r.passed);

    const summary = {
      runAt: new Date().toISOString(),
      modelUsed,
      totalCases: results.length,
      overallPassed: results.filter((r) => r.passed).length,
      errorsCaughtTotal: `${totalErrorsCaught} / ${errorCases.length}`,
      errorsCaughtByType: byErrorType,
      falsePositives: {
        count: falsePositives.length,
        totalCorrect: correctCases.length,
        ratePct: pct(falsePositives.length, correctCases.length),
      },
      fieldExtractionAccuracy: fieldStats,
      timing: {
        avgProcessingTimeMsAll: Math.round(totalMs / Math.max(1, results.length)),
        avgProcessingTimeMsLlmAttempted: Math.round(llmMs / Math.max(1, llmAttemptedCases.length)),
        totalWallTimeMs: totalMs,
      },
      apiUsageAndCost: {
        modelUsed,
        totalInputTokensRecorded: totalInputTokens,
        totalOutputTokensRecorded: totalOutputTokens,
        pipelineRecordedCostUsd: Number((totalPipelineCostMicroUsd / 1_000_000).toFixed(6)),
      },
      failedCases: failedCases.map((f) => ({
        id: f.id,
        category: f.category,
        layout: f.layout,
        description: f.description,
        expectedStatus: f.expectedStatus,
        actualStatus: f.actualStatus,
        expectedExceptionCodes: f.expectedExceptionCodes,
        actualExceptionCodes: f.actualExceptionCodes,
        errorMessage: f.errorMessage ?? null,
        extractedSnapshot: f.fieldAccuracy.extractedSnapshot,
      })),
    };

    const resultsPath = resolve(rootDir, 'evals/benchmark-results.json');
    writeFileSync(resultsPath, JSON.stringify({ summary, cases: results }, null, 2), 'utf8');

    const mdLines = [
      '# LedgerMatch AI — 3-Way Matching Benchmark Report',
      '',
      `- **Run At:** ${summary.runAt}`,
      `- **Model Used:** \`${modelUsed}\``,
      `- **Database:** Isolated throwaway PostgreSQL 16 test database (\`ledgermatch_app\` with RLS)`,
      `- **Total Cases:** ${summary.totalCases} (${correctCases.length} correct, ${errorCases.length} error cases across 6 PDF layouts)`,
      `- **Overall Passed:** ${summary.overallPassed} / ${summary.totalCases} (${pct(summary.overallPassed, summary.totalCases)}%)`,
      '',
      '## 1. Error Detection & False Positives',
      '',
      `- **Total Errors Caught:** ${totalErrorsCaught} / ${errorCases.length} (${pct(totalErrorsCaught, errorCases.length)}%)`,
      ...byErrorType.map(
        (b) => `- **${b.category}:** ${b.caught} / ${b.total} (${b.ratePct}%)`,
      ),
      `- **False Positives on Correct Invoices:** ${falsePositives.length} / ${correctCases.length} (${summary.falsePositives.ratePct}%)`,
      '',
      '## 2. Field Extraction Accuracy (LLM-Attempted Invoices)',
      '',
      `- **LLM Attempted Cases:** ${fieldStats.llmAttemptedCases} (${fieldStats.sha256DedupSkippedCases} exact SHA-256 duplicates short-circuited before LLM)`,
      `- **LLM Schema/API Errors (thrown before persisting extraction_runs):** ${fieldStats.llmApiOrSchemaErrors}`,
      `- **Persisted Extraction Runs:** ${fieldStats.persistedExtractionRuns} (${fieldStats.completedAllStagesCount} passed grounding & persisted all invoice fields)`,
      `- **Vendor Name (of ${fieldStats.llmAttemptedCases} attempted):** ${fieldStats.vendorNamePctOfAttempted}%`,
      `- **Invoice Number (of ${fieldStats.llmAttemptedCases} attempted):** ${fieldStats.invoiceNumberPctOfAttempted}%`,
      `- **Invoice Date (of ${fieldStats.llmAttemptedCases} attempted):** ${fieldStats.invoiceDatePctOfAttempted}%`,
      `- **Currency (of ${fieldStats.llmAttemptedCases} attempted):** ${fieldStats.currencyPctOfAttempted}%`,
      `- **Subtotal Minor Units (of ${fieldStats.llmAttemptedCases} attempted):** ${fieldStats.subtotalMinorPctOfAttempted}%`,
      `- **Tax Minor Units (of ${fieldStats.llmAttemptedCases} attempted):** ${fieldStats.taxMinorPctOfAttempted}%`,
      `- **Total Minor Units (of ${fieldStats.llmAttemptedCases} attempted):** ${fieldStats.totalMinorPctOfAttempted}%`,
      `- **Line Count (of ${fieldStats.llmAttemptedCases} attempted):** ${fieldStats.lineCountPctOfAttempted}%`,
      `- **Line Qty & Prices (of ${fieldStats.llmAttemptedCases} attempted):** ${fieldStats.lineAmountsPctOfAttempted}%`,
      `- **All Core Fields Exact Match (of ${fieldStats.llmAttemptedCases} attempted):** ${fieldStats.allCoreFieldsExactPctOfAttempted}%`,
      `- **All Core Fields Exact Match (among ${fieldStats.completedAllStagesCount} schema-valid & grounded runs):** ${fieldStats.allCoreFieldsExactPctOfSchemaValidGrounded}%`,
      '',
      '## 3. Latency & Estimated API Cost',
      '',
      `- **Average Processing Time (all ${results.length} cases):** ${summary.timing.avgProcessingTimeMsAll} ms/invoice`,
      `- **Average Processing Time (LLM-attempted ${fieldStats.llmAttemptedCases} cases):** ${summary.timing.avgProcessingTimeMsLlmAttempted} ms/invoice`,
      `- **Total Recorded Input Tokens (persisted runs):** ${totalInputTokens.toLocaleString('en-US')}`,
      `- **Total Recorded Output Tokens (persisted runs):** ${totalOutputTokens.toLocaleString('en-US')}`,
      `- **Recorded API Cost on Persisted Runs (\`(in + out*4)/10\` microUSD):** \$${summary.apiUsageAndCost.pipelineRecordedCostUsd.toFixed(6)}`,
      '',
      '## 4. Failed Cases',
      '',
      ...(failedCases.length === 0
        ? ['None — 0 failed cases.']
        : failedCases.map(
            (f) =>
              `- **${f.id}** (\`${f.category}\`, \`${f.layout}\`): expected \`${f.expectedStatus}\` [${f.expectedExceptionCodes.join(', ')}], got \`${f.actualStatus}\` [${f.actualExceptionCodes.join(', ')}]${f.errorMessage ? ` — error: ${f.errorMessage}` : ''}`,
          )),
      '',
      '## 5. Command to Reproduce',
      '',
      '```powershell',
      'pnpm eval:benchmark',
      '```',
      '',
    ];

    const reportPath = resolve(rootDir, 'evals/BENCHMARK_REPORT.md');
    writeFileSync(reportPath, mdLines.join('\n'), 'utf8');

    console.log('\n=== BENCHMARK SUMMARY ===');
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
