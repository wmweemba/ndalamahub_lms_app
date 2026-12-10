# NdalamaHub — Manifi Go-Live Decisions Log

Locked during the pre-build analysis session, prior to any plan generation or code changes. These decisions are inputs to planning, not open questions — if a plan document needs to deviate from one, it must say so explicitly rather than silently doing something else.

## Branch strategy
`feature/phase-0-loan-engine` (36 commits ahead of `main`, contains the entire loan engine/product catalog/prepayment/export work) is merged into `main`. All planning and execution happens against `main` going forward. The feature branch is not treated as a parallel track.

## Roles (renamed for industry-standard clarity)

| Old name | New name |
|---|---|
| `super_user` | `platform_admin` |
| `lender_admin` | `lender_admin` (unchanged) |
| `lender_user` | `lender_officer` |
| `corporate_admin` | `employer_admin` |
| `corporate_hr` | `employer_hr` |
| `corporate_user` | `borrower` |

Ghost roles found in the audit (`client_admin`, `staff`) are removed entirely and replaced with correct real roles wherever referenced.

Structure: `platform_admin` (Nexus, owns the platform) → `lender_admin`/`lender_officer` (a lender tenant, e.g. Manifi) → `employer_admin`/`employer_hr` (an employer client of a lender) → `borrower` (an employee of that employer, the loan applicant).

## Repayment recording authority
Restricted to `lender_admin` and `lender_officer` only. Employer-side roles (`employer_admin`, `employer_hr`) have read-only visibility into repayment and schedule data — no write access to repayment recording.

## User deletion policy
Soft-delete (`isActive: false`) is permanent for any user who has ever had loan history — active, completed, or defaulted. This is enforced at the route level, not just hidden in the UI. Hard-delete is only permitted for users with zero loan history ever.

## Multi-tenancy architecture
The current ad-hoc per-route company-ObjectId scoping (~30 sites, no middleware, no schema plugin) is replaced with a proper middleware/plugin-based scoping layer. This must be designed for reuse — a second or third lender client should onboard without requiring changes to this layer. Shared-database multi-tenancy is the intended model (not per-instance deployment); a `TENANT_ID` env-var pattern is not adopted unless a specific need is identified that the existing company-ObjectId model can't handle.

## Loan rate engine
Rebuilt/extended to support configurable rate basis (annual, per-term, per-period) as product-level configuration rather than a hardcoded formula. This is a platform capability. Manifi's specific product terms (rate basis, term length, etc.) are pending confirmation from the client via Clement — once confirmed, they are configured as data, not built as bespoke code.

## Security baseline
Non-negotiable, treated as the first phase of execution regardless of other prioritization:
- Registration endpoint lockdown — no public role selection, no unauthenticated path to creating privileged accounts
- Fix both regressions introduced in commit `531d954` (dead repayment recording endpoint, dead prepayment engine)
- Fix `req.user.hasPermission()` crashes in user management routes
- Remove hardcoded JWT fallback secret
- Wire up the existing but unused login rate limiter
- Unify token payload shapes across login/register/refresh (fixes the broken refresh flow)
- Remove console-logged tokens and user data
- Add `helmet`, `express-rate-limit`, `express-mongo-sanitize`
- Bump vulnerable dependencies flagged in the audit (`pnpm audit`)

## Generalizability principle
Applies to every decision and every future plan document: the platform must remain usable by future lender clients without restructuring. Manifi's specific needs are configuration, not architecture. Any proposed fix or feature that only makes sense for Manifi specifically should be flagged as such rather than built into core logic.

## Manifi product terms (confirmed via Clement, locked 2026-07-04)
Flat rate, 25%, fixed **30-day** term per loan. Interest = principal × 0.25 per loan, exactly. This is real product data for Phase 05, entered as product configuration once the engine supports it.

**Term-unit modeling requirement:** the schema currently stores `term` in whole months and approximates day-based schedules as `term × 30 days`. A calendar month is not a fixed 30 days, so mapping this product to `term: 1 month` would cause due-date and interest-accrual drift depending on which month a loan lands in. Phase 05 must model term with an **explicit unit** (days/weeks/months) rather than assuming months for every product, so Manifi's actual 30-day product is represented exactly and future clients with different term units are not forced into the same approximation.

## Schedule anchor date & early-settlement bookkeeping (confirmed, locked 2026-07-04)
Both Phase 05 proposals confirmed as planned — no changes:
- Repayment schedules are anchored to the **disbursement date**; existing loans are not retroactively re-anchored.
- Early settlement uses a new `waived` installment status; the settlement amount is recorded once, on `earlySettlement.settlementAmount`, replacing the current paid-with-amount-0 hack.

## Role hierarchy correction (locked 2026-07-04)
The original hierarchy placing `lender_officer` below employer-side roles was an oversight. Lender roles sit **strictly above** employer roles — a lender-side loan officer handling real money movement never ranks below employer HR. Corrected numbering:

| Level | Role |
|---|---|
| 5 | `platform_admin` |
| 4 | `lender_admin` |
| 3 | `lender_officer` |
| 2 | `employer_admin` |
| 1 | `employer_hr` |
| 0 | `borrower` |

**Regression-check requirement:** `authorizeMinRole()` compares by this number, and the audit already found one bug caused by numeric drift (the `client_admin` ghost role resolving to level 0 and passing everyone). The renumbering must not silently change effective access anywhere except where the lender/employer reorder is the deliberate intent. Phase 03's acceptance criteria require enumerating every `authorizeMinRole()` call site and confirming its effective access list unchanged before/after — any unintended access change at any other site is a regression to be fixed before the phase completes, not noted and moved past.

## Production cutover: fresh database, no data migration (locked 2026-07-11)
Production on Coolify starts on a **fresh, empty MongoDB**. Nothing is migrated from the Atlas dev cluster — every loan, lender, employer, and user in it is dummy/verification data; the system has never had a live user. Consequences: the Phase 05 `counters` seed, the Phase 03 `renameRoles` migration, and the Phase 07/09 backfill runs are all unnecessary against production (the job runners may still be executed harmlessly); Manifi's production company + subscription state are created fresh via the platform-admin UI (Billing tab) rather than the Phase 10 backfill script. The Atlas cluster and the dev environment **remain in service indefinitely as the combined dev/staging/demo environment** — client demo sessions run against it, and its accumulated dummy data (loans in arrears, tickets, subscription states) is a feature for demos, not debt.

## Manifi launch decisions (locked 2026-07-22, post-demo planning session with William; product terms confirmed by Clement via WhatsApp)

Inputs to phase docs 19–26. The demo (2026-07-21) succeeded; Manifi confirmed as launch client. Target launch 1 Aug 2026, William can flex +1–3 weeks — build once, correctly.

**Executed** (2026-07-29): production stood up on Coolify per item 8, seeded per item 9, phases 19-27 all complete and merged to `main`. Website intake (item 6) confirmed live end-to-end — a real manifipay.com submission created the test customer/loan used for the launch smoke below. Launch smoke against production: approve, disburse, letter of sale, and prepayment/settlement all done by William directly and confirmed working — catching and fixing a real bug along the way (prepayments never completed a fully-paid loan — see `changelog.md` 2026-07-29). Only the reports/exports smoke check remains before William reports final go/no-go. `server/utils/clearDummyBorrowerData.js` (dry-run by default) is ready to clear the test customer/loan/collateral before Clement's handover. See `docs/PRODUCTION_RUNBOOK.md` for the operational reference and `docs/27-pre-launch-fixes.md`'s close-out for the full pre-handover checklist (backup restore test still outstanding).

1. **Direct lending is a lender-level configuration, not a fork.** `Company.lendingModel: 'employer' | 'direct'`, chosen at lender creation. Manifi is created `direct` in production. Direct customers attach to the lender company itself (`User.company` = the lender; direct loans have `company = lenderCompany`). The employer/payroll model remains fully supported and unchanged for future tenants. `companyLenderId()` resolves a lender-type company to itself (also fixes a discovered fail-open in subscription gating for direct borrowers).
2. **Approval matrix (direct loans):** `lender_officer` and `lender_admin` approve; `lender_admin` disburses (a lean-team admin therefore does both). Employer-side roles have no authority over direct loans. Employer-model loans keep the existing matrix exactly.
3. **Borrower identity is NRC-first.** NRC required for every borrower — replaces Employee ID for direct customers, supplements it for payroll ones (per Clement). NRC unique **per company** (compound partial index), deliberately not global: cross-tenant global uniqueness would leak customer existence between lenders. Email: required+unique for staff roles; **optional for borrowers** (walk-ins without email are never turned away). Borrower username = email if present, else NRC. Credentials: emailed set-password invite when email exists (reuses reset-token infra); staff-set temporary password handed over in person otherwise, with self-service change-password available.
4. **Rollover (Clement's confirmed default mechanic; the "attached image" simulation is authoritative):** 25% flat per 30-day term. Due date passes → 14-day grace window (visibility/flagging only — loan shows overdue/in-arrears, no charge). If any balance is outstanding at due+14: the **outstanding balance** (partial payments reduce it) is capitalized as the new principal, fresh 25% applies, and the **new 30-day term anchors to the previous due date** (issued 1 Aug → K1,000 → K1,250 due 31 Aug → unpaid by 14 Sep → K1,250 principal, K1,562.50 due 30 Sep). Repeats indefinitely; automatic; per-product config (`rollover.enabled`, `graceDays`). No automatic cap — the kill-switch is a human marking the loan `defaulted` (new manual route, lender_admin, reason required), which permanently stops rollover and begins collateral recovery. Loans at 2+ rollovers are surfaced as needing attention. *Open (non-blocking) question with Clement: after how many rollovers does he normally move to selling collateral — tunes the attention threshold only.*
5. **Collateral:** first-class records (separate collection): type ∈ vehicle / business_equipment / title_deed / other(+specify) per Clement, description, estimated value, verification status. **Verification blocks loan approval** (Clement: "blocked until verification"). **A letter of sale on file blocks disbursement** — recorded as a per-collateral flag at launch (paper process; the letter is signed at the shop); document/photo uploads are post-launch. Collateral Register page for lender staff. Product-level `requiresCollateral` (on for Manifi's product).
6. **Website intake (manifipay.com):** applications are open, accounts are gated. Public endpoint `POST /api/public/:slug/applications` — server-side tenant binding via the lender's registered intake config, per-route CORS pinned to the lender's origin, aggressive rate limiting, honeypot, strict validation; no browser-held secret (none can exist). Intake creates a **CustomerApplication (prospect)** — never a User or Loan. Staff review with NRC/phone dedupe surfacing; approval converts atomically to customer + pending loan + declared collateral (or attaches to an existing matched customer). Locked lender subscription = intake refused. No public self-registration, reaffirmed. The website stays vanilla static; its only change is swapping the Submit Sentinel URL for this endpoint per `docs/INTEGRATION_CONTRACT_MANIFIPAY.md`.
7. **Auth: Option A — server-side sessions** (express-session + Mongo store, httpOnly/secure/SameSite-Lax cookies, rolling expiry, per-request user load giving instant deactivation lockout, Origin-check CSRF posture). Replaces localStorage JWTs entirely; refresh route and `JWT_SECRET` retired. **MFA (staff TOTP) is post-launch** — single-tenant reality makes this acceptable; it's the first security enhancement once outreach starts.
8. **Hosting:** production = **Coolify on Hetzner, fresh empty MongoDB** (per the 2026-07-11 cutover decision — now with venue decided). Render + Netlify + Atlas `ndalamahub-prod` remain the **permanent dev/staging/demo environment**, untouched. Client + API served under one parent domain in production so session cookies are first-party.
9. **Launch scope:** single product (25% flat per term, 30-day, rollover on, collateral required); **only Clement's `lender_admin` account seeded** — he creates his team (his choice); production contains zero test residue after the launch smoke. Post-launch backlog (explicitly deferred, not dropped): staff MFA, system-generated loan agreements (Clement: "would be great" — enhancement), collateral document uploads, SMS/WhatsApp notifications, intake-config admin UI, plus the existing UI punch list.

## Explicitly deferred (not decided yet, not blocking current planning)
- Where the demo environment is hosted for client-facing sessions (current Render/Vercel split vs. a Coolify staging instance pointed at Atlas) — decide when the migration runbook is written.
- Auth migration approach (see CLAUDE.md Section 8) vs. the per-request `isActive` stopgap — must be decided before real users exist.
- Penalty interest / late fees for Manifi's product — business decision, raise with Clement; affects go-live product terms.

## Self-serve Lipila subscription collection (locked 2026-12-09, built 2026-12-09/10, branch `build/lipila-subscription-collection`)

Build plan: `docs/build/lipila-subscription-collection/plan.md`. Mobile money only. Card was paused on 2026-12-09 after Lipila's provider-side fault; D9 and D10 are deferred until card resumes.

- **D1 Billing config per lender.** `Company.subscription.billing` holds amount (ZMW, 2 dp), interval (monthly, quarterly, biannual or annual), `selfServeEnabled` (default false) and `updatedAt`. Only `platform_admin` sets it, through `PUT /api/subscriptions/:companyId/billing-config`, and every change is audited. One payment buys `INTERVAL_MONTHS[interval]` months.
- **D2 Price locked at initiation.** The attempt stores amount, `periodMonths` and interval. A config change never alters an in-flight attempt.
- **D3 Who pays.** `lender_admin` of that lender only. Status reads are `lender_admin` only too.
- **D4 Separate attempts collection; the ledger is the financial record.** `LipilaCollectionAttempt` holds provider state. A confirmed success writes one `SubscriptionPayment` row (`source: 'lipila'`, reference = attempt reference) and extends the company.
- **D5 No transactions, idempotent by construction.** Four steps: mark the attempt success (conditional); insert the ledger row (unique index; a duplicate counts as already recorded); extend the company with a conditional update on `currentPeriodEnd`, with a recompute-and-retry-once path and an already-applied check; set `appliedAt`, which gates the single audit write and notifications. A sweep re-runs steps 2–4 for settled successes with no `appliedAt`. A Lipila ledger row is never deleted. The already-applied check also stops a double extension when a manual payment or Adjust lands between a crash and the sweep.
- **D6 Money that arrived always extends.** A late success (after the attempt was marked failed) and an amount mismatch both extend and are flagged (`wasLateSuccess`, `amountMismatch`, ledger `flags`).
- **D7 Webhook is the source of truth; polling is the fallback.** Both use one `resolveAttempt`. The webhook ignores `LIPILA_ENABLED`.
- **D8 Gate exemption.** `/api/billing/` is exempt from `enforceSubscription`, so a past-due, read-only or suspended lender can still pay. The routes still require login and `lender_admin`.
- **D9 Kill switches (deferred in part).** Built: `LIPILA_ENABLED` (must be exactly `'true'`) and per-lender `selfServeEnabled`. Deferred: `LIPILA_CARD_ENABLED`, which is card only.
- **D10 Card UX (deferred).** Not built. When card resumes it gets its own plan, reusing the Chama360 card flow, with a stuck-card rule: a card can be charged while Lipila stays pending, so the customer is told to contact support with the reference, not to pay again.
- **D11 Manual path untouched.** `POST /payments`, `PUT /:companyId` (Adjust) and the daily job keep their behaviour. The only manual-UI change is prefilling Record payment from the billing config.
- **D12 Nexus absorbs Lipila fees.** The lender pays the configured amount. Collections go to a separate Lipila wallet, "NdalamaHub Subscriptions", with its own API key and webhook. No IP whitelist is needed (same Coolify server as the other Lipila-using apps).
- **D13 Claude never initiates real money.** William makes every real payment; read-only status checks are allowed.
- **D14 Secrets and PII.** Env var names only. MSISDNs are masked (`•••123`) everywhere outside the attempt document. Raw provider failure text never reaches the browser.
