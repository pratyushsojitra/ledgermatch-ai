import type { ExtractedInvoiceDto } from '../dto/extracted-invoice.dto.js';

export interface ExtractionMetadata {
  readonly model: string;
  readonly method?: 'text' | 'vision';
  readonly promptVersion: string;
  readonly schemaVersion: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedTokens: number;
  readonly costMicroUsd: number;
}

export interface AiExtractorPort {
  extractFromText(input: {
    pages: Array<{ pageNumber: number; text: string }>;
    idempotencyKey: string;
  }): Promise<{ data: ExtractedInvoiceDto; meta: ExtractionMetadata }>;

  extractFromPageImage(input: {
    pageNumber: number;
    jpegBase64: string;
    idempotencyKey: string;
  }): Promise<{ data: ExtractedInvoiceDto; meta: ExtractionMetadata }>;
}

export interface AuditLogPort {
  append(event: {
    tenantId: string;
    clientId: string;
    actorType: 'user' | 'system' | 'integration';
    actorId: string;
    aggregateType: string;
    aggregateId: string;
    action: string;
    beforeState?: unknown;
    afterState?: unknown;
    reason?: string;
    correlationId?: string;
  }): Promise<void>;
}
