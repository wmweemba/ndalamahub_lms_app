const express = require('express');
const LipilaCollectionAttempt = require('../models/LipilaCollectionAttempt');
const { verifyWebhookSignature, mapLipilaStatus, checkCollectionStatus } = require('../utils/lipilaClient');
const { resolveAttempt } = require('../utils/subscriptionCollection');

const router = express.Router();

// Lipila's signed result callback. Signature is verified over the exact raw
// bytes, so this route parses its own body (express.raw) and is mounted in
// app.js ahead of the JSON parser, sessions and CSRF checks. It never checks
// LIPILA_ENABLED: money that has arrived must always be applied. Responses
// carry no provider text and no MSISDN; logs never print secrets or headers.
router.post('/subscriptions', express.raw({ type: () => true, limit: '100kb' }), async (req, res) => {
  const rawBody = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';

  const verified = verifyWebhookSignature({
    id: req.get('webhook-id'),
    timestamp: req.get('webhook-timestamp'),
    signature: req.get('webhook-signature'),
    rawBody
  });
  if (!verified) {
    console.error('[lipila-webhook] signature verification failed');
    return res.status(401).json({ error: 'Invalid signature' });
  }

  let payload;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return res.status(400).json({ error: 'Invalid body' });
  }
  if (!payload || typeof payload !== 'object' || payload.type !== 'Collection') {
    return res.status(200).json({ received: true, ignored: true });
  }

  try {
    const reference = typeof payload.referenceId === 'string' ? payload.referenceId : '';
    const attempt = reference ? await LipilaCollectionAttempt.findOne({ reference }) : null;
    if (!attempt) {
      console.warn('[lipila-webhook] unknown reference, ignoring');
      return res.status(200).json({ received: true, ignored: true });
    }

    const mapped = mapLipilaStatus(payload.status);
    if (mapped === 'pending') return res.status(200).json({ received: true });

    if (mapped === 'failed') {
      await resolveAttempt(attempt._id, {
        status: 'failed',
        amount: payload.amount,
        externalId: payload.externalId || null,
        identifier: payload.identifier,
        message: payload.message,
        raw: payload
      });
      return res.status(200).json({ received: true });
    }

    // The webhook secret is merchant-wide, so never apply money on the
    // payload alone: confirm with Lipila using this wallet's own key.
    const confirmed = await checkCollectionStatus({ reference: attempt.reference });
    if (confirmed && confirmed.status === 'success') {
      await resolveAttempt(attempt._id, {
        status: 'success',
        amount: confirmed.amount != null ? confirmed.amount : payload.amount,
        externalId: confirmed.externalId || payload.externalId || null,
        identifier: confirmed.identifier || payload.identifier,
        message: confirmed.message || payload.message,
        raw: confirmed.raw || payload
      });
      return res.status(200).json({ received: true });
    }
    if (confirmed && confirmed.status === 'failed') {
      await resolveAttempt(attempt._id, {
        status: 'failed',
        amount: payload.amount,
        externalId: payload.externalId || null,
        identifier: confirmed.identifier || payload.identifier,
        message: confirmed.message || payload.message,
        raw: confirmed.raw || payload
      });
      return res.status(200).json({ received: true });
    }

    // Pending/unknown: never apply an unconfirmed success; ask Lipila to retry.
    console.warn('[lipila-webhook] success not yet confirmed by provider; requesting retry');
    return res.status(503).json({ error: 'Not yet confirmed' });
  } catch (err) {
    console.error('[lipila-webhook] processing failed:', err.message);
    return res.status(500).json({ error: 'Internal error' });
  }
});

module.exports = router;
