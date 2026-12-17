import { Worker } from 'bullmq';
import { Redis } from 'ioredis';

const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379';
const connection = new Redis(redisUrl, { maxRetriesPerRequest: null });

export interface ReconciliationJobPayload {
  tenantId: string;
  aggregateId: string;
  eventId: string;
  schemaVersion: number;
  correlationId: string;
}

// 8GB RAM safety: concurrency=1 so PDF rendering never spikes memory
const worker = new Worker<ReconciliationJobPayload>(
  'ledgermatch-pipeline',
  async (job) => {
    const { tenantId, aggregateId, correlationId } = job.data;
    // Queue payload contains IDs only (never raw PDFs, OCR text, or OAuth tokens).
    // Resolve tenant context from trusted Postgres record via withTenantSystem().
    console.info(
      JSON.stringify({
        msg: 'processing_reconciliation_job',
        jobId: job.id,
        tenantId,
        aggregateId,
        correlationId,
      }),
    );
  },
  {
    connection,
    concurrency: 1,
  },
);

worker.on('failed', (job, err) => {
  console.error(JSON.stringify({ msg: 'job_failed', jobId: job?.id, error: err.message }));
});
