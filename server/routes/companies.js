const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const Company = require('../models/Company');
const { requireAuth, authorize, authorizeRole, authorizeMinRole, clearTwoFactorCache } = require('../middleware/auth');
const { buildLenderAdminCompanyUpdate } = require('../utils/companyUpdateAllowlist');
const { isPlatformAdmin, idsEqual, companyScopeFilter, canReadCompany, canEditLenderSettings } = require('../utils/tenantScope');
const { logAudit, snapshotLendingRules } = require('../utils/auditLog');

// `security` is set only through the audited PUT /:id/security. Strips the key and any dotted `security.*` keys.
function stripSecurity(body) {
    const out = { ...body };
    delete out.security;
    Object.keys(out).forEach((k) => { if (k.startsWith('security.')) delete out[k]; });
    return out;
}

// @route   GET /api/companies
// @desc    Get companies based on user role
// @access  Private (Admin roles only)
router.get('/', requireAuth, async (req, res) => {
    try {
        // Other roles should not access this endpoint
        const allowedRoles = ['platform_admin', 'lender_admin', 'employer_admin', 'employer_hr'];
        if (!allowedRoles.includes(req.user.role)) {
            return res.status(403).json({ message: 'Access denied: Insufficient permissions' });
        }

        // Deliberately unpaginated — consumers (Companies page, company
        // filter dropdowns) need the complete tenant-scoped list. The 2000
        // cap is a defensive ceiling against unbounded growth as more
        // lender tenants are onboarded, not a real pagination limit.
        const companies = await Company.find(await companyScopeFilter(req.user))
            .select('-settings')
            .limit(2000);

        res.json(companies);
    } catch (error) {
        console.error('Companies fetch error:', error);
        res.status(500).json({ message: error.message });
    }
});

// @route   POST /api/companies
// @desc    Create new company
// @access  Private (Super user and lender admin)
router.post('/', requireAuth, async (req, res) => {
    try {
        // Super user can create any type of company
        if (req.user.role === 'platform_admin') {
            const companyData = stripSecurity(req.body);
            if (companyData.type === 'lender') {
                companyData.subscription = {
                    ...(companyData.subscription || {}),
                    trialEndsAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
                };
            }
            const company = new Company(companyData);
            const savedCompany = await company.save();
            res.status(201).json(savedCompany);
        }
        // Lender admin can only create corporate companies linked to their lender
        else if (req.user.role === 'lender_admin') {
            // Get the user's lender company
            const userCompany = await Company.findById(req.user.company);
            
            if (!userCompany || userCompany.type !== 'lender') {
                return res.status(403).json({ message: 'Access denied: User not associated with a lender company' });
            }

            // Ensure they're creating a corporate company
            if (req.body.type !== 'corporate') {
                return res.status(400).json({ message: 'Lender admins can only create corporate companies' });
            }

            // Create the corporate company with automatic linking to the lender
            const companyData = {
                ...stripSecurity(req.body),
                type: 'corporate',
                lenderCompany: userCompany._id
            };

            const company = new Company(companyData);
            const savedCompany = await company.save();

            // Add this corporate company to the lender's corporateClients array
            await Company.findByIdAndUpdate(
                userCompany._id,
                { $addToSet: { corporateClients: savedCompany._id } }
            );

            res.status(201).json(savedCompany);
        }
        // Other roles cannot create companies
        else {
            return res.status(403).json({ message: 'Access denied: Insufficient permissions to create companies' });
        }
    } catch (error) {
        console.error('Company creation error:', error);
        res.status(400).json({ message: error.message });
    }
});

// @route   PUT /api/companies/:id/settings
// @desc    Save a lender's enforced lending rules (maxLoanAmount, allowMultipleLoans)
// @access  Private (platform_admin on any lender; lender_admin on own lender only)
router.put('/:id/settings', requireAuth, authorize('lender_admin', 'platform_admin'), async (req, res) => {
    try {
        if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
            return res.status(404).json({ success: false, message: 'Company not found' });
        }
        const company = await Company.findById(req.params.id).select('type settings');
        if (!company) {
            return res.status(404).json({ success: false, message: 'Company not found' });
        }
        if (company.type !== 'lender') {
            // Platform admin gets a clear 400; a lender_admin on a non-lender
            // company they don't own as a lender is denied below.
            if (isPlatformAdmin(req.user)) {
                return res.status(400).json({ success: false, message: 'Lending rules can only be set on lender companies' });
            }
            return res.status(403).json({ success: false, message: 'Access denied: Cannot update this company' });
        }
        if (!canEditLenderSettings(req.user, company)) {
            return res.status(403).json({ success: false, message: 'Access denied: Cannot update this company' });
        }

        const input = (req.body && typeof req.body.settings === 'object' && req.body.settings !== null)
            ? req.body.settings
            : (req.body || {});
        const has = (k) => Object.prototype.hasOwnProperty.call(input, k) && input[k] !== undefined;
        const $set = {};

        if (has('maxLoanAmount')) {
            const v = input.maxLoanAmount;
            if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) {
                return res.status(400).json({ success: false, message: 'maxLoanAmount must be a number greater than 0' });
            }
            $set['settings.maxLoanAmount'] = v;
        }
        if (has('allowMultipleLoans')) {
            if (typeof input.allowMultipleLoans !== 'boolean') {
                return res.status(400).json({ success: false, message: 'allowMultipleLoans must be true or false' });
            }
            $set['settings.allowMultipleLoans'] = input.allowMultipleLoans;
        }
        if (Object.keys($set).length === 0) {
            return res.status(400).json({ success: false, message: 'Provide maxLoanAmount and/or allowMultipleLoans' });
        }

        const before = snapshotLendingRules(company);
        const updated = await Company.findByIdAndUpdate(company._id, { $set }, { returnDocument: 'after' }).select('settings');
        await logAudit({
            req,
            lenderCompany: company._id,
            action: 'company.lending_rules_changed',
            entityType: 'company',
            entityId: company._id,
            before,
            after: snapshotLendingRules(updated)
        });
        res.json({ success: true, data: { settings: updated.settings } });
    } catch (error) {
        console.error('Update lender settings error:', error);
        res.status(500).json({ success: false, message: 'Server error' });
    }
});

// @route   PUT /api/companies/:id/security
// @desc    Turn the two-step sign-in requirement on or off for a lender's staff
// @access  Private (platform_admin only; lender companies only)
router.put('/:id/security', requireAuth, async (req, res) => {
    try {
        if (!isPlatformAdmin(req.user)) {
            return res.status(403).json({ success: false, message: 'Access denied. Insufficient permissions.' });
        }
        if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
            return res.status(404).json({ success: false, message: 'Company not found' });
        }
        const company = await Company.findById(req.params.id).select('type security');
        if (!company) {
            return res.status(404).json({ success: false, message: 'Company not found' });
        }
        if (company.type !== 'lender') {
            return res.status(400).json({ success: false, message: 'This setting applies to lender companies only' });
        }
        const value = req.body && req.body.requireTwoFactor;
        if (typeof value !== 'boolean') {
            return res.status(400).json({ success: false, message: 'requireTwoFactor must be true or false' });
        }
        const before = { requireTwoFactor: !!(company.security && company.security.requireTwoFactor) };
        const updated = await Company.findByIdAndUpdate(
            company._id,
            { $set: { 'security.requireTwoFactor': value } },
            { returnDocument: 'after' }
        ).select('security');
        clearTwoFactorCache(company._id);
        const after = { requireTwoFactor: !!(updated.security && updated.security.requireTwoFactor) };
        if (before.requireTwoFactor !== after.requireTwoFactor) {
            await logAudit({
                req,
                lenderCompany: company._id,
                action: 'company.security_changed',
                entityType: 'company',
                entityId: company._id,
                before,
                after
            });
        }
        res.json({ success: true, data: { security: after } });
    } catch (error) {
        console.error('Update company security error:', error);
        res.status(500).json({ success: false, message: 'Server error' });
    }
});

// @route   PUT /api/companies/:id
// @desc    Update company
// @access  Private (Super user and lender admin for their companies)
router.put('/:id', requireAuth, async (req, res) => {
    try {
        const companyId = req.params.id;
        const company = await Company.findById(companyId);
        
        if (!company) {
            return res.status(404).json({ message: 'Company not found' });
        }

        // Super user can update any company
        if (isPlatformAdmin(req.user)) {
            // Checked explicitly here (rather than relying solely on the schema
            // validator) because Mongoose update validators don't see the rest
            // of the document — `this.type` inside the schema validator isn't
            // reliably populated on a partial findByIdAndUpdate.
            const effectiveType = req.body.type || company.type;
            if (req.body.lendingModel === 'direct' && effectiveType !== 'lender') {
                return res.status(400).json({ message: 'lendingModel: direct is only valid for lender companies' });
            }

            const body = stripSecurity(req.body);
            // All billing changes go through /api/subscriptions so they are audited.
            delete body.subscription;
            Object.keys(body).forEach((k) => { if (k.startsWith('subscription.')) delete body[k]; });
            // Lending rules go through the audited PUT /:id/settings.
            delete body.settings;
            Object.keys(body).forEach((k) => { if (k.startsWith('settings.')) delete body[k]; });
            const updatedCompany = await Company.findByIdAndUpdate(
                companyId,
                body,
                { returnDocument: 'after', runValidators: true }
            );
            res.json(updatedCompany);
        }
        // Lender admin can only update their own lender company or linked corporate companies
        else if (req.user.role === 'lender_admin') {
            if (!canReadCompany(req.user, company)) {
                return res.status(403).json({ message: 'Access denied: Cannot update this company' });
            }

            // Allow-list only (never a deny-list): an own lender company may only
            // edit its profile; linked employer clients get their client-profile
            // fields. Everything else (settings, billing, lendingModel, intake,
            // type, relationships) is platform-managed or has its own route.
            let target;
            if (idsEqual(req.user.company, company._id) && company.type === 'lender') {
                target = 'ownLender';
            } else if (company.type === 'corporate' && idsEqual(company.lenderCompany, req.user.company)) {
                target = 'client';
            } else {
                return res.status(403).json({ message: 'Access denied: Cannot update this company' });
            }

            const built = buildLenderAdminCompanyUpdate(req.body, target);
            if (built.error) {
                return res.status(400).json({ message: built.error });
            }

            const updatedCompany = await Company.findByIdAndUpdate(
                companyId,
                { $set: built.$set },
                { returnDocument: 'after', runValidators: true }
            );
            res.json(updatedCompany);
        }
        // Corporate admin can only update their own company (basic info only)
        else if (req.user.role === 'employer_admin') {
            if (!canReadCompany(req.user, company)) {
                return res.status(403).json({ message: 'Access denied: Cannot update this company' });
            }

            // Only allow updating certain fields
            const allowedFields = ['contactInfo', 'address', 'website', 'description'];
            const updateData = {};
            allowedFields.forEach(field => {
                if (req.body[field]) {
                    updateData[field] = req.body[field];
                }
            });

            const updatedCompany = await Company.findByIdAndUpdate(
                companyId,
                updateData,
                { returnDocument: 'after', runValidators: true }
            );
            res.json(updatedCompany);
        }
        // Other roles cannot update companies
        else {
            return res.status(403).json({ message: 'Access denied: Insufficient permissions' });
        }
    } catch (error) {
        console.error('Company update error:', error);
        res.status(400).json({ message: error.message });
    }
});

// @route   DELETE /api/companies/:id
// @desc    Delete company
// @access  Private (Super user and lender admin for corporate companies only)
router.delete('/:id', requireAuth, async (req, res) => {
    try {
        const companyId = req.params.id;
        const company = await Company.findById(companyId);
        
        if (!company) {
            return res.status(404).json({ message: 'Company not found' });
        }

        // Super user can delete any company
        if (isPlatformAdmin(req.user)) {
            // If deleting a corporate company, remove it from lender's corporateClients
            if (company.type === 'corporate' && company.lenderCompany) {
                await Company.findByIdAndUpdate(
                    company.lenderCompany,
                    { $pull: { corporateClients: companyId } }
                );
            }

            await Company.findByIdAndDelete(companyId);
            res.json({ message: 'Company deleted successfully' });
        }
        // Lender admin can only delete corporate companies linked to their lender
        // (never their own lender company — canReadCompany is deliberately not used
        // here since it treats same-company as accessible, which is correct for
        // reads/updates but would wrongly permit self-deletion here)
        else if (req.user.role === 'lender_admin') {
            if (company.type !== 'corporate' || !idsEqual(company.lenderCompany, req.user.company)) {
                return res.status(403).json({ message: 'Access denied: Cannot delete this company' });
            }

            // Remove from lender's corporateClients array
            await Company.findByIdAndUpdate(
                req.user.company,
                { $pull: { corporateClients: companyId } }
            );

            await Company.findByIdAndDelete(companyId);
            res.json({ message: 'Company deleted successfully' });
        }
        // Other roles cannot delete companies
        else {
            return res.status(403).json({ message: 'Access denied: Insufficient permissions' });
        }
    } catch (error) {
        console.error('Company deletion error:', error);
        res.status(500).json({ message: 'Error deleting company' });
    }
});

module.exports = router;