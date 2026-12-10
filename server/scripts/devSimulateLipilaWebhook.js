/**
 * Dev-only simulator for POST /api/webhooks/lipila/subscriptions. Builds a Lipila
 * Collection webhook payload, signs it (Standard Webhooks) with LIPILA_WEBHOOK_SECRET
 * and POSTs it to the local backend. It never calls Lipila and never touches the database.
 *
 * SAFETY: scripts/ ships into the production container, so assume this may be run there
 * by mistake. The guards below run before any network call and must not be bypassed:
 * NODE_ENV!=production, MONGODB_URI host is local or the Atlas dev cluster, the target
 * host is hard-coded to localhost, and a webhook secret must be set.
 */
require('dotenv').config();
const crypto = require('crypto');
const { maskMsisdn } = require('../utils/msisdn');

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (!argv[i].startsWith('--')) continue;
    const key = argv[i].slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) { args[key] = next; i += 1; } else args[key] = true;
  }
  return args;
}

function printHelp() {
  console.log(`
Dev-only simulator for the Lipila subscription-collection webhook.
Posts to http://localhost:<PORT||5000>/api/webhooks/lipila/subscriptions only.
Refuses to run when NODE_ENV=production, or when MONGODB_URI is not a local host or
the Atlas dev cluster (host containing "ndalamahub-prod", dummy data only).

Usage:
  node scripts/devSimulateLipilaWebhook.js --reference <ref> [options]

Options:
  --reference <ref>         Attempt reference to deliver (required)
  --status <s>              Successful | Failed | Pending (default: Successful)
  --payment-type <t>        e.g. AirtelMoney, MtnMoney (default: AirtelMoney)
  --amount <n>              Payload amount (default: 300)
  --repeat <n>              Send the identical delivery n times, same webhook-id (default: 1)
  --bad-signature           Sign with a wrong secret (expect 401)
  --help                    Show this help

Notes:
  - The webhook route confirms a Successful with check-status before applying it. A simulated
    Successful therefore gets 503 from that confirm step unless check-status is mocked or the
    reference really succeeded at Lipila.
  - This tool never calls Lipila and never prints the webhook secret.
`);
}

function dbHost() {
  const uri = process.env.MONGODB_URI || '';
  const m = uri.match(/^mongodb(?:\+srv)?:\/\/(?:[^@/]*@)?([^/?]+)/);
  if (!m) return null;
  return m[1].split(',')[0].replace(/:\d+$/, '').toLowerCase();
}

function assertSafe() {
  if (process.env.NODE_ENV === 'production') throw new Error('Refusing to run: NODE_ENV=production. This script is dev-only.');
  const host = dbHost();
  const isLocal = host === 'localhost' || host === '127.0.0.1';
  const isAtlasDev = !!host && host.includes('ndalamahub-prod');
  if (!isLocal && !isAtlasDev) {
    throw new Error('Refusing to run: MONGODB_URI host is neither local nor the Atlas dev cluster.');
  }
  console.log(`DB host check: ${isLocal ? 'local' : 'Atlas dev cluster'} (allowed)`);
  if (!process.env.LIPILA_WEBHOOK_SECRET) throw new Error('Refusing to run: LIPILA_WEBHOOK_SECRET is not set.');
}

function sign({ id, timestamp, body, secret }) {
  const secretBytes = Buffer.from(String(secret).replace(/^whsec_/, ''), 'base64');
  return `v1,${crypto.createHmac('sha256', secretBytes).update(`${id}.${timestamp}.${body}`).digest('base64')}`;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) return printHelp();

  assertSafe();
  const reference = typeof args.reference === 'string' ? args.reference : null;
  if (!reference) throw new Error('Pass --reference <ref>. See --help.');
  const status = typeof args.status === 'string' ? args.status : 'Successful';
  if (!['Successful', 'Failed', 'Pending'].includes(status)) throw new Error('--status must be Successful, Failed or Pending.');
  const amount = args.amount !== undefined ? Number(args.amount) : 300;
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('--amount must be a positive number.');
  const repeat = args.repeat !== undefined ? Number(args.repeat) : 1;
  if (!Number.isInteger(repeat) || repeat < 1 || repeat > 20) throw new Error('--repeat must be an integer from 1 to 20.');

  const rand = (n = 5) => crypto.randomBytes(n).toString('hex');
  const accountNumber = '260971234567';
  const payload = {
    referenceId: reference,
    currency: 'ZMW',
    amount,
    accountNumber,
    status,
    paymentType: typeof args['payment-type'] === 'string' ? args['payment-type'] : 'AirtelMoney',
    type: 'Collection',
    identifier: `LPLXC-SIM-${rand()}`,
    externalId: status === 'Successful' ? `SIM${rand()}` : '',
    message: status
  };
  const body = JSON.stringify(payload);
  const id = `msg_sim_${rand(6)}`;
  const timestamp = String(Math.floor(Date.now() / 1000));
  const secret = args['bad-signature'] ? `whsec_${crypto.randomBytes(32).toString('base64')}` : process.env.LIPILA_WEBHOOK_SECRET;
  const signature = sign({ id, timestamp, body, secret });

  const url = `http://localhost:${process.env.PORT || 5000}/api/webhooks/lipila/subscriptions`;
  console.log(`POSTing ${repeat} time(s) to ${url}`);
  console.log(`  reference=${reference} status=${status} amount=${amount} msisdn=${maskMsisdn(accountNumber)}${args['bad-signature'] ? ' (bad signature)' : ''}`);

  for (let i = 0; i < repeat; i += 1) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'webhook-id': id, 'webhook-timestamp': timestamp, 'webhook-signature': signature },
      body,
      signal: AbortSignal.timeout(20000)
    });
    console.log(`  delivery ${i + 1}/${repeat} -> HTTP ${res.status}`);
  }
}

main().then(() => process.exit(0)).catch((err) => {
  console.error(`Error: ${err.message}`);
  process.exit(1);
});
