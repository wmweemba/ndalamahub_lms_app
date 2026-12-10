const cron = require('node-cron');
const markOverdueInstallments = require('./markOverdueInstallments');
const sendPaymentReminders = require('./sendPaymentReminders');
const expireSubscriptions = require('./expireSubscriptions');
const rolloverLoans = require('./rolloverLoans');
const reconcileLipilaAttempts = require('./reconcileLipilaAttempts');

function startScheduler() {
  // Daily at 01:00 Zambia time
  cron.schedule('0 1 * * *', async () => {
    try {
      const result = await markOverdueInstallments();
      console.log('[cron] markOverdueInstallments:', result);
    } catch (error) {
      console.error('[cron] markOverdueInstallments failed:', error);
    }
  }, { timezone: 'Africa/Lusaka' });

  // Daily at 08:00 Zambia time
  cron.schedule('0 8 * * *', async () => {
    try {
      const result = await sendPaymentReminders();
      console.log('[cron] sendPaymentReminders:', result);
    } catch (error) {
      console.error('[cron] sendPaymentReminders failed:', error);
    }
  }, { timezone: 'Africa/Lusaka' });

  // Daily at 02:00 Zambia time
  cron.schedule('0 2 * * *', async () => {
    try {
      const result = await expireSubscriptions();
      console.log('[cron] expireSubscriptions:', result);
    } catch (error) {
      console.error('[cron] expireSubscriptions failed:', error);
    }
  }, { timezone: 'Africa/Lusaka' });

  // Daily at 01:30 Zambia time — after markOverdueInstallments (01:00), which
  // provides the in-grace visibility this depends on
  cron.schedule('30 1 * * *', async () => {
    try {
      const result = await rolloverLoans();
      console.log('[cron] rolloverLoans:', result);
    } catch (error) {
      console.error('[cron] rolloverLoans failed:', error);
    }
  }, { timezone: 'Africa/Lusaka' });

  // Every 10 minutes — safety net for Lipila attempts the webhook missed
  cron.schedule('*/10 * * * *', async () => {
    try {
      const result = await reconcileLipilaAttempts();
      console.log('[cron] reconcileLipilaAttempts:', result);
    } catch (error) {
      console.error('[cron] reconcileLipilaAttempts failed:', error);
    }
  }, { timezone: 'Africa/Lusaka' });

  console.log('[cron] scheduler started (markOverdueInstallments daily @ 01:00, rolloverLoans daily @ 01:30, expireSubscriptions daily @ 02:00, sendPaymentReminders daily @ 08:00, reconcileLipilaAttempts every 10 min, Africa/Lusaka)');
}

module.exports = startScheduler;
