# LedgerMatch AI — 3-Way Matching Benchmark Report

- **Run At:** 2026-12-30T04:40:25.180Z
- **Model Used:** `gemini:gemini-3.5-flash-lite`
- **Database:** Isolated throwaway PostgreSQL 16 test database (`ledgermatch_app` with RLS)
- **Total Cases:** 54 (27 correct, 27 error cases across 6 PDF layouts)
- **Overall Passed:** 54 / 54 (100%)

## 1. Error Detection & False Positives

- **Total Errors Caught:** 27 / 27 (100%)
- **duplicate_charge:** 9 / 9 (100%)
- **price_variance:** 9 / 9 (100%)
- **tax_mismatch:** 9 / 9 (100%)
- **False Positives on Correct Invoices:** 0 / 27 (0%)

## 2. Field Extraction Accuracy (LLM-Attempted Invoices)

- **LLM Attempted Cases:** 51 (3 exact SHA-256 duplicates short-circuited before LLM)
- **LLM Schema/API Errors (thrown before persisting extraction_runs):** 0
- **Persisted Extraction Runs:** 51 (51 passed grounding & persisted all invoice fields)
- **Vendor Name (of 51 attempted):** 100%
- **Invoice Number (of 51 attempted):** 100%
- **Invoice Date (of 51 attempted):** 100%
- **Currency (of 51 attempted):** 100%
- **Subtotal Minor Units (of 51 attempted):** 100%
- **Tax Minor Units (of 51 attempted):** 100%
- **Total Minor Units (of 51 attempted):** 100%
- **Line Count (of 51 attempted):** 100%
- **Line Qty & Prices (of 51 attempted):** 100%
- **All Core Fields Exact Match (of 51 attempted):** 100%
- **All Core Fields Exact Match (among 51 schema-valid & grounded runs):** 100%

## 3. Latency & Estimated API Cost

- **Average Processing Time (all 54 cases):** 3870 ms/invoice
- **Average Processing Time (LLM-attempted 51 cases):** 4097 ms/invoice
- **Total Recorded Input Tokens (persisted runs):** 20,888
- **Total Recorded Output Tokens (persisted runs):** 14,203
- **Recorded API Cost on Persisted Runs (`(in + out*4)/10` microUSD):** $0.007747

## 4. Failed Cases

None — 0 failed cases.

## 5. Command to Reproduce

```powershell
pnpm eval:benchmark
```
