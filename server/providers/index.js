'use strict';
// Provider selection is configuration, not code. Sandbox is the default for every capability.
//   PAYMENTS_PROVIDER      = sandbox | flutterwave  (collections, payouts, name enquiry, FX feed, virtual accounts, saved cards)
//   BILLS_PROVIDER         = sandbox | flutterwave | vtpass
//   IDENTITY_PROVIDER      = sandbox | dojah        (BVN/NIN, selfie, CAC business lookup)
//   CREDIT_BUREAU_PROVIDER = sandbox | dojah        (CRC / CreditRegistry / FirstCentral summary for loans)
//   DIRECT_DEBIT_PROVIDER  = sandbox | mono         (bank mandates for loan and Ajo auto-collection)
const { SandboxProvider } = require('./sandbox');
const { FlutterwaveProvider } = require('./flutterwave');
const { DojahProvider } = require('./dojah');
const { VTpassProvider } = require('./vtpass');
const { MonoProvider } = require('./mono');

function buildProviders({ env = process.env, publicUrl, fetchImpl, sandbox } = {}) {
  const sb = sandbox || new SandboxProvider();
  const cache = {};
  const make = { flutterwave: () => new FlutterwaveProvider({ env, fetchImpl, publicUrl }), dojah: () => new DojahProvider({ env, fetchImpl }),
    vtpass: () => new VTpassProvider({ env, fetchImpl }), mono: () => new MonoProvider({ env, fetchImpl, publicUrl }) };
  const pick = (name) => { const v = env[name]; if (!v || v === 'sandbox') return sb; if (!make[v]) throw new Error(`${name}=${v} is not a known provider`); return (cache[v] ||= make[v]()); };
  return {
    payments: pick('PAYMENTS_PROVIDER'), bills: pick('BILLS_PROVIDER'), identity: pick('IDENTITY_PROVIDER'),
    bureau: pick('CREDIT_BUREAU_PROVIDER'), directDebit: pick('DIRECT_DEBIT_PROVIDER'), sandbox: sb
  };
}
// Which env vars each live provider needs (names only, never values).
const REQUIRED = {
  flutterwave: ['FLW_SECRET_KEY', 'FLW_SECRET_HASH'],
  dojah: ['DOJAH_APP_ID', 'DOJAH_SECRET_KEY'],
  vtpass: ['VTPASS_API_KEY', 'VTPASS_PUBLIC_KEY', 'VTPASS_SECRET_KEY'],
  mono: ['MONO_SECRET_KEY', 'MONO_WEBHOOK_SECRET']
};
const SLOTS = ['PAYMENTS_PROVIDER', 'BILLS_PROVIDER', 'IDENTITY_PROVIDER', 'CREDIT_BUREAU_PROVIDER', 'DIRECT_DEBIT_PROVIDER'];
function missingConfig(env = process.env) {
  const out = [];
  for (const k of SLOTS) { const prov = env[k]; if (prov && REQUIRED[prov]) for (const v of REQUIRED[prov]) if (!env[v]) out.push(v); }
  return [...new Set(out)];
}
module.exports = { buildProviders, missingConfig, REQUIRED, SLOTS, SandboxProvider, FlutterwaveProvider, DojahProvider, VTpassProvider, MonoProvider };
