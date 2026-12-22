function formatMoney(amount) {
  const n = Number(amount) || 0;
  return `ZMW ${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function formatDate(date) {
  return new Date(date).toLocaleDateString('en-GB', { year: 'numeric', month: 'long', day: 'numeric' });
}

function layout(title, bodyHtml) {
  return `
<!DOCTYPE html>
<html>
  <head><meta charset="utf-8" /><title>${title}</title></head>
  <body style="margin:0;padding:0;background-color:#f4f4f5;font-family:Arial,Helvetica,sans-serif;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#f4f4f5;padding:24px 0;">
      <tr>
        <td align="center">
          <table role="presentation" width="480" cellpadding="0" cellspacing="0" style="background-color:#ffffff;border-radius:8px;overflow:hidden;">
            <tr>
              <td style="background-color:#111827;padding:20px 24px;">
                <span style="color:#ffffff;font-size:18px;font-weight:bold;">NdalamaHub</span>
              </td>
            </tr>
            <tr>
              <td style="padding:24px;color:#1f2937;font-size:14px;line-height:1.6;">
                ${bodyHtml}
              </td>
            </tr>
            <tr>
              <td style="padding:16px 24px;background-color:#f9fafb;color:#9ca3af;font-size:12px;">
                This is an automated message from NdalamaHub. Please do not reply directly to this email.
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

function passwordReset(user, resetUrl) {
  const title = 'Reset your password';
  return {
    subject: 'Reset your NdalamaHub password',
    html: layout(title, `
      <p>Hi ${user.firstName},</p>
      <p>We received a request to reset your NdalamaHub password. This link is valid for 10 minutes.</p>
      <p><a href="${resetUrl}" style="display:inline-block;background-color:#111827;color:#ffffff;padding:10px 20px;border-radius:6px;text-decoration:none;">Reset password</a></p>
      <p>If you didn't request this, you can safely ignore this email.</p>
    `)
  };
}

function accountInvite(user, inviteUrl) {
  return {
    subject: 'Set up your NdalamaHub account',
    html: layout('Set up your account', `
      <p>Hi ${user.firstName},</p>
      <p>An account has been created for you on NdalamaHub. Set your password to get started — this link is valid for 7 days.</p>
      <p><a href="${inviteUrl}" style="display:inline-block;background-color:#111827;color:#ffffff;padding:10px 20px;border-radius:6px;text-decoration:none;">Set your password</a></p>
      <p>If you weren't expecting this, you can safely ignore this email.</p>
    `)
  };
}

function loanApproved(user, loan) {
  return {
    subject: `Loan ${loan.loanNumber} approved`,
    html: layout('Loan approved', `
      <p>Hi ${user.firstName},</p>
      <p>Your loan application <strong>${loan.loanNumber}</strong> for ${formatMoney(loan.amount)} over ${loan.term} ${loan.termUnit || 'months'} has been <strong>approved</strong>.</p>
      <p>You'll receive another notification once the funds are disbursed.</p>
    `)
  };
}

function loanRejected(user, loan, notes) {
  return {
    subject: `Loan ${loan.loanNumber} rejected`,
    html: layout('Loan rejected', `
      <p>Hi ${user.firstName},</p>
      <p>Your loan application <strong>${loan.loanNumber}</strong> for ${formatMoney(loan.amount)} was <strong>not approved</strong>.</p>
      ${notes ? `<p>Reason: ${notes}</p>` : ''}
    `)
  };
}

function loanDisbursed(user, loan) {
  const netDisbursement = loan.netDisbursement !== undefined ? loan.netDisbursement : loan.amount;
  const firstInstallment = loan.repaymentSchedule && loan.repaymentSchedule[0];
  return {
    subject: `Loan ${loan.loanNumber} disbursed`,
    html: layout('Loan disbursed', `
      <p>Hi ${user.firstName},</p>
      <p>Your loan <strong>${loan.loanNumber}</strong> has been disbursed. Net amount: <strong>${formatMoney(netDisbursement)}</strong>.</p>
      ${firstInstallment ? `<p>First payment of ${formatMoney(firstInstallment.amount)} is due on ${formatDate(firstInstallment.dueDate)}.</p>` : ''}
    `)
  };
}

function loanRolledOver(user, loan, rolloverEntry) {
  return {
    subject: `Loan ${loan.loanNumber} balance rolled over`,
    html: layout('Loan rolled over', `
      <p>Hi ${user.firstName},</p>
      <p>Your loan <strong>${loan.loanNumber}</strong> was not fully paid by its due date, so the outstanding balance of ${formatMoney(rolloverEntry.outstandingBefore)} has been rolled over into a new term.</p>
      <p>New amount due: <strong>${formatMoney(rolloverEntry.newTotalDue)}</strong>, due on <strong>${formatDate(rolloverEntry.newDueDate)}</strong>.</p>
      <p>Please contact us if you'd like to make a payment before then.</p>
    `)
  };
}

function paymentReminder(user, loan, installment) {
  return {
    subject: `Upcoming payment due for loan ${loan.loanNumber}`,
    html: layout('Payment reminder', `
      <p>Hi ${user.firstName},</p>
      <p>A payment of <strong>${formatMoney(installment.amount)}</strong> for loan <strong>${loan.loanNumber}</strong> is due on <strong>${formatDate(installment.dueDate)}</strong>.</p>
      <p>Please make sure funds are available to avoid a missed payment.</p>
    `)
  };
}

function paymentOverdue(user, loan, installment) {
  const daysLate = Math.max(0, Math.floor((Date.now() - new Date(installment.dueDate).getTime()) / (24 * 60 * 60 * 1000)));
  return {
    subject: `Payment overdue for loan ${loan.loanNumber}`,
    html: layout('Payment overdue', `
      <p>Hi ${user.firstName},</p>
      <p>A payment of <strong>${formatMoney(installment.amount)}</strong> for loan <strong>${loan.loanNumber}</strong> is now <strong>${daysLate} day${daysLate === 1 ? '' : 's'} overdue</strong>.</p>
      <p>Please make this payment as soon as possible to avoid further arrears action.</p>
    `)
  };
}

function ticketUpdate(user, ticket, message) {
  return {
    subject: `Update on support ticket ${ticket.ticketNumber}`,
    html: layout('Ticket update', `
      <p>Hi ${user.firstName},</p>
      <p>There's an update on your support ticket <strong>${ticket.ticketNumber}</strong> (${ticket.subject}).</p>
      <p>Status: <strong>${ticket.status}</strong></p>
      ${message ? `<p>${message}</p>` : ''}
    `)
  };
}

function ticketCreated({ ticketNumber, subject, category, priority, creatorName, companyName }) {
  return {
    subject: `New ticket ${ticketNumber}: ${subject}`,
    html: layout('New support ticket', `
      <p>A new support ticket was created.</p>
      <p><strong>${ticketNumber}</strong> — ${subject}</p>
      <p>Category: ${category} &nbsp;|&nbsp; Priority: ${priority}</p>
      <p>From: ${creatorName} (${companyName})</p>
    `)
  };
}

const formatNoticeDate = (d) =>
  new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Africa/Lusaka' });

const SUBSCRIPTION_NOTICE_COPY = {
  renewal_upcoming: {
    subject: (company, date) => `${company.name}: your NdalamaHub subscription renews on ${date}`,
    body: (date) => `<p>Your current billing period ends on <strong>${date}</strong>. Payment before then keeps your access uninterrupted. Please contact Nexus support to arrange it.</p>`
  },
  trial_ending: {
    subject: (company, date) => `${company.name}: your NdalamaHub trial ends on ${date}`,
    body: (date) => `<p>Your trial ends on <strong>${date}</strong>. Payment before then keeps your access uninterrupted. Please contact Nexus support to arrange it.</p>`
  },
  trial_ended: {
    subject: (company) => `${company.name}: your NdalamaHub trial has ended`,
    body: () => `<p>Your 30-day trial has ended. You have a 7-day grace period with full access while payment is arranged, after which the account moves to read-only, then locked if unpaid.</p>`
  },
  renewal_due: {
    subject: (company) => `${company.name}: your NdalamaHub subscription is due for renewal`,
    body: () => `<p>Your current billing period has ended. You have a 7-day grace period with full access while payment is arranged, after which the account moves to read-only, then locked if unpaid.</p>`
  },
  read_only: {
    subject: (company) => `${company.name}: NdalamaHub access is now read-only`,
    body: () => `<p>Your grace period has ended without payment. Your account is now <strong>read-only</strong> — you can still view dashboards and reports, but cannot create or modify records. You have 7 more days before full lockout.</p>`
  },
  suspended: {
    subject: (company) => `${company.name}: NdalamaHub access has been suspended`,
    body: () => `<p>Your account is now <strong>suspended</strong> due to non-payment. You can still log in and contact support, but all other functionality is locked until payment is received.</p>`
  }
};

function applicationReceived(adminUser, application, company) {
  return {
    subject: `New website application ${application.reference}`,
    html: layout('New website application', `
      <p>Hi ${adminUser.firstName},</p>
      <p>A new loan application was submitted through ${company.name}'s public intake form.</p>
      <p><strong>${application.reference}</strong> — ${application.applicant.fullName} (${application.applicant.nrc})</p>
      <p>Requested: ${formatMoney(application.loanRequest.amount)} — ${application.loanRequest.purpose}</p>
      <p>Log in to NdalamaHub to review this application.</p>
    `)
  };
}

const escapeHtmlAttr = (s) =>
  String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Self-serve pay line, only for the 7-day reminders and only when the lender has
// enabled self-serve billing. Returns '' otherwise so the email is unchanged.
function selfServePayLine(company, kind) {
  const selfServe = company.subscription?.billing?.selfServeEnabled === true;
  if (!selfServe || (kind !== 'renewal_upcoming' && kind !== 'trial_ending')) return '';
  const href = escapeHtmlAttr(`${process.env.APP_URL}/settings?tab=subscription`);
  return `<p>Pay online in NdalamaHub: <a href="${href}">Settings → Subscription</a></p>`;
}

function subscriptionNotice(adminUser, company, kind) {
  const copy = SUBSCRIPTION_NOTICE_COPY[kind];
  const sub = company.subscription || {};
  const anchor = kind === 'renewal_upcoming' ? sub.currentPeriodEnd : kind === 'trial_ending' ? sub.trialEndsAt : null;
  const date = anchor ? formatNoticeDate(anchor) : '';
  return {
    subject: copy.subject(company, date),
    html: layout('Subscription notice', `
      <p>Hi ${adminUser.firstName},</p>
      ${copy.body(date)}${selfServePayLine(company, kind)}
      <p>Please contact Nexus support if you believe this is in error, or to arrange payment.</p>
    `)
  };
}

// --- Two-factor emails. No link in any of them; the code email is the only one carrying a code. ---
const TWO_FACTOR_METHOD_LABEL = { app: 'authenticator app', email: 'email code', recovery: 'recovery code' };

function twoFactorCode(user, code, lenderName, purpose) {
  const reason = purpose === 'enable'
    ? 'turn on email codes for your account'
    : purpose === 'manage'
      ? 'confirm a change to your two-factor settings'
      : 'sign in to your account';
  const where = lenderName ? `${escapeHtmlAttr(lenderName)} on NdalamaHub` : 'NdalamaHub';
  return {
    subject: 'Your NdalamaHub verification code',
    html: layout('Your verification code', `
      <p>Hi ${user.firstName},</p>
      <p>Use this code to ${reason} at ${where}. It is valid for 10 minutes and works once.</p>
      <p style="font-size:28px;letter-spacing:6px;font-weight:bold;"><strong>${code}</strong></p>
      <p>Never share this code with anyone. NdalamaHub staff will never ask for it. If you did not ask for it, ignore this email and consider changing your password.</p>
    `)
  };
}

function twoFactorMethodChanged(user, method, action) {
  const label = TWO_FACTOR_METHOD_LABEL[method] || 'two-factor method';
  const verb = action === 'enabled' ? 'turned on' : 'turned off';
  return {
    subject: `Two-factor sign-in: ${label} ${verb}`,
    html: layout('Two-factor sign-in changed', `
      <p>Hi ${user.firstName},</p>
      <p>The ${label} was ${verb} for your NdalamaHub account.</p>
      <p>If this was not you, change your password now and tell your administrator.</p>
    `)
  };
}

function twoFactorRecoveryCodeUsed(user, codesLeft) {
  return {
    subject: 'A recovery code was used on your NdalamaHub account',
    html: layout('Recovery code used', `
      <p>Hi ${user.firstName},</p>
      <p>A recovery code was used to sign in to your NdalamaHub account. You have ${codesLeft} recovery code${codesLeft === 1 ? '' : 's'} left.</p>
      <p>If this was not you, change your password now and tell your administrator.</p>
    `)
  };
}

function twoFactorFailedSecondStep(user) {
  return {
    subject: 'A sign-in to your NdalamaHub account used a wrong code',
    html: layout('Wrong sign-in code', `
      <p>Hi ${user.firstName},</p>
      <p>Your password was entered correctly but the sign-in code was wrong. If this wasn't you, change your password now.</p>
    `)
  };
}

function twoFactorRecoveryCodesRegenerated(user) {
  return {
    subject: 'New recovery codes were made for your NdalamaHub account',
    html: layout('New recovery codes', `
      <p>Hi ${user.firstName},</p>
      <p>New recovery codes were made for your NdalamaHub account. Your old recovery codes no longer work.</p>
      <p>If this was not you, change your password now and tell your administrator.</p>
    `)
  };
}

function twoFactorEmailChanged(user) {
  return {
    subject: 'The email address on your NdalamaHub account was changed',
    html: layout('Email address changed', `
      <p>Hi ${user.firstName},</p>
      <p>The email address on your NdalamaHub account was changed, so sign-in codes by email were turned off. Your other two-step sign-in methods are unchanged.</p>
      <p>If this was not you, tell your administrator now.</p>
    `)
  };
}

function twoFactorResetByAdmin(user) {
  return {
    subject: 'Two-step sign-in was reset on your NdalamaHub account',
    html: layout('Two-step sign-in reset', `
      <p>Hi ${user.firstName},</p>
      <p>An administrator reset two-step sign-in on your NdalamaHub account. Your authenticator app, email codes and recovery codes no longer work, and you were signed out everywhere. Your password was not changed.</p>
      <p>You may be asked to set up two-step sign-in again the next time you sign in. If you did not expect this, tell your administrator.</p>
    `)
  };
}

module.exports = {
  passwordReset,
  accountInvite,
  loanApproved,
  loanRejected,
  loanDisbursed,
  loanRolledOver,
  paymentReminder,
  paymentOverdue,
  ticketUpdate,
  ticketCreated,
  applicationReceived,
  subscriptionNotice,
  twoFactorCode,
  twoFactorMethodChanged,
  twoFactorRecoveryCodeUsed,
  twoFactorFailedSecondStep,
  twoFactorRecoveryCodesRegenerated,
  twoFactorEmailChanged,
  twoFactorResetByAdmin
};
