# LedgerMatch AI — 3-Way Matching Benchmark Report

- **Run At:** 2026-12-30T05:03:52.148Z
- **Model Used:** `gemini:gemini-3.5-flash-lite`
- **Database:** Isolated throwaway PostgreSQL 16 test database (`ledgermatch_app` with RLS)
- **Total Cases:** 54 (27 correct, 27 error cases across 6 PDF layouts)
- **Overall Passed:** 52 / 54 (96.3%)

## 1. Error Detection & False Positives

- **Total Errors Caught:** 26 / 27 (96.3%)
- **duplicate_charge:** 9 / 9 (100%)
- **price_variance:** 9 / 9 (100%)
- **tax_mismatch:** 8 / 9 (88.9%)
- **False Positives on Correct Invoices:** 1 / 27 (3.7%)

## 2. Field Extraction Accuracy (LLM-Attempted Invoices)

- **LLM Attempted Cases:** 51 (3 exact SHA-256 duplicates short-circuited before LLM)
- **LLM Schema/API Errors (thrown before persisting extraction_runs):** 2
- **Persisted Extraction Runs:** 49 (49 passed grounding & persisted all invoice fields)
- **Vendor Name (of 51 attempted):** 96.1%
- **Invoice Number (of 51 attempted):** 96.1%
- **Invoice Date (of 51 attempted):** 96.1%
- **Currency (of 51 attempted):** 96.1%
- **Subtotal Minor Units (of 51 attempted):** 96.1%
- **Tax Minor Units (of 51 attempted):** 96.1%
- **Total Minor Units (of 51 attempted):** 96.1%
- **Line Count (of 51 attempted):** 96.1%
- **Line Qty & Prices (of 51 attempted):** 96.1%
- **All Core Fields Exact Match (of 51 attempted):** 96.1%
- **All Core Fields Exact Match (among 49 schema-valid & grounded runs):** 100%

## 3. Latency & Estimated API Cost

- **Average Processing Time (all 54 cases):** 3677 ms/invoice
- **Average Processing Time (LLM-attempted 51 cases):** 3893 ms/invoice
- **Total Recorded Input Tokens (persisted runs):** 20,058
- **Total Recorded Output Tokens (persisted runs):** 13,651
- **Recorded API Cost on Persisted Runs (`(in + out*4)/10` microUSD):** $0.007444

## 4. Failed Cases

- **BM-13** (`correct`, `modern_banner`): expected `ready_to_approve` [], got `extracting` [] — error: GEMINI_API_ERROR_429
- **BM-47** (`tax_mismatch`, `remittance_split`): expected `needs_review` [TAX_MISMATCH], got `extracting` [] — error: GEMINI_API_ERROR_429

## 5. Command to Reproduce

```powershell
pnpm eval:benchmark
```
