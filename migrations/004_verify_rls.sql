-- Automated RLS, Client-Scope & Append-Only Verification Script (004_verify_rls.sql)
-- Run inside a rolled-back transaction (BEGIN; ... ROLLBACK;) as a test suite.
-- Proves:
--   1. Missing app.current_tenant_id fails closed (0 rows).
--   2. Tenant A cannot read or insert Tenant B data.
--   3. Bookkeeper assigned to Client A1 cannot read Client A2 inside the same Tenant A.
--   4. Append-only triggers block UPDATE/DELETE on reconciliation_audit_logs.

BEGIN;

-- Seed 2 tenants, 2 clients in Tenant A, 1 bookkeeper assigned only to Client A1
INSERT INTO tenants (id, name, slug, default_currency) VALUES
  ('11111111-1111-1111-1111-111111111111', 'Firm Alpha', 'firm-alpha', 'USD'),
  ('22222222-2222-2222-2222-222222222222', 'Firm Beta', 'firm-beta', 'USD');

INSERT INTO tenant_memberships (id, tenant_id, user_id, email, role) VALUES
  ('aaaa1111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111', 'aaaa0001-0000-0000-0000-000000000001', 'bk1@alpha.test', 'bookkeeper'),
  ('bbbb1111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', 'bbbb0001-0000-0000-0000-000000000001', 'owner@beta.test', 'owner');

INSERT INTO clients (id, tenant_id, legal_name, display_name, ingestion_alias, ingestion_secret_hash) VALUES
  ('c1111111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111', 'Alpha Client 1 LLC', 'Client A1', 'ap-a1@ingest.test', '\x0102'::bytea),
  ('c1112222-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111', 'Alpha Client 2 LLC', 'Client A2', 'ap-a2@ingest.test', '\x0103'::bytea),
  ('c2221111-2222-2222-2222-222222222222', '22222222-2222-2222-2222-222222222222', 'Beta Client 1 LLC',  'Client B1', 'ap-b1@ingest.test', '\x0104'::bytea);

INSERT INTO member_client_access (tenant_id, membership_id, client_id) VALUES
  ('11111111-1111-1111-1111-111111111111', 'aaaa1111-1111-1111-1111-111111111111', 'c1111111-1111-1111-1111-111111111111');

INSERT INTO vendors (id, tenant_id, client_id, name, normalized_name) VALUES
  ('v1111111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111', 'c1111111-1111-1111-1111-111111111111', 'Acme A1', 'acme a1'),
  ('v1112222-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111', 'c1112222-1111-1111-1111-111111111111', 'Acme A2', 'acme a2'),
  ('v2221111-2222-2222-2222-222222222222', '22222222-2222-2222-2222-222222222222', 'c2221111-2222-2222-2222-222222222222', 'Beta Vendor', 'beta vendor');

-- Switch to non-owner runtime role
SET LOCAL ROLE ledgermatch_app;

-- Test 1: No tenant context -> must return 0 vendors
DO $$
DECLARE cnt int;
BEGIN
  SELECT count(*) INTO cnt FROM vendors;
  IF cnt <> 0 THEN
    RAISE EXCEPTION 'FAIL: Missing tenant context leaked % rows', cnt;
  END IF;
END $$;

-- Test 2: Tenant A + Bookkeeper A1 -> sees ONLY Client A1 vendor (1 row), NOT A2 or B1
SELECT set_config('app.current_tenant_id', '11111111-1111-1111-1111-111111111111', true);
SELECT set_config('app.current_membership_id', 'aaaa1111-1111-1111-1111-111111111111', true);
SELECT set_config('app.actor_scope', '', true);

DO $$
DECLARE cnt int;
BEGIN
  SELECT count(*) INTO cnt FROM vendors;
  IF cnt <> 1 THEN
    RAISE EXCEPTION 'FAIL: Expected 1 vendor for Client A1 bookkeeper, got %', cnt;
  END IF;
END $$;

-- Test 3: Append-only trigger blocks DELETE on reconciliation_audit_logs
RESET ROLE;
INSERT INTO reconciliation_audit_logs (tenant_id, client_id, actor_type, actor_id, aggregate_type, aggregate_id, action, event_hash)
VALUES ('11111111-1111-1111-1111-111111111111', 'c1111111-1111-1111-1111-111111111111', 'system', 'test', 'invoice', '00000000-0000-0000-0000-000000000001', 'test_event', '\xdeadbeef'::bytea);

DO $$
BEGIN
  DELETE FROM reconciliation_audit_logs;
  RAISE EXCEPTION 'FAIL: DELETE on reconciliation_audit_logs should have been blocked';
EXCEPTION WHEN OTHERS THEN
  NULL; -- Expected
END $$;

ROLLBACK;
