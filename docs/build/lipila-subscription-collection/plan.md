# Build: lipila-subscription-collection

**Goal:** Let a lender's `lender_admin` pay their NdalamaHub subscription themselves by mobile
money (Lipila PIN prompt; card is paused, see the banner below), and have the lender's access
extended automatically. Give the `platform_admin` a per-lender **billing configuration** (fee and
interval: monthly, quarterly, bi-annual or annual) that drives what the lender is charged and how
much access each payment buys. Manual billing (Record payment, Adjust, suspensions) stays exactly
as it is and remains the fallback of record.

**Repo:** /Users/williammweemba/Dev_Projects/ndalamahub_lms_app · **Branch:** build/lipila-subscription-collection · **Base:** 4839dc0 (`main`, 2026-12-09; re-read `git log -1 main` at approval)
**Status:** approved by William 2026-12-09 for mobile money only (card paused)
**Written:** 2026-12-09 by Opus. **Orchestration:** Opus orchestrates and reviews every gate and
every `risk: high` diff; Sonnet implements and reports; Haiku only where tagged.

**First tenant:** Manifi Investments, K300 per month (agreed fee). After this build William sets
that in the new billing config. Future lenders may have different fees and intervals.

> **SCOPE NOW: MOBILE MONEY ONLY. CARD PAUSED — 2026-12-09. This banner overrides every unit below.**
> Lipila card collections are broken on their side: a real K1 production card payment (Chama360
> wallet, reference `c360-k1card-1796818629738`) debited the card but stalled on a blank PrimeNetPay
> 3-D Secure page; Lipila kept it `Pending`, sent no webhook and never credited the wallet. Lipila
> (Bruno Chanda, 2026-12-09) confirmed a provider issue they are fixing and said **"Do not enable"**
> card. Capture: `~/Dev_Projects/lipila-sandbox-spike/docs/RESULTS.md`.
>
> Build everything in this plan **except card**. Per unit:
> - **U0:** production-readiness checklist only (wallet, key, webhook URL, egress IP; card not
>   needed). Skip all card-facts steps and the K1 card payment. Constants `CARD_*` are not used.
> - **U2:** port `initiateCollection`, `checkCollectionStatus`, `mapLipilaStatus`,
>   `classifyFailureReason`, `verifyWebhookSignature`. **Do not add `initiateCardCollection`.**
>   No `LIPILA_CARD_ENABLED` in `.env.example`.
> - **U4:** keep `paymentMethod` on the attempt with enum `['mobile_money','card']`, default
>   `'mobile_money'` (so card is additive later); `msisdn` required. Omit `payerPhone` and
>   `checkoutUrl`. Ledger `method` enum: leave as is (no `'card'`).
> - **U6:** `POST /initiate` accepts mobile money only; a body with `paymentMethod: 'card'` returns
>   `400 INVALID_METHOD`. Drop the card validation, card resume rule and card responses. `GET
>   /config` has no `cardEnabled`. Ambiguous mobile money stays `201` pending as written.
> - **U7, U8:** unchanged (they never depended on card). Simulator default `paymentType`
>   `AirtelMoney`.
> - **U10:** no method toggle, no card form, no `?lipila=back` handling (no `backUrl` exists
>   without card). The pay card is the mobile-money flow only; the `?tab=subscription` deep link stays.
> - **U12:** document card as "not built; Lipila card collections paused 2026-12-09 pending their
>   provider fix" in `.claude/rules/billing.md`.
> - **Shipping step 4:** William pays K10 by mobile money only.
> - **E2E flow 4** (card) is dropped.
> - **D9/D10** (card switch and card UX) are deferred. When card resumes it gets its own plan,
>   reusing Chama360's (by then) built card flow and adding design change **C8**: a card can be
>   charged while Lipila stays `Pending` indefinitely, so stuck card attempts must be visible to the
>   admin and the customer told to contact support with the reference rather than pay again.

---

## Context

Subagents: read this section, your own unit, and nothing else unless your unit cites it.
If the code contradicts this plan, **stop and report**; don't "fix" either one.

### What exists today (read 2026-12-09)

- **Stack:** Express **4.21.2** (do not upgrade), Mongoose 8, CommonJS, `server/app.js` is the app
  tests import. React 19 + Vite 7 + Tailwind 4.1 + shadcn/ui + TanStack Query + RHF/Zod in
  `client/`. pnpm only. Server tests: Jest 30 + Supertest + `mongodb-memory-server`
  (`server/tests/helpers/db.js`, plain `MongoMemoryServer`, **no replica set**). HTTP tests live in
  `server/tests/api/`, unit tests in `server/utils/__tests__/`. Client: `pnpm lint && pnpm build && pnpm test`.
- **Auth:** server-side sessions (`express-session` + `connect-mongo`), `requireAuth`,
  `authorize(...roles)`, `authorizeMinRole(role)` in `server/middleware/auth.js`. Roles:
  `platform_admin` (5) > `lender_admin` (4) > `lender_officer` (3) > employer roles > `borrower`.
- **Tenancy:** all scoping through `server/utils/tenantScope.js`; no ad-hoc company-id checks in routes.
- **Subscription state** lives on the lender `Company`: `subscription { status, plan, trialEndsAt,
  currentPeriodEnd, suspendedAt, reminderSentFor, notes }`. `server/middleware/subscription.js`
  `enforceSubscription` computes the effective status from dates (0 days past anchor = full
  access; 1–7 past_due; 8–14 read_only = GET/HEAD only; 15+ suspended = 402 on everything) and is
  mounted before all `/api/*` routes. Exempt prefixes: `/api/auth`, `/api/tickets`, `/api/health`,
  `/api/subscriptions/status`, `/api/public`. **A suspended or read-only lender therefore cannot
  call any new payment route unless it is exempted** (U6 does this).
- **Manual billing** (`.claude/rules/billing.md`): `server/utils/subscriptionBilling.js`
  (`addMonthsClamped`, `computePeriodExtension(subscription, { periodMonths | customPeriodEnd }, now)`,
  `applyPayment(company, { periodEnd, plan })`), ledger model `server/models/SubscriptionPayment.js`
  (append-only; `method: mobile_money | bank_transfer | cash | other`; `recordedBy` required;
  unique `{ lenderCompany, reference }` for non-empty references), `POST/GET
  /api/subscriptions/:companyId/payments`, `PUT /api/subscriptions/:companyId` (Adjust), audit
  via `server/utils/billingAudit.js` `logBillingChange({ companyId, action, source, performedBy, before, after, meta })`
  into `BillingAuditLog` (actions `subscription.adjusted | payment_recorded | status_changed`;
  `source: admin | system`). **No Mongo transactions anywhere**; the manual path uses a
  conditional atomic company update and deletes the ledger row if the company save fails.
- **Middleware order in `app.js`:** helmet → … → `bodyParser.json()` (line ~33) →
  urlencoded → `express-mongo-sanitize` → session → `loadUser` → `originCheck` → rate limits →
  `enforceSubscription` → routes. `originCheck` only blocks unsafe methods whose `Origin` header
  is present and not allowed.
- **UI today:** Settings → Billing (`SubscriptionManagement.jsx`) is **platform_admin only**. A
  `lender_admin` sees only `SubscriptionBanner` warnings and, when locked, `AccountLockedPage`
  ("Please arrange payment with Nexus").
- **Email/Telegram:** `server/utils/email.js` (`sendEmail({ to, subject, html })`, Resend) and
  `server/utils/telegram.js`; both never throw. Owner alerts go to `OWNER_ALERT_EMAIL`.
- **Jobs:** `server/jobs/scheduler.js` (node-cron, Africa/Lusaka); `expireSubscriptions` at 02:00
  sends the 7-day pre-expiry reminder.

### Proven reference implementation

Chama360 (`~/Dev_Projects/mern_vb_app/mern_vb_backend`, Express 5 + Mongoose, live since
2026-10-14) and BazaBooks (live since 2026-09-30) already collect subscriptions through Lipila.
**Port, don't reinvent:** `utils/lipilaClient.js` (CommonJS; `initiateCollection`,
`checkCollectionStatus`, `mapLipilaStatus`, `classifyFailureReason`, `verifyWebhookSignature`),
`utils/msisdn.js`, `controllers/lipilaWebhookController.js`, `utils/subscriptionCollection.js`,
`src/features/billing/LipilaPayCard.jsx`. Read them for shape; where this plan differs (no
transactions, interval-based pricing, lender roles), **this plan wins**. Don't edit those repos.

### Lipila facts (observed in production by Chama360/BazaBooks unless marked)

- Hosts: sandbox `https://api.lipila.dev`, production `https://blz.lipila.io`. Header
  `x-api-key`; webhook URL sent per request in a `callbackUrl` **header**.
- Mobile money: `POST /api/v1/collections/mobile-money` body
  `{ referenceId, amount, narration, accountNumber: '260…', currency: 'ZMW', email }`.
  Business errors come back as HTTP 500 with `errors.generalErrors[]`. A dismissed PIN prompt
  can stay `Pending` for up to ~1 h.
- Card: `POST /api/v1/collections/card` body `{ customerInfo { firstName, lastName, phoneNumber,
  email, city, country, address, zip }, collectionRequest { referenceId, amount, currency,
  accountNumber: '260…', narration, backUrl, referenceData } }`. Response has
  `cardRedirectionUrl` (PrimeNetPay hosted page). Placeholders `address 'N/A'`, `city 'Lusaka'`,
  `zip '10101'` are accepted. **We never send or store a card number.**
- Statuses are capitalised: `Pending`, `Successful`, `Failed`. Webhook `type: "Collection"`,
  `paymentType` e.g. `AirtelMoney` or `Card`. Standard Webhooks signature
  (`webhook-id`, `webhook-timestamp`, `webhook-signature: v1,<base64>`, HMAC-SHA256 over
  `id.timestamp.rawBody`, `whsec_` secret base64-decoded, 300 s tolerance).
- `GET /api/v1/collections/check-status?referenceId=` returns the same shape as the webhook;
  an unknown reference is HTTP 404 with a non-JSON body. Works for card references.
- **The webhook secret is merchant-wide** (shared across all of William's wallets). So the
  webhook **must confirm a `Successful` with `check-status` using this wallet's own key** before
  extending anything; confirmed failed → failed; pending/unknown → 503 so Lipila retries.
- Sandbox uses real rails: every sandbox success charges real money. Fees: ~2.5% mobile money;
  card fee recorded by U0.
- **Not yet observed for card** (U0 closes): success string, post-success browser destination,
  checkout lifetime, abandonment-to-`Failed` time, `backUrl` on decline.

### Zambian numbering facts (source: ZICTA filing to the ITU, "Communication of 24.XII.2024", itu.int T02020000E80007PDFE; read 2026-12-09)

9-digit NSN after `+260`. Mobile NDCs: Zamtel 95, 75 (55 reserved); MTN 96, 76 (56 reserved);
Airtel 97, 77, **57 (live 23 Dec 2024)**; Beeline 98 (58, 78 reserved); free mobile ranges 50–54,
59, 70–74, 79, 91–94, 99; **90 is premium-rate, not mobile**. No newer allocation found in a
2026-12-09 search. Chama360 and BazaBooks shipped a validator that only allowed `09x`/`07x` and
blocked a paying Airtel 057 customer for a week. **Here: validate the ZICTA mobile range**
(NDC `5x`, `7x`, `91–99`), never an operator list (U1).

### Design decisions (made; don't re-litigate)

- **D1 Billing config per lender** on `Company.subscription.billing`:
  `{ amount: Number (>0, ZMW, 2 dp), currency: 'ZMW', interval: 'monthly'|'quarterly'|'biannual'|'annual', selfServeEnabled: Boolean (default false), updatedAt: Date }`.
  `INTERVAL_MONTHS = { monthly: 1, quarterly: 3, biannual: 6, annual: 12 }`. One payment of
  `amount` buys `INTERVAL_MONTHS[interval]` months via the existing `computePeriodExtension`.
  Set only by `platform_admin`, audited. A lender without a complete config, or with
  `selfServeEnabled: false`, sees no Pay button.
- **D2 Price is server-side and locked at initiation.** The attempt stores `amount`,
  `periodMonths` and `interval`. A config change never alters an in-flight attempt.
- **D3 Who pays:** `lender_admin` of that lender only (not `lender_officer`, not
  `platform_admin`, not employer roles). Status reads (`latest`, `attempts/:id`, `history`):
  `lender_admin` only.
- **D4 Separate attempts collection, existing ledger as the financial record.** New model
  `LipilaCollectionAttempt` tracks provider state. On confirmed success the resolver writes one
  `SubscriptionPayment` ledger row (`source: 'lipila'`, `method: 'mobile_money' | 'card'`,
  `reference` = the attempt reference) and extends the company. The ledger and audit log stay
  the single places an accountant looks.
- **D5 No transactions; idempotent by construction** (matches the existing billing code and the
  test harness). Order: (1) atomically mark the attempt `success` (`status: { $ne: 'success' }`
  filter); (2) insert the ledger row; its unique `{ lenderCompany, reference }` index makes a
  duplicate impossible (E11000 = already recorded, continue); (3) extend the company with a
  conditional update on `subscription.currentPeriodEnd === ledger.previousPeriodEnd`; if that
  filter misses and `currentPeriodEnd` already equals `ledger.periodEnd`, it was already applied;
  otherwise recompute from the current company state, update the ledger row's period fields, and
  retry once; then (4) set `attempt.appliedAt`. A sweep (U8) re-runs steps 2–4 for any
  `success` attempt with no `appliedAt` older than 2 minutes. Never delete a Lipila ledger row.
- **D6 Money that arrived always extends.** A success after the attempt was marked failed
  ("late success") and an amount mismatch both extend and are flagged
  (`wasLateSuccess`, `amountMismatch`) in the attempt, Telegram and the audit meta.
- **D7 Webhook is the source of truth, polling the fallback.** One `resolveAttempt` used by
  both. The webhook ignores `LIPILA_ENABLED` (money that arrived must apply).
- **D8 Gate exemption:** `/api/billing/` is added to `enforceSubscription`'s exempt prefixes so a
  past-due, read-only or suspended lender can still pay. The routes still require
  `requireAuth` and `lender_admin`.
- **D9 Kill switches:** `LIPILA_ENABLED` (whole feature), `LIPILA_CARD_ENABLED` (card only),
  plus per-lender `selfServeEnabled`.
- **D10 Card UX:** checkout opens in a new tab from a real tap on
  `<a target="_blank" rel="noopener noreferrer">` (never `window.open` after an `await`); the
  original tab polls. A pending card attempt inside `CARD_RESUME_WINDOW_MS` is resumed, not
  duplicated.
- **D11 Manual path untouched:** `POST /payments`, `PUT /:companyId` (Adjust), the daily job and
  their tests keep their behaviour. The only manual-UI change is prefilling the Record payment
  dialog from the billing config (U9).
- **D12 Nexus absorbs Lipila fees.** The lender pays the configured amount. Separate Lipila
  wallet **"NdalamaHub Subscriptions"** with its own API key, webhook URL and IP whitelist.
- **D13 Claude never initiates real money.** William does every real payment. Read-only status
  and balance checks are allowed.
- **D14 Secrets/PII:** env var names only; MSISDNs masked `•••123` everywhere outside the
  attempt document; raw provider failure text never sent to the browser.

### New env vars (server; names only)

`LIPILA_ENABLED`, `LIPILA_CARD_ENABLED`, `LIPILA_BASE_URL`, `LIPILA_API_KEY`,
`LIPILA_WEBHOOK_SECRET`, `LIPILA_CALLBACK_URL` (full URL of `/api/webhooks/lipila/subscriptions`),
`LIPILA_TEST_AMOUNT` (dev only; applies only when `NODE_ENV !== 'production'` **and**
`LIPILA_BASE_URL` contains `lipila.dev`). `APP_URL` (already exists) builds the card `backUrl`.

---

## Units

| ID | Title | Model | Risk | Depends on | Owns (files) | Status |
|---|---|---|---|---|---|---|
| U0 | Card facts + production readiness (William runs) | sonnet | high | — | `~/Dev_Projects/lipila-sandbox-spike/docs/RESULTS.md` (card section), this plan's Log | done (mobile money) |
| U1 | MSISDN helper (ZICTA ranges) | sonnet | high | — | `server/utils/msisdn.js`, `server/utils/__tests__/msisdn.test.js` | done |
| U2 | Lipila client (mobile money + card + webhook verify) | sonnet | high | — | `server/utils/lipilaClient.js`, `server/utils/__tests__/lipilaClient.test.js`, `server/.env.example` | done |
| U3 | Billing config: model, route, audit | sonnet | high | — | `server/models/Company.js` (subscription.billing only), `server/models/BillingAuditLog.js` (action enum + `source` enum), `server/utils/billingAudit.js` (snapshot includes billing), `server/utils/subscriptionBilling.js` (add `INTERVAL_MONTHS`), `server/routes/subscriptions.js` (new handler only), `server/tests/api/billingConfig.test.js` | done |
| U4 | Attempt model + ledger fields | sonnet | high | — | `server/models/LipilaCollectionAttempt.js` (new), `server/models/SubscriptionPayment.js`, `server/utils/__tests__/lipilaModels.test.js` | done |
| U5 | Resolver + notifications | sonnet | high | U2 U3 U4 | `server/utils/subscriptionCollection.js` (new), `server/utils/notifyBilling.js` (new), `server/tests/api/subscriptionCollection.test.js` | done |
| U6 | Lender billing routes + gate exemption | sonnet | high | U1 U5 U0 | `server/routes/lipilaBilling.js` (new), `server/app.js` (mount only), `server/middleware/subscription.js` (exempt prefix only), `server/tests/api/lipilaBilling.test.js` | done |
| U7 | Webhook route (raw body, confirm-before-apply) | sonnet | high | U5 | `server/routes/lipilaWebhook.js` (new), `server/app.js` (mount before body parsers), `server/tests/api/lipilaWebhook.test.js` | done |
| U8 | Sweep job + pending script + simulator | sonnet | high | U5 | `server/jobs/reconcileLipilaAttempts.js`, `server/jobs/runReconcileLipila.js`, `server/jobs/scheduler.js` (one entry), `server/scripts/devSimulateLipilaWebhook.js`, `server/package.json` (scripts), `server/tests/api/reconcileLipila.test.js` | done |
| U9 | Platform admin UI: billing config | sonnet | low | U3 | `client/src/components/settings/SubscriptionManagement.jsx`, `client/src/components/settings/BillingConfigDialog.jsx` (new), `client/src/components/settings/RecordSubscriptionPaymentDialog.jsx` (prefill only), `client/src/components/settings/SubscriptionHistoryDialog.jsx` (source column only) | done |
| U10 | Lender UI: Subscription panel + pay card | sonnet | high | U6 | `client/src/components/billing/LenderSubscriptionPanel.jsx` (new), `client/src/components/billing/LipilaPayCard.jsx` (new), `client/src/pages/settings/SettingsPage.jsx` (one tab), `client/src/pages/account/AccountLockedPage.jsx`, `client/src/components/layout/SubscriptionBanner.jsx` (Pay link only), tests beside each | done |
| U11 | Reminder email: pay link | haiku | low | U6 | `server/utils/emailTemplates.js` (reminder templates only), `server/tests/api/subscriptionReminders.test.js` (append) | done |
| U12 | Docs + changelog | haiku | low | all | `CLAUDE.md` (§1 Latest + env list), `.claude/rules/billing.md`, `docs/DECISIONS.md` (append D1–D14 summary), `docs/PRODUCTION_RUNBOOK.md` (Lipila section), `changelog.md` | done |

U1, U2, U3 and U4 own disjoint files: parallel candidates (max 2 at once). U7 and U8 are
parallel candidates after U5.

### U0 — Card facts + production readiness (William runs, Sonnet records)

- **Card facts (budget: one charged K1 card payment for all three apps, run by the Chama360
  build, William 2026-12-09):** read `~/Dev_Projects/lipila-sandbox-spike/docs/RESULTS.md`
  section **"Card — production success"** (six values: success string, return URL, fee, checkout
  lifetime, abandon-to-Failed, backUrl-on-decline) and copy them into the Log. If it's missing or
  incomplete, **stop and ask William**; never start a charged payment on your own. Only if he
  says to run it here: spike repo, `.env.production` (never print secrets),
  `CARD_MODE=placeholder npm run test:5-card` at **K1**, paid once by William, then a cancel and
  an abandon run (no charge) with `npm run test:6-status-watch -- <ref> 30`. (His
  early-December test was a portal payment link with no API/webhook capture to reuse.)
- **Derive:** `CARD_RESUME_WINDOW_MS` = min(checkout lifetime, 20 min); `CARD_POLL_TIMEOUT_MS` =
  abandon-to-Failed + 2 min, capped at 20 min. Write both into the Log.
- **Production readiness (William, recorded in the Log):** the "NdalamaHub Subscriptions" wallet
  exists, card collection is enabled on it, its API key, webhook URL
  (`https://api.ndalamahub.nxhub.online/api/webhooks/lipila/subscriptions`) and the server's
  egress IP are set in the Lipila dashboard. Coolify env vars staged but `LIPILA_ENABLED` unset.
- **Stop rules:** card success string not `Successful` → U2 extends `mapLipilaStatus`.
  `check-status` can't resolve a card success → build card as disabled-by-default and say so.
- **Acceptance:** Log has the derived constants and the readiness checklist; Opus reads at G2.

### U1 — MSISDN helper (ZICTA ranges)

- **Brief:** create `server/utils/msisdn.js` (CommonJS):
  ```js
  // Zambian mobile numbers per ZICTA's numbering plan (ITU notice 24.XII.2024):
  // 9-digit NSN after +260; mobile NDCs are 5x, 7x and 91-99 (90 is premium-rate).
  // We validate the RANGE, not an operator list, so a newly launched prefix (e.g. a
  // future 055/056) works without a deploy. Lipila expects 260XXXXXXXXX.
  const MOBILE_NSN = /^(?:5\d|7\d|9[1-9])\d{7}$/;
  function normalizeZambianMsisdn(input) {
    let d = String(input || '').replace(/[\s\-().]/g, '');
    if (d.startsWith('+')) d = d.slice(1);
    if (d.startsWith('00260')) d = d.slice(5);
    else if (d.startsWith('260') && d.length === 12) d = d.slice(3);
    else if (d.startsWith('0') && d.length === 10) d = d.slice(1);
    if (!/^\d{9}$/.test(d) || !MOBILE_NSN.test(d)) return null;
    return `260${d}`;
  }
  const NETWORKS = { '95':'Zamtel','75':'Zamtel','55':'Zamtel','96':'MTN','76':'MTN','56':'MTN',
    '97':'Airtel','77':'Airtel','57':'Airtel','98':'Beeline','78':'Beeline','58':'Beeline' };
  function networkForMsisdn(m) { return NETWORKS[String(m || '').slice(3, 5)] || null; } // display only
  function maskMsisdn(m) { return m ? `•••${String(m).slice(-3)}` : ''; }
  module.exports = { normalizeZambianMsisdn, networkForMsisdn, maskMsisdn };
  ```
- **Tests:** `0571234567`, `+260571234567`, `260 57 123 4567`, `00260571234567`, `571234567` →
  `260571234567`; 095/096/097/075/076/077 accepted; 055, 056, 098 accepted; `0901234567`,
  `0211234567`, `097123`, `09712345678`, `abc` → `null`; `networkForMsisdn('260571234567')` →
  `'Airtel'`; `maskMsisdn('260971234567')` → `'•••567'`.
- **Acceptance:** `cd server && pnpm test -- msisdn` exits 0.

### U2 — Lipila client (mobile money + card + webhook verify)

- **Brief:** create `server/utils/lipilaClient.js` by porting Chama360's
  `mern_vb_backend/utils/lipilaClient.js` (CommonJS already: `initiateCollection`,
  `checkCollectionStatus`, `mapLipilaStatus`, `classifyFailureReason`,
  `verifyWebhookSignature`; env read inside each call, never at module scope; 20 s
  `AbortSignal.timeout`; Node global `fetch`). Factor the response classification into one
  private helper and add `initiateCardCollection({ reference, amount, currency, narration, backUrl, customer })`
  returning `{ outcome: 'pending'|'failed'|'ambiguous', reason?, raw, checkoutUrl? }` with the
  body in "Lipila facts" above (`accountNumber` and `phoneNumber` = `customer.phone`, placeholder
  address/city/zip, `country: 'ZM'`). A pending response without `cardRedirectionUrl` →
  `{ outcome: 'failed', reason: 'no_checkout_url' }`. Add the env names to `server/.env.example`.
- **Tests (mock `global.fetch`):** each outcome for both initiates; 404 non-JSON check-status →
  `unknown`; signature: valid, wrong secret, >300 s old, multiple `v1,` values during rotation.
- **Acceptance:** `pnpm test -- lipilaClient` exits 0.

### U3 — Billing config: model, route, audit

- **Brief:**
  - `Company.subscription.billing` per D1 (all optional at schema level; validated in the route).
  - `subscriptionBilling.js`: export `INTERVAL_MONTHS` and `INTERVALS`.
  - `BillingAuditLog`: action enum adds `subscription.billing_config_changed`; `source` enum adds
    `'lipila'` (used by U5). `billingAudit.js` snapshot adds `billing` (whole subdocument) to the
    existing before/after fields; `changedFields` must report `billing.amount` etc. Don't break
    existing audit tests.
  - `PUT /api/subscriptions/:companyId/billing-config` (`requireAuth`,
    `authorizeMinRole('platform_admin')`): body `{ amount, interval, selfServeEnabled }`. Target
    must be a lender company (404/400 otherwise). `amount` a number > 0 and ≤ 1,000,000, rounded
    to 2 dp; `interval` in `INTERVALS`; `selfServeEnabled` boolean, and `true` only when amount
    and interval are present. Save with `updatedAt`, then `logBillingChange` (`source: 'admin'`,
    `performedBy: req.user._id`). Respond with the updated subscription.
  - `GET /api/subscriptions` (platform list) includes `billing`. `GET /api/subscriptions/status`
    returns `billing { amount, currency, interval, selfServeEnabled }` to **lender_admin only**
    (same restriction style as D11 of the billing build).
  - Express 4: put the new route **before** any `/:companyId` catch-alls that would shadow it.
- **Tests (`billingConfig.test.js`):** platform_admin sets K300 monthly → 200, audit row with
  before/after; lender_admin → 403; invalid interval/amount → 400; `selfServeEnabled: true`
  with no amount → 400; non-lender company → 400; lender_admin `/status` sees billing,
  lender_officer doesn't; existing `PUT /api/companies/:id` still strips `subscription`.
- **Acceptance:** `pnpm test -- billingConfig billingAudit subscriptionStatus companies` exits 0.

### U4 — Attempt model + ledger fields

- **Brief:** new `server/models/LipilaCollectionAttempt.js`:
  ```
  lenderCompany (ref Company, required, index), initiatedBy (ref User, required), payerEmail,
  paymentMethod enum ['mobile_money','card'] required, msisdn (required if mobile_money),
  payerPhone (card), amount (required), currency default 'ZMW', isTestAmount Boolean,
  interval (required), periodMonths (required), reference (required, unique),
  status enum ['pending','success','failed'] default 'pending' (index),
  providerIdentifier, providerExternalId, checkoutUrl, failureReason (admin only),
  amountMismatch Boolean, wasLateSuccess Boolean, rawResponse Mixed,
  ledgerPaymentId (ref SubscriptionPayment), appliedAt Date, periodEndAfter Date,
  lastCheckedAt Date, completedAt Date; timestamps
  indexes: { lenderCompany: 1, createdAt: -1 }, { msisdn: 1, createdAt: -1 }, { status: 1, createdAt: 1 }
  ```
  `SubscriptionPayment`: `method` enum adds `'card'`; add `source: { type: String, enum:
  ['manual','lipila'], default: 'manual' }`, `lipilaAttempt` (ref), `flags: [String]`;
  `recordedBy` becomes `required: function () { return this.source !== 'lipila'; }`. Existing
  rows read as `manual`. The append-only convention is unchanged (no update/delete routes; the
  resolver's one period-field correction in D5 is the only in-code update and is documented).
- **Tests:** card attempt without msisdn valid; mobile-money attempt without msisdn invalid;
  duplicate reference rejected; ledger row with `source: 'lipila'` and no `recordedBy` valid;
  manual row without `recordedBy` still invalid.
- **Acceptance:** `pnpm test -- lipilaModels subscriptionPayments` exits 0.

### U5 — Resolver + notifications

- **Brief:** `server/utils/subscriptionCollection.js` exports
  `resolveAttempt(attemptId, { status: 'success'|'failed', amount, externalId, identifier, message, raw })`,
  `applySuccessfulAttempt(attemptId)` (steps 2–4 of D5, idempotent, safe to call repeatedly) and
  `reconcileAttempt(attemptId)` (calls `checkCollectionStatus`, then `resolveAttempt`; unknown for
  > 30 min while pending → failed `not_found_at_provider`; still `Pending` → left alone).
  - Failed: conditional update `status: 'pending'` → `failed` with `failureReason`. A failed
    result never touches the company or the ledger, and never overrides a success.
  - Success: D5 exactly. Ledger row: `lenderCompany`, `amount` (the amount Lipila reports),
    `currency`, `method` = attempt's method, `reference` = attempt reference, `periodMonths`,
    `previousStatus`, `previousPeriodEnd`, `periodStart`/`periodEnd` from
    `computePeriodExtension(company.subscription, { periodMonths }, now)`, `plan` unchanged,
    `source: 'lipila'`, `lipilaAttempt`, `flags` (`late_success`, `amount_mismatch`), `note`
    `Automated Lipila collection (card|mobile money) · ref <externalId>`. Company: `applyPayment`
    semantics (status `active`, `currentPeriodEnd`, clear `suspendedAt`) via the conditional
    update in D5. Then `logBillingChange({ action: 'subscription.payment_recorded', source:
    'lipila', performedBy: null, before, after, meta: { paymentId, attemptId, method, flags } })`.
  - After the attempt is applied, fire-and-forget (never awaited inside the apply path, wrapped
    in `Promise.allSettled`): Telegram + email to `OWNER_ALERT_EMAIL` (`notifyBilling.js`:
    lender name, amount, method, interval, new access date, flags; MSISDN masked; no phone line
    for card) and a receipt to `payerEmail`.
- **Tests (`subscriptionCollection.test.js`):** success extends exactly once across 3 calls;
  success after failed → extends, `wasLateSuccess`; amount mismatch → extends, flagged; crash
  simulation (ledger row exists, company not updated) → `applySuccessfulAttempt` completes it
  once; concurrent manual payment between steps 2 and 3 → recomputes and extends from the new
  date (no lost period); suspended company becomes `active`; failed never extends; quarterly
  config extends 3 months; notifications called once with masked MSISDN.
- **Acceptance:** `pnpm test -- subscriptionCollection` exits 0; full suite exits 0.

### U6 — Lender billing routes + gate exemption

- **Brief:** `server/routes/lipilaBilling.js` mounted at `/api/billing/lipila` in `app.js`
  (after session/loadUser, before or after `enforceSubscription`; the exemption makes it pass
  either way). Add `'/api/billing/'` to `EXEMPT_PREFIXES` in `middleware/subscription.js`. Every
  route: `requireAuth`, `authorize('lender_admin')`, and the lender is always
  `req.user.company` (never from the body or params). All handlers try/catch.
  - `GET /config` → `{ enabled, cardEnabled, amount, currency, interval, periodMonths, accessUntil, nextAccessUntil }`
    where `enabled = LIPILA_ENABLED==='true' && selfServeEnabled && amount && interval` and
    `nextAccessUntil` is `computePeriodExtension` previewed (no write).
  - `POST /initiate` body `{ paymentMethod: 'mobile_money'|'card', msisdn? , fullName?, phone? }`.
    Guards in order: feature enabled else `503 UNAVAILABLE`; card needs `LIPILA_CARD_ENABLED`
    else `503 CARD_UNAVAILABLE`; lender config complete and `selfServeEnabled` else
    `409 SELF_SERVE_DISABLED`; status `cancelled` → `409 CONTACT_SUPPORT` (cancelled lenders pay
    through Nexus, not self-serve); mobile money `normalizeZambianMsisdn` else
    `400 INVALID_MSISDN`; card `fullName` 2–100 chars else `400 INVALID_NAME`, `phone` normalised
    else `400 INVALID_PHONE`, `req.user.email` present else `400 EMAIL_REQUIRED`. Throttles:
    5 attempts per lender per hour → `429 TOO_MANY_ATTEMPTS`; 3 per MSISDN per hour (mobile
    money). Resume/conflict: pending mobile money < 90 s with the same number → return it
    (`resumed: true`); pending card < `CARD_RESUME_WINDOW_MS` → return it with `checkoutUrl`
    and no Lipila call; any other pending attempt in its window → `409 ATTEMPT_IN_PROGRESS`.
    Serialise concurrent initiates with an atomic `Company.findOneAndUpdate` on a
    `subscription.lastPaymentAttemptAt` stamp older than 5 s (lose the race → 409).
    Amount = config amount (or `LIPILA_TEST_AMOUNT` under the double guard), `periodMonths` =
    `INTERVAL_MONTHS[interval]`; reference `ndh-<Date.now()>-<12 hex>`. Insert the attempt,
    **then** call Lipila (never before the insert). Card `backUrl` =
    `${APP_URL}/settings?tab=subscription&lipila=back&attempt=<id>`; narration
    `NdalamaHub subscription (<interval>)`. Post-call writes are conditional on
    `status: 'pending'`. Responses: mobile money `201 { attemptId, status, amount, currency, maskedMsisdn }`;
    card `201 { attemptId, status, amount, currency, checkoutUrl }`; rejected →
    `502 COLLECTION_REJECTED { attemptId, failureKind }`; ambiguous mobile money → `201` pending
    (a prompt may be live; reconcile resolves it); ambiguous card → `502`, row left pending.
  - `GET /attempts/:id` (ownership: attempt.lenderCompany equals the user's company, else 404),
    reconcile-on-read when pending, older than 20 s and not checked in 15 s. Returns
    `{ status, paymentMethod, amount, currency, maskedMsisdn, checkoutUrl (pending only), failureKind, accessUntil }`.
  - `GET /latest` → the newest attempt within 24 h (resumable pending, or a success to show).
  - `GET /history` → last 24 ledger rows for the lender (manual and Lipila), method and date only.
  - Never return `failureReason`, raw MSISDN, `payerPhone` or `rawResponse`.
- **Tests (`lipilaBilling.test.js`, mocked client):** lender_admin mobile money with
  `0571234567` → 201 and Lipila called with `260571234567`; lender_officer / employer /
  platform_admin → 403; other lender's attempt → 404; suspended lender can initiate (exemption)
  but still can't `POST /api/loans` (402); kill switches; `SELF_SERVE_DISABLED`; card resume
  makes no Lipila call; concurrent double initiate → one attempt; throttles; amount is the
  config amount whatever the body says.
- **Acceptance:** `pnpm test -- lipilaBilling subscriptionGate` exits 0; full suite exits 0;
  `hotfix-regressions.test.js` green.

### U7 — Webhook route (raw body, confirm-before-apply)

- **Brief:** `server/routes/lipilaWebhook.js`: `POST /api/webhooks/lipila/subscriptions` with
  `express.raw({ type: () => true, limit: '100kb' })`. Mount it in `app.js` **before**
  `bodyParser.json()`, `express-mongo-sanitize`, the session middleware and `originCheck`, so the
  raw body is intact and no session is created. Port Chama360's
  `controllers/lipilaWebhookController.js` flow: verify signature else 401; parse; ignore
  non-`Collection` types (200); find the attempt by `referenceId` (unknown → 200, logged);
  `Failed` → `resolveAttempt` failed; `Successful` → `checkCollectionStatus` with this wallet's
  key: confirmed success → `resolveAttempt` success; confirmed failed → failed; pending/unknown →
  **503** so Lipila retries. Any resolver error → **500** (never swallow as 200). Never checks
  `LIPILA_ENABLED`.
- **Tests:** valid signed success (confirm mocked) extends once; replayed 3× extends once;
  bad signature 401; stale timestamp 401; success that check-status calls pending → 503 and no
  extension; failed payload marks failed; body-parser ordering proven (a JSON route still parses).
- **Acceptance:** `pnpm test -- lipilaWebhook` exits 0.

### U8 — Sweep job + pending script + simulator

- **Brief:** `jobs/reconcileLipilaAttempts.js`: (a) `success` attempts with no `appliedAt`,
  older than 2 min → `applySuccessfulAttempt`; (b) `pending` attempts older than 5 min, not
  checked in 5 min → `reconcileAttempt`; per-attempt try/catch; returns counts. Scheduler: every
  10 minutes (same cron guards). `runReconcileLipila.js` standalone runner (requires every model
  it touches); `pnpm job:lipila` script. `--list` flag prints pending/unapplied attempts (masked).
  `scripts/devSimulateLipilaWebhook.js`: signs a payload with `LIPILA_WEBHOOK_SECRET` and posts it
  to localhost only; refuses if `NODE_ENV=production` or the DB host isn't local/Atlas dev;
  flags `--reference`, `--status`, `--payment-type`, `--repeat`, `--bad-signature`. Note in its
  help that a simulated `Successful` gets 503 (confirm step) unless check-status is mocked.
- **Tests:** sweep applies an unapplied success once; leaves a fresh pending alone; marks a
  30-min unknown failed.
- **Acceptance:** `pnpm test -- reconcileLipila` exits 0; `pnpm job:lipila --list` runs against dev.

### U9 — Platform admin UI: billing config

- **Brief (read `docs/UI_SPEC.md` first; never `bg-[--token]`):** in Settings → Billing, each
  lender row shows "Fee" (`K300 / month`, or "Not set"). Row action **"Billing setup"** opens
  `BillingConfigDialog` (RHF + Zod): Amount (ZMW), Interval (Monthly, Quarterly, Bi-annual,
  Annual), "Let this lender pay online" switch (disabled until amount and interval are valid).
  Saves via `PUT /billing-config`; TanStack Query invalidation. `RecordSubscriptionPaymentDialog`
  prefills amount and months from the config when present (still editable). History dialog
  shows a "Source" column (Manual / Online).
- **Acceptance:** `cd client && pnpm lint && pnpm build && pnpm test` exits 0; screenshots at
  desktop and 375 px.

### U10 — Lender UI: Subscription panel + pay card

- **Brief (UI_SPEC first):**
  - Settings gains a **"Subscription"** tab visible to `lender_admin` **exactly** (not via the
    hierarchical `hasPermission`, which would also show it to platform_admin). `SettingsPage`
    today keeps the active tab in local state only, so also read an initial `?tab=` query value
    (used by the card `backUrl`, banners and reminder emails). It renders
    `LenderSubscriptionPanel`: access status and "Access until <date>", the configured fee and
    interval, "Paying now extends access to <nextAccessUntil>", the pay card when `enabled`, and
    payment history. When not enabled: "To renew, contact Nexus" with the existing support link.
  - `LipilaPayCard`: mirror Chama360's `src/features/billing/LipilaPayCard.jsx` states (idle,
    pending, success, failed, timeout; 3 s chained-timeout poll keyed on attemptId; 150 s
    mobile-money timeout; `CARD_POLL_TIMEOUT_MS` card). Method toggle "Mobile money | Card" only
    when `cardEnabled`. Mobile money: phone input prefilled from the user's phone, hint shows
    `networkForMsisdn`-style network name if known (display only). Card: name and phone
    prefilled, read-only "Receipt goes to <email>", "Pay by card", then a primary
    `<a href target="_blank" rel="noopener noreferrer">Open secure card page</a>` and "Waiting
    for your bank to confirm". Handle `?lipila=back&attempt=` on mount and clear it with
    `navigate(..., { replace: true })`. On success invalidate the subscription status query so
    banners and locks clear without a reload. Error copy: `INVALID_MSISDN`/`INVALID_PHONE` →
    "Enter a Zambian mobile number, like 0971234567 or 0571234567"; `TOO_MANY_ATTEMPTS` → "Too
    many attempts. Please wait a few minutes."; `SELF_SERVE_DISABLED`/`CONTACT_SUPPORT` →
    "Online payment isn't available for your account. Contact Nexus."
  - `AccountLockedPage`: for `lender_admin` whose `/config` says `enabled`, render the panel's
    pay card under the locked message ("Pay now to restore access"); everyone else sees today's
    text.
  - `SubscriptionBanner`: for `lender_admin` only, add a "Pay now" link to the Subscription tab
    on past_due, read_only and renewal-soon banners.
- **Tests:** tab hidden for lender_officer and platform_admin; pay card hidden when not
  enabled; card anchor has `target="_blank"`; locked page shows pay card only for lender_admin.
- **Acceptance:** `pnpm lint && pnpm build && pnpm test` exits 0; browser walkthrough (E2E)
  desktop and 375 px with screenshots.

### U11 — Reminder email: pay link

- **Brief:** the 7-day `renewal_upcoming` and `trial_ending` reminder templates add one line
  when the lender has `selfServeEnabled`: "Pay online in NdalamaHub: Settings → Subscription"
  linking to `${APP_URL}/settings?tab=subscription`. No other template changes.
- **Acceptance:** `pnpm test -- subscriptionReminders` exits 0.

### U12 — Docs + changelog

- **Brief:** `.claude/rules/billing.md`: billing config, attempts model, D5 idempotency, gate
  exemption, webhook ordering in `app.js`, sweep job, kill switches, ZICTA-range validation,
  measured card constants. CLAUDE.md: §1 Latest, env list, scheduled jobs line. DECISIONS.md:
  D1–D14 summary. PRODUCTION_RUNBOOK.md: wallet setup, env vars, how to read stuck attempts
  (`pnpm job:lipila --list`), and "never hand-record a payment that reconcile can still resolve"
  (it would extend twice). changelog entry.
- **Acceptance:** `git diff --stat` touches only the listed files.

---

## Gates

| Gate | After | Opus reads | Note |
|---|---|---|---|
| G1 | U1 U2 U3 U4 | client, config route, models | Pure foundations; nothing user-visible. |
| G2 | U0 U5 | resolver, idempotency tests | **Most critical gate.** Opus reads every line of `subscriptionCollection.js`. |
| G3 | U6 U7 U8 | routes, `app.js` ordering, gate exemption, webhook | Full server suite + `hotfix-regressions` green. |
| G4 | U9 U10 U11 U12 | UI diffs + screenshots | Opus reviewer reads the whole branch diff against this plan. |

## E2E flows

Dev: local server + client (`pnpm start`), Atlas dev DB (dummy data; writes allowed),
`LIPILA_ENABLED=true`, `LIPILA_CARD_ENABLED=true`, sandbox URL, `LIPILA_TEST_AMOUNT=1`,
Lipila client stubbed or the simulator for outcomes. **Sonnet never completes a real payment.**
Seeded logins: use the existing fixture/test-data accounts (`setup-test-data.sh`); if no
`lender_admin` login exists for a dev lender, stop and ask William.

1. platform_admin → Settings → Billing → a dev lender → Billing setup → K300, Monthly, online on → saved; Fee column shows "K300 / month".
2. lender_admin (same lender) → Settings → Subscription → sees fee, access date, "extends to" date → Mobile money → `0571234567` → Pay → pending state (stop).
3. Simulator `Failed` → failed state, Try again.
4. Card toggle → Pay by card → anchor `target=_blank` → `?lipila=back&attempt=` reload → failed state, query cleared.
5. Set the lender's `currentPeriodEnd` 20 days back (dev DB) → lender_admin lands on AccountLockedPage → pay card visible → lender_officer sees no pay card.
6. platform_admin turns "online" off → lender_admin sees "Contact Nexus".
7. Repeat 2 and 4 at 375 px.

## Shipping (William, not unattended)

1. NS-002 security audit (`/sec --quick`) on the branch; server and client gates green.
2. Merge to `main`, deploy on Coolify with `LIPILA_ENABLED` **unset**. Verify `/api/billing/lipila/config` → `enabled: false`, manual billing unchanged.
3. Set the Manifi billing config: K300, Monthly, online **off**.
4. Set `LIPILA_ENABLED=true` (runtime). Create a throwaway lender + lender_admin, config K10
   monthly online on; William pays K10 by mobile money and then by card; verify extension,
   ledger rows (`source: lipila`), audit rows, Telegram, receipt. Then cancel the throwaway lender.
5. Turn Manifi's "online" on and tell Clement before his next renewal date.

## Kill criteria

- Anything requiring changes to `POST /payments`, `PUT /:companyId`, `expireSubscriptions` or
  their tests' expectations: stop and re-plan.
- The D5 idempotency tests can't be made to pass without transactions: stop; Opus decides
  whether to require a replica set (would need a production Mongo change on Coolify, which
  William does).
- Any path that sends a card number through NdalamaHub's servers: stop.
- Any route where the lender is taken from client input rather than `req.user.company`: stop.

## Log

- 2026-12-09 plan written (Opus). Billing state read from `main` at 4839dc0. Reference
  implementations: Chama360 (Express 5 + Mongoose) and BazaBooks.
- 2026-12-09 Card paused (Lipila "Do not enable" after a K1 production card payment was debited
  but stayed Pending and uncredited). William approved building **mobile money only**; see the
  banner at the top. Chama360's ZICTA-range MSISDN fix (U1's source) is live as of 71da781.
- 2026-12-09 **U0 done (mobile money readiness, William).** Wallet "NdalamaHub Subscriptions"
  exists on the production merchant account; card collection left off. Coolify has
  `LIPILA_BASE_URL` (production host), `LIPILA_API_KEY` (this wallet's key),
  `LIPILA_WEBHOOK_SECRET` (merchant-wide), `LIPILA_CALLBACK_URL` =
  `https://api.ndalamahub.nxhub.online/api/webhooks/lipila/subscriptions` (same URL set as the
  wallet's webhook in the Lipila dashboard), and `LIPILA_ENABLED=false` (Coolify can't hold an
  empty value; the code enables only on exactly `'true'`, so `false` equals unset).
  `LIPILA_TEST_AMOUNT` not set in production. Server egress: IPv4 78.47.128.95, IPv6 present.
  **IP whitelist not required:** Chama360 and BazaBooks run on the same Coolify server and
  transact in production without that IP whitelisted on their wallets, so no whitelist entry and
  no IPv4 forcing in U2. Card constants (`CARD_*`) not derived (card paused). Branch created
  from 7f65266 (plan-only commit after 4839dc0).
- 2026-12-09 **U1, U2, U3 done** (Sonnet; Opus reran every test). U1 msisdn 28/28. U2 client
  is byte-identical to Chama360's production `lipilaClient.js` (it never had card code), 28/28.
  U3 billing config + audit; full server suite 495/495 incl. hotfix-regressions. **Deviation:**
  U3 also added `subscription.lastPaymentAttemptAt` to `Company` (U6's race guard; Mongoose strict
  mode would drop it otherwise). Audit snapshots carry `billing` only when configured, so legacy
  snapshot tests pass unchanged. Env note: server tests run with `MONGOMS_VERSION=7.0.24` here
  (the default 7.0.14 binary download times out the 30 s hooks on this connection).
- 2026-12-09 **U4 done; G1 passed (Opus).** Attempt model per the banner (no `payerPhone` /
  `checkoutUrl`; `paymentMethod` enum keeps `card` for later; msisdn required for mobile money).
  Ledger gains `source`, `lipilaAttempt`, `flags`; `recordedBy` optional only for `source: 'lipila'`;
  `method` enum unchanged. Opus read the client, config route, audit diff and both models; no
  findings. Notes for later units: U7 passes the raw body as a string to
  `verifyWebhookSignature`; U6 checks `LIPILA_ENABLED` before any Lipila call. Full server suite
  508/508.
- 2026-12-09 **U5 done; G2 passed (Opus read every line).** Resolver is a fresh
  implementation of D5 (Chama360's uses transactions, so not ported). Audit + notifications fire
  only from the call whose `appliedAt: null` update matches. The Lipila-reported amount is kept
  in `attempt.rawResponse.amount` for re-runs (no schema change). **G2 finding, fixed:** a crash
  after step 3 followed by a manual payment/Adjust before the sweep would have recomputed and
  extended twice; `wasAlreadyApplied` now treats a later ledger row with
  `previousPeriodEnd == row.periodEnd` or an audit row with `before.currentPeriodEnd ==
  row.periodEnd` as proof of application (tests 5b, 5c). Accepted residuals: a crash between
  step 4 and the audit write loses that audit row (ledger and attempt remain); a payment that
  arrives after a platform_admin cancels the lender reactivates it (D6: money that arrived
  always extends; U6 blocks initiation for cancelled lenders). Full suite 527/527.
- 2026-12-09 **U6 done (Opus reviewed).** `/api/billing/lipila` config, initiate (mobile money
  only; `card` → 400 `INVALID_METHOD`), attempts/:id (reconcile-on-read), latest, history;
  `/api/billing/` exempt from the gate. Code facts that differed from the brief: `authorize()` is
  hierarchical (lets platform_admin through), so the routes add an exact `lender_admin` guard;
  `req.user` is `{ id, username, role, company }` (no `_id`, no `email`), so initiate loads the
  email from `User`. **Fixed U3 bug found here:** billing-config audit wrote `performedBy:
  req.user._id` (undefined → null); now `req.user.id`, pinned by a test. Accepted: a pending
  attempt older than 90 s doesn't block a new initiate (per plan); if both prompts are paid, both
  extend. Full suite 554/554.
- 2026-12-10 **U7, U8 done; G3 passed (Opus reviewed).** Webhook mounted after helmet/CORS and
  before the JSON parser, sanitize, session, loadUser, originCheck and the gate (no cookie set,
  tested); `Successful` applies only after check-status confirms; pending/unknown 503, errors 500;
  a signed but unparseable body is 400. Sweep every 10 min: unapplied success >2 min, pending
  >5 min not checked in 5 min; skips the pending phase when the Lipila API isn't configured (an
  unconfigured client reports unknown, which would fail real attempts after 30 min).
  `pnpm job:lipila --list` ran read-only against the Atlas dev cluster (none listed). Simulator
  is payload-only (posts to localhost); note its DB-host guard matches `ndalamahub-prod`, but the
  dev Atlas host label is `ndalamahub-lms-app…`, so it refuses that host and runs only against a
  local Mongo (fails closed; fine for now). Use `npx jest --runInBand`, not
  `pnpm test -- --runInBand` (pnpm passes it as a path pattern). Full suite serial 581/581.
- 2026-12-10 **U9, U10 done (Opus reviewed; client lint 0 errors, build, 128/128 tests).**
  U9: Fee column, "Billing setup" dialog (native `role="switch"`, no shadcn switch exists),
  Record payment prefill, Source column. U10 (mobile money only): exact-`lender_admin`
  Subscription tab with `?tab=subscription`, `LenderSubscriptionPanel`, `LipilaPayCard`
  (3 s chained poll, 150 s timeout), locked-page pay card (hydrates the user itself, since that
  page sits outside ProtectedRoute), banner "Pay now" (also on "Trial ending soon").
  **Opus fix:** the locked page's success state had no way back into the app; `LipilaPayCard`
  takes `continueTo` and the locked page passes `/dashboard`. Notes for E2E: SettingsPage renders
  tab content in both its mobile and desktop blocks, so two pay cards mount (one hidden, idle);
  phone prefill reads `currentUser.phone`, which `/auth/me` may not return. Worktree
  `client/node_modules` is a symlink to the main checkout's (git-ignored).
- 2026-12-10 **U11, U12 done (Opus reviewed).** U11: the 7-day `renewal_upcoming` and
  `trial_ending` reminders add "Pay online in NdalamaHub: Settings → Subscription" (link to
  `${APP_URL}/settings?tab=subscription`) only when `selfServeEnabled`; otherwise the email is
  byte-identical (17/17 reminder tests). U12: billing rules, CLAUDE.md, DECISIONS, runbook §4A,
  changelog. Opus follow-ups: billing.md `paths` now cover the Lipila files; CLAUDE.md §1
  worded to stay true after merge; `Company.lastPaymentAttemptAt` comment corrected; runbook
  date bumped. Accepted: a signed `Failed` webhook marks failed without check-status (per U7
  brief; a later success still extends under D6). The simulator runs as
  `node scripts/devSimulateLipilaWebhook.js` (no package script).
- 2026-12-10 **G4 fixes (Opus, William approved).** Whole-branch review found four money-path
  issues; all fixed with tests that fail on the old code: (1) `checkCollectionStatus` returns
  `not_found` only for HTTP 404, `unknown` otherwise; only `not_found` older than 30 min fails an
  attempt, so a Lipila outage never fails a paid attempt (divergence from Chama360). (2)
  `/attempts/:id` and `/latest` report success as `pending` until `appliedAt`; reconcile-on-read
  finishes applying a confirmed success. (3) The miss branch re-reads the ledger row before
  deciding. (4) `otherRowExplainsDate` stops a same-length manual payment from being mistaken for
  this one. William's decisions: banner Pay now only when `/billing/lipila/config` says
  `enabled`; renewal banner copy now "Renew before then…". Server 593/593; client lint 0 errors,
  build OK, 129/129. **E2E walkthrough passed against a local fake Lipila** (in-memory Mongo,
  fake on :4010, nothing left localhost): admin billing setup; renewal banner Pay now; pay,
  pending through a simulated outage (503s), then received with the new date and history row;
  locked lender pays and Continue reaches the dashboard; self-serve-off lender sees no Pay now.
  Copy nits fixed after: the locked page says "Pay your subscription below" when the pay card
  shows (Nexus wording otherwise); the banner hides Pay now on any /settings page (SettingsPage
  reads `?tab=` only on first render, so the link did nothing from another Settings tab).
  Client 131/131.

## Next session

- William starts with `/build` on this plan. First: U0 readiness checklist (William) in
  parallel with U1–U4.
