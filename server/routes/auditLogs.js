const express = require('express');
const mongoose = require('mongoose');
const ExcelJS = require('exceljs');
const AuditLog = require('../models/AuditLog');
const Loan = require('../models/Loan');
const { authorize } = require('../middleware/auth');
const { mergeFilters, canReadLoan, auditScopeFilter } = require('../utils/tenantScope');

const router = express.Router();

const MAX_EXPORT_ROWS = 10000;
const MAX_LOAN_HISTORY = 200;
const LUSAKA_OFFSET = '+02:00'; // Africa/Lusaka has no daylight saving
const ENTITY_TYPES = AuditLog.schema.path('entityType').enumValues;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const isId = (v) => typeof v === 'string' && mongoose.Types.ObjectId.isValid(v) && /^[a-f\d]{24}$/i.test(v);

const parseDay = (value, endOfDay) => {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return null;
  const d = new Date(`${value}${endOfDay ? 'T23:59:59.999' : 'T00:00:00.000'}${LUSAKA_OFFSET}`);
  if (Number.isNaN(d.getTime())) return null;
  // Round trip: reject impossible days such as 2026-02-31 that Date would roll over
  const [y, m, day] = value.split('-').map(Number);
  const check = new Date(Date.UTC(y, m - 1, day));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== day) return null;
  return d;
};

/** Build a filter from the query string. Returns { filter } or { error }. */
function buildFilter(req) {
  const q = req.query;
  const filter = {};

  if (q.action !== undefined) {
    if (typeof q.action !== 'string' || !AuditLog.ACTIONS.includes(q.action)) return { error: 'Invalid action' };
    filter.action = q.action;
  }
  if (q.entityType !== undefined) {
    if (typeof q.entityType !== 'string' || !ENTITY_TYPES.includes(q.entityType)) return { error: 'Invalid entityType' };
    filter.entityType = q.entityType;
  }
  if (q.loan !== undefined) {
    if (!isId(q.loan)) return { error: 'Invalid loan id' };
    filter.loan = q.loan;
  }
  if (q.performedBy !== undefined) {
    if (!isId(q.performedBy)) return { error: 'Invalid performedBy id' };
    filter.performedBy = q.performedBy;
  }
  if (q.lenderCompany !== undefined && req.user.role === 'platform_admin') {
    if (!isId(q.lenderCompany)) return { error: 'Invalid lenderCompany id' };
    filter.lenderCompany = q.lenderCompany;
  }

  const range = {};
  if (q.from !== undefined) {
    const d = parseDay(q.from, false);
    if (!d) return { error: 'Invalid from date. Use YYYY-MM-DD.' };
    range.$gte = d;
  }
  if (q.to !== undefined) {
    const d = parseDay(q.to, true);
    if (!d) return { error: 'Invalid to date. Use YYYY-MM-DD.' };
    range.$lte = d;
  }
  if (range.$gte && range.$lte && range.$gte > range.$lte) return { error: 'from must not be after to' };
  if (Object.keys(range).length) filter.createdAt = range;

  return { filter: mergeFilters(filter, auditScopeFilter(req.user)) };
}

const personName = (p) => {
  if (!p) return '';
  const full = [p.firstName, p.lastName].filter(Boolean).join(' ');
  return full || p.username || '';
};

// @route   GET /api/audit-logs
// @access  lender_admin (own lender), platform_admin (all)
router.get('/', authorize('lender_admin'), async (req, res) => {
  try {
    const built = buildFilter(req);
    if (built.error) return res.status(400).json({ success: false, message: built.error });

    const pageRaw = req.query.page === undefined ? 1 : Number(req.query.page);
    const limitRaw = req.query.limit === undefined ? 25 : Number(req.query.limit);
    if (!Number.isInteger(pageRaw) || pageRaw < 1) {
      return res.status(400).json({ success: false, message: 'Invalid page' });
    }
    if (!Number.isInteger(limitRaw) || limitRaw < 1) {
      return res.status(400).json({ success: false, message: 'Invalid limit' });
    }
    const page = pageRaw;
    const limit = Math.min(limitRaw, 100);

    const [entries, total] = await Promise.all([
      AuditLog.find(built.filter)
        .sort({ createdAt: -1, _id: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .populate('performedBy', 'firstName lastName username')
        .populate('loan', 'loanNumber')
        .lean(),
      AuditLog.countDocuments(built.filter)
    ]);

    res.json({
      success: true,
      data: { entries, page, limit, total, totalPages: Math.ceil(total / limit) }
    });
  } catch (error) {
    console.error('Audit log list error:', error);
    res.status(500).json({ success: false, message: 'Failed to load audit log' });
  }
});

// @route   GET /api/audit-logs/export
// @access  same as list. Declared before any /:id style route.
router.get('/export', authorize('lender_admin'), async (req, res) => {
  try {
    const built = buildFilter(req);
    if (built.error) return res.status(400).json({ success: false, message: built.error });

    const total = await AuditLog.countDocuments(built.filter);
    if (total > MAX_EXPORT_ROWS) {
      return res.status(400).json({
        success: false,
        message: `Too many entries to export (${total}). Choose a shorter date range (limit ${MAX_EXPORT_ROWS}).`
      });
    }

    const rows = await AuditLog.find(built.filter)
      .sort({ createdAt: -1, _id: -1 })
      .limit(MAX_EXPORT_ROWS)
      .populate('performedBy', 'firstName lastName username')
      .populate('loan', 'loanNumber')
      .lean();

    const fmt = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Africa/Lusaka',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
    });
    const json = (v) => (v === null || v === undefined ? '' : JSON.stringify(v));

    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Audit log');
    sheet.columns = [
      { header: 'Date and time (Africa/Lusaka)', key: 'when', width: 22 },
      { header: 'Person', key: 'person', width: 24 },
      { header: 'Role', key: 'role', width: 16 },
      { header: 'Action', key: 'action', width: 28 },
      { header: 'Record', key: 'record', width: 22 },
      { header: 'Changed fields', key: 'fields', width: 28 },
      { header: 'Note added', key: 'noteAdded', width: 14 },
      { header: 'Before', key: 'before', width: 40 },
      { header: 'After', key: 'after', width: 40 }
    ];
    sheet.getRow(1).font = { bold: true };

    for (const r of rows) {
      sheet.addRow({
        when: fmt.format(new Date(r.createdAt)),
        person: r.source === 'system' ? 'System' : personName(r.performedBy),
        role: r.performedByRole || '',
        action: r.action,
        record: r.loan && r.loan.loanNumber ? `${r.entityType} (loan ${r.loan.loanNumber})` : `${r.entityType} ${r.entityId}`,
        fields: (r.changedFields || []).join(', '),
        noteAdded: r.meta && r.meta.noteAdded ? 'Yes' : '',
        before: json(r.before),
        after: json(r.after)
      });
    }

    const filename = `audit-log-${new Date().toISOString().split('T')[0]}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    await workbook.xlsx.write(res);
    res.end();
  } catch (error) {
    console.error('Audit log export error:', error);
    if (!res.headersSent) {
      res.status(500).json({ success: false, message: 'Failed to export audit log' });
    } else {
      res.end();
    }
  }
});

// @route   GET /api/audit-logs/loan/:loanId
// @access  lender_admin, lender_officer who can read the loan
router.get('/loan/:loanId', authorize('lender_admin', 'lender_officer'), async (req, res) => {
  try {
    if (!isId(req.params.loanId)) {
      return res.status(400).json({ success: false, message: 'Invalid loan id' });
    }
    const loan = await Loan.findById(req.params.loanId).select('lenderCompany company applicant');
    if (!loan) return res.status(404).json({ success: false, message: 'Loan not found' });
    if (!canReadLoan(req.user, loan)) {
      return res.status(403).json({ success: false, message: 'Access denied to this loan' });
    }

    const entries = await AuditLog.find({ loan: loan._id })
      .sort({ createdAt: -1, _id: -1 })
      .limit(MAX_LOAN_HISTORY)
      .populate('performedBy', 'firstName lastName username')
      .lean();

    res.json({ success: true, data: { entries } });
  } catch (error) {
    console.error('Loan audit history error:', error);
    res.status(500).json({ success: false, message: 'Failed to load loan history' });
  }
});

module.exports = router;
