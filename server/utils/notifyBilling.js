const { sendEmail } = require('./email');
const { sendTelegramMessage } = require('./telegram');
const { maskMsisdn } = require('./msisdn');

const escapeHtml = (v) => String(v == null ? '' : v)
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

const fmtDate = (d) => {
  const date = new Date(d);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 10);
};

const fmtAmount = (currency, amount) => {
  const n = Number(amount);
  return `${currency || 'ZMW'} ${Number.isFinite(n) ? n.toFixed(2) : amount}`;
};

// Run a notifier so neither a sync throw nor a rejection escapes.
const safe = async (fn) => fn();

/**
 * Owner alert (Telegram + email) and optional payer receipt for an applied Lipila payment.
 * Never throws or rejects. Callers must not await it in the apply path.
 * The raw MSISDN is never accepted here: callers pass maskedMsisdn only.
 */
function notifyLipilaPayment({ companyName, amount, currency, method, interval, accessUntil, maskedMsisdn, flags, reference, payerEmail } = {}) {
  try {
    const amountText = fmtAmount(currency, amount);
    const methodText = method === 'mobile_money' || !method ? 'mobile money' : String(method);
    const until = fmtDate(accessUntil);
    // Defensive: if a caller ever passes a raw number, mask it again.
    const masked = maskedMsisdn && String(maskedMsisdn).startsWith('•••') ? maskedMsisdn : maskMsisdn(maskedMsisdn);
    const flagList = Array.isArray(flags) ? flags.filter(Boolean) : [];

    const tgLines = [
      'Subscription payment received',
      `Lender: ${companyName}`,
      `Amount: ${amountText}`,
      `Method: ${methodText}`,
      `Interval: ${interval}`,
      `Access until: ${until}`,
      `Payer: ${masked}`,
      `Reference: ${reference}`
    ];
    if (flagList.length) tgLines.push(`⚠️ Flags: ${flagList.join(', ')}`);

    const ownerRows = [
      ['Lender', companyName], ['Amount', amountText], ['Method', methodText],
      ['Interval', interval], ['Access until', until], ['Payer', masked], ['Reference', reference]
    ];
    if (flagList.length) ownerRows.push(['⚠️ Flags', flagList.join(', ')]);
    const ownerHtml = `<p>Subscription payment received.</p><ul>${ownerRows
      .map(([k, v]) => `<li><strong>${escapeHtml(k)}:</strong> ${escapeHtml(v)}</li>`).join('')}</ul>`;

    const receiptHtml = `<p>Thank you. We have received your NdalamaHub subscription payment.</p><ul>`
      + `<li><strong>Amount:</strong> ${escapeHtml(amountText)}</li>`
      + `<li><strong>Interval:</strong> ${escapeHtml(interval)}</li>`
      + `<li><strong>Access until:</strong> ${escapeHtml(until)}</li>`
      + `<li><strong>Reference:</strong> ${escapeHtml(reference)}</li></ul>`;

    const tasks = [safe(() => sendTelegramMessage(tgLines.join('\n')))];
    if (process.env.OWNER_ALERT_EMAIL) {
      tasks.push(safe(() => sendEmail({
        to: process.env.OWNER_ALERT_EMAIL,
        subject: `Subscription payment: ${companyName} ${amountText}`,
        html: ownerHtml
      })));
    }
    if (payerEmail) {
      tasks.push(safe(() => sendEmail({
        to: payerEmail,
        subject: 'Payment received — NdalamaHub subscription',
        html: receiptHtml
      })));
    }
    return Promise.allSettled(tasks);
  } catch (err) {
    console.error('[notifyBilling] failed to build notifications', err.message);
    return Promise.allSettled([]);
  }
}

module.exports = { notifyLipilaPayment, escapeHtml };
