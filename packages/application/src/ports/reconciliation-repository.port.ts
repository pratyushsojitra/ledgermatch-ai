import type { MatchDecision } from '@ledgermatch/domain';

export interface PoCsvRow {
  readonly poNumber: string;
  readonly vendorName: string;
  readonly currency: string;
  readonly lineNo: number;
  readonly itemCode: string | null;
  readonly description: string;
  readonly orderedQty: string;
  readonly uom: string;
  readonly unitPriceMinor: number | bigint;
}

export interface ReceiptCsvRow {
  readonly receiptNumber: string;
  readonly poNumber: string;
  readonly vendorName: string;
  readonly lineNo: number;
  readonly receivedQty: string;
  readonly acceptedQty: string;
  readonly uom: string;
}

export interface IngestInvoiceInput {
  readonly createdBy?: string | null;
  readonly filename: string;
  readonly sha256Hex: string;
  readonly byteSize: number;
  readonly vendorName: string;
  readonly invoiceNumber: string;
  readonly invoiceDate: string;
  readonly currency: string;
  readonly poNumber: string | null;
  readonly subtotalMinor: number;
  readonly taxMinor: number;
  readonly shippingMinor: number;
  readonly discountMinor: number;
  readonly totalMinor: number;
  readonly lines: Array<{
    readonly lineNo: number;
    readonly itemCode: string | null;
    readonly description: string;
    readonly quantity: string;
    readonly uom: string;
    readonly unitPriceMinor: number;
    readonly lineTotalMinor: number;
    readonly evidencePage: number;
  }>;
}

export interface InvoiceSummaryDto {
  readonly id: string;
  readonly invoiceNumber: string | null;
  readonly vendorName: string | null;
  readonly currency: string | null;
  readonly totalMinor: number | null;
  readonly status: string;
  readonly matchStatus: string;
  readonly rowVersion: number;
  readonly createdAt: string;
}

export interface InvoiceDetailDto extends InvoiceSummaryDto {
  readonly poNumberCandidates: string[];
  readonly lines: Array<{
    readonly id: string;
    readonly lineNo: number;
    readonly itemCode: string | null;
    readonly description: string;
    readonly quantity: string | null;
    readonly uom: string | null;
    readonly unitPriceMinor: number | null;
    readonly lineTotalMinor: number | null;
    readonly evidencePage: number | null;
  }>;
  readonly exceptions: Array<{
    readonly id: string;
    readonly exceptionCode: string;
    readonly severity: string;
    readonly status: string;
    readonly expectedValue: unknown;
    readonly actualValue: unknown;
  }>;
  readonly auditLogs: Array<{
    readonly id: number;
    readonly action: string;
    readonly actorType: string;
    readonly reason: string | null;
    readonly occurredAt: string;
  }>;
  readonly disputeEmailDraft: string | null;
}

export interface PoSummaryDto {
  readonly id: string;
  readonly poNumber: string;
  readonly vendorName: string;
  readonly currency: string;
  readonly status: string;
  readonly lineCount: number;
  readonly totalMinor: number;
  readonly acceptedQtySum: string;
}

export interface VendorSummaryDto {
  readonly id: string;
  readonly name: string;
  readonly currency: string | null;
  readonly status: string;
  readonly createdAt: string;
}

export interface ReconciliationRepositoryPort {
  importPurchaseOrders(
    tenantId: string,
    membershipId: string,
    clientId: string,
    rows: readonly PoCsvRow[],
  ): Promise<{ importJobId: string; processedRows: number }>;

  importReceipts(
    tenantId: string,
    membershipId: string,
    clientId: string,
    rows: readonly ReceiptCsvRow[],
  ): Promise<{ importJobId: string; processedRows: number; errorRows: number }>;

  ingestAndReconcileInvoice(
    tenantId: string,
    membershipId: string,
    clientId: string,
    input: IngestInvoiceInput,
  ): Promise<{ invoiceId: string; decision: MatchDecision; duplicateOfDocumentId: string | null }>;

  listInvoices(
    tenantId: string,
    membershipId: string,
    clientId: string,
  ): Promise<InvoiceSummaryDto[]>;

  listPurchaseOrders(
    tenantId: string,
    membershipId: string,
    clientId: string,
  ): Promise<PoSummaryDto[]>;

  listVendors(
    tenantId: string,
    membershipId: string,
    clientId: string,
  ): Promise<VendorSummaryDto[]>;

  getInvoiceDetail(
    tenantId: string,
    membershipId: string,
    invoiceId: string,
  ): Promise<InvoiceDetailDto | null>;

  applyInvoiceDecision(
    tenantId: string,
    membershipId: string,
    userId: string,
    invoiceId: string,
    input: {
      decision: 'approve' | 'override' | 'reject' | 'hold';
      reason?: string;
      expectedVersion: number;
    },
  ): Promise<{ invoiceId: string; status: string; rowVersion: number }>;
}
