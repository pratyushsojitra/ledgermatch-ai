import type pg from 'pg';

export type JobKind = 'reconcile_invoice' | 'qbo_sync' | 'retention';

export interface ClaimedJob {
  id: string;
  tenant_id: string | null;
  kind: JobKind;
  payload: Record<string, unknown>;
  attempts: number;
  max_attempts: number;
}

const BACKOFF_MS = [30_000, 120_000, 600_000] as const;

export function computeJobBackoffMs(attempt: number, rng: () => number = Math.random): number {
  const idx = Math.min(Math.max(attempt - 1, 0), BACKOFF_MS.length - 1);
  const base = BACKOFF_MS[idx]!;
  return Math.round(base * (0.8 + rng() * 0.4));
}

export class PgJobQueue {
  constructor(private readonly pool: pg.Pool) {}

  async enqueue(
    tenantId: string | null,
    kind: JobKind,
    payload: Record<string, unknown>,
    priority = 100,
  ): Promise<string> {
    const res = await this.pool.query<{ id: string }>(
      `INSERT INTO jobs (tenant_id, kind, payload, priority)
       VALUES ($1, $2, $3::jsonb, $4)
       RETURNING id::text`,
      [tenantId, kind, JSON.stringify(payload), priority],
    );
    return res.rows[0]!.id;
  }

  async claimNextJob(workerId: string): Promise<ClaimedJob | null> {
    const res = await this.pool.query<ClaimedJob>(
      `WITH candidate AS (
         SELECT id FROM jobs
         WHERE status = 'queued' AND available_at <= now()
         ORDER BY priority ASC, available_at ASC, id ASC
         FOR UPDATE SKIP LOCKED
         LIMIT 1
       )
       UPDATE jobs j
       SET status = 'running',
           locked_by = $1,
           lease_expires_at = now() + interval '60 seconds',
           attempts = attempts + 1
       FROM candidate c
       WHERE j.id = c.id
       RETURNING j.id::text, j.tenant_id, j.kind, j.payload, j.attempts, j.max_attempts`,
      [workerId],
    );
    return res.rows[0] ?? null;
  }

  async renewLease(jobId: string, workerId: string): Promise<void> {
    await this.pool.query(
      `UPDATE jobs SET lease_expires_at = now() + interval '60 seconds'
       WHERE id = $1::bigint AND status = 'running' AND locked_by = $2`,
      [jobId, workerId],
    );
  }

  async completeJob(jobId: string): Promise<void> {
    await this.pool.query(
      `UPDATE jobs SET status = 'succeeded', locked_by = NULL, lease_expires_at = NULL, finished_at = now()
       WHERE id = $1::bigint`,
      [jobId],
    );
  }

  async failJob(jobId: string, errorCode: string, retryable = true): Promise<void> {
    const res = await this.pool.query<{ attempts: number; max_attempts: number }>(
      'SELECT attempts, max_attempts FROM jobs WHERE id = $1::bigint',
      [jobId],
    );
    const row = res.rows[0];
    const attempts = row?.attempts ?? 1;
    const maxAttempts = row?.max_attempts ?? 3;
    const isDead = !retryable || attempts >= maxAttempts;
    const delayMs = computeJobBackoffMs(attempts);

    await this.pool.query(
      `UPDATE jobs
       SET status = CASE WHEN $3::boolean THEN 'dead_letter' ELSE 'queued' END,
           locked_by = NULL,
           lease_expires_at = NULL,
           available_at = now() + ($4::text || ' milliseconds')::interval,
           last_error = left($2, 200)
       WHERE id = $1::bigint`,
      [jobId, errorCode, isDead, String(delayMs)],
    );
  }

  async sweepExpiredLeases(): Promise<number> {
    const res = await this.pool.query(
      `UPDATE jobs
       SET status = CASE WHEN attempts >= max_attempts THEN 'dead_letter' ELSE 'queued' END,
           locked_by = NULL,
           lease_expires_at = NULL,
           available_at = now() + interval '30 seconds',
           last_error = 'lease_expired'
       WHERE status = 'running' AND lease_expires_at < now()`,
    );
    return res.rowCount ?? 0;
  }
}
