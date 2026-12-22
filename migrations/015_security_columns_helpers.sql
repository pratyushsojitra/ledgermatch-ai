-- 015_security_columns_helpers.sql
-- SECURITY DEFINER helpers for login lockout, email verification, password reset, and TOTP 2FA under ledgermatch_app.

CREATE OR REPLACE FUNCTION auth_record_failed_login(p_membership_id uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE tenant_memberships
  SET failed_login_attempts = failed_login_attempts + 1,
      locked_until = CASE
        WHEN failed_login_attempts + 1 >= 5
        THEN now() + make_interval(secs => LEAST(3600, (30 * power(2, LEAST(10, failed_login_attempts - 4)))::integer))
        ELSE locked_until
      END,
      updated_at = now()
  WHERE id = p_membership_id;
$$;

CREATE OR REPLACE FUNCTION auth_reset_login_attempts(p_membership_id uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE tenant_memberships
  SET failed_login_attempts = 0, locked_until = NULL, updated_at = now()
  WHERE id = p_membership_id;
$$;

CREATE OR REPLACE FUNCTION auth_create_email_verification(
  p_tenant_id uuid,
  p_membership_id uuid,
  p_token_hash bytea,
  p_expires_at timestamptz
)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  INSERT INTO email_verification_tokens (tenant_id, membership_id, token_hash, expires_at)
  VALUES (p_tenant_id, p_membership_id, p_token_hash, p_expires_at);
$$;

CREATE OR REPLACE FUNCTION auth_consume_email_verification(p_token_hash bytea)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_membership_id uuid;
BEGIN
  UPDATE email_verification_tokens
  SET used_at = now()
  WHERE token_hash = p_token_hash AND used_at IS NULL AND expires_at > now()
  RETURNING membership_id INTO v_membership_id;

  IF v_membership_id IS NULL THEN
    RETURN NULL;
  END IF;

  UPDATE tenant_memberships
  SET email_verified_at = COALESCE(email_verified_at, now()), updated_at = now()
  WHERE id = v_membership_id;

  RETURN v_membership_id;
END;
$$;

CREATE OR REPLACE FUNCTION auth_create_password_reset(
  p_tenant_id uuid,
  p_membership_id uuid,
  p_token_hash bytea,
  p_expires_at timestamptz
)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  INSERT INTO password_reset_tokens (tenant_id, membership_id, token_hash, expires_at)
  VALUES (p_tenant_id, p_membership_id, p_token_hash, p_expires_at);
$$;

CREATE OR REPLACE FUNCTION auth_consume_password_reset(p_token_hash bytea, p_new_password_hash text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_membership_id uuid;
  v_user_id uuid;
BEGIN
  UPDATE password_reset_tokens
  SET used_at = now()
  WHERE token_hash = p_token_hash AND used_at IS NULL AND expires_at > now()
  RETURNING membership_id INTO v_membership_id;

  IF v_membership_id IS NULL THEN
    RETURN NULL;
  END IF;

  UPDATE tenant_memberships
  SET password_hash = p_new_password_hash,
      failed_login_attempts = 0,
      locked_until = NULL,
      updated_at = now()
  WHERE id = v_membership_id
  RETURNING user_id INTO v_user_id;

  UPDATE sessions
  SET revoked_at = now()
  WHERE user_id = v_user_id AND revoked_at IS NULL;

  RETURN v_membership_id;
END;
$$;

CREATE OR REPLACE FUNCTION auth_set_totp_secret(
  p_membership_id uuid,
  p_ciphertext bytea,
  p_key_version text
)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE tenant_memberships
  SET totp_secret_ciphertext = p_ciphertext,
      totp_secret_key_version = p_key_version,
      updated_at = now()
  WHERE id = p_membership_id;
$$;

CREATE OR REPLACE FUNCTION auth_get_totp_secret(p_membership_id uuid)
RETURNS TABLE (totp_secret_ciphertext bytea, totp_secret_key_version text)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT totp_secret_ciphertext, totp_secret_key_version
  FROM tenant_memberships
  WHERE id = p_membership_id
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION auth_store_recovery_codes(
  p_tenant_id uuid,
  p_membership_id uuid,
  p_hashes bytea[]
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  h bytea;
BEGIN
  DELETE FROM totp_recovery_codes WHERE membership_id = p_membership_id;
  FOREACH h IN ARRAY p_hashes LOOP
    INSERT INTO totp_recovery_codes (tenant_id, membership_id, code_hash)
    VALUES (p_tenant_id, p_membership_id, h);
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION auth_consume_recovery_code(p_membership_id uuid, p_hash bytea)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id uuid;
BEGIN
  UPDATE totp_recovery_codes
  SET used_at = now()
  WHERE id = (
    SELECT id FROM totp_recovery_codes
    WHERE membership_id = p_membership_id AND code_hash = p_hash AND used_at IS NULL
    LIMIT 1
  )
  RETURNING id INTO v_id;
  RETURN v_id IS NOT NULL;
END;
$$;

REVOKE ALL ON FUNCTION auth_record_failed_login(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_reset_login_attempts(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_create_email_verification(uuid, uuid, bytea, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_consume_email_verification(bytea) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_create_password_reset(uuid, uuid, bytea, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_consume_password_reset(bytea, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_set_totp_secret(uuid, bytea, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_get_totp_secret(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_store_recovery_codes(uuid, uuid, bytea[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_consume_recovery_code(uuid, bytea) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION auth_record_failed_login(uuid) TO ledgermatch_app;
GRANT EXECUTE ON FUNCTION auth_reset_login_attempts(uuid) TO ledgermatch_app;
GRANT EXECUTE ON FUNCTION auth_create_email_verification(uuid, uuid, bytea, timestamptz) TO ledgermatch_app;
GRANT EXECUTE ON FUNCTION auth_consume_email_verification(bytea) TO ledgermatch_app;
GRANT EXECUTE ON FUNCTION auth_create_password_reset(uuid, uuid, bytea, timestamptz) TO ledgermatch_app;
GRANT EXECUTE ON FUNCTION auth_consume_password_reset(bytea, text) TO ledgermatch_app;
GRANT EXECUTE ON FUNCTION auth_set_totp_secret(uuid, bytea, text) TO ledgermatch_app;
GRANT EXECUTE ON FUNCTION auth_get_totp_secret(uuid) TO ledgermatch_app;
GRANT EXECUTE ON FUNCTION auth_store_recovery_codes(uuid, uuid, bytea[]) TO ledgermatch_app;
GRANT EXECUTE ON FUNCTION auth_consume_recovery_code(uuid, bytea) TO ledgermatch_app;
