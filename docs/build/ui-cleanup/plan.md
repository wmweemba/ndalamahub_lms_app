# Build: UI cleanup (desktop tables, Settings rebuild, mobile layout)

**Goal:** fix the UI problems William found on desktop as platform_admin (2026-12-16) and the problems found in the 375px/768px audit the same day. The work rebuilds the three weak Settings tabs (Company Settings, System Settings, Billing), redesigns User Management, and makes the lender screens fit on a phone.

| | |
|---|---|
| Repo | `ndalamahub_lms_app` |
| Branch | `build/ui-cleanup` (cut from `main` @ `ce88046`) |
| Status | **Built and verified 2026-12-17; awaiting William's review before merge** |
| Orchestrator | Opus (this session): writes briefs, reviews every diff, runs gates |
| Implementers | Sonnet via the `implementer` agent, one unit at a time |

## Context

### What exists today

- **Loans list, desktop** (`pages/loans/LoansPage.jsx:240`): the table wrapper is `overflow-hidden`, so the 9th column and anything past it is cut off with no way to scroll. It has 9 columns; the "Company" column repeats the lender name on every row for a single-lender view.
- **User Management** (`components/settings/UserManagement.jsx`): a 7-column table (user, contact, role, company, status, last login, actions) inside `overflow-x-auto`. On desktop the right half needs a horizontal scroll; on a phone only the "User" column shows. Each row carries two full-text buttons (Edit, Delete).
- **Company Settings** (`components/settings/CompanySettings.jsx`) is broken, not only empty:
  - platform_admin has no company, so it shows "No Company Found".
  - For a lender_admin it loads, but **Save calls `PUT /api/companies/:id/settings`, which does not exist** (404 every time).
  - Three of its fields (`autoApprovalThreshold`, `maxLoanToSalaryRatio`, `minEmploymentPeriod`) are not in the Company schema at all.
  - Of the five real `Company.settings` fields, only `maxLoanAmount`, `interestRate` and `allowMultipleLoans` are read anywhere, and only on the borrower self-apply path (`POST /api/loans`). Loan products now hold the real rates and limits.
- **System Settings** (`components/settings/SystemSettings.jsx`, `server/routes/system.js`): the form is a placeholder (the server's `PUT /settings` saves nothing). The "System information" cards are partly fake: storage is a hard-coded 250 MB, the Mongo version and app version are hard-coded. The real numbers are users, companies, loans (tenant-scoped counts) and process uptime.
- **Billing** (`components/settings/SubscriptionManagement.jsx`): a 5-column table plus four full-text action buttons per row (Adjust, Billing setup, Record payment, View history). The table is wider than the card, so it scrolls sideways. Status and expiry use `Badge` with `rounded-full` and wrap onto two or three lines ("past / due", "Expired / 15 Dec / 2026"), which is the awkward pill William saw. `components/ui/status-pill.jsx` already exists and is not used here. The Nexus platform-owner company shows as a lender because it is stored with `type: 'lender'`.
- **Settings shell** (`pages/settings/SettingsPage.jsx`): a left card list of sections plus the open section. On a phone both show at once, stacked.
- **Layout** (`components/layout/AppLayout.jsx:275`): `<main>` is `max-w-7xl px-4 py-6` inside a scrolling container, which causes the second scrollbar and the doubled padding on phones.

### Mobile audit findings (375px and 768px, lender_admin and borrower)

1. Settings › User Management shows only the "User" column on a phone.
2. Dashboard "Recent loan applications" table is squeezed to about 240px.
3. Nested scroll container gives a second scrollbar on every staff page.
4. Page padding plus card padding leaves about 240 of 375px for content.
5. KPI tiles on Dashboard and Reports stack one per row and are styled inconsistently.
6. Loans list: the filters fill the first screen; a direct lender sees a "Company" filter; each card is almost a screen tall.
7. LoanDetailsDialog: long modal with actions only at the bottom; "Monthly payment" on a 30-day loan; "(1 installments)".
8. About ten tap targets under 32px (product edit/delete icons, user rows).
9. Tablet: the fixed 240px sidebar squeezes the Settings cards and truncates text.
10. Nav shows "Companies" briefly before "Customers" for a direct lender (renders before `/auth/me` loads).
11. Borrower view shows "K1,562.5" instead of "K1,562.50".

### Design decisions (proposed, need William's yes at Checkpoint A)

- **D1. One pattern for every list: table on desktop, cards on a phone, no sideways scrolling on desktop.** Tables drop or merge low-value columns until they fit at 1280px. Row actions beyond one primary action go into a "⋯" menu (`components/ui/dropdown-menu.jsx` already exists). Status always uses `StatusPill`, with `whitespace-nowrap`.
- **D2. User Management becomes a list with a detail panel.** Each row shows avatar, name, username, role pill, company and status. Contact details and last login move into the panel that opens when you click a row (reuse `EditUserDialog` content as a side sheet on desktop and a full-screen sheet on a phone). Edit and Deactivate live in that panel and in the row's "⋯" menu. platform_admin gets a Company filter.
- **D3. Company Settings becomes "Company profile" for lender_admin and is hidden for platform_admin** (platform_admin manages lenders on the Companies page already). It shows only things that are real:
  - Profile: name, contact details, address, description (editable through the existing `PUT /api/companies/:id`, which already strips billing and intake fields for lender_admin).
  - Lending model (read-only, "set by NdalamaHub").
  - Website applications: whether public intake is on, and the slug (read-only).
  - Your plan: status, fee, access until, and the existing pay-by-mobile-money button when self-serve is on (reuses the subscription status call).
  - Lending rules: `maxLoanAmount` and `allowMultipleLoans`, the two settings the server actually enforces, saved through a **new, tenant-scoped `PUT /api/companies/:id/settings`** (server unit S1). The dead fields are removed.
- **D4. System Settings becomes "Platform overview" for platform_admin (read-only).** The fake form is deleted. A new `GET /api/system/overview` (server unit S2) returns real numbers only:
  - Lenders by subscription status (trialing, active, past due, suspended), and the list of lenders past due or expiring in the next 7 days.
  - Monthly recurring revenue from configured billing amounts (normalised to monthly), and payments recorded this month from `SubscriptionPayment`.
  - Platform totals: active users by role, borrowers, loans by status, outstanding principal across all lenders.
  - Health: real uptime, app version from `package.json`, Node version, real MongoDB version (`db.admin().serverInfo()`), and whether email, Telegram and Lipila are configured (true/false only, never values).
  - The last 10 `BillingAuditLog` entries.
  - The current "lender_admin can call `/system/info`" route stays as is; nothing else uses the placeholder settings routes, which are removed in S2.
- **D5. Billing becomes a summary strip plus a compact list.** Strip: active, trialing, past due, MRR. List columns: lender, status pill, fee, access until (date with a short "expired"/"in 5 days" note under it, not a wrapping pill), and one "Manage" menu with Adjust, Billing setup, Record payment, View history. The Nexus row is pinned last and labelled "Platform owner" (no server change; it is matched on the platform_admin's own company id if set, otherwise left as is, see open question Q2).
- **D6. Settings shell:** on a phone the section list is the first screen and opening a section replaces it (with a back link); on tablet and desktop it stays side by side, but the list narrows to icon-plus-title so the content gets the width.

### Decisions at Checkpoint A (2026-12-16)

- Q1 answered **yes**: S1 and S2 are in scope. William's condition: everything is tested end to end before any code ships.
- Q2 answered **keep the default**: Nexus stays in the Billing list, pinned last and labelled "Platform owner".
- D1 to D6 approved as written.

### Open questions for William (answered above)

- **Q1.** Is a small server change acceptable inside this build (units S1 and S2)? CLAUDE.md says UI-only changes make zero server changes, so this build would be marked as UI plus two small, tested server units. If not, D3 drops lending rules and D4 shows only what `/system/info` already returns.
- **Q2.** Should the Nexus company disappear from Billing entirely? That needs a way to mark it (for example `type: 'platform'` or a flag), which is a data change in production. Default in this plan: keep it, pin it last, label it.

## Units

| ID | Title | Model | Risk | Depends on | Owns files | Status |
|---|---|---|---|---|---|---|
| L1 | Layout: single scroll, phone padding, tablet sidebar, nav flicker | sonnet | medium | none | `components/layout/AppLayout.jsx`, `AppLayout.test.jsx` | pending |
| T1 | Loans list: desktop fit, phone filters, card height | sonnet | low | L1 | `pages/loans/LoansPage.jsx`, `LoansPage.test.jsx` | pending |
| SH | Settings shell: phone list-then-detail, role-based tabs | sonnet | low | L1 | `pages/settings/SettingsPage.jsx`, `SettingsPage.test.jsx` | pending |
| U1 | User Management: list plus detail panel | sonnet | medium | SH | `components/settings/UserManagement.jsx`, new `UserDetailSheet.jsx`, `EditUserDialog.jsx` (extract only) | pending |
| S1 | Server: `PUT /api/companies/:id/settings` (lending rules) | sonnet | high | none | `server/routes/companies.js`, new `server/tests/api/company-settings.test.js` | pending |
| C1 | Company profile tab | sonnet | medium | SH, S1 | `components/settings/CompanySettings.jsx`, new test | pending |
| S2 | Server: `GET /api/system/overview`, remove placeholder settings routes | sonnet | high | none | `server/routes/system.js`, new `server/tests/api/system-overview.test.js` | pending |
| P1 | Platform overview tab | sonnet | low | SH, S2 | `components/settings/SystemSettings.jsx` (renamed `PlatformOverview.jsx`), new test | pending |
| B1 | Billing: summary strip, compact list, Manage menu | sonnet | medium | SH | `components/settings/SubscriptionManagement.jsx`, `SubscriptionManagement.test.jsx` | pending |
| D1 | Dashboard and Reports: 2×2 KPI grid, recent-applications cards on phone | sonnet | low | L1 | `components/dashboard/LenderDashboard.jsx`, `pages/reports/ReportsPage.jsx` | pending |
| LD | LoanDetailsDialog: full-screen sheet on phone, sticky actions, copy fixes | sonnet | medium | L1 | `components/loans/LoanDetailsDialog.jsx`, `LoanDetailsDialog.test.jsx` | pending |
| SW | Sweep: tap targets ≥ 40px, money always 2 decimals | haiku | low | all above | `pages/products/ProductsPage.jsx`, money formatter in `client/src/utils/`, borrower views | pending |

S1 and S2 are the only server units; they run before the client units that call them, and the orchestrator reviews their diffs line by line (risk high: they touch tenancy and a platform-wide endpoint).

### L1 Layout
- One scroll container (the window). Remove the inner `overflow-y-auto` scroll on the main column; keep the sidebar nav's own scroll.
- `<main>`: `px-3 sm:px-4 lg:px-6`. Cards inside pages use `p-4 sm:p-6`, set once through the shared card class rather than page by page if `components/ui/card.jsx` allows it; otherwise note the pages for SW.
- Sidebar: collapses to icons between 768px and 1023px (`md:` to `lg:`), full width from `lg:`.
- Nav flicker: don't render the lender nav items until the current user (and `lendingModel`) has loaded; show skeleton rows instead.
- Acceptance: no second scrollbar at 375/768/1280; `AppLayout.test.jsx` covers "no Companies item for a direct lender before or after load".

### T1 Loans list
- Desktop: wrapper becomes `overflow-x-auto` as a safety net, but the table must fit at 1280px without it: merge "Loan type" under the loan number, merge "Term" under the amount, and show the "Company" column only for platform_admin and employer-model lenders.
- Phone: filters collapse behind a "Filters" button with an active-filter count; the Company filter is hidden for direct lenders; each card shows applicant, loan number, amount, status and due date only (about a third of today's height).
- Acceptance: at 1280px every column is visible with no horizontal scroll (Playwright check on `scrollWidth <= clientWidth`); tests updated.

### SH Settings shell
- Phone: section list first; selecting one swaps to that section with "‹ Settings" at the top; `?tab=` still deep-links.
- Tablet/desktop: list column narrows to `w-56`, descriptions only from `xl:`.
- Tabs by role: platform_admin sees Users, Platform overview, Billing. lender_admin sees Users, Company profile, and Subscription (existing). The `?tab=subscription` rule for platform_admin in `SettingsPage.test.jsx` stays.

### U1 User Management
As D2. Phone: one card per user (name, role pill, status), tap opens the full-screen sheet. Delete stays "Deactivate" for users with loan history (server already enforces; the UI label follows the server's answer). Acceptance: at 1280px no horizontal scroll; at 375px every user's role, status and actions are reachable.

### S1 Server: company lending rules
- `PUT /api/companies/:id/settings`, `requireAuth`, `authorize('lender_admin', 'platform_admin')`, scoping through `tenantScope.js` (lender_admin only their own company; fail closed).
- Accepts only `maxLoanAmount` (number > 0) and `allowMultipleLoans` (boolean); anything else is ignored. 400 on bad types.
- Tests: own company OK; other lender's company 403/404; employer roles 403; unknown fields dropped; `hotfix-regressions.test.js` still green.

### C1 Company profile
As D3. Edits go through the existing `PUT /api/companies/:id` for profile fields and S1's route for lending rules. Read-only items say who can change them ("Set by NdalamaHub. Contact support to change this.").

### S2 Server: platform overview
- `GET /api/system/overview`, `authorize('platform_admin')`. Returns the D4 numbers. Integration flags are booleans derived from env var presence; no values leave the server.
- Remove `GET/PUT /api/system/settings` and `POST /api/system/backup` (placeholders; grep confirms no other caller first, and stop to flag if one exists).
- Tests: platform_admin 200 with the expected keys; lender_admin 403; numbers match seeded fixtures; no env values in the response body.

### P1 Platform overview
As D4. KPI tiles 2×2 on a phone, 4 across on desktop. "Needs attention" list of past-due and expiring lenders links to the Billing tab filtered to that lender.

### B1 Billing
As D5. Keep every existing dialog (`BillingConfigDialog`, `RecordSubscriptionPaymentDialog`, `SubscriptionHistoryDialog`, the Adjust dialog) unchanged; only the list and how they are opened change. Phone: one card per lender. Update `SubscriptionManagement.test.jsx` to open actions through the menu.

### D1 Dashboard and Reports
KPI tiles: one shared tile style, `grid-cols-2 lg:grid-cols-4`. Recent applications: cards below `md:`, table from `md:` with Amount and Status always visible.

### LD LoanDetailsDialog
Phone: full-screen sheet with a sticky footer holding Record repayment and Prepayment. Copy: payment label follows the product term unit ("Payment due" for a single-instalment loan, "Monthly payment" only for monthly schedules); pluralise "instalment(s)" correctly.

### SW Sweep
Every icon-only button gets at least `size-10` hit area and an `aria-label`. One money formatter (`K` + 2 decimals) used in every borrower and lender view that prints kwacha.

## Gates

| Gate | Command | When |
|---|---|---|
| Client | `cd client && pnpm lint && pnpm build && pnpm test` | after every unit |
| Server | `cd server && pnpm test` (rerun `--runInBand` on memory-server timeouts) | after S1, S2, and once at the end |
| Token rule | `grep -rn "bg-\[--\|text-\[--\|border-\[--" client/src` returns nothing | after every client unit |
| Hotfix pins | `server/tests/api/hotfix-regressions.test.js` green | after S1, S2 |

## E2E flows (orchestrator, Playwright, against the dev DB)

Run locally with `.claude/launch.json` (`PORT=5000 ENABLE_CRON=false`), at 375, 768 and 1280px:

1. lender_admin (DirectLend fixture): Dashboard, Loans list, open a loan, Settings › Users (open a user), Company profile (save a lending rule and reload), Subscription tab.
2. borrower (DirectLend fixture): Dashboard, My loans, check every amount has 2 decimals.
3. platform_admin (dev DB; password to be reset on the dev DB before E2E because the seed password no longer works): Loans (no horizontal scroll at 1280), Users, Platform overview, Billing (each Manage menu action opens its dialog).

Every page: no horizontal page overflow (`document.documentElement.scrollWidth <= innerWidth`), no console errors.

## Shipping

One local commit per verified unit on `build/ui-cleanup`. At the end: full gates, reviewer agent over the whole diff, William reviews on the dev deploy (Render + Netlify) before anything merges to `main`. Nothing is pushed without William's explicit yes.

## Kill criteria

- A unit needs a server change not listed here: stop and flag.
- A redesign needs a new dependency (for example a sheet or table library): stop and flag; use the existing shadcn pieces first.
- Two attempts at a unit fail the gates: stop, report, and re-scope.

## Log

- 2026-12-17: all 12 units, fix-ups A and B, and a container-width fix committed. Reviewer (opus) found no server security defects. Browser checks passed at 375/768/1024/1280. See changelog.md.
- 2026-12-16: Checkpoint A passed; branch cut.
- 2026-12-16: plan drafted from William's desktop list (5 issues, 7 screenshots, platform_admin) and the mobile audit (11 findings).

## Next session

Get William's answers to Q1 and Q2 and his approval of D1–D6, then cut `build/ui-cleanup` and start with L1 and S1 (independent).
