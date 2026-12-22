-- 016_hardening_fixes.sql
-- Hardening fixes: SECURITY DEFINER worker helpers for Mailtrap/webhook_inbox/Dodo,
-- and nullable provider IDs on billing_subscriptions for pending Dodo checkouts.

CREATE OR REPLACE FUNCTION worker_lookup_client_by_alias(p_alias citext)
RETURNS TABLE (id uuid, tenant_id uuid)
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT c.id, c.tenant_id
  FROM public.clients c
  WHERE c.ingestion_alias = p_alias
    AND c.archived_at IS NULL
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION worker_lookup_client_by_alias(citext) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION worker_lookup_client_by_alias(citext) TO ledgermatch_app;

CREATE OR REPLACE FUNCTION worker_mark_webhook_status(
  p_id uuid,
  p_status text,
  p_tenant_id uuid DEFAULT NULL,
  p_error text DEFAULT NULL
)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  UPDATE public.webhook_inbox
  SET process_status = p_status,
      tenant_id = COALESCE(tenant_id, p_tenant_id),
      last_error = p_error
  WHERE id = p_id;
$$;

REVOKE ALL ON FUNCTION worker_mark_webhook_status(uuid, text, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION worker_mark_webhook_status(uuid, text, uuid, text) TO ledgermatch_app;

DROP FUNCTION IF EXISTS worker_resolve_dodo_tenant(text, text);
CREATE OR REPLACE FUNCTION worker_resolve_dodo_tenant(
  p_sub_id text,
  p_cust_id text,
  p_checkout_session_id text DEFAULT NULL
)
RETURNS uuid
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT tenant_id
  FROM public.billing_subscriptions
  WHERE (p_checkout_session_id IS NOT NULL AND dodo_checkout_session_id = p_checkout_session_id)
     OR (p_sub_id IS NOT NULL AND provider_subscription_id = p_sub_id)
     OR (p_cust_id IS NOT NULL AND provider_customer_id = p_cust_id)
  ORDER BY updated_at DESC
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION worker_resolve_dodo_tenant(text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION worker_resolve_dodo_tenant(text, text, text) TO ledgermatch_app;

ALTER TABLE billing_subscriptions
  ALTER COLUMN provider_customer_id DROP NOT NULL,
  ALTER COLUMN provider_subscription_id DROP NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS billing_subscriptions_checkout_session_uq
  ON billing_subscriptions (dodo_checkout_session_id)
  WHERE dodo_checkout_session_id IS NOT NULL;
