-- LedgerMatch Hardened RLS, Triggers & Role Separation (002_rls_and_triggers.sql)

-- 1. Automatic updated_at trigger
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS trigger AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'tenants','tenant_memberships','clients','vendors','purchase_orders',
    'import_jobs','invoices','invoice_line_items','reconciliation_exceptions',
    'qbo_connections','qbo_sync_records','billing_subscriptions'
  ] LOOP
    EXECUTE format(
      'CREATE TRIGGER trg_%I_updated_at BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION set_updated_at()',
      t, t
    );
  END LOOP;
END $$;

-- 2. Append-only enforcement triggers (defense-in-depth beyond REVOKE)
CREATE OR REPLACE FUNCTION prevent_append_only_mutation()
RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Table % is append-only; % is prohibited', TG_TABLE_NAME, TG_OP;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_audit_logs_append_only
  BEFORE UPDATE OR DELETE ON reconciliation_audit_logs
  FOR EACH ROW EXECUTE FUNCTION prevent_append_only_mutation();

CREATE TRIGGER trg_billing_credits_append_only
  BEFORE UPDATE OR DELETE ON billing_credits
  FOR EACH ROW EXECUTE FUNCTION prevent_append_only_mutation();

-- 3. Tenant-level RLS on all tenant-owned tables
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'tenant_memberships','clients','member_client_access','vendors','purchase_orders',
    'po_line_items','goods_receipts','goods_receipt_line_items','import_jobs',
    'documents','document_pages','extraction_runs','invoices',
    'invoice_line_items','invoice_po_allocations','reconciliation_exceptions',
    'reconciliation_audit_logs','qbo_connections','qbo_entity_cache','qbo_sync_records',
    'outbox_events','billing_credits','billing_subscriptions','idempotency_records'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation_%I ON %I
       USING (tenant_id = nullif(current_setting(%L, true), %L)::uuid)
       WITH CHECK (tenant_id = nullif(current_setting(%L, true), %L)::uuid)',
      t, t, 'app.current_tenant_id', '', 'app.current_tenant_id', ''
    );
  END LOOP;
END $$;

ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_root_isolation ON tenants
  USING (id = nullif(current_setting('app.current_tenant_id', true),'')::uuid)
  WITH CHECK (id = nullif(current_setting('app.current_tenant_id', true),'')::uuid);

-- 4. Per-User Client-Scope RESTRICTIVE RLS (defense-in-depth!)
-- When app.current_membership_id is set (API requests), a non-owner/non-admin user
-- can ONLY access clients explicitly granted in member_client_access.
-- Workers/system jobs set app.actor_scope = 'system' after resolving trusted persisted jobs.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'vendors','purchase_orders','po_line_items','goods_receipts','goods_receipt_line_items',
    'import_jobs','documents','document_pages','extraction_runs','invoices',
    'invoice_line_items','invoice_po_allocations','reconciliation_exceptions',
    'reconciliation_audit_logs','qbo_connections','qbo_entity_cache','qbo_sync_records',
    'outbox_events'
  ] LOOP
    EXECUTE format(
      'CREATE POLICY client_scope_restrictive_%I ON %I AS RESTRICTIVE
       USING (
         current_setting(%L, true) = %L
         OR EXISTS (
           SELECT 1 FROM tenant_memberships tm
           WHERE tm.id = nullif(current_setting(%L, true), %L)::uuid
             AND tm.tenant_id = %I.tenant_id
             AND tm.status = %L
             AND (
               tm.role IN (%L, %L)
               OR EXISTS (
                 SELECT 1 FROM member_client_access mca
                 WHERE mca.tenant_id = tm.tenant_id
                   AND mca.membership_id = tm.id
                   AND mca.client_id = %I.client_id
               )
             )
         )
       )
       WITH CHECK (
         current_setting(%L, true) = %L
         OR EXISTS (
           SELECT 1 FROM tenant_memberships tm
           WHERE tm.id = nullif(current_setting(%L, true), %L)::uuid
             AND tm.tenant_id = %I.tenant_id
             AND tm.status = %L
             AND (
               tm.role IN (%L, %L)
               OR EXISTS (
                 SELECT 1 FROM member_client_access mca
                 WHERE mca.tenant_id = tm.tenant_id
                   AND mca.membership_id = tm.id
                   AND mca.client_id = %I.client_id
               )
             )
         )
       )',
      t, t,
      'app.actor_scope', 'system',
      'app.current_membership_id', '', t, 'active', 'owner', 'admin', t,
      'app.actor_scope', 'system',
      'app.current_membership_id', '', t, 'active', 'owner', 'admin', t
    );
  END LOOP;
END $$;

-- 5. Safe Webhook Inbox RLS + Restricted Roles
-- Create non-owner runtime roles if they don't exist
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ledgermatch_app') THEN
    CREATE ROLE ledgermatch_app LOGIN PASSWORD 'change_me_in_prod' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ledgermatch_webhook_ingest') THEN
    CREATE ROLE ledgermatch_webhook_ingest LOGIN PASSWORD 'change_me_in_prod' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
END $$;

ALTER TABLE webhook_inbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE webhook_inbox FORCE ROW LEVEL SECURITY;

-- Tenant app role only sees its own resolved tenant webhooks
CREATE POLICY webhook_inbox_tenant_isolation ON webhook_inbox
  FOR ALL TO ledgermatch_app
  USING (tenant_id IS NOT NULL AND tenant_id = nullif(current_setting('app.current_tenant_id', true),'')::uuid)
  WITH CHECK (tenant_id IS NOT NULL AND tenant_id = nullif(current_setting('app.current_tenant_id', true),'')::uuid);

-- Restricted webhook ingestion role can insert raw verified callbacks before tenant resolution
CREATE POLICY webhook_inbox_ingest_insert ON webhook_inbox
  FOR INSERT TO ledgermatch_webhook_ingest
  WITH CHECK (signature_verified = true);

CREATE POLICY webhook_inbox_ingest_select ON webhook_inbox
  FOR SELECT TO ledgermatch_webhook_ingest
  USING (process_status IN ('received','queued'));

-- Grants for ledgermatch_app
GRANT USAGE ON SCHEMA public TO ledgermatch_app, ledgermatch_webhook_ingest;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ledgermatch_app;
REVOKE UPDATE, DELETE ON reconciliation_audit_logs FROM ledgermatch_app;
REVOKE UPDATE, DELETE ON billing_credits FROM ledgermatch_app;
GRANT SELECT, INSERT ON reconciliation_audit_logs TO ledgermatch_app;
GRANT SELECT, INSERT ON billing_credits TO ledgermatch_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ledgermatch_app;

-- Minimal grants for ledgermatch_webhook_ingest
GRANT INSERT, SELECT ON webhook_inbox TO ledgermatch_webhook_ingest;
GRANT SELECT (id, tenant_id, qbo_realm_id, ingestion_alias) ON clients TO ledgermatch_webhook_ingest;
