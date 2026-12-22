-- 013_billing_rls_helper.sql
-- SECURITY DEFINER helper so the worker can resolve tenant_id from persisted billing_subscriptions
-- by Dodo subscription_id or customer_id under ledgermatch_app (NOBYPASSRLS).

CREATE OR REPLACE FUNCTION worker_resolve_dodo_tenant(p_sub_id text, p_cust_id text)
RETURNS uuid
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT tenant_id
  FROM billing_subscriptions
  WHERE (p_sub_id IS NOT NULL AND provider_subscription_id = p_sub_id)
     OR (p_cust_id IS NOT NULL AND provider_customer_id = p_cust_id)
  ORDER BY updated_at DESC
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION worker_resolve_dodo_tenant(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION worker_resolve_dodo_tenant(text, text) TO ledgermatch_app;
