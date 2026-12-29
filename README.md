# LedgerMatch AI

**Deterministic 3-way AP invoice reconciliation (Invoice vs. Purchase Order vs. Goods Receipt) with grounded LLM extraction, maker-checker approvals, and QuickBooks Online bill sync.**

LedgerMatch AI separates untrusted document parsing from deterministic `bigint` financial reconciliation—enforced by fail-closed PostgreSQL 16 Row-Level Security (RLS) and running natively without external brokers or caches.

---

## Architecture Overview

```mermaid
flowchart LR
  Web["Next.js 15 Dashboard"] -->|"HttpOnly Session + X-CSRF-Token + TOTP"| API["Fastify API (ledgermatch_app)"]
  API -->|"withTenant() RLS"| PG[("PostgreSQL 16<br/>SKIP LOCKED Queue + RLS + Audit Trail")]
  WH["Webhooks (QBO / Dodo / Mailtrap)"] -->|"HMAC Verified"| API
  API -->|"ledgermatch_webhook_ingest"| PG
  Worker["Async Worker"] -->|"PDF/Vision + Grounding"| AI["Gemini / OpenAI / Mock"]
  Worker -->|"SELECT ... FOR UPDATE + BigInt Match"| PG
  Worker -->|"OAuth2 + requestid"| QBO["QuickBooks Online API"]
  Worker -->|"Local / R2 Store"| ART["ArtifactStore (PDF Storage)"]
```

### Core Engineering Highlights

- **Deterministic `bigint` 3-Way Matcher (`@ledgermatch/domain`)**:
  - **Zero Floating-Point Money Math**: All amounts use `bigint` minor units paired with ISO-4217 currency exponents loaded from `app`/`iso_currencies` (supporting 0-decimal JPY, 2-decimal USD/INR, 3-decimal KWD, etc.), rejecting sub-minor-unit rounding tricks and `> 6` decimal precision inputs.
  - **Exact Three-Way & Policy Checks**: Exact basis-point price variance (`priceDelta * 10000n > maxBps * poPrice`), micro-unit line total verification, row-locked (`SELECT ... FOR UPDATE`) cumulative over-bill prevention (`QTY_OVER_ORDER`), shipping/tax validation, credit-note reversals, per-tenant UOM alias normalization, multi-PO line matching, vendor consistency (`VENDOR_MISMATCH`), and SHA-256 + canonical fingerprint duplicate detection before any AI call.
- **Grounded Multi-Modal Extraction & Scanned PDF Pipeline (`@ledgermatch/infrastructure`)**:
  - Parses text PDFs in an isolated worker thread with page/size/timeout guards (`file-guard.ts`), rasterizes image-only pages via `@napi-rs/canvas` + `pdfjs-dist` (`pdf-rasterizer.ts`) for vision extraction, and rejects ungrounded hallucinations (`EXTRACTION_UNGROUNDED`) by deterministically verifying extracted totals, currencies, invoice numbers, and PO numbers against source text/OCR.
  - Defends against prompt injection inside invoice payloads and never silently defaults missing critical fields (`?? 0` / `?? 'USD'` eliminated).
- **Fail-Closed PostgreSQL RLS & Auth Hardening (`apps/api`)**:
  - Runtime queries execute as `ledgermatch_app` (`NOBYPASSRLS`) with transaction-local `set_config`; webhook ingestion uses `ledgermatch_webhook_ingest` (`webhook_inbox` insert-only) and verified `SECURITY DEFINER` tenant resolution helpers.
  - Server-side `sessions` table (`__Host-lm_session` in production), strict `Origin` + double-submit `x-csrf-token` protection, async Argon2id password hashing with transparent scrypt rehash-on-login, Postgres-backed rate limiting + account lockout, email verification, and TOTP 2FA step-up enforcement for sensitive actions.
- **Maker-Checker Workflows, Accounting & Billing**:
  - Matched invoices route to `ready_to_approve` (or auto-approve only if `auto_approve_matched = true`); `require_second_approver` blocks self-approval (`403 MAKER_CHECKER_VIOLATION`) and logs every decision to append-only `reconciliation_audit_logs`.
  - QuickBooks Online OAuth2 with AES-256-GCM encrypted token rotation and idempotent bill sync (`requestid`), plus Dodo Payments checkout, customer portal, usage entitlements, and grace-period webhook lifecycle.

---

## Monorepo Structure

```text
.
├── apps/
│   ├── api/                 # Fastify v5 API (auth, TOTP, CSV imports, PDF upload/stream, QBO, Dodo)
│   ├── worker/              # Postgres SKIP LOCKED worker (reconcile, vision PDF, QBO sync, webhooks, retention)
│   └── web/                 # Next.js 15 App Router UI (split-screen PDF review, inline edits, billing, 2FA)
├── packages/
│   ├── domain/              # Pure 3-way matcher, Money value objects, decimal/bps invariants (zero DB/IO)
│   ├── application/         # DTOs, repository/AI/storage ports, strict decimal CSV parser
│   ├── infrastructure/      # PostgreSQL repositories, Gemini/OpenAI extractors, PDF rasterizer, R2/Local store
│   └── config/              # Startup env & secret validation
├── migrations/              # Forward-only SQL migrations (001_schema.sql .. 016_hardening_fixes.sql) + 004_verify_rls.sql
├── evals/                   # 30-fixture accuracy & prompt-injection evaluation suite (95%+ CI gate)
├── scripts/                 # db-reset.mjs, check-ai.ts, e2e-local.mjs
└── tests/integration/       # Real-PostgreSQL integration suite running under ledgermatch_app & ledgermatch_webhook_ingest
```

---

## Prerequisites

- **Node.js** 22+ (LTS)
- **pnpm** 10+ (`12.9.1`)
- **PostgreSQL 16** running natively on `localhost:5432` (no Docker, no Redis)

---

## Local Setup (Windows PowerShell / Linux)

1. **Install dependencies and configure environment:**
   ```powershell
   cp .env.example .env
   # Set MIGRATION_DATABASE_URL (superuser) and DATABASE_URL (ledgermatch_app) in .env
   pnpm install
   ```

2. **Initialize database, verify RLS, and build:**
   ```powershell
   pnpm db:setup
   pnpm db:verify-rls
   pnpm build
   pnpm typecheck
   ```

3. **Start services (3 terminals):**
   - **API Server**: `pnpm dev:api`
   - **Background Worker**: `pnpm dev:worker`
   - **Next.js Dashboard**: `pnpm dev:web`

---

## Verification, Evals & Scripts

| Command | Description |
| --- | --- |
| `pnpm lint` | ESLint across `application`, `infrastructure`, and `api` (bans float money patterns) |
| `pnpm build` | Build all packages, API, Worker, and Next.js production app (`next build`) |
| `pnpm typecheck` | Strict `tsc --noEmit` across all workspace packages |
| `pnpm test` | Run domain (46+ tests including property-based tests), infrastructure, worker, and API unit tests |
| `pnpm test:integration` | Run 10 real-PostgreSQL integration suites against throwaway RLS-enforced DBs |
| `pnpm eval:smoke` | Run 30-fixture extraction grounding & 3-way match accuracy gate (`>= 95%` required) |
| `pnpm db:setup` | Idempotently create DB, `ledgermatch_app`/`ledgermatch_webhook_ingest` roles, and apply migrations |
| `pnpm db:reset` | Drop and recreate the local DB and re-apply migrations `001`–`016` |
| `pnpm db:verify-rls` | Execute `migrations/004_verify_rls.sql` isolation checks |
| `pnpm check:ai` | Validate configured Gemini/OpenAI model IDs against live provider endpoints |

---

## Render Deployment (`render.yaml`)

- Deploys natively with a managed PostgreSQL database (`ledgermatch-db`) and three `starter` (non-sleeping) services with zero Redis dependency:
  1. `ledgermatch-web` (Next.js frontend, health check `/api/health`, proxies `/v1/*` to `ledgermatch-api` via `INTERNAL_API_URL` so `__Host-lm_session` cookies stay first-party)
  2. `ledgermatch-api` (Fastify API, health check `/health`, connects strictly as non-superuser `ledgermatch_app` role)
  3. `ledgermatch-worker` (PostgreSQL `SKIP LOCKED` job worker + PDF/AI reconciliation + R2 retention)
- Before booting production traffic, run migrations with `MIGRATION_DATABASE_URL` (`LEDGERMATCH_APP_PASSWORD` and `LEDGERMATCH_WEBHOOK_PASSWORD` set) so `ledgermatch_app` (`NOBYPASSRLS`) and `ledgermatch_webhook_ingest` are provisioned, then set `DATABASE_URL` to the `ledgermatch_app` credentials on both `ledgermatch-api` and `ledgermatch-worker`.

### $0 Free Live Demo Deploy (`render.free.yaml` + Neon + Vercel)

To publish a live resume/demo URL for **$0/month (no card required)** while keeping all features active:
1. **PostgreSQL 16 (Neon Free):** Create a Neon project, keep the admin URL (`MIGRATION_DATABASE_URL`), and set `LEDGERMATCH_APP_PASSWORD` / `LEDGERMATCH_WEBHOOK_PASSWORD`.
2. **Backend (`render.free.yaml`):** Deploy 1 Render Free Web Service running `pnpm start:free` (runs API + Worker inside 512 MB RAM with auto-migrations + idempotent demo workspace seed).
3. **Frontend (Vercel Free):** Import `apps/web` as a Next.js project on Vercel with `NEXT_PUBLIC_API_URL=""` and `INTERNAL_API_URL=https://<your-render-service>.onrender.com` (keeps `__Host-lm_session` cookies first-party and warms up `/health` on landing page load). Optional `NEXT_PUBLIC_DEMO_EMAIL` / `NEXT_PUBLIC_DEMO_PASSWORD` unlocks a 1-click demo login button on `/login`.

---

## Environment Variables

| Variable | Required | Description |
| --- | --- | --- |
| `DATABASE_URL` | Yes | Runtime Postgres URL (`ledgermatch_app` role, `NOBYPASSRLS`) |
| `MIGRATION_DATABASE_URL` | Migrations | Privileged Postgres URL for `pnpm db:setup` / `pnpm db:reset` |
| `LEDGERMATCH_APP_PASSWORD` / `LEDGERMATCH_WEBHOOK_PASSWORD` | Prod Migrations | Passwords applied when provisioning runtime roles (required in `production`) |
| `WEB_ORIGIN` | Yes | Exact frontend origin for CORS and strict CSRF verification |
| `JWT_SECRET` | Yes | 32+ char secret for HMAC state/CSRF signing (fail-fast in prod) |
| `TOKEN_ENCRYPTION_KEY_BASE64` | Yes | 32-byte base64 AES-256-GCM key for QBO OAuth tokens & TOTP secrets |
| `METRICS_TOKEN` | Prod | Bearer token required for `GET /metrics` |
| `ARTIFACT_STORE` | Yes | `local` (`ARTIFACT_LOCAL_DIR`) or `r2` (Cloudflare R2 S3-compatible bucket) |
| `AI_PROVIDER` | Yes | `mock`, `gemini`, or `openai` |
| `OPENAI_EXTRACTION_MODEL` / `GEMINI_EXTRACTION_MODEL` | When AI enabled | Explicit model ID (validated via `pnpm check:ai`) |
| `AI_ALLOW_FREE_TIER_IN_PROD` | No | `false` by default; production financial data requires paid/ZDR tier |
| `QBO_CLIENT_ID` / `QBO_CLIENT_SECRET` / `QBO_REDIRECT_URI` | QBO | QuickBooks Online OAuth2 & bill sync credentials |
| `DODO_API_KEY` / `DODO_WEBHOOK_SECRET` | Billing | Dodo Payments checkout, portal, and Standard Webhook secret |
| `MAILTRAP_WEBHOOK_SECRET` | Inbound Email | Inbound email ingestion HMAC verification secret |
| `WORKER_CONCURRENCY` / `RETENTION_DAYS` | Worker | Poller concurrency (default `1`) and document retention period (`90` days) |

See [docs/SECURITY.md](./docs/SECURITY.md) for full threat-model, encryption, and AI data-handling controls.
