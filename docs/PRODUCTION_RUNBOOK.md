# Production runbook — NdalamaHub (Manifi)

**Owner:** William (Nexus, platform owner). **Last updated:** 2026-12-10 (Lipila subscription collection added, §4A).

This is the operational reference for the live Manifi production environment — not a build/architecture doc (see `CLAUDE.md` for that). Keep this file current whenever the production setup changes (new env var, new backup target, a second lender onboarded, etc.).

---

## 1. Environment map

- **Hosting**: Coolify-managed Hetzner VPS.
- **Client**: `https://ndalamahub.nxhub.online` (static build, Nixpacks/Node build via `pnpm build` in `client/`).
- **API**: `https://api.ndalamahub.nxhub.online` (Node/Express, `server/`). Client's `VITE_API_URL` must include the `/api` suffix: `https://api.ndalamahub.nxhub.online/api`.
- **Database**: MongoDB service running on the same Coolify instance. Fresh/empty at production cutover (2026-07-24) — no data migrated from the Atlas dev cluster.
- **Dev/staging/demo** (separate, permanent, untouched by production changes): Render (backend) + Netlify (frontend) + MongoDB Atlas (`ndalamahub-prod` cluster, despite the name — it's the dev/demo DB, not production).
- **Single-tenant today**: Manifi Investments Limited (`lendingModel: 'direct'`), one loan product, public intake live at slug `manifipay` (`https://manifipay.com` → `POST /api/public/manifipay/applications`).

---

## 2. Deploy procedure

1. Push to `main` on GitHub (`wmweemba/ndalamahub_lms_app`).
2. Coolify auto-deploys both services (`ndalamahub-server`, the client build) from `main` on push. The client builds via Nixpacks (`pnpm install --frozen-lockfile` then `pnpm build`). The server builds from `server/Dockerfile` (Coolify build pack **Dockerfile**, base directory `/server`, port 5000). The image installs production dependencies only and runs as the non-root `node` user; secrets come from Coolify's env vars at runtime and are never copied in. Don't switch the server back to Nixpacks, which runs the app as root.
3. **Watch the deployment in Coolify's Logs tab** until it reports success. Known gotcha: a **first-ever cold build** (no cached Nix derivations yet) can fail or appear to hang for several minutes while Nix installs the Node/pnpm toolchain from scratch — if a deploy fails with no clear error at the end of the log, **retry the deploy first**; it usually succeeds once the toolchain is cached. If it fails again, search the log for `ERROR` or `exit code` (BuildKit only clearly marks the actually-failing step that way) rather than reading from the top.
4. After a successful deploy, spot-check the app (login, a known-working page) before considering it live — Coolify doesn't automatically roll back a "successful" deploy that's actually broken at the application level.

### Rolling back a bad deploy
- **Fastest**: in Coolify's deployment history for the affected service, pick the last known-good deployment and choose "Redeploy" (exact wording may vary by Coolify version) — this rebuilds and serves that earlier commit again.
- **Alternative**: `git revert <bad-commit>` on `main` and push — this is the safer choice if the rollback needs to persist (a straight Coolify redeploy of an old commit will be overwritten by the next push to `main`; a `git revert` keeps `main` itself correct).

---

## 3. Environment variables (names only — see `server/.env.example` / `client/.env.example` for the full annotated list; never commit real values anywhere)

**Server** (`ndalamahub-server` service):
- Required (server exits at boot if missing): `MONGODB_URI`, `SESSION_SECRET`
- `NODE_ENV=production`
- `PORT`
- `CORS_ORIGIN` — must be the exact client origin (`https://ndalamahub.nxhub.online`), not `*`, since sessions require `credentials: true`
- `APP_URL` — used in email templates (reset/invite links) and as a fallback origin-check value
- `ENABLE_CRON` — **leave unset, or explicitly `true`.** If this is ever set to the string `false`, the four scheduled jobs (see §5) stop running entirely.
- `CROSS_SITE_COOKIE` — **must stay unset in production.** This flag exists only for the dev Render/Netlify cross-domain cookie workaround (Phase 27); setting it in production would change the session cookie's `SameSite`/`Secure` behavior unnecessarily, since Coolify's client+API share a parent domain already.
- Email (Resend, optional — mail silently no-ops if unset): `RESEND_API_KEY`, `FROM_EMAIL`, `FROM_NAME`
- Owner alerts (optional, silently no-op if unset): `OWNER_ALERT_EMAIL`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`
- Two-step sign-in: `TWO_FACTOR_ENC_KEY`, `TWO_FACTOR_ENFORCED` (see "Two-step sign-in" in section 7)

**Client** (static build service):
- `VITE_API_URL` — must be `https://api.ndalamahub.nxhub.online/api` (with the `/api` suffix — every client call site assumes it's part of the base URL). `VITE_*` vars are baked in at build time; changing this requires a fresh deploy, not just an env var edit.

---

## 4. Scheduled jobs (cron)

Four daily jobs, Africa/Lusaka time, started automatically at boot by `server/server.js` (see `ENABLE_CRON` above):

| Job | Time | Purpose |
|---|---|---|
| `markOverdueInstallments` | 01:00 | Flips overdue installments, updates arrears status |
| `rolloverLoans` | 01:30 | **Business-critical** — capitalizes overdue balances on rollover-enabled products past their grace period |
| `expireSubscriptions` | 02:00 | Advances subscription status, emails lender admins, sends 7-day pre-expiry reminders, writes billing audit rows for automatic transitions |
| `sendPaymentReminders` | 08:00 | T-3-day reminders and overdue notices |

**Confirm they're running**: search the runtime (not build) logs for `[cron] scheduler started (...)` shortly after any deploy/restart.

**Single-instance constraint**: none of these jobs have a distributed lock. If the Coolify service is ever scaled to more than one replica, every job would double-run nightly (e.g. rolling a loan over twice in one night). Keep it at exactly one instance unless a locking mechanism is built first — that would be new work, not a config change.

**Manual triggers** (run from a shell in the server container, e.g. via Coolify's terminal/exec):
```bash
pnpm job:overdue        # markOverdueInstallments — safe to run anytime, idempotent
pnpm job:rollover       # rolloverLoans — idempotent, but don't run casually in production outside the schedule
pnpm job:subscriptions  # expireSubscriptions
pnpm job:reminders      # sendPaymentReminders
pnpm job:lipila --list  # read-only: pending or unapplied Lipila attempts (§4A)
pnpm job:lipila         # reconcile sweep for Lipila attempts (§4A)
```

---

## 4A. Lipila subscription collection (mobile money)

Lender admins can pay their NdalamaHub subscription by mobile money. Built 2026-12-10. It stays off (`LIPILA_ENABLED` not `true`) until William's K1 production test: a throwaway lender with a K1 monthly config, paid by mobile money, then cancelled. Chama360 already collected K1 by mobile money in the Lipila sandbox on 2026-10-13. **Card is not built**: Lipila card collections are paused (2026-12-09) pending their provider fix. Design: `docs/DECISIONS.md` (2026-12-09 section). Rules: `.claude/rules/billing.md`.

**Wallet and webhook.** The Lipila wallet is "NdalamaHub Subscriptions" on the production merchant account. Its webhook URL is `https://api.ndalamahub.nxhub.online/api/webhooks/lipila/subscriptions`, which must match the server's `LIPILA_CALLBACK_URL`. No IP whitelist is needed: the server is the same Coolify host that Chama360 and BazaBooks already transact from.

**Env var names** (server service in Coolify; values are never written in docs, commits or chat): `LIPILA_ENABLED`, `LIPILA_BASE_URL` (production host), `LIPILA_API_KEY` (this wallet's key), `LIPILA_WEBHOOK_SECRET` (merchant-wide secret), `LIPILA_CALLBACK_URL` (the webhook URL above).

- **`LIPILA_ENABLED=false` means off.** Only the exact value `true` turns online payment on. Unset and `false` both mean off: initiation returns 503 and lenders see no pay button. The webhook and the sweep still apply money that has already arrived, whatever this value is.
- **`LIPILA_TEST_AMOUNT` is never set in production.** It overrides the charged amount on dev hosts only, and it must stay unset here.
- The dev simulator (`server/scripts/devSimulateLipilaWebhook.js`) must never run in production. It refuses to run when `NODE_ENV=production`.

**Per-lender switch.** platform_admin → Settings → Billing → the lender → **Billing setup**: amount, interval (monthly, quarterly, biannual or annual) and the online switch. With online off the lender sees "Contact Nexus". The Billing table's Fee column shows the configured price (for example "K300 / month").

**Enabling a lender:**
1. Billing setup: set amount and interval, leave online **off** and save.
2. Confirm the lender's lender_admin sees the Subscription tab with the fee and the access date.
3. Turn online **on** only when the lender has been told, before their next renewal date.

Manifi Investments is to be configured as K300 per month, monthly, with online off, until the K1 production test has passed.

**Reading stuck attempts.** The lender's attempt is `pending` while Lipila waits for the PIN. A dismissed prompt can stay pending for up to about an hour, so wait before acting.
- `pnpm job:lipila --list` (read-only) prints every attempt that is still pending or succeeded but not yet applied: reference, company, amount, status, age and masked number.
- `pnpm job:lipila` runs the reconcile sweep now. It is the same job that runs every 10 minutes, it is idempotent, and it is safe to run at any time. It checks pending attempts with Lipila's check-status, and it applies successes that have not been applied.
- A pending attempt is failed as `not_found_at_provider` only when Lipila answers check-status with HTTP 404 (no record) and the attempt is over 30 minutes old. If Lipila cannot be reached (timeout, network error, 5xx), the attempt stays pending and every sweep asks again, so a Lipila outage never fails a paid attempt. A long run of pending attempts during an outage is expected; they settle once Lipila answers.
- The lender's pay card shows a payment as received only after access has actually been extended (`appliedAt` set). Until then it shows as pending.
- The sweep has no lock, so it follows the same single-instance rule as the other jobs (§4).
- The applied payments appear in Settings → Billing → View history with Source "Online".

**Never hand-record a payment for an attempt that the sweep can still resolve.** Do not use Record payment or Adjust for a lender while one of their attempts is still pending or unapplied. Run `pnpm job:lipila` first and check `--list` again. If you hand-record it, Lipila's success will extend the subscription a second time, so the lender gets two periods for one payment.

## 5. One-off maintenance scripts (`server/utils/`)

All follow the same pattern: env vars at runtime (never hardcoded secrets), run directly with `node utils/<script>.js` from a shell in the server container. None are registered as `pnpm` scripts (deliberately — they're one-offs, not routine operations).

- `seedSuperUser.js` — bootstrap the first `platform_admin` account. `BOOTSTRAP_ADMIN_USERNAME`/`BOOTSTRAP_ADMIN_EMAIL`/`BOOTSTRAP_ADMIN_PASSWORD` env vars. Idempotent.
- `resetAdminPassword.js` — reset any user's password directly, with a full before/after diagnostic. `RESET_USERNAME`/`RESET_PASSWORD` env vars.
- `seedManifiProduct.js` — seed Manifi's single loan product. No env vars needed (hardcodes the confirmed product terms). Idempotent (skips if the product already exists).
- `fixStuckPrepaidLoan.js` — repairs a loan stuck `active` by the pre-2026-07-29 prepayment-completion bug (fixed going forward; this is only for loans that got stuck before the fix landed). `LOAN_NUMBER=...` env var. Refuses to act unless the loan's remaining balance is actually zero.
- `clearDummyBorrowerData.js` — removes test/dummy borrowers, their loans, collateral, and customer applications from a named lender company, without touching the company, its products, or staff accounts. **Dry-run by default** — run once without `CONFIRM=yes` to review what it found, then again with `CONFIRM=yes` to actually delete. `COMPANY_NAME=...` env var (defaults to `MANIFI INVESTMENT LIMITED`).

---

## 6. Backups

- **MongoDB**: scheduled dump, pushed to Cloudflare (off-VPS) daily at **03:00**. PostgreSQL (other, unrelated projects on the same VPS) backs up similarly at **04:00**. Both confirmed configured and running as of 2026-07-29.
- **Restore test**: ⚠️ **not yet performed as of 2026-07-29.** Before real Manifi customer data accumulates, do one full restore test: pull the latest dump from Cloudflare, `mongorestore` it into a throwaway database (not the live one), and confirm collection counts/spot-check a document match what's actually in production. Record the outcome (date, dump used, result) as an addendum to this section once done.

---

## 7. Common recovery procedures

### A lender/staff user is locked out (forgot password, or account deactivated)
**Self-service password reset is now available (built 2026-07-29).** The login page has a "Forgot your password?" link → `/forgot-password` → the user receives an email → `/reset-password?token=…` → they set their own password. The reset link expires in **10 minutes**. This requires the user to have an **email address on their account**; NRC-only users (borrowers are often created without email by design) still need the admin-mediated path below.

The same `/reset-password` page also serves the **staff account invite** (`POST /api/users/:id/invite`, 7-day token) and the **customer account invite** — all three flows email a `/reset-password?token=` link. Before 2026-07-29 the client had no such route and every one of those links silently redirected to `/login`, so any invite sent before that date was unusable and needs re-sending.

Admin-mediated recovery is still the fallback, and the only option for users with no email on file:
1. Any `lender_admin` (or `platform_admin`) for that tenant logs into NdalamaHub → **Settings → User Management** → find the user → **Reset password** (sets a new password directly, no email needed).
2. If literally no admin for that tenant can log in either, `platform_admin` (William) can do the same from his own account — platform admins can reach every tenant's User Management.
3. If even that's unavailable (e.g. a fresh env with no browser access), fall back to `resetAdminPassword.js` (§5) from a server shell.

### Two-step sign-in (authenticator app or email code)
**Key.** Generate once with `openssl rand -base64 32` and set it as `TWO_FACTOR_ENC_KEY` on the server service in Coolify. **Back it up outside Coolify** (password manager or other offline store) and never commit it. It encrypts authenticator secrets and keys the email-code hashes. A missing or invalid key blocks every enrolled user's sign-in (503) until the key is restored or each user is reset (`pnpm reset:two-factor` for platform admins, the admin reset for staff); no one can enrol meanwhile. Recovery codes only help when the key was replaced with a different valid key (authenticator enrolments then stop working and users sign in with a recovery code, then set up again). It must move with any hosting change.

**Rollout order.**
1. Deploy with `TWO_FACTOR_ENFORCED` unset. Nothing is forced; anyone may enrol from their account security card.
2. Platform admins enrol the authenticator app and save their recovery codes. Platform admins must use the app; email codes do not count for them.
3. Set `TWO_FACTOR_ENFORCED=true` and redeploy. Platform admins without the app are now sent to setup. Unsetting it again is the rollback switch.
4. Turn on a lender's switch (platform admin only, in that lender's settings) only after telling that lender's staff. The switch is in the edit dialog on the Companies page. Enforcement applies on each staff member's next request, including sessions already open, so they are forced to set up straight away; this covers their `lender_admin` and `lender_officer` users. Employer roles and borrowers are never affected.

**Lost phone, lender staff.** A `lender_admin` or `platform_admin` uses the admin reset button on the user in User Management. It clears both methods and the recovery codes and signs the user out everywhere, but does not change the password. The user should re-enrol at once. Consider resetting their password at the same time, because whoever knows the password can enrol first. Admins can reset only users strictly junior to them.

**Lost phone, platform admin.** From a shell in the server container: `RESET_USERNAME=<name> CONFIRM=yes pnpm reset:two-factor`. Without `CONFIRM=yes` it is a dry run that only reports. It writes a system audit entry. The user then sets up again at next sign-in.

**Email unavailable.** An email code needs a working address and Resend configured. If sending fails, sign-in reports email as unavailable and offers the app or a recovery code. Without Resend the email method cannot be turned on. A user with no app and no recovery codes who cannot receive email needs an admin reset.

**Single instance only.** The attempt and send limits are in memory, and the per-lender switch is cached for 60 seconds per process. Running more than one server instance weakens the limits and delays a switch change; fix that before scaling out.

### A lender's account shows "locked" (subscription gate)
This is a different lock — the tenant's subscription status, not a user credential. `platform_admin` → **Settings → Billing** (`SubscriptionManagement.jsx`) → find the lender → **Record payment** (amount, method, reference, and `periodMonths` — or a custom end date). The server works out the new period end and reactivates the lender. Use **Adjust** only for suspensions, cancellations and corrections. To see why a lender's access changed, open **View history → Changes** for that lender.

**If Record payment fails with "Failed to record payment" (500):** before retrying, open **View history** for that lender. In a rare case (a database or network error that hits after the write has committed) the server removes the ledger row but the period end may already have moved. Check **Changes** for a "Payment recorded" entry or an advanced Access until date. If the period is already extended, do not record the payment again, because that would extend it twice. There is no way to add the missing ledger row by hand, so note the payment reference in **Adjust → notes** instead.

### A deploy broke something
See §2 "Rolling back a bad deploy" above.

### The rollover/arrears/reminder jobs seem to have stopped running
See §4 — check `ENABLE_CRON`, confirm the `[cron] scheduler started` log line, confirm single-instance.

---

## 8. Support path

`POST /api/tickets` (Support page in the app) alerts the platform owner on every new ticket — email to `OWNER_ALERT_EMAIL` and a Telegram message, both silently no-op if their respective env vars are unset. There's no other monitoring/alerting wired up today (no uptime check, no error tracking service) — worth adding post-launch if ticket volume or incident frequency justifies it.

---

## 9. Known outstanding items (as of 2026-07-29, pre-handover)

- Restore test (§6) not yet performed.
- No uptime/health-check monitoring beyond manual observation.
- ~~No self-service forgot-password UI~~ — **built 2026-07-29** (§7). Still admin-mediated for users with no email on file. Depends on `APP_URL` being set correctly to the **client** origin (`https://ndalamahub.nxhub.online`, not the API origin) — if it is wrong or unset, every reset and invite email contains a broken link and the failure is silent. Re-verify `APP_URL` after any environment change.
- `POST /auth/forgot-password` and `POST /auth/reset-password` have **no automated test coverage**, and neither do the two new client pages. Verified manually end-to-end instead.
- The forgot-password endpoint returns different success messages for known vs unknown addresses (`server/routes/auth.js:97` vs `:114`), making the API an account-enumeration oracle for a direct caller. The UI does not expose this — it always shows the same confirmation. One-line post-launch fix: make both messages identical.
- Dark platform-admin register, RHF+Zod adoption, and other UI punch-list items remain post-launch (see `docs/18-post-demo-ui-punchlist.md`).

**Confirmed done (2026-07-29):** `ENABLE_CRON`, `NODE_ENV`, single-instance, and every other env var in §3 checked directly in Coolify by William — all in order, cron scheduler confirmed running. Test customer/loan/collateral cleared via `clearDummyBorrowerData.js` (dry-run reviewed first, then `CONFIRM=yes`) — production now contains exactly Manifi + its product + Clement's pending account, zero test residue.

**Self-service password reset CONFIRMED WORKING IN PRODUCTION (2026-07-30):** deployed via
Coolify and tested end to end by William on his own account — request link, email received,
link opened, new password set, signed in successfully. `APP_URL` is therefore confirmed
correct (pointing at the client origin); a wrong value would have produced a broken link
with no error anywhere. This closes the manual gate noted below — the two auth routes and
both client pages still have **no automated test coverage**, so this manual run is the only
verification they have. **Re-verify after any change to `APP_URL`, the email provider, or
the auth routes.**

**Reminder:** any staff or customer invite issued **before 2026-07-29** used a
`/reset-password?token=` link that had no matching client route and silently redirected to
`/login`. Those invites were never usable and need re-sending.

**`CORS_ORIGIN` verified in production (2026-07-29):** checked manually by William in Coolify — set to the exact production origin, not `*`. This matters because `server/app.js` falls back to `origin: process.env.CORS_ORIGIN || '*'` alongside `credentials: true`. Browsers reject wildcard-plus-credentials outright so it fails safe in practice, but the fallback is a footgun for any non-browser caller. **Re-check this env var specifically after any environment change** rather than assuming it is still set. Removing the `|| '*'` fallback in favour of a fail-fast boot check is queued as post-launch cleanup (see §9) — it was deliberately not changed during launch week, since `CORS_ORIGIN` is not currently a required-at-boot variable and making it one could break the Render/Netlify dev environment.

**Report exports verified (2026-07-29):** the last outstanding launch-smoke item. Wired end to end — `GET /reports/:type/export/:format` (`server/routes/reports.js:298`) streams real PDFKit/ExcelJS output with `Content-Disposition: attachment` behind `requireAuth` + `authorizeMinRole('employer_hr')`, and `client/src/components/reports/ReportModal.jsx:18` downloads it as a blob with the correct filename and extension.

**Security audit (2026-07-29):** NS-002 full audit run against the repo — **0 P0, 0 actionable P1, 5 P2**. Clear to deploy. Secrets hygiene clean across the full git history; `gitleaks` 8.30.1 run directly returned 15 findings, all verified false positives (12 in gitignored `.claude/settings.local.json`, 1 in gitignored-and-never-committed `server/.env`, 2 truncated JWT header stubs in tracked READMEs). Session/auth, tenancy enforcement, `trust proxy`, error-message suppression, and helmet all verified by reading code. The `form-data`-via-axios finding was confirmed a false positive (see punch-list item 12). Public intake (`server/routes/publicIntake.js`) — the only unauthenticated write endpoint — has two-tier IP rate limiting (3/min burst, 10/hour), per-lender CORS applied via `router.use` so preflight is covered, and explicit payload validation. **Checked in Coolify 2026-12-10:** MongoDB publishes no ports (Coolify network only). The app's Mongo user is `ndalamahub_app` (`readWrite` on `ndalamahub-prod`, created in `admin`), replacing `root`; root stays for Coolify's backups only. The server container runs as `node` once `server/Dockerfile` is deployed (§2).
