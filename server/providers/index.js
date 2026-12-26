'use strict';
// Provider selection is configuration, not code. Sandbox is the default for every capability, except in production,
// where a capability without a live provider is off.
//   PAYMENTS_PROVIDER      = sandbox | flutterwave | paystack  (collections, payouts, name enquiry, FX feed, virtual accounts, saved cards)
//   FUNDING_PROVIDER       = sandbox | flutterwave | paystack  (optional: wallet top-ups only; defaults to PAYMENTS_PROVIDER,
//                            so e.g. Paystack can take card/bank top-ups while Flutterwave keeps payouts and FX)
//   BILLS_PROVIDER         = sandbox | flutterwave | vtpass
//   IDENTITY_PROVIDER      = sandbox | dojah        (BVN/NIN, selfie, CAC business lookup)
//   CREDIT_BUREAU_PROVIDER = sandbox | dojah        (CRC / CreditRegistry / FirstCentral summary for loans)
//   DIRECT_DEBIT_PROVIDER  = sandbox | mono         (bank mandates for loan and Ajo auto-collection)
const { SandboxProvider } = require('./sandbox');
const { FlutterwaveProvider } = require('./flutterwave');
const { DojahProvider } = require('./dojah');
const { VTpassProvider } = require('./vtpass');
const { MonoProvider } = require('./mono');
const { PaystackProvider } = require('./paystack');
const { OffProvider } = require('./off');

function buildProviders({ env = process.env, publicUrl, fetchImpl, sandbox } = {}) {
  const sb = sandbox || (env.STAGE === 'production' ? new OffProvider() : new SandboxProvider());
  const cache = {};
  const make = { flutterwave: () => new FlutterwaveProvider({ env, fetchImpl, publicUrl }), dojah: () => new DojahProvider({ env, fetchImpl }),
    vtpass: () => new VTpassProvider({ env, fetchImpl }), mono: () => new MonoProvider({ env, fetchImpl, publicUrl }), paystack: () => new PaystackProvider({ env, fetchImpl, publicUrl }) };
  const pick = (name) => { const v = env[name]; if (!v || v === 'sandbox') return sb; if (!make[v]) throw new Error(`${name}=${v} is not a known provider`); return (cache[v] ||= make[v]()); };
  const payments = pick('PAYMENTS_PROVIDER');
  const funding = env.FUNDING_PROVIDER ? pick('FUNDING_PROVIDER') : payments;
  return {
    payments, funding, bills: pick('BILLS_PROVIDER'), identity: pick('IDENTITY_PROVIDER'),
    bureau: pick('CREDIT_BUREAU_PROVIDER'), directDebit: pick('DIRECT_DEBIT_PROVIDER'), sandbox: sb,
    // Look up an adapter by name, e.g. to charge a saved card with the provider that issued its token.
    byName: (name) => name === 'sandbox' ? sb : (cache[name] || null)
  };
}
// Which env vars each live provider needs (names only, never values).
const REQUIRED = {
  flutterwave: ['FLW_SECRET_KEY', 'FLW_SECRET_HASH'],
  dojah: ['DOJAH_APP_ID', 'DOJAH_SECRET_KEY'],
  vtpass: ['VTPASS_API_KEY', 'VTPASS_PUBLIC_KEY', 'VTPASS_SECRET_KEY'],
  mono: ['MONO_SECRET_KEY', 'MONO_WEBHOOK_SECRET'],
  // PAYSTACK_PUBLIC_KEY (app SDK) and PAYSTACK_WEBHOOK_SECRET (whsec_, recommended) are optional.
  paystack: ['PAYSTACK_SECRET_KEY'],
  termii: ['TERMII_API_KEY']
};
const SLOTS = ['PAYMENTS_PROVIDER', 'FUNDING_PROVIDER', 'BILLS_PROVIDER', 'IDENTITY_PROVIDER', 'CREDIT_BUREAU_PROVIDER', 'DIRECT_DEBIT_PROVIDER', 'SMS_PROVIDER'];
function missingConfig(env = process.env) {
  const out = [];
  for (const k of SLOTS) { const prov = env[k]; if (prov && REQUIRED[prov]) for (const v of REQUIRED[prov]) if (!env[v]) out.push(v); }
  return [...new Set(out)];
}
module.exports = { buildProviders, missingConfig, REQUIRED, SLOTS, SandboxProvider, FlutterwaveProvider, DojahProvider, VTpassProvider, MonoProvider, PaystackProvider };
