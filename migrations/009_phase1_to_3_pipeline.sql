-- 009_phase1_to_3_pipeline.sql
-- Phases 1-3: Worker RLS quota ledger, status model, maker-checker, evidence & decision persistence.

ALTER TYPE document_status ADD VALUE IF NOT EXISTS 'ready_to_approve';
ALTER TYPE document_status ADD VALUE IF NOT EXISTS 'waiting_for_receipt';
ALTER TYPE document_status ADD VALUE IF NOT EXISTS 'duplicate';
ALTER TYPE document_status ADD VALUE IF NOT EXISTS 'unsupported_document';
ALTER TYPE document_status ADD VALUE IF NOT EXISTS 'quota_exceeded';
ALTER TYPE document_status ADD VALUE IF NOT EXISTS 'on_hold';

CREATE TABLE IF NOT EXISTS extraction_quota_ledger (
  invoice_id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  period date NOT NULL,
  status text NOT NULL CHECK (status IN ('reserved', 'refunded')),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE extraction_quota_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE extraction_quota_ledger FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_extraction_quota_ledger ON extraction_quota_ledger;
CREATE POLICY tenant_isolation_extraction_quota_ledger ON extraction_quota_ledger
  USING (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON extraction_quota_ledger TO ledgermatch_app;

ALTER TABLE tenants
  ADD COLUMN IF NOT EXISTS auto_approve_matched boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS require_second_approver boolean NOT NULL DEFAULT false;

ALTER TABLE invoices
  ADD COLUMN IF NOT EXISTS created_by uuid,
  ADD COLUMN IF NOT EXISTS match_decision_json jsonb,
  ADD COLUMN IF NOT EXISTS policy_version text NOT NULL DEFAULT 'v1';

ALTER TABLE invoice_line_items
  ADD COLUMN IF NOT EXISTS evidence_snippet text,
  ADD COLUMN IF NOT EXISTS extraction_confidence numeric(4, 3);

CREATE INDEX IF NOT EXISTS invoices_fingerprint_lookup_idx
  ON invoices (tenant_id, client_id, canonical_fingerprint)
  WHERE canonical_fingerprint IS NOT NULL;

ALTER TABLE extraction_runs DROP CONSTRAINT IF EXISTS extraction_runs_method_check;
ALTER TABLE extraction_runs
  ADD CONSTRAINT extraction_runs_method_check CHECK (method IN ('text', 'vision', 'mixed'));

CREATE OR REPLACE FUNCTION worker_list_tenant_ids()
RETURNS TABLE (id uuid)
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, public AS $$
  SELECT id FROM tenants WHERE status <> 'closed';
$$;

REVOKE ALL ON FUNCTION worker_list_tenant_ids() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION worker_list_tenant_ids() TO ledgermatch_app;

CREATE OR REPLACE FUNCTION worker_claim_pending_webhooks(p_limit integer DEFAULT 10)
RETURNS TABLE (id uuid, provider text, tenant_id uuid, client_id uuid, raw_body bytea)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public AS $$
BEGIN
  RETURN QUERY
  WITH claimed AS (
    SELECT w.id
    FROM webhook_inbox w
    WHERE w.process_status IN ('received', 'queued')
    ORDER BY w.received_at ASC
    LIMIT p_limit
    FOR UPDATE OF w SKIP LOCKED
  )
  UPDATE webhook_inbox w
  SET process_status = 'processing'
  FROM claimed c
  WHERE w.id = c.id
  RETURNING w.id, w.provider, w.tenant_id, w.client_id, w.raw_body;
END $$;

REVOKE ALL ON FUNCTION worker_claim_pending_webhooks(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION worker_claim_pending_webhooks(integer) TO ledgermatch_app;
