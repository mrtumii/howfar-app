'use strict';
// Real-time transaction risk scoring. Explainable: every point added carries a reason code.
// allow < 60 <= review < 85 <= block. Review holds the money in suspense until an operator decides.
const HIGH_RISK_COUNTRIES = new Set(['KP', 'IR', 'SY', 'CU']);          // sanctioned: always block
const ELEVATED_COUNTRIES = new Set(['MM', 'AF', 'YE', 'VE']);
const SANCTIONS_SANDBOX = ['TEST SANCTIONED', 'OFAC TEST PERSON'];

function normName(s) { return String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z ]/g, '').trim(); }

class Risk {
  constructor(db) { this.db = db; }

  score({ userId, amountUsd, destCountry, beneficiaryName, beneficiaryKey, kind }) {
    const reasons = [];
    let s = 0;
    const add = (pts, code) => { s += pts; reasons.push({ code, points: pts }); };
    const hourAgo = Date.now() - 3600_000;
    const dayAgo = Date.now() - 86400_000;

    if (HIGH_RISK_COUNTRIES.has(destCountry)) add(100, 'sanctioned_country');
    else if (ELEVATED_COUNTRIES.has(destCountry)) add(35, 'elevated_risk_country');

    const n = normName(beneficiaryName);
    if (n && SANCTIONS_SANDBOX.some(x => n.includes(x))) add(100, 'sanctions_screening_hit');

    const recent = this.db.one('SELECT COUNT(*) c FROM transfers WHERE user_id = ? AND created_at > ?', userId, hourAgo).c;
    if (recent >= 10) add(40, 'velocity_1h');
    else if (recent >= 5) add(20, 'velocity_1h_elevated');

    const user = this.db.one('SELECT created_at, tier FROM users WHERE id = ?', userId);
    if (user && user.created_at > dayAgo && amountUsd > 500) add(25, 'new_account_large_amount');

    if (kind !== 'p2p' && beneficiaryKey) {
      const seen = this.db.one("SELECT COUNT(*) c FROM transfers WHERE user_id = ? AND status = 'settled' AND json_extract(beneficiary, '$.key') = ?", userId, beneficiaryKey).c;
      if (!seen) add(10, 'new_beneficiary');
    }
    // Device signals: money leaving soon after a new phone appears is the classic account-takeover pattern,
    // and one phone behind many accounts is the classic mule pattern.
    const dev = this.db.one('SELECT device_hash, first_seen, new_phone_until FROM devices WHERE user_id = ? AND revoked_at IS NULL ORDER BY last_seen DESC LIMIT 1', userId);
    if (dev) {
      const count = this.db.one('SELECT COUNT(*) c FROM devices WHERE user_id = ?', userId).c;
      // new_phone_until = 0: the account's first phone, or a new phone the owner confirmed with a selfie. Not "new" any more.
      if (count > 1 && dev.first_seen > dayAgo && dev.new_phone_until !== 0) add(amountUsd > 200 ? 30 : 15, 'new_device');
      const shared = this.db.one('SELECT COUNT(DISTINCT user_id) c FROM devices WHERE device_hash = ?', dev.device_hash).c;
      if (shared >= 4) add(40, 'device_shared_by_many_accounts');
      else if (shared >= 2) add(15, 'device_shared');
    }
    if (amountUsd > 5000) add(30, 'large_amount');
    else if (amountUsd > 1500) add(15, 'elevated_amount');

    const decision = s >= 85 ? 'block' : s >= 60 ? 'review' : 'allow';
    return { score: Math.min(100, s), decision, reasons };
  }
}
module.exports = { Risk, normName };
