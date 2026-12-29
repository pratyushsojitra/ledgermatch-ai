-- 017_google_oauth.sql
-- Adds Google OAuth identity binding and SECURITY DEFINER lookup/link helpers under ledgermatch_app.

ALTER TABLE tenant_memberships
  ADD COLUMN IF NOT EXISTS auth_provider text NOT NULL DEFAULT 'password',
  ADD COLUMN IF NOT EXISTS google_sub text;

CREATE UNIQUE INDEX IF NOT EXISTS tenant_memberships_google_sub_uq
  ON tenant_memberships (google_sub)
  WHERE google_sub IS NOT NULL;

CREATE OR REPLACE FUNCTION auth_find_member_by_google_sub(p_google_sub text)
RETURNS TABLE (
  id uuid,
  tenant_id uuid,
  user_id uuid,
  email text,
  full_name text,
  password_hash text,
  role text,
  status text,
  email_verified_at timestamptz,
  totp_secret_ciphertext bytea,
  totp_secret_key_version text,
  failed_login_attempts integer,
  locked_until timestamptz,
  google_sub text
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    tm.id,
    tm.tenant_id,
    tm.user_id,
    tm.email::text,
    tm.full_name,
    tm.password_hash,
    tm.role::text,
    tm.status::text,
    tm.email_verified_at,
    tm.totp_secret_ciphertext,
    tm.totp_secret_key_version,
    tm.failed_login_attempts,
    tm.locked_until,
    tm.google_sub
  FROM tenant_memberships tm
  WHERE tm.google_sub = p_google_sub
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION auth_link_google_account(p_membership_id uuid, p_google_sub text)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE tenant_memberships
  SET google_sub = p_google_sub,
      email_verified_at = COALESCE(email_verified_at, now()),
      updated_at = now()
  WHERE id = p_membership_id
    AND (google_sub IS NULL OR google_sub = p_google_sub);
$$;

REVOKE ALL ON FUNCTION auth_find_member_by_google_sub(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_link_google_account(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_find_member_by_google_sub(text) TO ledgermatch_app;
GRANT EXECUTE ON FUNCTION auth_link_google_account(uuid, text) TO ledgermatch_app;
