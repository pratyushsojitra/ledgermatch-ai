import { z } from 'zod';

/**
 * Transport schema for AI invoice extraction (Section 4.2 of blueprint).
 * Validated with Zod before domain arithmetic & PO reconciliation.
 */
export const ExtractedLineItemSchema = z.object({
  description: z.string().min(1),
  itemCode: z.string().nullable(),
  quantity: z.string().nullable(), // Decimal string, never float
  uom: z.string().nullable(),
  unitPriceMinor: z.number().int().nullable(),
  lineTotalMinor: z.number().int().nullable(),
  page: z.number().int().min(1),
  bbox: z.tuple([z.number(), z.number(), z.number(), z.number()]).nullable(),
});

export const ExtractedInvoiceSchema = z.object({
  documentType: z.enum(['invoice', 'credit_note', 'statement', 'other']),
  vendorName: z.string().nullable(),
  invoiceNumber: z.string().nullable(),
  invoiceDate: z.string().nullable(),
  dueDate: z.string().nullable(),
  currency: z.string().length(3).nullable(),
  subtotalMinor: z.number().int().nullable(),
  taxMinor: z.number().int().nullable(),
  totalMinor: z.number().int().nullable(),
  poReferences: z.array(z.string()),
  lineItems: z.array(ExtractedLineItemSchema),
});

export type ExtractedInvoiceDto = z.infer<typeof ExtractedInvoiceSchema>;
