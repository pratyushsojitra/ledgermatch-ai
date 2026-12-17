import { extractText, getDocumentProxy } from 'unpdf';

export interface ClassifiedPdfPage {
  readonly pageNumber: number;
  readonly text: string;
  readonly pageKind: 'invoice' | 'terms_boilerplate' | 'unknown';
  readonly skipped: boolean;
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
 * Prefers false-positive KEEP over false-negative SKIP so accounting evidence is never lost.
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
      reason: 'LOW_TEXT_COVERAGE_KEEP_FOR_VISION_OR_REVIEW',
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
      reason: 'HIGH_CONFIDENCE_BOILERPLATE_TERMS',
    };
  }

  return {
    pageNumber,
    text,
    pageKind: hasInvoiceSignals ? 'invoice' : 'unknown',
    skipped: false,
    reason: hasInvoiceSignals ? 'INVOICE_SIGNALS_DETECTED' : 'UNCERTAIN_KEEP',
  };
}

export async function extractAndClassifyPdf(pdfBuffer: Buffer): Promise<{
  totalPages: number;
  pages: ClassifiedPdfPage[];
}> {
  const pdf = await getDocumentProxy(new Uint8Array(pdfBuffer));
  const { totalPages, text } = await extractText(pdf, { mergePages: false });
  const pageTexts = Array.isArray(text) ? text : [String(text ?? '')];

  const pages = pageTexts.map((pageText, idx) => classifyPageText(idx + 1, pageText));
  return { totalPages, pages };
}
