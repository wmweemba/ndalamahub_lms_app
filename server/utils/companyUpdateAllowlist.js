// Allow-list builder for PUT /api/companies/:id when the caller is a lender_admin.
// Only whitelisted keys are copied, with type checks, into an explicit $set of
// leaf paths, so operator keys ($set, $gt) and dotted paths can never get through.

const OWN_LENDER_FIELDS = ['description', 'contactInfo', 'address', 'logo'];
const CLIENT_FIELDS = ['name', 'registrationNumber', 'taxNumber', 'isActive', 'description', 'contactInfo', 'address', 'logo'];
const STRING_FIELDS = ['name', 'registrationNumber', 'taxNumber', 'description', 'logo'];
const SUBFIELDS = {
  contactInfo: ['email', 'phone', 'website'],
  address: ['street', 'city', 'province', 'postalCode']
};

const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * @param {object} body        req.body
 * @param {'ownLender'|'client'} target
 * @returns {{ error?: string, $set?: object }}
 */
function buildLenderAdminCompanyUpdate(body, target) {
  const allowed = target === 'ownLender' ? OWN_LENDER_FIELDS : CLIENT_FIELDS;
  const $set = {};
  const src = isPlainObject(body) ? body : {};

  for (const key of allowed) {
    if (!has(src, key)) continue;
    const value = src[key];

    if (STRING_FIELDS.includes(key)) {
      if (typeof value !== 'string') return { error: `${key} must be a string` };
      $set[key] = value;
    } else if (key === 'isActive') {
      if (typeof value !== 'boolean') return { error: 'isActive must be a boolean' };
      $set[key] = value;
    } else if (SUBFIELDS[key]) {
      if (!isPlainObject(value)) return { error: `${key} must be an object` };
      for (const sub of SUBFIELDS[key]) {
        if (!has(value, sub)) continue;
        if (typeof value[sub] !== 'string') return { error: `${key}.${sub} must be a string` };
        $set[`${key}.${sub}`] = value[sub];
      }
    }
  }

  if (Object.keys($set).length === 0) {
    return { error: 'No updatable fields provided' };
  }
  return { $set };
}

module.exports = { buildLenderAdminCompanyUpdate, OWN_LENDER_FIELDS, CLIENT_FIELDS, SUBFIELDS };
