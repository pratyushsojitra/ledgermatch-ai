import { z } from 'zod';

/**
 * Transport schema for AI invoice extraction.
 * Validated with Zod before domain arithmetic & PO reconciliation.
 * Missing values are NEVER defaulted — null/low-confidence critical fields route to needs_review.
 */
export const ExtractedLineItemSchema = z.object({
  description: z.string().min(1),
  itemCode: z.string().nullable(),
  quantity: z.string().nullable(), // Decimal string, never float
  uom: z.string().nullable(),
  unitPriceMinor: z.number().int().nullable(),
  lineTotalMinor: z.number().int().nullable(),
  poNumber: z.string().nullable().optional(),
  page: z.number().int().min(1),
  bbox: z.tuple([z.number(), z.number(), z.number(), z.number()]).nullable(),
});

export const FieldEvidenceSchema = z.object({
  page: z.number().int().min(1),
  snippet: z.string().max(300),
});

export const ExtractedInvoiceSchema = z.object({
  documentType: z.enum(['invoice', 'credit_note', 'statement', 'other']),
  vendorName: z.string().nullable(),
  vendorTaxId: z.string().nullable().optional(),
  invoiceNumber: z.string().nullable(),
  invoiceDate: z.string().nullable(),
  dueDate: z.string().nullable(),
  paymentTerms: z.string().nullable().optional(),
  currency: z.string().length(3).nullable(),
  subtotalMinor: z.number().int().nullable(),
  shippingMinor: z.number().int().nullable().optional(),
  discountMinor: z.number().int().nullable().optional(),
  taxMinor: z.number().int().nullable(),
  totalMinor: z.number().int().nullable(),
  poReferences: z.array(z.string()),
  lineItems: z.array(ExtractedLineItemSchema),
  confidence: z
    .object({
      total: z.number().min(0).max(1),
      tax: z.number().min(0).max(1),
      invoiceNumber: z.number().min(0).max(1),
      currency: z.number().min(0).max(1),
    })
    .optional(),
  evidence: z.record(z.string(), FieldEvidenceSchema).optional(),
});

export type ExtractedInvoiceDto = z.infer<typeof ExtractedInvoiceSchema>;

export function validateExtractionCompleteness(
  dto: ExtractedInvoiceDto,
  minConfidence = 0.6,
): { complete: boolean; missingFields: string[] } {
  const missing: string[] = [];
  if (!dto.vendorName || !dto.vendorName.trim()) missing.push('vendorName');
  if (!dto.invoiceNumber || !dto.invoiceNumber.trim()) missing.push('invoiceNumber');
  if (!dto.currency || dto.currency.length !== 3) missing.push('currency');
  if (dto.totalMinor === null || dto.totalMinor === undefined) missing.push('totalMinor');
  if (!dto.invoiceDate || !dto.invoiceDate.trim()) missing.push('invoiceDate');

  if (dto.confidence) {
    if (dto.confidence.total < minConfidence) missing.push('confidence.total');
    if (dto.confidence.invoiceNumber < minConfidence) missing.push('confidence.invoiceNumber');
    if (dto.confidence.currency < minConfidence) missing.push('confidence.currency');
  }

  return {
    complete: missing.length === 0,
    missingFields: missing,
  };
}
