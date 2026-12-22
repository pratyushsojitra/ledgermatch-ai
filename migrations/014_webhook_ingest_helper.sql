-- 014_webhook_ingest_helper.sql
-- SECURITY DEFINER helper so API webhook endpoints can insert into webhook_inbox under ledgermatch_app (NOBYPASSRLS).

CREATE OR REPLACE FUNCTION api_record_verified_webhook(
  p_provider text,
  p_provider_event_id text,
  p_event_type text,
  p_source text,
  p_raw_body bytea,
  p_headers jsonb
)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  INSERT INTO webhook_inbox
    (provider, provider_event_id, event_type, source, raw_body, headers, signature_verified, process_status)
  VALUES (p_provider, p_provider_event_id, p_event_type, p_source, p_raw_body, p_headers, true, 'received')
  ON CONFLICT (provider, provider_event_id) DO NOTHING;
$$;

REVOKE ALL ON FUNCTION api_record_verified_webhook(text, text, text, text, bytea, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION api_record_verified_webhook(text, text, text, text, bytea, jsonb) TO ledgermatch_app;
GRANT EXECUTE ON FUNCTION api_record_verified_webhook(text, text, text, text, bytea, jsonb) TO ledgermatch_webhook_ingest;
