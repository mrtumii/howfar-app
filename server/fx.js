'use strict';
// Sandbox FX engine. Mid rates are a reference snapshot (units per 1 USD) with a small, deterministic drift so
// quotes move like a live market. In production, replace `midTable()` with a feed (e.g. a liquidity provider).
const { id, now } = require('./db');
const { MoneyError, assertCurrency, assertAmount, convertMinor, factor } = require('./money');

const USD_BASE = { USD: 1, NGN: 1545.0, GBP: 0.788, EUR: 0.921, CAD: 1.372, GHS: 15.45, KES: 129.3, ZAR: 18.21, XOF: 604.1, AED: 3.6725, INR: 84.12, CNY: 7.21 };
const MAJORS = new Set(['USD', 'GBP', 'EUR', 'CAD', 'AED']);
const QUOTE_TTL_MS = 60_000;

function spreadBps(a, b) {
  // Transparent, low markup: 0.35% between majors, 0.6% for NGN/major corridors, 0.9% otherwise.
  if (a === b) return 0;
  if (MAJORS.has(a) && MAJORS.has(b)) return 35;
  if ((a === 'NGN' && MAJORS.has(b)) || (b === 'NGN' && MAJORS.has(a))) return 60;
  return 90;
}

class FX {
  constructor(db, { frozen = false, requireLive = false } = {}) { this.db = db; this.frozen = frozen; this.requireLive = requireLive; }

  // A live feed (e.g. Flutterwave transfer rates) overrides the reference snapshot for the currencies it covers.
  setLiveMids(table) { this.live = { ...(this.live || {}), ...table }; this.liveAt = now(); }
  midTable(t = now()) {
    if (this.frozen) return { ...USD_BASE };
    if (this.live && t - this.liveAt < 30 * 60_000) return { ...USD_BASE, ...this.live };
    const out = {};
    let i = 0;
    for (const [c, v] of Object.entries(USD_BASE)) {
      // +-0.15% drift with a ~10 minute period, phase-shifted per currency
      out[c] = c === 'USD' ? 1 : v * (1 + 0.0015 * Math.sin(t / 95_000 + i++));
    }
    return out;
  }
  mid(from, to) {
    const m = this.midTable();
    return m[assertCurrency(to)] / m[assertCurrency(from)];
  }
  // Production converts only at rates from a live feed, never at the built-in reference snapshot.
  available(...ccys) {
    if (!this.requireLive) return true;
    return !!this.live && now() - this.liveAt < 30 * 60_000 && ccys.every(c => c === 'USD' || this.live[c]);
  }
  // Customer rate: mid minus spread (customer always gets slightly less of the buy currency).
  rate(from, to) {
    if (from !== to && !this.available(from, to)) throw new MoneyError('fx_unavailable', 'Currency exchange is not available yet', 503);
    const mid = this.mid(from, to);
    const bps = spreadBps(from, to);
    return { mid, rate: mid * (1 - bps / 10_000), spreadBps: bps };
  }

  /** quote({ userId, sell, buy, sellAmount? , buyAmount? }) → locked quote valid for 60s */
  quote({ userId = null, sell, buy, sellAmount, buyAmount }) {
    sell = assertCurrency(sell); buy = assertCurrency(buy);
    if (sell === buy) throw new MoneyError('same_currency', 'Pick two different currencies');
    const { mid, rate, spreadBps: bps } = this.rate(sell, buy);
    if (sellAmount != null) { assertAmount(sellAmount, 'sell_amount'); buyAmount = convertMinor(sellAmount, sell, buy, rate); }
    else if (buyAmount != null) { assertAmount(buyAmount, 'buy_amount'); sellAmount = Math.ceil((buyAmount / factor(buy)) / rate * factor(sell) - 1e-9); }
    else throw new MoneyError('invalid_amount', 'Provide sell_amount or buy_amount');
    if (buyAmount <= 0) throw new MoneyError('invalid_amount', 'Amount too small to convert');
    const q = { id: id('fxq'), user_id: userId, sell_ccy: sell, buy_ccy: buy, sell_amount: sellAmount, buy_amount: buyAmount, mid, rate, spread_bps: bps, expires_at: now() + QUOTE_TTL_MS, created_at: now() };
    this.db.run('INSERT INTO fx_quotes (id, user_id, sell_ccy, buy_ccy, sell_amount, buy_amount, mid, rate, spread_bps, expires_at, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      q.id, q.user_id, sell, buy, sellAmount, buyAmount, mid, rate, bps, q.expires_at, q.created_at);
    return FX.present(q);
  }

  // Marks a quote used. Throws if expired, used, or not owned by the user.
  consume(quoteId, userId) {
    const q = this.db.one('SELECT * FROM fx_quotes WHERE id = ?', quoteId);
    if (!q || (q.user_id && q.user_id !== userId)) throw new MoneyError('quote_not_found', 'FX quote not found', 404);
    if (q.used_at) throw new MoneyError('quote_used', 'This quote has already been used', 409);
    if (q.expires_at < now()) throw new MoneyError('quote_expired', 'Rate lock expired, get a fresh quote', 409);
    this.db.run('UPDATE fx_quotes SET used_at = ? WHERE id = ?', now(), quoteId);
    return q;
  }

  static present(q) {
    return {
      id: q.id, sell_currency: q.sell_ccy, buy_currency: q.buy_ccy, sell_amount: q.sell_amount, buy_amount: q.buy_amount,
      rate: Number(q.rate.toPrecision(8)), mid_rate: Number(q.mid.toPrecision(8)), markup_bps: q.spread_bps,
      expires_at: new Date(q.expires_at).toISOString()
    };
  }
}
module.exports = { FX, USD_BASE, spreadBps };
