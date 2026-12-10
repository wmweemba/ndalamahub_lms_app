// Zambian mobile numbers per ZICTA's numbering plan (ITU notice 24.XII.2024):
// 9-digit NSN after +260; mobile NDCs are 5x, 7x and 91-99 (90 is premium-rate).
// We validate the RANGE, not an operator list, so a newly launched prefix (e.g. a
// future 055/056) works without a deploy. Lipila expects 260XXXXXXXXX.
const MOBILE_NSN = /^(?:5\d|7\d|9[1-9])\d{7}$/;

function normalizeZambianMsisdn(input) {
  let d = String(input || '').replace(/[\s\-().]/g, '');
  if (d.startsWith('+')) d = d.slice(1);
  if (d.startsWith('00260')) d = d.slice(5);
  else if (d.startsWith('260') && d.length === 12) d = d.slice(3);
  else if (d.startsWith('0') && d.length === 10) d = d.slice(1);
  if (!/^\d{9}$/.test(d) || !MOBILE_NSN.test(d)) return null;
  return `260${d}`;
}

const NETWORKS = {
  95: 'Zamtel', 75: 'Zamtel', 55: 'Zamtel',
  96: 'MTN', 76: 'MTN', 56: 'MTN',
  97: 'Airtel', 77: 'Airtel', 57: 'Airtel',
  98: 'Beeline', 78: 'Beeline', 58: 'Beeline',
};

// Display only; never used for validation.
function networkForMsisdn(m) {
  return NETWORKS[String(m || '').slice(3, 5)] || null;
}

function maskMsisdn(m) {
  return m ? `•••${String(m).slice(-3)}` : '';
}

module.exports = { normalizeZambianMsisdn, networkForMsisdn, maskMsisdn };
