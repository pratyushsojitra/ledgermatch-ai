-- Auth credentials support on tenant_memberships (005_auth_users.sql)
-- Enables email + scrypt password authentication with zero external auth vendor cost.

ALTER TABLE tenant_memberships
  ADD COLUMN IF NOT EXISTS full_name text,
  ADD COLUMN IF NOT EXISTS password_hash text;

-- Auth lookup index by email for login
CREATE INDEX IF NOT EXISTS tenant_memberships_email_idx
  ON tenant_memberships(email);
