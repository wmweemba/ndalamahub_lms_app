const User = require('../models/User');
const Company = require('../models/Company');
const crypto2f = require('../utils/twoFactorCrypto');

// Role hierarchy, single source of truth for authorizeMinRole and hasMinRole
const ROLE_HIERARCHY = {
    'platform_admin': 5,
    'lender_admin': 4,
    'lender_officer': 3,
    'employer_admin': 2,
    'employer_hr': 1,
    'borrower': 0
};

const SESSION_ABSOLUTE_MS = 7 * 24 * 60 * 60 * 1000; // 7-day absolute cap, independent of rolling idle expiry


// ---------------------------------------------------------------------------
// Two-factor policy (B4). Read at request time so TWO_FACTOR_ENFORCED is also the rollback switch.
// ---------------------------------------------------------------------------
const LENDER_STAFF = ['lender_admin', 'lender_officer'];

const twoFactorEnforced = () => process.env.TWO_FACTOR_ENFORCED === 'true' && crypto2f.isConfigured();

/** Methods that satisfy the requirement for this user: platform_admin needs the app (D16), lender staff either. */
function countingMethods(user) {
    const tf = (user && user.twoFactor) || {};
    const methods = [];
    if (tf.app && tf.app.enabled) methods.push('app');
    if (user.role !== 'platform_admin' && tf.email && tf.email.enabled) methods.push('email');
    return methods;
}

// Company switch values cached per company id for 60 seconds (successful lookups only, never errors).
// PUT /companies/:id/security clears the entry, so a change takes effect at once on this process.
const SECURITY_CACHE_MS = 60 * 1000;
const securityCache = new Map();
const clearTwoFactorCache = (companyId) => {
    if (companyId === undefined) securityCache.clear();
    else securityCache.delete(String(companyId));
};

/**
 * Whether policy requires two-factor for this user. Throws when the lender
 * company cannot be read (callers refuse); a missing company means required.
 */
async function isTwoFactorRequired(user) {
    if (!twoFactorEnforced()) return false;
    if (user.role === 'platform_admin') return true;
    if (!LENDER_STAFF.includes(user.role)) return false;
    if (!user.company) return true;
    const key = String(user.company._id || user.company);
    const hit = securityCache.get(key);
    if (hit && hit.until > Date.now()) return hit.required;
    const company = await Company.findById(user.company).select('security.requireTwoFactor').lean();
    if (!company) return true; // not cached: a missing company stays closed and is looked up again
    const required = !!(company.security && company.security.requireTwoFactor === true);
    securityCache.set(key, { required, until: Date.now() + SECURITY_CACHE_MS });
    return required;
}

// Paths a required-but-not-enrolled user can still reach: sign-in, enrolment and sign-out
// (all under /api/auth), the health check and the public intake.
const SETUP_EXEMPT = [/^\/api\/auth(\/|$)/, /^\/api\/health\/?$/, /^\/api\/public(\/|$)/];

/** Returns true when the request must be refused (response already sent). Fails closed. */
async function refuseIfSetupRequired(req, res, user) {
    if (!twoFactorEnforced()) return false;
    if (user.role !== 'platform_admin' && !LENDER_STAFF.includes(user.role)) return false;
    if (countingMethods(user).length > 0) return false; // enrolled: company lookup not needed
    const path = (req.originalUrl || req.url || '').split('?')[0];
    if (SETUP_EXEMPT.some((re) => re.test(path))) return false;
    try {
        if (!(await isTwoFactorRequired(user))) return false;
    } catch (error) {
        console.error('Two-factor policy check failed:', error.message);
        res.status(503).json({ code: 'TWO_FACTOR_CHECK_FAILED', message: 'Could not check sign-in requirements. Try again shortly.' });
        return true;
    }
    res.status(403).json({
        code: 'TWO_FACTOR_SETUP_REQUIRED',
        message: 'Set up two-step sign-in to continue.'
    });
    return true;
}

// Global, mounted once in app.js before every route. Loads the session's user
// fresh on every request (no stale JWT payload) and attaches the same
// {id, username, role, company} shape routes have always consumed. Does NOT
// reject requests with no session — that's requireAuth's job at each route —
// but does reject (and destroys the session) the moment it finds one that no
// longer resolves to an active user, so deactivation locks out the very next
// request rather than waiting out a token's lifetime.
const loadUser = async (req, res, next) => {
    if (!req.session || !req.session.userId) {
        return next();
    }

    const destroyAndReject = (message) => {
        req.session.destroy(() => {
            res.status(401).json({ message });
        });
    };

    if (req.session.createdAt && Date.now() - req.session.createdAt > SESSION_ABSOLUTE_MS) {
        return destroyAndReject('Session expired. Please log in again.');
    }

    try {
        const user = await User.findById(req.session.userId).select('username role company isActive sessionVersion twoFactor.enabled twoFactor.app.enabled twoFactor.email.enabled');
        if (!user || !user.isActive) {
            return destroyAndReject('Session invalid. Please log in again.');
        }

        // Sessions started before this field existed carry none; treat as 0
        if ((req.session.sessionVersion ?? 0) !== (user.sessionVersion ?? 0)) {
            return destroyAndReject('Session ended. Please log in again.');
        }

        req.user = {
            id: user._id,
            username: user.username,
            role: user.role,
            company: user.company
        };
        if (await refuseIfSetupRequired(req, res, user)) return;
        next();
    } catch (error) {
        console.error('Session user load error:', error);
        destroyAndReject('Session invalid. Please log in again.');
    }
};

// Require an authenticated session — the per-route guard that replaces the
// old authenticateToken call sites. req.user is populated by the global
// loadUser middleware, if a valid session exists.
const requireAuth = (req, res, next) => {
    if (!req.user) {
        return res.status(401).json({ message: 'Access denied. Please log in.' });
    }
    next();
};

// Authorize specific roles
const authorize = (...roles) => {
    return (req, res, next) => {
        if (!req.user) {
            return res.status(401).json({ message: 'User not authenticated' });
        }

        // Flatten roles array in case it's passed as authorize(['role1', 'role2'])
        const allowedRoles = roles.flat();

        if (!allowedRoles.includes(req.user.role) && req.user.role !== 'platform_admin') {
            return res.status(403).json({ 
                message: 'Access denied. Insufficient permissions.' 
            });
        }

        next();
    };
};

// Authorize by role
const authorizeRole = (role) => {
    return (req, res, next) => {
        if (!req.user) {
            return res.status(401).json({ message: 'User not authenticated' });
        }

        // Check if user has required role
        if (req.user.role !== role && req.user.role !== 'platform_admin') {
            return res.status(403).json({ 
                message: 'Access denied. Insufficient permissions.',
                requiredRole: role,
                currentRole: req.user.role
            });
        }

        next();
    };
};

// Authorize minimum role level
const authorizeMinRole = (minRole) => {
    return (req, res, next) => {
        if (!req.user) {
            return res.status(401).json({ message: 'User not authenticated' });
        }

        const userRoleLevel = ROLE_HIERARCHY[req.user.role] || -1;
        const requiredRoleLevel = ROLE_HIERARCHY[minRole] || 0;

        if (userRoleLevel < requiredRoleLevel) {
            return res.status(403).json({ 
                message: 'Access denied. Insufficient permissions.' 
            });
        }

        next();
    };
};

// Authorize company access
const authorizeCompany = () => {
    return (req, res, next) => {
        if (!req.user) {
            return res.status(401).json({ message: 'User not authenticated' });
        }

        if (!req.user.company) {
            return res.status(403).json({ 
                message: 'No company associated with user.' 
            });
        }

        next();
    };
};

// Check whether a role meets a minimum role level (req.user-shape-safe
// replacement for the Mongoose User.hasPermission method)
const hasMinRole = (role, minRole) => {
    return (ROLE_HIERARCHY[role] ?? -1) >= (ROLE_HIERARCHY[minRole] ?? Infinity);
};

module.exports = {
    loadUser,
    requireAuth,
    authorize,
    authorizeRole,
    authorizeMinRole,
    authorizeCompany,
    hasMinRole,
    isTwoFactorRequired,
    clearTwoFactorCache,
    countingTwoFactorMethods: countingMethods
};