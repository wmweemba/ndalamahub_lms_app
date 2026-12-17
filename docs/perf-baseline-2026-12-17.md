# Performance baseline, 2026-12-17

First baseline (no earlier file). Measured with `vite build` (Vite 7.3.7) on branch `build/ui-cleanup`. The `main` column comes from the same build run in a temporary worktree of `main`.

## Client bundles (gzip)

| Chunk | main | build/ui-cleanup | Delta |
|---|---|---|---|
| Entry `index-*.js` | 130.03 kB | 130.19 kB | +0.16 kB |
| `index-*.css` | 11.33 kB | 12.34 kB | +1.01 kB |
| `SettingsPage` (lazy) | 43.66 kB | 51.09 kB | +7.43 kB |
| `LoanDetailsDialog` (lazy) | 11.10 kB | 10.23 kB | -0.87 kB |
| `LoansPage` (lazy) | 7.11 kB | 7.32 kB | +0.21 kB |
| `DashboardPage` (lazy) | 2.97 kB | 3.16 kB | +0.19 kB |

After the release-gate dependency refresh on the same day (React 19.1 → 19.3, Radix, TanStack Query, react-router 7.18.8, zod 4.6.7, axios 1.22, all minor bumps), the entry bundle is 143.72 kB and `SettingsPage` is 63.02 kB. Those minor bumps add about 13.5 kB gzip to the entry bundle on top of the UI work.

The entry bundle stays under the 200 kB gzip budget. Most of the `SettingsPage` growth comes from the new Platform overview, the user detail sheet and the Company settings rewrite. It loads only when someone opens Settings.

## Not measured

- No Lighthouse run and no LCP, CLS or INP numbers. Lighthouse is not installed, and these numbers need a production-like server.
- The `GET /api/system/overview` request was not timed against real data volumes.
