-- Phase 5: Align webhook_inbox process_status values for worker claiming & processing

ALTER TABLE webhook_inbox
  DROP CONSTRAINT IF EXISTS webhook_inbox_process_status_check;

ALTER TABLE webhook_inbox
  ADD CONSTRAINT webhook_inbox_process_status_check
  CHECK (process_status IN ('received', 'queued', 'processing', 'processed', 'failed', 'dead_letter'));

DROP INDEX IF EXISTS idx_webhook_inbox_pending;
CREATE INDEX idx_webhook_inbox_pending
  ON webhook_inbox (received_at)
  WHERE process_status IN ('received', 'queued', 'failed');
