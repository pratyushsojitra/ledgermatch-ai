import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { extractText, getDocumentProxy } from 'unpdf';

export const MAX_PDF_PAGES = 40;
export const MAX_PDF_BYTES = 15 * 1024 * 1024;

export interface ClassifiedPdfPage {
  readonly pageNumber: number;
  readonly text: string;
  readonly pageKind: 'invoice' | 'terms_boilerplate' | 'unknown';
  readonly skipped: boolean;
  readonly requiresVision: boolean;
  readonly reason: string;
}

const TERMS_KEYWORDS = [
  'terms and conditions',
  'general terms',
  'limitation of liability',
  'governing law',
  'indemnification',
  'arbitration',
  'force majeure',
];

const INVOICE_KEYWORDS = [
  'invoice',
  'bill to',
  'po number',
  'purchase order',
  'subtotal',
  'total due',
  'amount due',
  'unit price',
  'qty',
];

/**
 * Deterministic pre-LLM page classifier.
 * Detects low-text scanned pages (requiresVision=true) and skips only confident text-only boilerplate terms pages.
 */
export function classifyPageText(pageNumber: number, text: string): ClassifiedPdfPage {
  const lower = text.toLowerCase();
  const trimmed = lower.trim();

  if (trimmed.length < 30) {
    return {
      pageNumber,
      text,
      pageKind: 'unknown',
      skipped: false,
      requiresVision: true,
      reason: 'LOW_TEXT_COVERAGE_REQUIRES_VISION',
    };
  }

  const hasInvoiceSignals = INVOICE_KEYWORDS.some((kw) => lower.includes(kw));
  const termsHits = TERMS_KEYWORDS.filter((kw) => lower.includes(kw)).length;
  const digitCount = (trimmed.match(/\d/g) ?? []).length;
  const numericDensity = digitCount / Math.max(1, trimmed.length);

  if (!hasInvoiceSignals && termsHits >= 2 && numericDensity < 0.02) {
    return {
      pageNumber,
      text,
      pageKind: 'terms_boilerplate',
      skipped: true,
      requiresVision: false,
      reason: 'HIGH_CONFIDENCE_BOILERPLATE_TERMS',
    };
  }

  return {
    pageNumber,
    text,
    pageKind: hasInvoiceSignals ? 'invoice' : 'unknown',
    skipped: false,
    requiresVision: false,
    reason: hasInvoiceSignals ? 'INVOICE_SIGNALS_DETECTED' : 'UNCERTAIN_KEEP',
  };
}

export async function extractAndClassifyPdf(pdfBuffer: Buffer): Promise<{
  totalPages: number;
  pages: ClassifiedPdfPage[];
}> {
  if (pdfBuffer.byteLength > MAX_PDF_BYTES) {
    throw new Error('PDF_TOO_LARGE');
  }
  const pdf = await getDocumentProxy(new Uint8Array(pdfBuffer));
  const { totalPages, text } = await extractText(pdf, { mergePages: false });
  if (totalPages > MAX_PDF_PAGES) {
    throw new Error(`PDF_TOO_MANY_PAGES:${totalPages}`);
  }
  const pageTexts = Array.isArray(text) ? text : [String(text ?? '')];

  const pages = pageTexts.map((pageText, idx) => classifyPageText(idx + 1, pageText));
  return { totalPages, pages };
}

/**
 * Runs PDF parsing in an isolated worker_thread with timeout so a hostile PDF cannot block the main event loop.
 */
export async function extractAndClassifyPdfInWorker(
  pdfBuffer: Buffer,
  timeoutMs = 10_000,
): Promise<{ totalPages: number; pages: ClassifiedPdfPage[] }> {
  if (pdfBuffer.byteLength > MAX_PDF_BYTES) {
    throw new Error('PDF_TOO_LARGE');
  }

  return new Promise((resolve, reject) => {
    const localJs = new URL('./pdf-worker.js', import.meta.url);
    const distJs = new URL('../../dist/ai/pdf-worker.js', import.meta.url);
    const workerUrl = existsSync(fileURLToPath(localJs)) ? localJs : distJs;
    const worker = new Worker(workerUrl, {
      workerData: { pdfBuffer: new Uint8Array(pdfBuffer), maxPages: MAX_PDF_PAGES },
    });
    const timer = setTimeout(() => {
      void worker.terminate();
      reject(new Error('PDF_PARSE_TIMEOUT'));
    }, timeoutMs);

    worker.once('message', (msg: { totalPages?: number; pageTexts?: string[]; error?: string }) => {
      clearTimeout(timer);
      if (msg.error) {
        reject(new Error(msg.error));
        return;
      }
      const pageTexts = msg.pageTexts ?? [];
      resolve({
        totalPages: msg.totalPages ?? pageTexts.length,
        pages: pageTexts.map((t, i) => classifyPageText(i + 1, t)),
      });
    });

    worker.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}
