# LedgerMatch AI

Deterministic 3-way AP invoice reconciliation (Invoice vs PO vs Receipt) with human-in-the-loop exception handling and QuickBooks Online sync.

## Prerequisites (No Docker, No Redis)
- Node.js 22+ (Active LTS)
- `pnpm` 10+
- Native PostgreSQL 16 on `localhost:5432`

## Local Setup (Windows PowerShell / Linux)
```powershell
cp .env.example .env
# Set MIGRATION_DATABASE_URL and DATABASE_URL in .env
pnpm install
pnpm db:setup
pnpm db:verify-rls
pnpm build
pnpm typecheck
pnpm test
pnpm eval:smoke
```

Start services in separate terminals:
- API: `pnpm dev:api`
- Postgres Worker: `pnpm dev:worker`
- Web Dashboard: `pnpm dev:web`

## Evaluation Gate (CI)
`evals/src/eval.test.ts` runs 30 synthetic fixtures (text PDFs, scanned low-text pages, shipping/discount, credit notes, multi-PO, and prompt-injection attempts). CI fails if extraction grounding accuracy or match-decision accuracy drops below **95%**.

## Render Deployment (`render.yaml`)
- Uses native Postgres + **two** Render services (`ledgermatch-api` web service + `ledgermatch-worker` background worker) with **no Redis**.
- Both services use `plan: starter` (non-sleeping tier) so the background Postgres worker and webhook consumers stay online continuously.

## Environment Variables

| Variable | Required | Description |
| --- | --- | --- |
| `DATABASE_URL` | Yes | Runtime Postgres URL (`ledgermatch_app` role, no `BYPASSRLS`) |
| `MIGRATION_DATABASE_URL` | Migrations | Privileged Postgres URL for `pnpm db:setup` / `db:reset` |
| `JWT_SECRET` | Yes | 32+ char secret for session/state HMAC (fail-fast in prod) |
| `TOKEN_ENCRYPTION_KEY_BASE64` | Yes | 32-byte base64 AES-256-GCM key for QBO tokens |
| `ARTIFACT_STORE` | Yes | `local` (dev) or `r2` (prod S3-compatible) |
| `AI_PROVIDER` | Yes | `mock`, `gemini`, or `openai` |
| `OPENAI_EXTRACTION_MODEL` / `GEMINI_EXTRACTION_MODEL` | When AI enabled | Explicit model ID (validated via `pnpm check:ai`) |
| `AI_ALLOW_FREE_TIER_IN_PROD` | No | `false` by default; financial data requires paid/ZDR tier |
| `QBO_CLIENT_ID` / `QBO_CLIENT_SECRET` | QBO | QuickBooks Online OAuth credentials |
| `DODO_WEBHOOK_SECRET` / `MAILTRAP_WEBHOOK_SECRET` | Webhooks | Webhook HMAC verification secrets |
| `WORKER_CONCURRENCY` / `RETENTION_DAYS` | Worker | Job concurrency (default `1`) and retention window (`90` days) |

See [docs/SECURITY.md](./docs/SECURITY.md) for AI data-handling and security controls.
