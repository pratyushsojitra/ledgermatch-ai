# LedgerMatch (Node.js + TypeScript Clean Architecture)

AI-assisted AP Invoice & Purchase Order (PO) 3-Way Reconciliation with a Human-in-the-Loop (HITL) Exception Queue.

## What Was Verified & Hardened Beyond the Blueprint
1. **Webhook Inbox RLS Fix (`002_rls_and_triggers.sql`):** Added a restricted `ledgermatch_webhook_ingest` role so verified inbound webhooks can be persisted *before* `tenant_id` is resolved, without weakening `ledgermatch_app` tenant isolation.
2. **Per-User Client-Scope `RESTRICTIVE` RLS:** Added `client_scope_restrictive_*` policies using `app.current_membership_id` + `member_client_access` (with `owner`/`admin` and `app.actor_scope = 'system'` branches) so a bookkeeper assigned to Client A cannot access Client B inside the same firm.
3. **Missing Tables & Constraints Added (`001_schema.sql`, `003_seed_currencies.sql`):**
   - `iso_currencies` reference table + FKs (never hardcode 2 decimals).
   - `import_jobs` (for PO/GRN CSV imports).
   - `extraction_runs` & `document_pages` (for reversible T&C page skipping and token/cost metering).
   - `qbo_sync_records.request_id` constrained to `varchar(50)` (Intuit `requestid` limit).
   - `set_updated_at()` and `prevent_append_only_mutation()` triggers.
4. **Automated RLS Verification (`004_verify_rls.sql`):** Rolled-back test transaction proving fail-closed behavior, tenant isolation, client-scope isolation, and append-only audit protection.

## Quick Start (8GB RAM Laptop)
```bash
# 1. Start Postgres 16 (512MB) + Redis 7 (128MB) with auto-applied migrations
docker compose -f infra/docker-compose.yml up -d

# 2. Install dependencies
pnpm install

# 3. Verify TypeScript & Run Domain/Security/Eval Tests
pnpm typecheck
pnpm test

# 4. Run API & Worker
pnpm dev:api
pnpm dev:worker
```
