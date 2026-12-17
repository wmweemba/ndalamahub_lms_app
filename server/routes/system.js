const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const User = require('../models/User');
const Company = require('../models/Company');
const Loan = require('../models/Loan');
const SubscriptionPayment = require('../models/SubscriptionPayment');
const BillingAuditLog = require('../models/BillingAuditLog');
const appPackage = require('../package.json');
const { requireAuth, authorizeMinRole } = require('../middleware/auth');
const { userScopeFilter, companyScopeFilter, loanScopeFilter } = require('../utils/tenantScope');

// @route   GET /api/system/info
// @desc    Get system information
// @access  Private (Lender Admin and above)
router.get('/info', requireAuth, authorizeMinRole('lender_admin'), async (req, res) => {
  try {
    // Get basic system statistics (tenant-scoped for non-platform admins)
    const totalUsers = await User.countDocuments(await userScopeFilter(req.user));
    const totalCompanies = await Company.countDocuments(await companyScopeFilter(req.user));
    const totalLoans = await Loan.countDocuments(await loanScopeFilter(req.user));

    // Mock system info - in a real app, you'd get this from actual system monitoring
    const systemInfo = {
      version: '1.0.0',
      uptime: Math.floor(process.uptime()),
      dbStatus: 'connected',
      totalUsers,
      totalCompanies,
      totalLoans,
      storageUsed: 1024 * 1024 * 250, // 250MB mock data
      nodeVersion: process.version,
      platform: process.platform,
      memory: process.memoryUsage()
    };

    res.json({
      success: true,
      data: systemInfo
    });

  } catch (error) {
    console.error('Get system info error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to get system information',
      error: process.env.NODE_ENV === 'development' ? error.message : 'Internal server error'
    });
  }
});

// @route   GET /api/system/overview
// @desc    Platform overview: lenders, revenue, totals, health, recent billing activity
// @access  Private (Platform Admin only)
const LENDER_STATUSES = ['trialing', 'active', 'past_due', 'read_only', 'suspended', 'cancelled'];
const MONTHLY_DIVISOR = { monthly: 1, quarterly: 3, biannual: 6, annual: 12 };
const LUSAKA_OFFSET_MS = 2 * 60 * 60 * 1000; // UTC+2, no DST
const DAY_MS = 24 * 60 * 60 * 1000;

const lusakaMonthRange = (now = new Date()) => {
  const shifted = new Date(now.getTime() + LUSAKA_OFFSET_MS);
  const y = shifted.getUTCFullYear();
  const m = shifted.getUTCMonth();
  return {
    start: new Date(Date.UTC(y, m, 1) - LUSAKA_OFFSET_MS),
    end: new Date(Date.UTC(y, m + 1, 1) - LUSAKA_OFFSET_MS)
  };
};

const getMongoVersion = async () => {
  try {
    const info = await mongoose.connection.db.admin().serverInfo();
    return info.version || null;
  } catch (e) {
    return null;
  }
};

router.get('/overview', requireAuth, authorizeMinRole('platform_admin'), async (req, res) => {
  try {
    const now = new Date();
    const soon = new Date(now.getTime() + 7 * DAY_MS);
    const { start, end } = lusakaMonthRange(now);

    // The platform owner's own company is stored as a lender; keep it out of lender/revenue figures.
    const ownerId = req.user.company ? (req.user.company._id || req.user.company) : null;
    const lenderFilter = { type: 'lender' };
    if (ownerId) lenderFilter._id = { $ne: ownerId };
    const paymentFilter = { createdAt: { $gte: start, $lt: end } };
    if (ownerId) paymentFilter.lenderCompany = { $ne: ownerId };

    const [
      lenderStatusAgg, attentionDocs, billingLenders, paymentAgg,
      userAgg, loanAgg, mongoVersion, auditRows
    ] = await Promise.all([
      Company.aggregate([
        { $match: lenderFilter },
        // A lender with no stored status is trialing (same default as middleware/subscription.js).
        { $group: { _id: { $ifNull: ['$subscription.status', 'trialing'] }, count: { $sum: 1 } } }
      ]),
      Company.find({
        ...lenderFilter,
        $or: [
          { 'subscription.status': { $in: ['past_due', 'read_only', 'suspended'] } },
          { 'subscription.status': { $in: ['trialing', null] }, 'subscription.trialEndsAt': { $lte: soon } },
          { 'subscription.status': 'active', 'subscription.currentPeriodEnd': { $lte: soon } }
        ]
      }).select('name subscription.status subscription.currentPeriodEnd subscription.trialEndsAt').lean(),
      Company.find({ ...lenderFilter, 'subscription.status': { $ne: 'cancelled' }, 'subscription.billing.amount': { $gt: 0 } })
        .select('subscription.billing.amount subscription.billing.interval').lean(),
      SubscriptionPayment.aggregate([
        { $match: paymentFilter },
        { $group: { _id: null, count: { $sum: 1 }, total: { $sum: '$amount' } } }
      ]),
      User.aggregate([
        { $match: { isActive: true } },
        { $group: { _id: '$role', count: { $sum: 1 } } }
      ]),
      Loan.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
      getMongoVersion(),
      BillingAuditLog.find().sort({ createdAt: -1 }).limit(10)
        .populate('lenderCompany', 'name')
        .populate('performedBy', 'firstName lastName username')
        .select('action source performedBy lenderCompany changedFields createdAt').lean()
    ]);

    const lenders = { total: 0 };
    LENDER_STATUSES.forEach((s) => { lenders[s] = 0; });
    lenderStatusAgg.forEach((r) => {
      if (r._id in lenders) lenders[r._id] = r.count;
      lenders.total += r.count;
    });

    const attention = attentionDocs
      .map((c) => {
        const st = c.subscription?.status || 'trialing';
        const accessUntil = st === 'trialing' ? c.subscription?.trialEndsAt : c.subscription?.currentPeriodEnd;
        return { _id: c._id, name: c.name, status: st, accessUntil: accessUntil || null };
      })
      .sort((a, b) => {
        if (!a.accessUntil && !b.accessUntil) return 0;
        if (!a.accessUntil) return 1;
        if (!b.accessUntil) return -1;
        return new Date(a.accessUntil) - new Date(b.accessUntil);
      })
      .slice(0, 20);
    lenders.attention = attention;

    const mrr = billingLenders.reduce((sum, c) => {
      const b = c.subscription?.billing;
      const div = MONTHLY_DIVISOR[b?.interval];
      return div ? sum + b.amount / div : sum;
    }, 0);

    const toMap = (rows) => rows.reduce((acc, r) => { if (r._id) acc[r._id] = r.count; return acc; }, {});
    const usersByRole = toMap(userAgg);

    res.json({
      success: true,
      data: {
        lenders,
        revenue: {
          mrr: Math.round(mrr * 100) / 100,
          currency: 'ZMW',
          paymentsThisMonth: {
            count: paymentAgg[0]?.count || 0,
            total: Math.round((paymentAgg[0]?.total || 0) * 100) / 100
          }
        },
        totals: {
          usersByRole,
          borrowers: usersByRole.borrower || 0,
          loansByStatus: toMap(loanAgg)
          // outstandingPrincipal intentionally omitted: Loan has no stored principal-balance field
          // (remainingBalance is computed in getSummary() and includes interest).
        },
        health: {
          uptimeSeconds: Math.floor(process.uptime()),
          appVersion: appPackage.version,
          nodeVersion: process.version,
          mongoVersion,
          integrations: {
            email: !!process.env.RESEND_API_KEY,
            telegram: !!(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID),
            lipilaConfigured: !!(process.env.LIPILA_API_KEY && process.env.LIPILA_BASE_URL),
            lipilaEnabled: process.env.LIPILA_ENABLED === 'true',
            cron: process.env.ENABLE_CRON !== 'false' && process.env.NODE_ENV !== 'test'
          }
        },
        recentBillingActivity: auditRows.map((r) => ({
          _id: r._id,
          action: r.action,
          source: r.source,
          actor: r.performedBy
            ? { name: `${r.performedBy.firstName || ''} ${r.performedBy.lastName || ''}`.trim(), username: r.performedBy.username }
            : null,
          companyName: r.lenderCompany?.name || null,
          summary: (r.changedFields || []).join(', '),
          createdAt: r.createdAt
        }))
      }
    });
  } catch (error) {
    console.error('Get system overview error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to get system overview',
      error: process.env.NODE_ENV === 'development' ? error.message : 'Internal server error'
    });
  }
});

// @route   GET /api/system/health
// @desc    Get system health status
// @access  Private (Admin roles)
router.get('/health', requireAuth, authorizeMinRole('employer_admin'), async (req, res) => {
  try {
    const health = {
      status: 'healthy',
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
      memory: process.memoryUsage(),
      database: 'connected', // In real app, check actual DB connection
      services: {
        api: 'operational',
        database: 'operational',
        email: 'operational',
        storage: 'operational'
      }
    };

    res.json({
      success: true,
      data: health
    });

  } catch (error) {
    console.error('Health check error:', error);
    res.status(500).json({
      success: false,
      message: 'Health check failed',
      error: process.env.NODE_ENV === 'development' ? error.message : 'Internal server error'
    });
  }
});

module.exports = router;
