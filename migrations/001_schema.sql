-- LedgerMatch PostgreSQL 16 Hardened Reference Schema (001_schema.sql)
-- Apply as a migration using a privileged migration role.
-- Runtime role (ledgermatch_app) MUST NOT own tables and MUST NOT have BYPASSRLS.

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- ISO-4217 Currency Reference Table (prevents hardcoded 2-decimal assumptions)
CREATE TABLE iso_currencies (
  code char(3) PRIMARY KEY CHECK (code = upper(code)),
  name text NOT NULL,
  minor_exponent smallint NOT NULL CHECK (minor_exponent BETWEEN 0 AND 4),
  active boolean NOT NULL DEFAULT true
);

CREATE TYPE member_role AS ENUM ('owner','admin','bookkeeper','reviewer','read_only');
CREATE TYPE document_status AS ENUM ('received','quarantined','queued','extracting','extracted','needs_review','approved','synced','rejected','failed');
CREATE TYPE match_status AS ENUM ('not_started','matched','within_tolerance','exception','waiting_for_receipt','not_applicable','approved_override');
CREATE TYPE exception_status AS ENUM ('open','assigned','in_review','resolved','dismissed','reopened');
CREATE TYPE sync_status AS ENUM ('pending','in_progress','succeeded','retryable_error','permanent_error','reconciliation_required');
CREATE TYPE source_kind AS ENUM ('email','upload','api','qbo','csv_import');
CREATE TYPE page_kind AS ENUM ('invoice_header','invoice_lines','invoice_totals','terms_boilerplate','packing_slip','statement','credit_note','unknown');

CREATE TABLE tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  slug citext NOT NULL UNIQUE,
  default_currency char(3) NOT NULL DEFAULT 'USD' REFERENCES iso_currencies(code),
  timezone text NOT NULL DEFAULT 'UTC',
  plan_code text NOT NULL DEFAULT 'pilot',
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','closed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE tenant_memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL,
  email citext NOT NULL,
  role member_role NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('invited','active','disabled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, user_id),
  UNIQUE (tenant_id, email),
  UNIQUE (tenant_id, id)
);

CREATE TABLE clients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  legal_name text NOT NULL,
  display_name text NOT NULL,
  external_ref text,
  tax_id_ciphertext bytea,
  default_currency char(3) NOT NULL DEFAULT 'USD' REFERENCES iso_currencies(code),
  timezone text NOT NULL DEFAULT 'UTC',
  ingestion_alias citext NOT NULL UNIQUE,
  ingestion_secret_hash bytea NOT NULL,
  sender_allowlist citext[] NOT NULL DEFAULT '{}',
  qbo_realm_id text,
  settings jsonb NOT NULL DEFAULT '{}'::jsonb,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, external_ref)
);

CREATE TABLE member_client_access (
  tenant_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  client_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, membership_id, client_id),
  FOREIGN KEY (tenant_id, membership_id) REFERENCES tenant_memberships(tenant_id,id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, client_id) REFERENCES clients(tenant_id,id) ON DELETE CASCADE
);

CREATE TABLE vendors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  client_id uuid NOT NULL,
  name text NOT NULL,
  normalized_name text NOT NULL,
  qbo_vendor_id text,
  tax_id_hash bytea,
  currency char(3) REFERENCES iso_currencies(code),
  payment_terms text,
  default_expense_account_id text,
  aliases text[] NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,client_id,id),
  FOREIGN KEY (tenant_id,client_id) REFERENCES clients(tenant_id,id) ON DELETE RESTRICT
);
CREATE INDEX vendors_client_name_idx ON vendors(tenant_id,client_id,normalized_name);
CREATE UNIQUE INDEX vendors_qbo_id_uq ON vendors(tenant_id,client_id,qbo_vendor_id) WHERE qbo_vendor_id IS NOT NULL;

CREATE TABLE purchase_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  client_id uuid NOT NULL,
  vendor_id uuid NOT NULL,
  po_number text NOT NULL,
  po_date date,
  currency char(3) NOT NULL REFERENCES iso_currencies(code),
  subtotal_minor bigint CHECK (subtotal_minor IS NULL OR subtotal_minor >= 0),
  tax_minor bigint CHECK (tax_minor IS NULL OR tax_minor >= 0),
  total_minor bigint CHECK (total_minor IS NULL OR total_minor >= 0),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('draft','open','partially_received','closed','cancelled')),
  qbo_txn_id text,
  source_kind source_kind NOT NULL DEFAULT 'csv_import',
  source_ref text,
  revision integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,client_id,id),
  UNIQUE (tenant_id,client_id,po_number,vendor_id),
  FOREIGN KEY (tenant_id,client_id) REFERENCES clients(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,client_id,vendor_id) REFERENCES vendors(tenant_id,client_id,id) ON DELETE RESTRICT
);
CREATE INDEX purchase_orders_vendor_status_idx ON purchase_orders(tenant_id,client_id,vendor_id,status);
CREATE INDEX purchase_orders_number_trgm_idx ON purchase_orders USING gin (po_number gin_trgm_ops);

CREATE TABLE po_line_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  client_id uuid NOT NULL,
  purchase_order_id uuid NOT NULL,
  line_no integer NOT NULL CHECK (line_no > 0),
  item_code text,
  description text NOT NULL,
  normalized_description text NOT NULL,
  ordered_qty numeric(18,6) NOT NULL CHECK (ordered_qty >= 0),
  uom text NOT NULL,
  unit_price_minor bigint NOT NULL CHECK (unit_price_minor >= 0),
  line_total_minor bigint NOT NULL CHECK (line_total_minor >= 0),
  tax_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,client_id,id),
  UNIQUE (tenant_id,purchase_order_id,line_no),
  FOREIGN KEY (tenant_id,client_id,purchase_order_id) REFERENCES purchase_orders(tenant_id,client_id,id) ON DELETE RESTRICT
);
CREATE INDEX po_lines_item_code_idx ON po_line_items(tenant_id,client_id,item_code);

CREATE TABLE goods_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  client_id uuid NOT NULL,
  purchase_order_id uuid NOT NULL,
  receipt_number text NOT NULL,
  received_at timestamptz NOT NULL,
  source_kind source_kind NOT NULL DEFAULT 'csv_import',
  source_ref text,
  status text NOT NULL DEFAULT 'posted' CHECK (status IN ('draft','posted','voided')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,client_id,id),
  UNIQUE (tenant_id,client_id,receipt_number),
  FOREIGN KEY (tenant_id,client_id,purchase_order_id) REFERENCES purchase_orders(tenant_id,client_id,id) ON DELETE RESTRICT
);

CREATE TABLE goods_receipt_line_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  client_id uuid NOT NULL,
  goods_receipt_id uuid NOT NULL,
  po_line_item_id uuid NOT NULL,
  received_qty numeric(18,6) NOT NULL CHECK (received_qty >= 0),
  accepted_qty numeric(18,6) NOT NULL CHECK (accepted_qty >= 0 AND accepted_qty <= received_qty),
  uom text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,client_id,id),
  FOREIGN KEY (tenant_id,client_id,goods_receipt_id) REFERENCES goods_receipts(tenant_id,client_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,client_id,po_line_item_id) REFERENCES po_line_items(tenant_id,client_id,id) ON DELETE RESTRICT
);
CREATE INDEX receipt_lines_po_line_idx ON goods_receipt_line_items(tenant_id,client_id,po_line_item_id);

CREATE TABLE import_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  client_id uuid NOT NULL,
  import_type text NOT NULL CHECK (import_type IN ('purchase_orders','receipts','vendors')),
  object_key text,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','processing','completed','completed_with_errors','failed')),
  total_rows integer NOT NULL DEFAULT 0,
  processed_rows integer NOT NULL DEFAULT 0,
  error_rows integer NOT NULL DEFAULT 0,
  errors_jsonb jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_by_user_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,client_id,id),
  FOREIGN KEY (tenant_id,client_id) REFERENCES clients(tenant_id,id) ON DELETE RESTRICT
);

CREATE TABLE documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  client_id uuid NOT NULL,
  source_kind source_kind NOT NULL,
  source_message_id text,
  source_attachment_key text,
  original_filename text NOT NULL,
  media_type text NOT NULL,
  byte_size bigint NOT NULL CHECK (byte_size > 0 AND byte_size <= 15728640),
  page_count integer CHECK (page_count IS NULL OR page_count > 0),
  content_sha256 bytea NOT NULL,
  object_key text NOT NULL,
  duplicate_of_document_id uuid,
  ingestion_state text NOT NULL DEFAULT 'received',
  quarantine_reason text,
  received_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,client_id,id),
  FOREIGN KEY (tenant_id,client_id) REFERENCES clients(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,client_id,duplicate_of_document_id) REFERENCES documents(tenant_id,client_id,id) ON DELETE RESTRICT
);
CREATE INDEX documents_received_idx ON documents(tenant_id,client_id,received_at DESC);
CREATE INDEX documents_sha_idx ON documents(tenant_id,client_id,content_sha256);
CREATE INDEX documents_source_message_idx ON documents(tenant_id,client_id,source_message_id) WHERE source_message_id IS NOT NULL;
CREATE UNIQUE INDEX documents_source_attachment_uq ON documents(tenant_id,client_id,source_attachment_key) WHERE source_attachment_key IS NOT NULL;

CREATE TABLE document_pages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  client_id uuid NOT NULL,
  document_id uuid NOT NULL,
  page_number integer NOT NULL CHECK (page_number >= 1),
  page_kind page_kind NOT NULL DEFAULT 'unknown',
  classifier_confidence numeric(5,4) CHECK (classifier_confidence BETWEEN 0 AND 1),
  classifier_reason text,
  skipped boolean NOT NULL DEFAULT false,
  restored_by_user_id uuid,
  restored_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,client_id,document_id,page_number),
  FOREIGN KEY (tenant_id,client_id,document_id) REFERENCES documents(tenant_id,client_id,id) ON DELETE RESTRICT
);

CREATE TABLE extraction_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  client_id uuid NOT NULL,
  document_id uuid NOT NULL,
  idempotency_key text NOT NULL,
  model_name text NOT NULL,
  prompt_version text NOT NULL,
  schema_version text NOT NULL,
  status text NOT NULL CHECK (status IN ('running','succeeded','failed','refusal')),
  input_tokens integer NOT NULL DEFAULT 0,
  output_tokens integer NOT NULL DEFAULT 0,
  cached_tokens integer NOT NULL DEFAULT 0,
  image_pages integer NOT NULL DEFAULT 0,
  cost_microusd bigint NOT NULL DEFAULT 0,
  retry_count integer NOT NULL DEFAULT 0,
  error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  UNIQUE (tenant_id,client_id,idempotency_key),
  FOREIGN KEY (tenant_id,client_id,document_id) REFERENCES documents(tenant_id,client_id,id) ON DELETE RESTRICT
);

CREATE TABLE invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  client_id uuid NOT NULL,
  document_id uuid NOT NULL,
  vendor_id uuid,
  invoice_number text,
  invoice_date date,
  due_date date,
  currency char(3) REFERENCES iso_currencies(code),
  subtotal_minor bigint,
  discount_minor bigint,
  shipping_minor bigint,
  tax_minor bigint,
  total_minor bigint,
  amount_due_minor bigint,
  tax_inclusive boolean,
  po_number_candidates text[] NOT NULL DEFAULT '{}',
  extraction_model text,
  extraction_schema_version text,
  extraction_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  extraction_confidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  status document_status NOT NULL DEFAULT 'extracted',
  match_status match_status NOT NULL DEFAULT 'not_started',
  row_version integer NOT NULL DEFAULT 1,
  qbo_bill_id text,
  canonical_fingerprint bytea,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,client_id,id),
  UNIQUE (tenant_id,client_id,document_id),
  FOREIGN KEY (tenant_id,client_id,document_id) REFERENCES documents(tenant_id,client_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,client_id,vendor_id) REFERENCES vendors(tenant_id,client_id,id) ON DELETE RESTRICT
);
CREATE INDEX invoices_queue_idx ON invoices(tenant_id,client_id,status,created_at DESC) INCLUDE (invoice_number,vendor_id,total_minor);
CREATE INDEX invoices_vendor_date_idx ON invoices(tenant_id,client_id,vendor_id,invoice_date DESC);
CREATE INDEX invoices_fingerprint_idx ON invoices(tenant_id,client_id,canonical_fingerprint) WHERE canonical_fingerprint IS NOT NULL;
CREATE UNIQUE INDEX invoices_qbo_bill_uq ON invoices(tenant_id,client_id,qbo_bill_id) WHERE qbo_bill_id IS NOT NULL;

CREATE TABLE invoice_line_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  client_id uuid NOT NULL,
  invoice_id uuid NOT NULL,
  line_no integer NOT NULL CHECK (line_no > 0),
  po_line_item_id uuid,
  description text NOT NULL,
  normalized_description text NOT NULL,
  item_code text,
  quantity numeric(18,6),
  uom text,
  unit_price_minor bigint,
  line_subtotal_minor bigint,
  tax_minor bigint,
  line_total_minor bigint,
  tax_inclusive boolean,
  extraction_confidence numeric(5,4) CHECK (extraction_confidence BETWEEN 0 AND 1),
  evidence_page integer CHECK (evidence_page IS NULL OR evidence_page >= 1),
  evidence_bbox jsonb,
  edited_by_user_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,client_id,id),
  UNIQUE (tenant_id,invoice_id,line_no),
  FOREIGN KEY (tenant_id,client_id,invoice_id) REFERENCES invoices(tenant_id,client_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,client_id,po_line_item_id) REFERENCES po_line_items(tenant_id,client_id,id) ON DELETE RESTRICT
);
CREATE INDEX invoice_lines_code_idx ON invoice_line_items(tenant_id,client_id,item_code);

CREATE TABLE invoice_po_allocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  client_id uuid NOT NULL,
  invoice_line_item_id uuid NOT NULL,
  po_line_item_id uuid NOT NULL,
  allocated_qty numeric(18,6) NOT NULL CHECK (allocated_qty > 0),
  allocated_amount_minor bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,client_id,id),
  UNIQUE (tenant_id,invoice_line_item_id,po_line_item_id),
  FOREIGN KEY (tenant_id,client_id,invoice_line_item_id) REFERENCES invoice_line_items(tenant_id,client_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,client_id,po_line_item_id) REFERENCES po_line_items(tenant_id,client_id,id) ON DELETE RESTRICT
);

CREATE TABLE reconciliation_exceptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  client_id uuid NOT NULL,
  invoice_id uuid NOT NULL,
  invoice_line_item_id uuid,
  exception_code text NOT NULL,
  severity text NOT NULL CHECK (severity IN ('info','warning','high','critical')),
  status exception_status NOT NULL DEFAULT 'open',
  expected_value jsonb,
  actual_value jsonb,
  assigned_to_user_id uuid,
  resolution_code text,
  resolution_reason text,
  row_version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  UNIQUE (tenant_id,client_id,id),
  FOREIGN KEY (tenant_id,client_id,invoice_id) REFERENCES invoices(tenant_id,client_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,client_id,invoice_line_item_id) REFERENCES invoice_line_items(tenant_id,client_id,id) ON DELETE RESTRICT
);
CREATE INDEX exceptions_queue_idx ON reconciliation_exceptions(tenant_id,client_id,status,severity,created_at DESC);
CREATE INDEX exceptions_invoice_idx ON reconciliation_exceptions(tenant_id,invoice_id);

CREATE TABLE reconciliation_audit_logs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id uuid NOT NULL,
  client_id uuid NOT NULL,
  actor_type text NOT NULL CHECK (actor_type IN ('user','system','integration')),
  actor_id text,
  aggregate_type text NOT NULL,
  aggregate_id uuid NOT NULL,
  action text NOT NULL,
  before_state jsonb,
  after_state jsonb,
  reason text,
  request_id text,
  correlation_id text,
  previous_hash bytea,
  event_hash bytea NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id,client_id) REFERENCES clients(tenant_id,id) ON DELETE RESTRICT
);
CREATE INDEX audit_aggregate_idx ON reconciliation_audit_logs(tenant_id,client_id,aggregate_type,aggregate_id,occurred_at);
CREATE INDEX audit_time_idx ON reconciliation_audit_logs(tenant_id,occurred_at DESC);

CREATE TABLE qbo_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  client_id uuid NOT NULL,
  realm_id text NOT NULL,
  access_token_ciphertext bytea NOT NULL,
  refresh_token_ciphertext bytea NOT NULL,
  encryption_key_version text NOT NULL,
  access_expires_at timestamptz NOT NULL,
  refresh_expires_at timestamptz,
  scopes text[] NOT NULL,
  connection_status text NOT NULL DEFAULT 'active' CHECK (connection_status IN ('active','reauthorization_required','revoked','error')),
  token_version integer NOT NULL DEFAULT 1,
  last_refresh_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,client_id,id),
  UNIQUE (tenant_id,client_id,realm_id),
  FOREIGN KEY (tenant_id,client_id) REFERENCES clients(tenant_id,id) ON DELETE RESTRICT
);

CREATE TABLE qbo_entity_cache (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  client_id uuid NOT NULL,
  realm_id text NOT NULL,
  entity_type text NOT NULL,
  qbo_entity_id text NOT NULL,
  sync_token text,
  payload jsonb NOT NULL,
  source_updated_at timestamptz,
  fetched_at timestamptz NOT NULL DEFAULT now(),
  stale_after timestamptz,
  UNIQUE (tenant_id,client_id,entity_type,qbo_entity_id),
  FOREIGN KEY (tenant_id,client_id) REFERENCES clients(tenant_id,id) ON DELETE RESTRICT
);
CREATE INDEX qbo_cache_freshness_idx ON qbo_entity_cache(tenant_id,client_id,entity_type,stale_after);

CREATE TABLE qbo_sync_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  client_id uuid NOT NULL,
  invoice_id uuid NOT NULL,
  operation text NOT NULL,
  request_id varchar(50) NOT NULL, -- Intuit QBO requestid max 50 chars
  status sync_status NOT NULL DEFAULT 'pending',
  qbo_entity_id text,
  qbo_sync_token text,
  attempts integer NOT NULL DEFAULT 0,
  last_error_code text,
  last_error_message text,
  next_attempt_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,client_id,request_id),
  FOREIGN KEY (tenant_id,client_id,invoice_id) REFERENCES invoices(tenant_id,client_id,id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX qbo_sync_invoice_active_uq ON qbo_sync_records(tenant_id,client_id,invoice_id,operation)
  WHERE status IN ('pending','in_progress','succeeded');

CREATE TABLE webhook_inbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL,
  tenant_id uuid,
  client_id uuid,
  provider_event_id text NOT NULL,
  event_type text NOT NULL,
  source text NOT NULL,
  event_time timestamptz,
  received_at timestamptz NOT NULL DEFAULT now(),
  raw_body bytea NOT NULL,
  headers jsonb NOT NULL DEFAULT '{}'::jsonb,
  signature_verified boolean NOT NULL DEFAULT false,
  process_status text NOT NULL DEFAULT 'received' CHECK (process_status IN ('received','queued','processed','failed','ignored')),
  attempts integer NOT NULL DEFAULT 0,
  last_error text,
  UNIQUE (provider,provider_event_id)
);
CREATE INDEX webhook_pending_idx ON webhook_inbox(process_status,received_at) WHERE process_status IN ('received','queued','failed');

CREATE TABLE outbox_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  client_id uuid NOT NULL,
  aggregate_type text NOT NULL,
  aggregate_id uuid NOT NULL,
  event_type text NOT NULL,
  payload jsonb NOT NULL,
  idempotency_key text NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  publish_attempts integer NOT NULL DEFAULT 0,
  last_error text,
  FOREIGN KEY (tenant_id,client_id) REFERENCES clients(tenant_id,id) ON DELETE RESTRICT,
  UNIQUE (tenant_id,client_id,idempotency_key)
);
CREATE INDEX outbox_unpublished_idx ON outbox_events(occurred_at) WHERE published_at IS NULL;

CREATE TABLE billing_credits (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  credit_type text NOT NULL CHECK (credit_type IN ('document','page','ai_token','manual_adjustment')),
  quantity numeric(18,6) NOT NULL,
  direction smallint NOT NULL CHECK (direction IN (-1,1)),
  source_type text NOT NULL,
  source_id text NOT NULL,
  idempotency_key text NOT NULL,
  unit_cost_microusd bigint,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,idempotency_key)
);
CREATE INDEX billing_credits_tenant_time_idx ON billing_credits(tenant_id,created_at DESC);

CREATE TABLE billing_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  provider text NOT NULL DEFAULT 'dodo',
  provider_customer_id text NOT NULL,
  provider_subscription_id text NOT NULL UNIQUE,
  plan_code text NOT NULL,
  subscription_status text NOT NULL,
  current_period_start timestamptz,
  current_period_end timestamptz,
  cancel_at_period_end boolean NOT NULL DEFAULT false,
  provider_updated_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,provider_customer_id)
);

CREATE TABLE idempotency_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  client_id uuid,
  scope text NOT NULL,
  idempotency_key text NOT NULL,
  request_sha256 bytea NOT NULL,
  response_status integer,
  response_body jsonb,
  resource_type text,
  resource_id uuid,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,scope,idempotency_key),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,client_id) REFERENCES clients(tenant_id,id) ON DELETE RESTRICT
);
