'use strict';
// Dojah identity adapter: NIN / BVN lookup, optional selfie match, and the tier decision inputs.
// Raw identity data is used for matching in memory only and is never returned to callers or stored.
const { client, ProviderError } = require('./http');

const norm = (s) => String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z ]/g, ' ').split(/\s+/).filter(Boolean);
// Nigerian records often reorder names; match the set of name tokens, tolerating a missing middle name.
function nameMatch(first, last, entity) {
  const typed = new Set([...norm(first), ...norm(last)]);
  const record = new Set([...norm(entity.first_name || entity.firstname), ...norm(entity.last_name || entity.lastname || entity.surname), ...norm(entity.middle_name || entity.middlename)]);
  let hit = 0; for (const t of typed) if (record.has(t)) hit++;
  return typed.size > 0 && hit >= Math.min(2, typed.size);
}
function dobMatch(dob, entity) {
  const r = String(entity.date_of_birth || entity.dateOfBirth || entity.birthdate || '');
  if (!dob || !r) return null;
  const d = new Date(r.replace(/^(\d{2})-(\d{2})-(\d{4})$/, '$3-$2-$1'));
  return !isNaN(d) && d.toISOString().slice(0, 10) === new Date(dob).toISOString().slice(0, 10);
}

class DojahProvider {
  constructor({ env = process.env, fetchImpl } = {}) {
    this.name = 'dojah'; this.env = env;
    this.api = client('dojah', {
      baseUrl: env.DOJAH_BASE_URL || (env.DOJAH_ENV === 'production' ? 'https://api.dojah.io' : 'https://sandbox.dojah.io'), fetchImpl,
      headers: () => {
        if (!this.env.DOJAH_APP_ID || !this.env.DOJAH_SECRET_KEY) throw new ProviderError('dojah', 'DOJAH_APP_ID / DOJAH_SECRET_KEY are not set', { retryable: false });
        return { AppId: this.env.DOJAH_APP_ID, Authorization: this.env.DOJAH_SECRET_KEY };
      }
    });
  }
  async identity({ type, value, first_name, last_name, dob, selfie_image }) {
    const accept = Number(this.env.DOJAH_SELFIE_ACCEPT || 90);
    let entity;
    try {
      const r = await this.api('GET', type === 'bvn' ? `/api/v1/kyc/bvn/full?bvn=${value}` : `/api/v1/kyc/nin?nin=${value}`);
      entity = r.entity || {};
    } catch (e) {
      if (e.status === 404 || e.status === 400) return { status: 'rejected', reason: 'not_found' };
      throw e;
    }
    if (entity.watch_listed === true || String(entity.watch_listed).toUpperCase() === 'YES') return { status: 'rejected', reason: 'watch_listed' };
    const names = nameMatch(first_name, last_name, entity); const dobOk = dobMatch(dob, entity);
    let confidence = null;
    if (selfie_image) {
      const r = await this.api('POST', type === 'bvn' ? '/api/v1/kyc/bvn/verify' : '/api/v1/kyc/nin/verify', { [type]: value, selfie_image });
      confidence = Number(r.entity?.selfie_verification?.confidence_value ?? 0);
      if (confidence < 70) return { status: 'rejected', reason: 'selfie_mismatch', confidence };
      if (confidence < accept) return { status: 'review', reason: 'selfie_low_confidence', confidence };
    }
    if (dobOk === false) return { status: 'review', reason: 'dob_mismatch', confidence };
    if (!names) return { status: 'review', reason: 'name_mismatch', confidence };
    return { status: 'verified', confidence, selfie_passed: confidence != null && confidence >= accept };
  }
  // Credit bureau summary across CRC, CreditRegistry and FirstCentral (GET /api/v1/credit_bureau?bvn=).
  // Returns only the decision inputs; the full report is not stored.
  async creditReport({ bvn }) {
    let r;
    try { r = await this.api('GET', `/api/v1/credit_bureau?bvn=${encodeURIComponent(bvn)}`); }
    catch (e) { if (e.status === 404) return { found: false }; throw e; }
    return summariseBureau(r.entity?.score || {});
  }
}
// Each summary field is [{ source, value }]; take the worst (max) across bureaus.
function summariseBureau(score) {
  const max = (k) => Math.max(0, ...((score[k] || []).map(x => Number(x.value) || 0)));
  const nonPerforming = Math.max(0, ...((score.loanPerformance || []).flatMap(b => (b.value || []).map(v => Number(v.noOfNonPerforming) || 0))));
  return {
    found: true,
    active_loans: max('totalNoOfActiveLoans'), delinquent_facilities: max('totalNoOfDelinquentFacilities'), overdue_accounts: max('totalNoOfOverdueAccounts'),
    non_performing: nonPerforming, total_overdue_ngn: Math.round(max('totalOverdue') * 100), monthly_installments_ngn: Math.round(max('totalMonthlyInstallment') * 100),
    max_days_overdue: max('maxNoOfDays'), enquiries_3m: Math.max(0, ...((score.creditEnquiriesSummary || []).map(x => Number(x.value?.Last3MonthCount ?? x.Last3MonthCount) || 0)))
  };
}
// Passive liveness on a single selfie (POST /api/v1/ml/liveness). Blocks printed photos, screens and masks.
DojahProvider.prototype.liveness = async function ({ image }) {
  const r = await this.api('POST', '/api/v1/ml/liveness', { image });
  const face = r.entity?.face || {}, live = r.entity?.liveness || {};
  return { face_detected: face.face_detected === true, multiple_faces: face.multiface_detected === true,
    live: live.liveness_check === true, probability: Number(live.liveness_probability ?? 0) };
};
// ID document check: authenticity/readability (POST /api/v1/document/analysis), then the selfie is matched against
// the photo on the document (POST /api/v1/kyc/photoid/verify). Only decision inputs come back; images are not kept.
DojahProvider.prototype.document = async function ({ document_type, front_image, back_image, selfie_image, first_name, last_name }) {
  let a;
  try {
    a = await this.api('POST', '/api/v1/document/analysis', { input_type: 'base64', imagefrontside: front_image, ...(back_image ? { imagebackside: back_image } : {}), ...(document_type ? { document_type } : {}) });
  } catch (e) { if (e.status === 400 || e.status === 424) return { status: 'rejected', reason: 'document_unreadable' }; throw e; }
  const st = a.entity?.status || {};
  const field = (k) => (a.entity?.text_data || []).find(x => x.field_key === k && Number(x.status) === 1)?.value || null;
  const doc = { valid: Number(st.overall_status) === 1, reason: st.reason || null, name: a.entity?.document_type?.document_name || null,
    country: a.entity?.document_type?.document_country_code || null, number: field('document_number'), dob: field('dob'), expiry: field('expiry_date') };
  let m;
  try { m = await this.api('POST', '/api/v1/kyc/photoid/verify', { photoid_image: front_image, selfie_image, ...(first_name ? { first_name } : {}), ...(last_name ? { last_name } : {}) }); }
  catch (e) { if (e.status === 400) return { status: 'rejected', reason: 'face_not_found', document: doc }; throw e; }
  const s = m.entity?.selfie || {};
  return { document: doc, face_match: s.match === true, face_confidence: Number(s.confidence_value ?? 0), blurry: !!(s.photoId_image_blurry || s.selfie_image_blurry), sunglasses: !!s.sunglasses };
};
// CAC lookup for agent and merchant onboarding (registered business name check).
DojahProvider.prototype.businessLookup = async function ({ rc_number, company_type = 'BUSINESS_NAME' }) {
  try {
    const r = await this.api('GET', `/api/v1/kyc/cac?rc_number=${encodeURIComponent(rc_number)}&company_type=${encodeURIComponent(company_type)}`);
    const e = r.entity || {};
    return { found: true, name: e.company_name || e.name || null, status: e.status || null, registered_on: e.date_of_registration || null };
  } catch (err) { if (err.status === 404 || err.status === 400) return { found: false }; throw err; }
};
module.exports = { DojahProvider, nameMatch, dobMatch, summariseBureau };
