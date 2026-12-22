-- 012_auth_rls_security_definer.sql
-- SECURITY DEFINER helpers for pre-auth lookup & session verification under ledgermatch_app (NOBYPASSRLS).

CREATE OR REPLACE FUNCTION auth_email_exists(p_email citext)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (SELECT 1 FROM tenant_memberships WHERE email = p_email);
$$;

CREATE OR REPLACE FUNCTION auth_find_member_by_email(p_email citext)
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
  locked_until timestamptz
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
    tm.locked_until
  FROM tenant_memberships tm
  WHERE tm.email = p_email
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION auth_verify_session(p_token_hash bytea)
RETURNS TABLE (
  session_id uuid,
  user_id uuid,
  membership_id uuid,
  tenant_id uuid,
  email text,
  role text,
  email_verified_at timestamptz,
  has_totp boolean,
  expires_at timestamptz
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    s.id AS session_id,
    s.user_id,
    s.membership_id,
    s.tenant_id,
    tm.email::text,
    tm.role::text,
    tm.email_verified_at,
    (tm.totp_secret_ciphertext IS NOT NULL) AS has_totp,
    s.expires_at
  FROM sessions s
  JOIN tenant_memberships tm ON tm.id = s.membership_id AND tm.status = 'active'
  JOIN tenants t ON t.id = s.tenant_id AND t.status = 'active'
  WHERE s.token_hash = p_token_hash
    AND s.revoked_at IS NULL
    AND s.expires_at > now()
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION auth_update_password_hash(p_membership_id uuid, p_password_hash text)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE tenant_memberships
  SET password_hash = p_password_hash, updated_at = now()
  WHERE id = p_membership_id;
$$;

REVOKE ALL ON FUNCTION auth_email_exists(citext) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_find_member_by_email(citext) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_verify_session(bytea) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_update_password_hash(uuid, text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION auth_email_exists(citext) TO ledgermatch_app;
GRANT EXECUTE ON FUNCTION auth_find_member_by_email(citext) TO ledgermatch_app;
GRANT EXECUTE ON FUNCTION auth_verify_session(bytea) TO ledgermatch_app;
GRANT EXECUTE ON FUNCTION auth_update_password_hash(uuid, text) TO ledgermatch_app;
