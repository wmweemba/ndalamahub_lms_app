# Performance baseline, 2026-12-22

Release gate for branch `build/audit-log`. Compared with the 2026-12-17 baseline and with a fresh `vite build` (Vite 7.3.8) of `origin/main` (`14b58c6`) in a temporary worktree.

## Client bundles (gzip)

| Chunk | main | build/audit-log | Delta |
|---|---|---|---|
| Entry `index-*.js` | 143.72 kB | 143.70 kB | -0.02 kB |
| `index-*.css` | 12.52 kB | 12.58 kB | +0.06 kB |
| `SettingsPage` (lazy) | 63.02 kB | 63.05 kB | +0.03 kB |
| `LoanDetailsDialog` (lazy) | 10.91 kB | 11.28 kB | +0.37 kB |
| `LoansPage` (lazy) | 7.34 kB | 7.33 kB | -0.01 kB |

Against 2026-12-17: entry 143.72 kB then, 143.70 kB now. The Activity tab and loan History section add under 0.5 kB gzip in total. The entry bundle stays under the 200 kB budget.

## Server

- Every audited write adds one `AuditLog` insert after the save. User and sign-in entries also add one `Company` lookup. Full server suite on an idle machine: 254 s before the branch, 186 to 279 s on it, so no measurable slowdown at test scale.
- Audit queries checked with `explain('executionStats')` on the dev database (4 rows):
  - Lender list `{ lenderCompany }` sorted `{ createdAt: -1, _id: -1 }`: IXSCAN on `lenderCompany_1_createdAt_-1`, then FETCH, then an in-memory SORT.
  - Loan history `{ loan }`: IXSCAN on `loan_1_createdAt_-1`, then FETCH, then an in-memory SORT.
  - The SORT appears because the `_id` tie-breaker is not in the index. At scale every page fetches and sorts all of a lender's rows. See the gate finding.

## Not measured

- No Lighthouse run and no LCP, CLS or INP numbers. Lighthouse is not installed, and these need a production-like server.
- Audit query timings at production volume. The dev database holds 4 audit rows.

## After the gate fix (same day)

The three indexes now end in `_id: -1`. Rechecked with `explain`: the lender list, the lender list filtered by type, and loan history are all IXSCAN, then FETCH, then LIMIT. The in-memory SORT is gone, so each page reads only its 25 rows.
