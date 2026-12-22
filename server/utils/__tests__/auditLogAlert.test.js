jest.mock('../telegram', () => ({ sendTelegramMessage: jest.fn(() => new Promise(() => {})) }));
const mongoose = require('mongoose');
const AuditLog = require('../../models/AuditLog');
const { logAudit } = require('../auditLog');

describe('logAudit when the insert fails and Telegram hangs', () => {
  it('returns promptly without waiting for the alert', async () => {
    const createSpy = jest.spyOn(AuditLog, 'create').mockRejectedValue(new Error('insert failed'));
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const start = Date.now();
    const result = await logAudit({
      source: 'system', action: 'loan.approved', entityType: 'loan', entityId: new mongoose.Types.ObjectId()
    });
    expect(result).toBeNull();
    expect(Date.now() - start).toBeLessThan(500);
    expect(require('../telegram').sendTelegramMessage).toHaveBeenCalledTimes(1);
    createSpy.mockRestore();
    errSpy.mockRestore();
  });
});
