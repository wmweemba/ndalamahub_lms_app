const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const User = require('../models/User');
const Company = require('../models/Company');
const Loan = require('../models/Loan');
const {
  requireAuth,
  authorize,
  authorizeRole,  // Add this
  authorizeMinRole,
  authorizeCompany,
  hasMinRole
} = require('../middleware/auth');
const {
  validatePassword,
  validateEmail,
  validatePhoneNumber,
  formatPhoneNumber,
  generatePasswordResetToken
} = require('../utils/auth');
const { sendEmail } = require('../utils/email');
const emailTemplates = require('../utils/emailTemplates');
const {
  isPlatformAdmin,
  isLenderSide,
  idsEqual,
  clientCompanyIds,
  userScopeFilter,
  mergeFilters,
  companyLenderId
} = require('../utils/tenantScope');
const { logAudit, snapshotUser, changedKeys } = require('../utils/auditLog');
const { takeAttempt, refundAttempt, resetAllTwoFactor, applyEmailOff, applyResetAll, notify } = require('./twoFactor').core;

// Every :id on this router must be 24 hex characters. It is lowercased so the same user always has one
// spelling: Mongoose accepts uppercase hex, and an uppercase id must never slip past a "this is me" check.
router.param('id', (req, res, next, value) => {
  if (typeof value !== 'string' || !/^[0-9a-fA-F]{24}$/.test(value)) {
    return res.status(400).json({ success: false, message: 'Invalid user id' });
  }
  req.params.id = value.toLowerCase();
  next();
});

/** True when the loaded user document is the signed-in user (compared as ObjectIds, never as raw strings). */
const isSelf = (req, userDoc) => !!userDoc && String(userDoc._id) === String(req.user.id);

/** Write a user audit entry. Platform admins are logged with no lender so a
 * lender never sees platform staff activity. Values for names, email, phone
 * and the like are never stored: callers pass field names via changedFields. */
async function auditUser(req, target, action, { before, after, changedFields, meta } = {}) {
  try {
    const lenderCompany = target.role === 'platform_admin' ? null : await companyLenderId(target.company);
    return await logAudit({
      req,
      lenderCompany,
      action,
      entityType: 'user',
      entityId: target._id,
      before,
      after,
      changedFields,
      meta
    });
  } catch (error) {
    // Must never turn a successful request into a 500
    console.error(`[audit] could not prepare ${action} for ${target && target._id}:`, error.message);
    return null;
  }
}

/** Whether reqUser may act on targetUser: platform admin, same company, or
 * lender-side reqUser with targetUser in one of their client companies. */
async function canTouchUser(reqUser, targetUser) {
  if (isPlatformAdmin(reqUser)) return true;
  if (idsEqual(reqUser.company, targetUser.company)) return true;
  if (isLenderSide(reqUser)) {
    const clients = await clientCompanyIds(reqUser.company);
    return clients.some((id) => idsEqual(id, targetUser.company));
  }
  return false;
}

/** Whether reqUser may change targetUser (password, profile, status, delete):
 * within reach per canTouchUser, and not senior to reqUser. Reads use
 * canTouchUser alone. */
async function canModifyUser(reqUser, targetUser) {
  return hasMinRole(reqUser.role, targetUser.role) && canTouchUser(reqUser, targetUser);
}

// @route   GET /api/users
// @desc    Get all users (with filters)
// @access  Private (Admin and HR roles)
router.get('/', requireAuth, authorizeMinRole('employer_hr'), async (req, res) => {
  try {
    const {
      role,
      department,
      isActive,
      companyId,
      search
    } = req.query;

    // Build filter object
    let filter = {};

    // Company filter — narrows within the caller's own tenant scope (the
    // mergeFilters below still intersects with `scope`, so this can't reach
    // outside it)
    const scope = await userScopeFilter(req.user);
    if (companyId) {
      filter.company = companyId;
    }

    // Role filter
    if (role) {
      filter.role = role;
    }

    // Department filter
    if (department) {
      filter.department = { $regex: department, $options: 'i' };
    }

    // Active status filter
    if (isActive !== undefined) {
      filter.isActive = isActive === 'true';
    }

    // Search filter
    if (search) {
      const searchConditions = [
        { firstName: { $regex: search, $options: 'i' } },
        { lastName: { $regex: search, $options: 'i' } },
        { username: { $regex: search, $options: 'i' } },
        { email: { $regex: search, $options: 'i' } },
        { employeeId: { $regex: search, $options: 'i' } }
      ];

      // Add search filter to existing filters
      filter.$or = searchConditions;
    }

    const finalFilter = mergeFilters(filter, scope);

    // Deliberately returns the full tenant-scoped list, not a paginated
    // page — both consumers (Settings > User Management, the Customers
    // page) need the complete set for client-side search/management. The
    // 2000 cap is a defensive ceiling against unbounded growth, not a real
    // pagination limit.
    const users = await User.find(finalFilter)
      .populate('company', 'name type')
      .select(`-password -sessionVersion ${User.TWO_FACTOR_HIDDEN_FIELDS}`)
      .sort({ createdAt: -1 })
      .limit(2000);

    res.json({
      success: true,
      data: users // Return users array directly for settings page
    });

  } catch (error) {
    console.error('Get users error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to get users',
      error: process.env.NODE_ENV === 'development' ? error.message : 'Internal server error'
    });
  }
});

// @route   GET /api/users/:id
// @desc    Get user by ID
// @access  Private (Admin roles or own profile)
router.get('/:id', requireAuth, async (req, res) => {
  try {
    const { id } = req.params;

    // Check if user is accessing their own profile or has admin rights
    if (String(req.user.id) !== id && 
        !hasMinRole(req.user.role, 'employer_admin')) {
      return res.status(403).json({
        success: false,
        message: 'Access denied'
      });
    }

    const user = await User.findById(id)
      .populate('company', 'name type')
      .select(`-password -sessionVersion ${User.TWO_FACTOR_HIDDEN_FIELDS}`);

    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User not found'
      });
    }

    // Check company access for non-super users
    if (!(await canTouchUser(req.user, user))) {
      return res.status(403).json({
        success: false,
        message: 'Access denied to this user'
      });
    }

    res.json({
      success: true,
      data: { user }
    });

  } catch (error) {
    console.error('Get user error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to get user',
      error: process.env.NODE_ENV === 'development' ? error.message : 'Internal server error'
    });
  }
});

// @route   POST /api/users
// @desc    Create new user
// @access  Private (Admin and HR roles)
router.post('/', requireAuth, authorizeMinRole('employer_hr'), async (req, res) => {
    try {
        const {
            firstName,
            lastName,
            username,
            email,
            phone,
            password,
            role,
            company,
            department,
            employeeId,
            nrc
        } = req.body;

        // Validate required fields (email/nrc are role-conditional — see below)
        if (!firstName || !lastName || !username || !phone || !password || !role || !company) {
            return res.status(400).json({
                success: false,
                message: 'All required fields must be provided'
            });
        }

        // Verify company exists
        const companyDoc = await Company.findById(company);
        if (!companyDoc) {
            return res.status(400).json({ 
                success: false,
                message: `Company not found with ID: ${company}` 
            });
        }

        // Company access validation - corporate users can only create users in their own company
        if (req.user.role === 'employer_admin' || req.user.role === 'employer_hr') {
            if (!idsEqual(company, req.user.company)) {
                return res.status(403).json({
                    success: false,
                    message: 'You can only create users within your own company'
                });
            }
            
            // Employer-side users cannot create lender roles
            const lenderRoles = ['platform_admin', 'lender_admin', 'lender_officer'];
            if (lenderRoles.includes(role)) {
                return res.status(403).json({
                    success: false,
                    message: 'You cannot create users with lender roles'
                });
            }
            
            // Employer HR can only create specific roles
            if (req.user.role === 'employer_hr') {
                const allowedRoles = ['borrower', 'employer_hr'];
                if (!allowedRoles.includes(role)) {
                    return res.status(403).json({
                        success: false,
                        message: 'Employer HR can only create borrower and employer_hr roles'
                    });
                }
            }

            // Employer admin can create employer-side roles but not lender roles
            if (req.user.role === 'employer_admin') {
                const allowedRoles = ['borrower', 'employer_hr', 'employer_admin'];
                if (!allowedRoles.includes(role)) {
                    return res.status(403).json({
                        success: false,
                        message: 'Employer admin can only create employer-side roles'
                    });
                }
            }
        }

        // Lender admins/officers cannot mint platform-level accounts, and may only create
        // users in their own company or their corporate client companies
        if (req.user.role === 'lender_admin' || req.user.role === 'lender_officer') {
            if (role === 'platform_admin') {
                return res.status(403).json({
                    success: false,
                    message: 'You cannot create super user accounts'
                });
            }
            const isOwnCompany = idsEqual(company, req.user.company);
            const isClientCompany = idsEqual(companyDoc.lenderCompany, req.user.company);
            if (!isOwnCompany && !isClientCompany) {
                return res.status(403).json({
                    success: false,
                    message: 'You can only create users within your own company or your corporate clients'
                });
            }

            // Direct-model lenders may onboard borrowers straight onto the lender
            // company (officers onboard walk-ins); employer-model lenders keep
            // borrowers under client companies, as before.
            if (role === 'borrower' && isOwnCompany && companyDoc.lendingModel !== 'direct') {
                return res.status(403).json({
                    success: false,
                    message: 'This lender uses the employer-based model; borrowers must belong to a client company'
                });
            }
        }

        // No caller may create a user with a role above their own level
        if (!hasMinRole(req.user.role, role)) {
            return res.status(403).json({
                success: false,
                message: 'You cannot create users with a role senior to your own'
            });
        }

        // Email required for all staff roles; optional for borrowers (NRC-first identity)
        if (role !== 'borrower' && !email) {
            return res.status(400).json({
                success: false,
                message: 'Email is required for this role'
            });
        }

        // NRC required for borrowers
        if (role === 'borrower' && !nrc) {
            return res.status(400).json({
                success: false,
                message: 'NRC is required for borrowers'
            });
        }

        // Check if username already exists
        const existingUsername = await User.findOne({ username: username.toLowerCase() });
        if (existingUsername) {
            return res.status(400).json({
                success: false,
                message: 'Username already exists'
            });
        }

        // Check if email already exists (borrowers may have no email at all)
        if (email) {
            const existingEmail = await User.findOne({ email: email.toLowerCase() });
            if (existingEmail) {
                return res.status(400).json({
                    success: false,
                    message: 'Email already exists'
                });
            }
        }

        // Check NRC uniqueness within the company (the partial unique index
        // enforces this atomically too; this is just the friendly 400)
        if (nrc) {
            const existingNrc = await User.findOne({ company, nrc: nrc.trim().toUpperCase() });
            if (existingNrc) {
                return res.status(400).json({
                    success: false,
                    message: 'A user with this NRC already exists for this company'
                });
            }
        }

        // Validate password strength
        const passwordCheck = validatePassword(password);
        if (!passwordCheck.isValid) {
            return res.status(400).json({
                success: false,
                message: 'Password does not meet requirements',
                errors: passwordCheck.errors
            });
        }

        // Create user
        const userData = {
            firstName,
            lastName,
            username: username.toLowerCase(),
            email: email ? email.toLowerCase() : undefined,
            phone,
            password,
            role,
            company,
            department: department || undefined,
            nrc: nrc || undefined
        };

        // Auto-generate employeeId for corporate users if not provided
        if ((role === 'borrower' || role === 'employer_hr') && !employeeId) {
            // Generate a simple employee ID based on company and current timestamp
            const companyDoc = await Company.findById(company);
            const companyPrefix = companyDoc?.name?.substring(0, 3).toUpperCase() || 'EMP';
            const timestamp = Date.now().toString().slice(-6); // Last 6 digits of timestamp
            userData.employeeId = `${companyPrefix}${timestamp}`;
        } else if (employeeId) {
            userData.employeeId = employeeId;
        }

        const user = new User(userData);
        const savedUser = await user.save();
        await auditUser(req, savedUser, 'user.created', { before: null, after: snapshotUser(savedUser), changedFields: [] });
        
        // Populate company information before returning
        await savedUser.populate('company', 'name type');

        res.status(201).json({
            success: true,
            message: 'User created successfully',
            data: savedUser.toJSON()
        });
    } catch (error) {
        console.error('User creation error:', error);
        res.status(400).json({ 
            success: false,
            message: error.message || 'Failed to create user'
        });
    }
});

// @route   PATCH /api/users/:id/status
// @desc    Toggle user active status
// @access  Private (Admin and HR roles)
router.patch('/:id/status', requireAuth, authorizeMinRole('employer_hr'), async (req, res) => {
  try {
    const { id } = req.params;
    const { isActive } = req.body;

    const user = await User.findById(id);
    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User not found'
      });
    }

    // Prevent self-deactivation
    if (isSelf(req, user) && !isActive) {
      return res.status(400).json({
        success: false,
        message: 'Cannot deactivate your own account'
      });
    }

    // Check company access for non-super users
    if (!(await canModifyUser(req.user, user))) {
      return res.status(403).json({
        success: false,
        message: 'Access denied to this user'
      });
    }

    const before = snapshotUser(user);
    user.isActive = isActive;
    await user.save();
    await auditUser(req, user, 'user.status_changed', { before, after: snapshotUser(user) });

    res.json({
      success: true,
      message: `User ${isActive ? 'activated' : 'deactivated'} successfully`,
      data: user.toJSON()
    });

  } catch (error) {
    console.error('Toggle user status error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to update user status',
      error: process.env.NODE_ENV === 'development' ? error.message : 'Internal server error'
    });
  }
});

// @route   PUT /api/users/:id/password
// @desc    Change user password
// @access  Private (Own profile or admin)
router.put('/:id/password', requireAuth, async (req, res) => {
  try {
    const { id } = req.params;
    const { currentPassword, newPassword } = req.body;

    // Check if user is changing their own password or has admin rights
    if (String(req.user.id) !== id && 
        !hasMinRole(req.user.role, 'employer_admin')) {
      return res.status(403).json({
        success: false,
        message: 'Access denied'
      });
    }

    const user = await User.findById(id).select('+password');
    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User not found'
      });
    }

    // Check company access for non-super users
    if (!(await canModifyUser(req.user, user))) {
      return res.status(403).json({
        success: false,
        message: 'Access denied to this user'
      });
    }

    // If changing own password, verify current password
    if (isSelf(req, user)) {
      if (!currentPassword) {
        return res.status(400).json({
          success: false,
          message: 'Current password is required'
        });
      }

      if (!takeAttempt(user._id)) {
        return res.status(429).json({
          success: false,
          code: 'TWO_FACTOR_LOCKED',
          message: 'Too many attempts. Try again in 15 minutes.'
        });
      }
      const isCurrentPasswordValid = await user.comparePassword(currentPassword);
      if (!isCurrentPasswordValid) {
        return res.status(400).json({
          success: false,
          message: 'Current password is incorrect'
        });
      }
      refundAttempt(user._id);
    }

    // Validate new password
    const passwordValidation = validatePassword(newPassword);
    if (!passwordValidation.isValid) {
      return res.status(400).json({
        success: false,
        message: 'Password does not meet requirements',
        errors: passwordValidation.errors
      });
    }

    // Update password
    user.password = newPassword;
    user.sessionVersion = (user.sessionVersion ?? 0) + 1;
    await user.save();
    // Own change: this device stays signed in. An admin changing someone else's
    // password leaves the admin's own session untouched.
    if (isSelf(req, user)) req.session.sessionVersion = user.sessionVersion;
    await auditUser(req, user, 'user.password_changed', { changedFields: [] });

    res.json({
      success: true,
      message: 'Password changed successfully'
    });

  } catch (error) {
    console.error('Change password error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to change password',
      error: process.env.NODE_ENV === 'development' ? error.message : 'Internal server error'
    });
  }
});

// @route   PUT /api/users/:id
// @desc    Update user
// @access  Private (Admin roles or own profile)
router.put('/:id', requireAuth, async (req, res) => {
  try {
    const { id } = req.params;
    const {
      firstName,
      lastName,
      email,
      phone,
      role,
      department,
      employeeId,
      isActive
    } = req.body;

    // Check if user is updating their own profile or has admin rights
    if (String(req.user.id) !== id && 
        !hasMinRole(req.user.role, 'employer_admin')) {
      return res.status(403).json({
        success: false,
        message: 'Access denied'
      });
    }

    const user = await User.findById(id);
    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User not found'
      });
    }

    // Check company access for non-super users
    if (!(await canModifyUser(req.user, user))) {
      return res.status(403).json({
        success: false,
        message: 'Access denied to this user'
      });
    }

    const before = snapshotUser(user);
    const personalBefore = {
      firstName: user.firstName,
      lastName: user.lastName,
      phone: user.phone,
      email: user.email,
      department: user.department,
      employeeId: user.employeeId
    };

    // Update fields
    if (firstName) user.firstName = firstName;
    if (lastName) user.lastName = lastName;
    if (phone) {
      if (!validatePhoneNumber(phone)) {
        return res.status(400).json({
          success: false,
          message: 'Please provide a valid phone number'
        });
      }
      user.phone = formatPhoneNumber(phone);
    }

    // Email update with validation
    const oldEmail = user.email;
    let emailChanged = false;
    const normalisedEmail = email ? String(email).trim().toLowerCase() : '';
    if (normalisedEmail && normalisedEmail !== String(user.email || '').trim().toLowerCase()) {
      // Changing your own address needs your current password, so a stolen session can't redirect codes and reset links
      if (isSelf(req, user)) {
        if (!takeAttempt(user._id)) {
          return res.status(429).json({
            success: false,
            code: 'TWO_FACTOR_LOCKED',
            message: 'Too many attempts. Try again in 15 minutes.'
          });
        }
        const withPassword = await User.findById(id).select('+password');
        const supplied = req.body.currentPassword;
        const ok = typeof supplied === 'string' && supplied.length > 0 && withPassword && (await withPassword.comparePassword(supplied));
        if (!ok) {
          return res.status(400).json({ success: false, code: 'PASSWORD_INCORRECT', message: 'Current password is required to change your email' });
        }
        refundAttempt(user._id);
      }
      if (!validateEmail(normalisedEmail)) {
        return res.status(400).json({
          success: false,
          message: 'Please provide a valid email address'
        });
      }

      const existingUser = await User.findOne({ email: normalisedEmail });
      if (existingUser) {
        return res.status(400).json({
          success: false,
          message: 'User with this email already exists'
        });
      }
      user.email = normalisedEmail;
      emailChanged = true;
    }

    // Role update (admin only) — no caller may assign a role above their own level
    // (mirrors the no-escalation rule on POST /api/users)
    if (role && hasMinRole(req.user.role, 'employer_admin')) {
      if (!hasMinRole(req.user.role, role)) {
        return res.status(403).json({
          success: false,
          message: 'You cannot assign a role senior to your own'
        });
      }
      user.role = role;
    }
    const becamePlatformAdmin = user.role === 'platform_admin' && before.role !== 'platform_admin';

    // Department update
    if (department !== undefined && (user.role === 'borrower' || user.role === 'employer_hr')) {
      user.department = department;
    }

    // Employee ID update (borrower only)
    if (employeeId !== undefined && user.role === 'borrower') {
      user.employeeId = employeeId;
    }

    // Active status update (admin only)
    if (isActive !== undefined && hasMinRole(req.user.role, 'employer_admin')) {
      user.isActive = isActive;
    }

    // D18: a new address ends the email method (and any pending code) in the same write as the address, so a
    // failed save leaves both unchanged and no code can be enrolled for the old address in between. A user
    // becoming platform_admin loses the email method too (D16); a user becoming borrower loses every method.
    const becameBorrower = user.role === 'borrower' && before.role !== 'borrower';
    let emailMethodOff = null;
    let allMethodsReset = false;
    if (becameBorrower) {
      allMethodsReset = applyResetAll(user);
    } else if (emailChanged || becamePlatformAdmin) {
      emailMethodOff = applyEmailOff(user) ? (emailChanged ? 'email_changed' : 'role_changed') : null;
    }

    try {
      await user.save();
    } catch (error) {
      if (error && error.code === 11000) {
        return res.status(400).json({ success: false, message: 'User with this email already exists' });
      }
      throw error;
    }

    // Audit and notify only after the save has succeeded
    if (allMethodsReset) {
      await auditUser(req, user, 'user.two_factor_reset', {
        changedFields: [],
        meta: { method: 'all', reason: 'role_changed' }
      });
    }
    if (emailMethodOff) {
      await auditUser(req, user, 'user.two_factor_disabled', {
        changedFields: [],
        meta: { method: 'email', reason: emailMethodOff }
      });
      if (emailMethodOff === 'email_changed' && oldEmail) {
        notify({ email: oldEmail }, emailTemplates.twoFactorEmailChanged(user));
      }
    }

    // Field names only for personal data: values never reach the log
    const after = snapshotUser(user);
    const personalChanged = Object.keys(personalBefore).filter(
      (k) => JSON.stringify(personalBefore[k] ?? null) !== JSON.stringify(user[k] ?? null)
    );
    const changedFields = [...new Set([...changedKeys(before, after), ...personalChanged])].sort();
    if (changedFields.length > 0) {
      const action = before.role !== after.role
        ? 'user.role_changed'
        : before.isActive !== after.isActive ? 'user.status_changed' : 'user.updated';
      await auditUser(req, user, action, { before, after, changedFields });
    }

    res.json({
      success: true,
      message: 'User updated successfully',
      data: {
        user: ((emailMethodOff || allMethodsReset) ? await User.findById(id) : user).toJSON()
      }
    });

  } catch (error) {
    console.error('Update user error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to update user',
      error: process.env.NODE_ENV === 'development' ? error.message : 'Internal server error'
    });
  }
});

// @route   POST /api/users/:id/invite
// @desc    Send an account-setup email invite (reuses the forgot-password
//          token infrastructure — same fields, a longer 7-day expiry).
//          Never returns the token in the response, same contract as
//          forgot-password.
// @access  Private (lender-side only)
router.post('/:id/invite', requireAuth, authorize(['lender_admin', 'lender_officer']), async (req, res) => {
  try {
    const { id } = req.params;

    const user = await User.findById(id);
    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User not found'
      });
    }

    if (!(await canModifyUser(req.user, user))) {
      return res.status(403).json({
        success: false,
        message: 'Access denied to this user'
      });
    }

    if (!user.email) {
      return res.status(400).json({
        success: false,
        message: 'This user has no email on file'
      });
    }

    const { resetToken, hashedToken } = generatePasswordResetToken();
    user.passwordResetToken = hashedToken;
    user.passwordResetExpires = Date.now() + 7 * 24 * 60 * 60 * 1000; // 7 days
    await user.save();
    await auditUser(req, user, 'user.invited', { changedFields: [] });

    const inviteUrl = `${process.env.APP_URL}/reset-password?token=${resetToken}`;
    void sendEmail({ to: user.email, ...emailTemplates.accountInvite(user, inviteUrl) });

    res.json({
      success: true,
      message: 'Invite sent successfully'
    });

  } catch (error) {
    console.error('Send invite error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to send invite',
      error: process.env.NODE_ENV === 'development' ? error.message : 'Internal server error'
    });
  }
});

// @route   PATCH /api/users/:id/reset-password
// @desc    Reset user password (Admin only)
// @access  Private (Admin roles only)
router.patch('/:id/reset-password', requireAuth, authorize(['platform_admin', 'lender_admin', 'employer_admin']), async (req, res) => {
  try {
    const { id } = req.params;
    const { newPassword } = req.body;

    // Validate new password
    const passwordValidation = validatePassword(newPassword);
    if (!passwordValidation.isValid) {
      return res.status(400).json({
        success: false,
        message: 'Password does not meet requirements',
        errors: passwordValidation.errors
      });
    }

    const user = await User.findById(id);
    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User not found'
      });
    }

    // Prevent resetting own password this way
    if (isSelf(req, user)) {
      return res.status(400).json({
        success: false,
        message: 'Cannot reset your own password through admin function. Use change password instead.'
      });
    }

    // Check company access
    if (!(await canModifyUser(req.user, user))) {
      return res.status(403).json({
        success: false,
        message: 'Access denied to this user'
      });
    }

    // Update password
    user.password = newPassword;
    user.sessionVersion = (user.sessionVersion ?? 0) + 1;
    await user.save();
    await auditUser(req, user, 'user.password_reset', { changedFields: [] });

    res.json({
      success: true,
      message: 'Password reset successfully'
    });

  } catch (error) {
    console.error('Reset password error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to reset password',
      error: process.env.NODE_ENV === 'development' ? error.message : 'Internal server error'
    });
  }
});

// @route   POST /api/users/:id/two-factor/reset
// @desc    Clear a locked-out user's two-step sign-in (both methods, recovery codes, pending state).
//          Platform admin or lender admin, within reach, and the target must be strictly junior.
//          Ends the user's sessions. Does not touch the password. Nothing secret is returned.
// @access  Private (platform_admin, lender_admin)
router.post('/:id/two-factor/reset', requireAuth, authorize(['lender_admin']), async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }
    const user = await User.findById(id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }
    // Strictly junior: peers and seniors are refused, and so is oneself
    const strictlyJunior = hasMinRole(req.user.role, user.role) && req.user.role !== user.role;
    if (!strictlyJunior || !(await canTouchUser(req.user, user))) {
      return res.status(403).json({ success: false, message: 'Access denied to this user' });
    }
    if (!(await resetAllTwoFactor(user._id))) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }
    await auditUser(req, user, 'user.two_factor_reset', {
      changedFields: [],
      meta: { method: 'all', by: 'admin' }
    });
    notify(user, emailTemplates.twoFactorResetByAdmin(user));
    res.json({ success: true, message: 'Two-step sign-in was reset for this user' });
  } catch (error) {
    console.error('Reset two-factor error:', error.message);
    res.status(500).json({ success: false, message: 'Failed to reset two-step sign-in' });
  }
});

// @route   DELETE /api/users/:id
// @desc    Delete user
// @access  Private (Admin and HR roles)
router.delete('/:id', requireAuth, authorizeMinRole('employer_hr'), async (req, res) => {
  try {
    const { id } = req.params;

    const user = await User.findById(id);
    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User not found'
      });
    }

    // Prevent self-deletion
    if (isSelf(req, user)) {
      return res.status(400).json({
        success: false,
        message: 'Cannot delete your own account'
      });
    }

    // Check company access for non-super users
    if (!(await canModifyUser(req.user, user))) {
      return res.status(403).json({
        success: false,
        message: 'Access denied to this user'
      });
    }

    const hasLoanHistory = await Loan.exists({ applicant: id });

    if (hasLoanHistory) {
      // Locked policy: users with any loan history are never hard-deleted
      const before = snapshotUser(user);
      user.isActive = false;
      await user.save();
      await auditUser(req, user, 'user.status_changed', { before, after: snapshotUser(user) });
      return res.json({
        success: true,
        message: 'User has loan history and was deactivated instead of deleted',
        data: { deleted: false, deactivated: true }
      });
    }

    const deletedSnapshot = snapshotUser(user);
    await User.findByIdAndDelete(id);
    await auditUser(req, user, 'user.deleted', { before: deletedSnapshot, after: null, changedFields: [] });
    res.json({
      success: true,
      message: 'User deleted successfully',
      data: { deleted: true, deactivated: false }
    });

  } catch (error) {
    console.error('Delete user error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to delete user',
      error: process.env.NODE_ENV === 'development' ? error.message : 'Internal server error'
    });
  }
});

module.exports = router;