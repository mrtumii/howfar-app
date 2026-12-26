'use strict';
// VTpass bills adapter (BILLS_PROVIDER=vtpass): airtime, data, electricity (prepaid/postpaid) and cable TV.
// Auth: GET requests send api-key + public-key, POST requests send api-key + secret-key (VTpass docs → Authentication).
// Sandbox: https://sandbox.vtpass.com/api (VTPASS_ENV=sandbox, the default). Live: https://vtpass.com/api.
// request_id must start with the Africa/Lagos time as YYYYMMDDHHII and be unique; we append our bill id.
// Response code "000" means processed: then content.transactions.status is initiated | pending | delivered.
// "099"/"089" mean still processing (requery). Anything unclear is treated as pending and requeried, never refunded blind.
const { client, ProviderError } = require('./http');

const NETWORKS = [['mtn', 'MTN'], ['airtel', 'Airtel'], ['glo', 'Glo'], ['etisalat', '9mobile']];
const DISCOS = [
  ['ikeja-electric', 'Ikeja Electric (IKEDC)'], ['eko-electric', 'Eko Electric (EKEDC)'], ['abuja-electric', 'Abuja Electric (AEDC)'],
  ['kano-electric', 'Kano Electric (KEDCO)'], ['portharcourt-electric', 'Port Harcourt Electric (PHED)'], ['jos-electric', 'Jos Electric (JED)'],
  ['kaduna-electric', 'Kaduna Electric (KAEDCO)'], ['enugu-electric', 'Enugu Electric (EEDC)'], ['ibadan-electric', 'Ibadan Electric (IBEDC)'],
  ['benin-electric', 'Benin Electric (BEDC)'], ['aba-electric', 'Aba Power (APLE)'], ['yola-electric', 'Yola Electric (YEDC)']
];
const TV = [['dstv', 'DStv'], ['gotv', 'GOtv'], ['startimes', 'StarTimes'], ['showmax', 'Showmax']];

// Our item_code packs what VTpass needs: serviceID|variation_code (variation is the meter type for electricity).
const pack = (serviceID, variation = '') => `${serviceID}|${variation}`;
const unpack = (code) => { const [serviceID, variation] = String(code).split('|'); return { serviceID, variation: variation || null }; };

function lagosStamp(d = new Date()) {
  // Africa/Lagos is UTC+1 all year (no DST).
  const t = new Date(d.getTime() + 3600_000);
  const p = (n) => String(n).padStart(2, '0');
  return `${t.getUTCFullYear()}${p(t.getUTCMonth() + 1)}${p(t.getUTCDate())}${p(t.getUTCHours())}${p(t.getUTCMinutes())}`;
}

// https://vtpass.com/documentation/response-codes/ . Codes not listed here or in parse() mean "pending", as VTpass asks.
const REFUSED = new Set(['010', '011', '012', '013', '017', '018', '019', '021', '022', '023', '024', '027', '028', '030', '031', '032', '034', '035', '085', '087']);

class VTpassProvider {
  constructor({ env = process.env, fetchImpl, clock = () => new Date() } = {}) {
    this.name = 'vtpass'; this.env = env; this.clock = clock;
    const base = env.VTPASS_BASE_URL || (env.VTPASS_ENV === 'live' ? 'https://vtpass.com/api' : 'https://sandbox.vtpass.com/api');
    const need = (...k) => { for (const x of k) if (!this.env[x]) throw new ProviderError('vtpass', `${x} is not set`, { retryable: false }); };
    this.get = client('vtpass', { baseUrl: base, fetchImpl, headers: () => { need('VTPASS_API_KEY', 'VTPASS_PUBLIC_KEY'); return { 'api-key': this.env.VTPASS_API_KEY, 'public-key': this.env.VTPASS_PUBLIC_KEY }; } });
    this.post = client('vtpass', { baseUrl: base, fetchImpl, headers: () => { need('VTPASS_API_KEY', 'VTPASS_SECRET_KEY'); return { 'api-key': this.env.VTPASS_API_KEY, 'secret-key': this.env.VTPASS_SECRET_KEY }; } });
    this.requestIds = new Map();     // bill id -> request_id, for requery within this process; also derivable (see requestId)
  }
  // Deterministic per bill so a retry after a crash requeries the same transaction instead of paying twice.
  requestId(ref, createdAt) { return lagosStamp(createdAt ? new Date(createdAt) : this.clock()) + String(ref).replace(/[^A-Za-z0-9]/g, '').slice(-24); }

  async variations(serviceID) {
    const r = await this.get('GET', `/service-variations?serviceID=${encodeURIComponent(serviceID)}`);
    return r.content?.variations || r.content?.varations || [];     // VTpass has shipped both spellings
  }
  async billCatalog(category) {
    if (category === 'airtime') return NETWORKS.map(([s, n]) => ({ biller_code: s, item_code: pack(s), name: `${n} Airtime`, amount: 0, label: 'Phone number', fee: 0 }));
    if (category === 'electricity') return DISCOS.flatMap(([s, n]) => [
      { biller_code: s, item_code: pack(s, 'prepaid'), name: `${n} · Prepaid`, amount: 0, label: 'Meter number', fee: 100_00 },
      { biller_code: s, item_code: pack(s, 'postpaid'), name: `${n} · Postpaid`, amount: 0, label: 'Meter number', fee: 100_00 }]);
    const services = category === 'data' ? NETWORKS.map(([s, n]) => [`${s}-data`, n]) : category === 'tv' ? TV : [];
    const out = [];
    for (const [s, n] of services) {
      try {
        for (const v of await this.variations(s)) {
          const amt = Math.round(Number(v.variation_amount || 0) * 100);
          if (v.fixedPrice === 'Yes' || amt > 0) out.push({ biller_code: s, item_code: pack(s, v.variation_code), name: `${n} ${v.name}`, amount: amt, label: category === 'tv' ? 'Smartcard / IUC number' : 'Phone number', fee: 0 });
        }
      } catch (e) { if (!e.retryable) continue; throw e; }
    }
    return out;
  }
  async validateBill(item, customer) {
    const { serviceID, variation } = unpack(item.item_code);
    const c = String(customer || '').replace(/\s/g, '');
    if (/-data$/.test(serviceID) || serviceID === 'showmax' || NETWORKS.some(([s]) => s === serviceID)) {
      // Phone numbers are not verified by VTpass; check the format and let the network confirm on delivery.
      return /^(\+?234|0)\d{10}$/.test(c) ? { valid: true, customer_name: null, customer: c.replace(/^\+?234/, '0') } : { valid: false, reason: 'Enter a valid phone number' };
    }
    const body = { billersCode: c, serviceID };
    if (variation && /electric/.test(serviceID)) body.type = variation;
    const r = await this.post('POST', '/merchant-verify', body);
    const k = r.content || {};
    if (r.code !== '000' || k.error || k.WrongBillersCode) return { valid: false, reason: k.error || 'Customer not found at biller' };
    return { valid: true, customer_name: k.Customer_Name || k.customer_name || null, customer: c, address: k.Address || null };
  }
  async payBill({ ref, item, customer, amount, phone, createdAt }) {
    const { serviceID, variation } = unpack(item.item_code);
    const request_id = this.requestId(ref, createdAt);
    const isAirtime = NETWORKS.some(([s]) => s === serviceID);
    const body = { request_id, serviceID, amount: amount / 100, phone: String(isAirtime ? customer : phone || customer).replace(/^\+?234/, '0') };
    // For airtime VTpass credits `phone`, so it must be the number the customer typed, not the payer's own.
    if (!isAirtime) { body.billersCode = customer; body.variation_code = variation; }
    if (/^(dstv|gotv|startimes)$/.test(serviceID)) body.subscription_type = 'change';
    let r;
    try { r = await this.post('POST', '/pay', body); }
    catch (e) { if (e.retryable) return { provider_ref: request_id, status: 'pending' }; throw e; }   // timeout: requery later
    return this.parse(r, request_id);
  }
  parse(r, request_id) {
    const tx = r.content?.transactions || {};
    const token = r.purchased_code || r.token || r.mainToken || tx.token || null;
    const units = r.units || r.mainTokenUnits || null;
    const s = String(tx.status || '').toLowerCase();
    if (r.code === '000' && s === 'delivered') return { provider_ref: request_id, status: 'successful', token: token ? String(token).replace(/^Token\s*:\s*/i, '') : null, units: units ? (/kwh/i.test(units) ? String(units) : `${units} kWh`) : null };
    if (r.code === '000' && s === 'failed') return { provider_ref: request_id, status: 'failed' };
    if (['016', '040', '091'].includes(r.code)) return { provider_ref: request_id, status: 'failed' };
    // Refused before anything was bought (bad request, account, IP or product settings). On /pay this refunds the customer;
    // on /requery it describes the requery call itself, so the worker keeps the bill open and asks again.
    if (REFUSED.has(r.code)) throw new ProviderError('vtpass', r.response_description || `VTpass code ${r.code}`, { retryable: false, body: r });
    return { provider_ref: request_id, status: 'pending' };
  }
  async verifyBill(ref) {
    const r = await this.post('POST', '/requery', { request_id: ref });
    if (r.code === '015') return { status: 'not_found' };    // VTpass has no record: refunded by the worker only after 15 minutes
    const p = this.parse(r, ref);
    return { status: p.status, token: p.token || null, units: p.units || null };
  }
}
module.exports = { VTpassProvider, lagosStamp, pack, unpack };
