-- 011_auth_security_and_billing.sql
-- Auth security tokens (email verification, password reset, TOTP recovery codes)
-- and Dodo billing lifecycle / plan entitlements.

CREATE TABLE IF NOT EXISTS email_verification_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  membership_id uuid NOT NULL REFERENCES tenant_memberships(id) ON DELETE CASCADE,
  token_hash bytea NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS email_verification_tokens_member_idx
  ON email_verification_tokens(membership_id, expires_at);

CREATE TABLE IF NOT EXISTS password_reset_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  membership_id uuid NOT NULL REFERENCES tenant_memberships(id) ON DELETE CASCADE,
  token_hash bytea NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS password_reset_tokens_member_idx
  ON password_reset_tokens(membership_id, expires_at);

CREATE TABLE IF NOT EXISTS totp_recovery_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  membership_id uuid NOT NULL REFERENCES tenant_memberships(id) ON DELETE CASCADE,
  code_hash bytea NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS totp_recovery_codes_member_idx
  ON totp_recovery_codes(membership_id) WHERE used_at IS NULL;

ALTER TABLE tenant_memberships
  ADD COLUMN IF NOT EXISTS totp_secret_key_version text;

ALTER TABLE tenants
  ADD COLUMN IF NOT EXISTS pilot_docs_used integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS pilot_docs_limit integer NOT NULL DEFAULT 25,
  ADD COLUMN IF NOT EXISTS trial_ends_at timestamptz NOT NULL DEFAULT (now() + interval '14 days');

CREATE TABLE IF NOT EXISTS plan_entitlements (
  plan_code text PRIMARY KEY,
  docs_per_month integer NOT NULL,
  max_clients integer NOT NULL,
  max_users integer NOT NULL,
  extractions_per_month integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO plan_entitlements (plan_code, docs_per_month, max_clients, max_users, extractions_per_month)
VALUES
  ('pilot', 25, 2, 3, 25),
  ('starter', 100, 5, 5, 100),
  ('pro', 1000, 25, 20, 1000),
  ('enterprise', 10000, 500, 200, 10000)
ON CONFLICT (plan_code) DO UPDATE SET
  docs_per_month = EXCLUDED.docs_per_month,
  max_clients = EXCLUDED.max_clients,
  max_users = EXCLUDED.max_users,
  extractions_per_month = EXCLUDED.extractions_per_month;

ALTER TABLE billing_subscriptions
  ADD COLUMN IF NOT EXISTS grace_period_ends_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_event_id text,
  ADD COLUMN IF NOT EXISTS dodo_checkout_session_id text;

CREATE TABLE IF NOT EXISTS billing_webhook_events (
  provider text NOT NULL,
  event_id text NOT NULL,
  event_type text NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, event_id)
);

GRANT SELECT, INSERT, UPDATE, DELETE ON
  email_verification_tokens,
  password_reset_tokens,
  totp_recovery_codes,
  billing_webhook_events
TO ledgermatch_app;

GRANT SELECT ON plan_entitlements TO ledgermatch_app;
