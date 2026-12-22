# Security & AI Data-Handling Policy

## 1. AI Provider Data Handling
- **Untrusted Input Isolation**: Invoice text and PDFs are treated strictly as untrusted data. System prompts instruct the model to ignore embedded instructions, and deterministic grounding checks (`verifyExtractionGrounding`) reject ungrounded totals, invoice numbers, or PO numbers (`EXTRACTION_UNGROUNDED`).
- **Paid / Zero-Data-Retention Requirement**: In `NODE_ENV=production`, `AI_ALLOW_FREE_TIER_IN_PROD=false` forbids running financial invoice extraction against free-tier keys.
- **What Goes to AI**: Only non-boilerplate invoice pages (after `classifyPageText` skips pure terms-and-conditions pages and after SHA-256 deduplication). OAuth tokens, passwords, and internal DB IDs are never sent to AI providers.

## 2. Database & Multi-Tenant Isolation
- PostgreSQL 16 Row-Level Security (RLS) isolates all tenant tables using `app.current_tenant_id` set transaction-locally.
- `pnpm db:verify-rls` executes `migrations/004_verify_rls.sql` in CI and local setup.
- All monetary values use `bigint` minor units (`iso_currencies.minor_exponent`); IEEE-754 floats are never used.

## 3. Authentication & Secrets
- Passwords use **Argon2id** (`argon2id`, 19 MiB) with transparent upgrade from legacy `scrypt` hashes on login.
- Server-side sessions are stored hashed (SHA-256) in `sessions`, rotated on login, revocable immediately, and paired with `httpOnly`, `SameSite=Lax`, `__Host-` prefixed cookies in production plus Origin CSRF checks.
- QBO OAuth tokens are encrypted at rest with AES-256-GCM (`token-cipher.ts`) and rotated automatically on refresh.
