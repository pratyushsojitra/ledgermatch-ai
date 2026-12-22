-- 007_phase2_3_queue_and_extraction.sql
-- Phase 2 & 3: Extraction method/quota tracking + Postgres-backed job queue (no Redis/BullMQ).

ALTER TABLE extraction_runs
  ADD COLUMN IF NOT EXISTS method text NOT NULL DEFAULT 'text' CHECK (method IN ('text', 'vision'));

ALTER TABLE tenants
  ADD COLUMN IF NOT EXISTS monthly_extraction_limit integer NOT NULL DEFAULT 500 CHECK (monthly_extraction_limit >= 0),
  ADD COLUMN IF NOT EXISTS monthly_extractions_used integer NOT NULL DEFAULT 0 CHECK (monthly_extractions_used >= 0),
  ADD COLUMN IF NOT EXISTS monthly_extractions_period date NOT NULL DEFAULT (date_trunc('month', now() AT TIME ZONE 'UTC'))::date;

CREATE TABLE IF NOT EXISTS jobs (
  id bigserial PRIMARY KEY,
  tenant_id uuid REFERENCES tenants(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('reconcile_invoice', 'qbo_sync', 'retention')),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'succeeded', 'dead_letter')),
  priority integer NOT NULL DEFAULT 100,
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 3,
  locked_by text,
  lease_expires_at timestamptz,
  available_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS jobs_claim_idx ON jobs (status, priority, available_at, id)
  WHERE status = 'queued';
CREATE INDEX IF NOT EXISTS jobs_lease_idx ON jobs (status, lease_expires_at)
  WHERE status = 'running';

GRANT SELECT, INSERT, UPDATE, DELETE ON jobs TO ledgermatch_app;
GRANT USAGE, SELECT ON SEQUENCE jobs_id_seq TO ledgermatch_app;
