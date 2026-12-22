const express = require('express');
const cors = require('cors');
const bodyParser = require('body-parser');
const sessionMiddleware = require('./middleware/session');
const originCheck = require('./middleware/originCheck');
const { loadUser } = require('./middleware/auth');

const app = express();

// Coolify/Traefik terminates TLS and proxies to this container over plain
// HTTP, setting X-Forwarded-For/X-Forwarded-Proto — without this, Express
// doesn't trust those headers, breaking req.ip resolution for every
// IP-keyed rate limiter (bucketing all real clients together under the
// proxy's own address) and any req.secure/req.protocol check. Single hop.
app.set('trust proxy', 1);

// Middleware
app.use(require('helmet')());
// /api/public is exempt: it's never session-authenticated and pins its own
// per-lender CORS (server/routes/publicIntake.js's corsForLender) — the
// `cors` package answers OPTIONS preflights itself by default and ends the
// response before Express reaches any route mounted later, so if this ran
// unconditionally it would always answer a public-intake preflight with the
// app's own CORS_ORIGIN instead of ever letting the per-lender check run.
const globalCors = cors({
    origin: process.env.CORS_ORIGIN || '*',
    credentials: true
});
app.use((req, res, next) => {
    if (req.path.startsWith('/api/public')) return next();
    return globalCors(req, res, next);
});
// Lipila webhook: mounted before the JSON parser, mongo-sanitize, sessions,
// loadUser, originCheck and enforceSubscription. The signature is checked over
// the exact raw bytes (the route uses express.raw), it is server-to-server so
// it must not get a session cookie or a CSRF Origin check, and the route ends
// the response before any later middleware or rate limiter runs.
app.use('/api/webhooks/lipila', require('./routes/lipilaWebhook'));
app.use(bodyParser.json());
app.use(bodyParser.urlencoded({ extended: true }));
app.use(require('express-mongo-sanitize')());

// Sessions replace JWTs (Phase 25) — session cookie, then the per-request
// user load (fresh from Mongo, so deactivation locks out the very next
// request), then the same-site CSRF Origin check for unsafe methods. Order
// matters: enforceSubscription below reads req.user, so loadUser must run
// before it.
app.use(sessionMiddleware);
app.use(loadUser);
app.use(originCheck);

const { rateLimit } = require('express-rate-limit');
// Counts sign-in and account-change attempts (POST/PUT/PATCH/DELETE). Read-only GETs such as
// /me and /two-factor/status run on every page load, so counting them locked out busy offices
// that share one IP. Per-account limits in routes/auth.js and routes/twoFactor.js still apply.
app.use('/api/auth', rateLimit({ windowMs: 15 * 60 * 1000, max: 50, standardHeaders: true, legacyHeaders: false, skip: (req) => req.method === 'GET' }));

// Import routes
const authRoutes = require('./routes/auth');
const userRoutes = require('./routes/users');
const companyRoutes = require('./routes/companies');
const loanRoutes = require('./routes/loans');
const reportRoutes = require('./routes/reports');
const dashboardRoutes = require('./routes/dashboard');
const systemRoutes = require('./routes/system');
const productRoutes = require('./routes/products');
const ticketRoutes = require('./routes/tickets');
const subscriptionRoutes = require('./routes/subscriptions');
const collateralRoutes = require('./routes/collateral');
const publicIntakeRoutes = require('./routes/publicIntake');
const customerApplicationRoutes = require('./routes/customerApplications');
const lipilaBillingRoutes = require('./routes/lipilaBilling');

// Subscription/trial gate — applied to every /api/* route before the route
// mounts below, except the exempt prefixes it defines itself (auth, tickets,
// health, subscription status). See server/middleware/subscription.js.
const { enforceSubscription } = require('./middleware/subscription');
app.use(enforceSubscription);

// Route middleware
app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/companies', companyRoutes);
app.use('/api/loans', loanRoutes);
app.use('/api/reports', reportRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/system', systemRoutes);
app.use('/api/products', productRoutes);
app.use('/api/tickets', ticketRoutes);
app.use('/api/subscriptions', subscriptionRoutes);
app.use('/api/collateral', collateralRoutes);
app.use('/api/public', publicIntakeRoutes);
app.use('/api/customer-applications', customerApplicationRoutes);
app.use('/api/audit-logs', require('./routes/auditLogs'));
app.use('/api/billing/lipila', lipilaBillingRoutes);

// Health check endpoint
app.get('/api/health', (req, res) => {
  res.json({ status: 'OK', message: 'NdalamaHub API is running' });
});

// Error handling middleware
app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(500).json({
    success: false,
    message: 'Something went wrong!',
    error: process.env.NODE_ENV === 'development' ? err.message : 'Internal server error'
  });
});

// 404 handler
app.use('*', (req, res) => {
  res.status(404).json({
    success: false,
    message: 'Route not found'
  });
});

module.exports = app;
