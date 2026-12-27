'use strict';
// Users, authentication (OTP + session + PIN), identity/KYC tiers and limits.
const crypto = require('node:crypto');
const { id, now } = require('./db');
const { MoneyError, CURRENCIES, factor, format } = require('./money');

const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const SESSION_TTL = 30 * 24 * 3600_000;
const OTP_TTL = 5 * 60_000;
// Seeded demo accounts (server/seed.js). 0800 numbers are toll-free lines, so no real phone can own one.
const DEMO_IDENTIFIER = /^\+2348000000\d{3}$|@example\.com$/;

// CBN tiered KYC (NGN minor units). Non-NGN activity is converted at mid rate before checking.
const TIERS = {
  1: { label: 'Tier 1 · phone verified', daily: 50_000_00, single: 50_000_00, balance: 300_000_00, international: false, multiCurrency: false },
  2: { label: 'Tier 2 · BVN/NIN matched', daily: 200_000_00, single: 200_000_00, balance: 500_000_00, international: true, multiCurrency: true },
  3: { label: 'Tier 3 · ID + liveness', daily: 5_000_000_00, single: 1_000_000_00, balance: null, international: true, multiCurrency: true }
};

function normaliseIdentifier(raw) {
  const s = String(raw || '').trim();
  if (s.includes('@')) {
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s)) throw new MoneyError('invalid_identifier', 'Enter a valid email address');
    return { kind: 'email', value: s.toLowerCase() };
  }
  let d = s.replace(/[^\d+]/g, '');
  if (d.startsWith('+')) d = d.slice(1);
  if (d.startsWith('0') && d.length === 11) d = '234' + d.slice(1);
  if (/^[789]\d{9}$/.test(d)) d = '234' + d;
  if (!/^\d{10,15}$/.test(d)) throw new MoneyError('invalid_identifier', 'Enter a valid phone number');
  return { kind: 'phone', value: '+' + d };
}

class Core {
  constructor(ctx) { this.ctx = ctx; this.db = ctx.db; }

  // Texts go only to real customers in the countries we serve, never to the demo accounts.
  canText(u) { return !!u.phone && !(this.ctx.config.sandbox && DEMO_IDENTIFIER.test(u.phone)) && this.ctx.config.smsPrefixes.some(p => u.phone.startsWith('+' + p)); }

  // ---------- OTP ----------
  async requestOtp(identifier) {
    const { kind, value } = normaliseIdentifier(identifier);
    const t = now();
    const prev = this.db.one('SELECT * FROM otps WHERE identifier = ?', value);
    if (prev && prev.window_start && t - prev.window_start < 10 * 60_000 && prev.sent_count >= 5) {
      throw new MoneyError('rate_limited', 'Too many codes requested. Try again in a few minutes.', 429);
    }
    // Sandbox uses a fixed code so testers and store reviewers can sign in. Production sends a random code by SMS/email.
    const real = this.ctx.config.smsOtp && !(this.ctx.config.sandbox && DEMO_IDENTIFIER.test(value));
    if (real && kind !== 'phone') throw new MoneyError('phone_required', 'Sign in with your phone number. Codes by email are not available yet.');
    if (real && !this.ctx.config.smsPrefixes.some(p => value.startsWith('+' + p))) throw new MoneyError('country_unavailable', 'Sign-in codes are not available for this country yet', 403);
    const code = !real ? this.ctx.config.otpSandboxCode : String(crypto.randomInt(0, 1e6)).padStart(6, '0');
    const windowStart = prev && t - prev.window_start < 10 * 60_000 ? prev.window_start : t;
    const sent = prev && windowStart === prev.window_start ? prev.sent_count + 1 : 1;
    this.db.run('INSERT OR REPLACE INTO otps (identifier, code_hash, expires_at, attempts, sent_count, window_start) VALUES (?,?,?,?,?,?)',
      value, sha256(value + ':' + code), t + OTP_TTL, 0, sent, windowStart);
    if (real) {
      try { await this.ctx.notifier.sendOtp(kind, value, code); }
      catch (e) { this.ctx.log('otp send failed', e.message); throw new MoneyError('otp_send_failed', 'We could not send your code. Try again.', 503); }
    }
    return { channel: kind, destination: kind === 'phone' ? value.replace(/(\+\d{3})\d+(\d{4})/, '$1 ••• $2') : value.replace(/^(.{2}).*(@.*)$/, '$1••••$2'), expires_in: OTP_TTL / 1000, sandbox_hint: !real ? 'Sandbox code is ' + code : undefined };
  }

  verifyOtp(identifier, code, profile = {}, device = null) {
    const { kind, value } = normaliseIdentifier(identifier);
    const row = this.db.one('SELECT * FROM otps WHERE identifier = ?', value);
    if (!row || row.expires_at < now()) throw new MoneyError('otp_expired', 'That code has expired. Request a new one.', 401);
    if (row.attempts >= 5) throw new MoneyError('otp_locked', 'Too many wrong codes. Request a new one.', 429);
    const ok = crypto.timingSafeEqual(Buffer.from(row.code_hash), Buffer.from(sha256(value + ':' + String(code))));
    if (!ok) { this.db.run('UPDATE otps SET attempts = attempts + 1 WHERE identifier = ?', value); throw new MoneyError('otp_invalid', 'Wrong code', 401); }
    this.db.run('DELETE FROM otps WHERE identifier = ?', value);

    let user = this.db.one(`SELECT * FROM users WHERE ${kind} = ?`, value);
    let isNew = false;
    if (!user) {
      isNew = true;
      user = this.createUser({ [kind]: value, name: profile.name });
    }
    const dev = this.registerDevice(user, device);
    const token = 'hf_sess_' + crypto.randomBytes(32).toString('base64url');
    this.db.run('INSERT INTO sessions (token_hash, user_id, expires_at, device_hash) VALUES (?,?,?,?)', sha256(token), user.id, now() + SESSION_TTL, dev?.device_hash || null);
    return { token, is_new: isNew, user: this.presentUser(user), new_device: !!dev?.is_new, new_phone: dev?.new_phone_until > now() ? this.newPhoneInfo(user, dev) : null };
  }

  createUser({ phone = null, email = null, name = null, handle = null, tier = 1, country = 'NG' }) {
    const uid = id('usr');
    const base = (handle || (name || 'howfar').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12) || 'user');
    let h = base, n = 0;
    while (this.db.one('SELECT 1 FROM users WHERE handle = ?', h)) h = base + (++n + crypto.randomInt(10, 99));
    this.db.run('INSERT INTO users (id, phone, email, name, handle, tier, country, created_at) VALUES (?,?,?,?,?,?,?,?)', uid, phone, email, name, h, tier, country, now());
    this.ctx.ledger.wallet(uid, 'NGN');
    return this.db.one('SELECT * FROM users WHERE id = ?', uid);
  }

  // A session started on a device only works from that device: a stolen token replayed elsewhere is refused.
  authenticate(token, device = null) {
    if (!token || !token.startsWith('hf_sess_')) return null;
    const s = this.db.one('SELECT * FROM sessions WHERE token_hash = ?', sha256(token));
    if (!s || s.expires_at < now()) return null;
    if (s.device_hash) {
      if (!device || this.deviceHash(device) !== s.device_hash) { this.audit(s.user_id, 'session.device_mismatch', null, {}); return null; }
      const d = this.db.one('SELECT * FROM devices WHERE device_hash = ? AND user_id = ?', s.device_hash, s.user_id);
      if (!d || d.revoked_at) return null;
      if (now() - (d.last_seen || 0) > 60_000) this.db.run('UPDATE devices SET last_seen = ? WHERE id = ?', now(), d.id);
    }
    const u = this.db.one('SELECT * FROM users WHERE id = ?', s.user_id);
    if (u) u._device_hash = s.device_hash || null;
    if (u && s.device_hash) { const d = this.db.one('SELECT first_seen, new_phone_until FROM devices WHERE device_hash = ? AND user_id = ?', s.device_hash, s.user_id); if (d?.new_phone_until > now()) u._new_phone = { since: d.first_seen, until: d.new_phone_until }; }
    return u;
  }

  // ---------- Devices. The app sends a random install id (X-Howfar-Device); only its peppered hash is stored. ----------
  deviceHash(device) { return sha256('dev|' + String(device) + '|' + this.ctx.config.identityPepper); }
  registerDevice(user, device, label = null) {
    if (!device) return null;
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(String(device))) throw new MoneyError('invalid_device', 'Device id must be 16 to 128 letters, digits, - or _');
    const h = this.deviceHash(device);
    const d = this.db.one('SELECT * FROM devices WHERE device_hash = ? AND user_id = ?', h, user.id);
    if (d) {
      if (d.revoked_at) throw new MoneyError('device_revoked', 'This phone was signed out of your account. Sign in on your newer phone, then go to Profile, Get help, and a person will restore this one.', 403);
      this.db.run('UPDATE devices SET last_seen = ? WHERE id = ?', now(), d.id);
      return { device_hash: h, is_new: false, new_phone_until: d.new_phone_until };
    }
    const others = this.db.one('SELECT COUNT(DISTINCT user_id) c FROM devices WHERE device_hash = ? AND user_id != ?', h, user.id).c;
    // complaints.md #4: a new phone works straight away, up to a small stated limit, until the owner confirms it with a
    // selfie (full limits at once) or the cooling period ends. A SIM-swapper with the OTP alone can only move that much.
    const known = this.db.one('SELECT COUNT(*) c FROM devices WHERE user_id = ?', user.id).c;
    const until = known > 0 ? now() + this.newPhoneHours() * 3600_000 : 0;
    this.db.run('INSERT INTO devices (id, device_hash, user_id, label, first_seen, last_seen, new_phone_until) VALUES (?,?,?,?,?,?,?)', id('dev'), h, user.id, label, now(), now(), until);
    this.audit(user.id, 'device.new', null, { shared_with_accounts: others });
    if (known > 0 && this.ctx.config.features.wallet === false) this.notify(user.id, 'security', 'New phone signed in', 'Your Howfar account was just opened on a new phone. If this was not you, tap Get help now.', null);
    else if (known > 0) this.notify(user.id, 'security', 'New phone signed in', `Your Howfar account was just opened on a new phone. Until you confirm it with a selfie it can send up to ${format(this.newPhoneLimit(), 'NGN')}. If this was not you, tap Get help now.`, null);
    return { device_hash: h, is_new: true, new_phone_until: until, first_seen: now() };
  }
  devices(user) {
    return this.db.all('SELECT id, label, first_seen, last_seen, revoked_at, device_hash FROM devices WHERE user_id = ? ORDER BY last_seen DESC', user.id)
      .map(d => ({ id: d.id, label: d.label, current: d.device_hash === user._device_hash, first_seen: new Date(d.first_seen).toISOString(), last_seen: new Date(d.last_seen).toISOString(), revoked: !!d.revoked_at }));
  }
  newPhoneHours() { return Number(this.ctx.config.newPhoneHours ?? 24); }
  newPhoneLimit() { return Number(this.ctx.config.newPhoneLimitNgn ?? 20_000_00); }
  newPhoneInfo(user, dev) {
    const since = dev.first_seen ?? dev.since, until = dev.new_phone_until ?? dev.until;
    const used = this.spentSinceNgn(user.id, since);
    const u = this.db.one('SELECT identity_hash FROM users WHERE id = ?', user.id);
    return { limit_ngn: this.newPhoneLimit(), used_ngn: used, remaining_ngn: Math.max(0, this.newPhoneLimit() - used), until: new Date(until).toISOString(), can_confirm: !!u?.identity_hash };
  }

  // The owner proves it is them: the BVN/NIN already on the account, a live selfie, and a face match against the photo
  // behind that BVN/NIN. Used to confirm a new phone, reset a forgotten PIN, and release account-takeover holds.
  async faceMatchOwner(user, { type, value, selfie_image } = {}, purpose) {
    const u = this.db.one('SELECT * FROM users WHERE id = ?', user.id);
    if (!u.identity_hash) throw new MoneyError('no_identity', 'Your account has no BVN or NIN linked yet, so a person needs to check this. Tap Get help.', 403);
    if (!['nin', 'bvn'].includes(type)) throw new MoneyError('invalid_type', 'Choose BVN or NIN');
    const v = String(value || '').replace(/\D/g, '');
    if (v.length !== 11) throw new MoneyError('invalid_identity', `${type.toUpperCase()} is 11 digits`);
    if (!selfie_image) throw new MoneyError('invalid_selfie', 'Take a live selfie');
    this.kycAttempt(user);
    const fail = (reason, msg) => { this.audit(user.id, 'identity.verify', purpose, { status: 'rejected', reason }); throw new MoneyError('face_check_failed', msg, 403); };
    if (sha256(type + '|' + v + '|' + this.ctx.config.identityPepper) !== u.identity_hash) fail('identity_mismatch', 'That does not match the BVN or NIN on your account.');
    const live = await this.checkLiveness(user, selfie_image);
    if (live.decision !== 'passed') fail('liveness_' + live.decision, 'We could not confirm a live selfie. Try again in good light, facing the camera.');
    let r;
    try { r = await this.ctx.providers.identity.identity({ type, value: v, selfie: true, selfie_image: String(selfie_image).replace(/^data:image\/\w+;base64,/, '') }); }
    catch (e) { throw new MoneyError('identity_unavailable', 'Face check is unavailable right now. Try again in a few minutes.', 503); }
    if (r.status !== 'verified' || r.selfie_passed === false || (r.confidence != null && r.confidence < 80)) fail('face_mismatch', 'Your selfie did not match the photo on your ID.');
    this.audit(user.id, 'identity.verify', purpose, { status: 'verified', confidence: r.confidence ?? null, liveness: live.probability });
    return true;
  }

  // "New phone, same number": confirm this phone with a selfie. Full limits at once, every other phone is signed out,
  // and an SMS goes to the number on file. If the PIN is forgotten, the same face check sets a new one.
  async confirmNewPhone(user, { type, value, selfie_image, pin, new_pin } = {}) {
    if (!user._device_hash) throw new MoneyError('device_required', 'Update the Howfar app to do this', 400);
    const d = this.db.one('SELECT * FROM devices WHERE device_hash = ? AND user_id = ?', user._device_hash, user.id);
    if (new_pin != null) {
      if (!/^\d{4,6}$/.test(String(new_pin))) throw new MoneyError('invalid_pin', 'PIN must be 4 to 6 digits');
      if (/^(\d)\1+$/.test(new_pin) || '0123456789'.includes(new_pin) || '9876543210'.includes(new_pin)) throw new MoneyError('weak_pin', 'Pick a PIN that is harder to guess');
    } else this.checkPin(user, pin);
    await this.faceMatchOwner(user, { type, value, selfie_image }, new_pin != null ? 'pin_reset' : 'new_phone');
    if (new_pin != null) this.setPin(user, String(new_pin), null, { faceVerified: true });
    this.db.run('UPDATE devices SET new_phone_until = 0 WHERE id = ?', d.id);
    const others = this.db.all('SELECT id, device_hash FROM devices WHERE user_id = ? AND id != ? AND revoked_at IS NULL', user.id, d.id);
    for (const o of others) { this.db.run('UPDATE devices SET revoked_at = ? WHERE id = ?', now(), o.id); this.db.run('DELETE FROM sessions WHERE user_id = ? AND device_hash = ?', user.id, o.device_hash); }
    this.audit(user.id, 'device.confirmed', d.id, { signed_out: others.length, pin_reset: new_pin != null });
    const msg = `Your Howfar account is now on a new phone${new_pin != null ? ' with a new PIN' : ''}.${others.length ? ` ${others.length === 1 ? 'Your old phone was' : others.length + ' other phones were'} signed out.` : ''} Not you? Open Howfar and tap Get help.`;
    this.notify(user.id, 'security', 'New phone confirmed', msg, null);
    const u = this.db.one('SELECT phone FROM users WHERE id = ?', user.id);
    if (u.phone && this.ctx.notifier.sendText) this.ctx.notifier.sendText(u.phone, msg).catch(e => this.ctx.log('security sms failed', e.message));
    return { ok: true, signed_out: others.length, pin_reset: new_pin != null, limits: this.limits(this.db.one('SELECT * FROM users WHERE id = ?', user.id)) };
  }

  revokeDevice(user, deviceId, pin) {
    this.checkPin(user, pin);
    const d = this.db.one('SELECT * FROM devices WHERE id = ? AND user_id = ?', deviceId, user.id);
    if (!d) throw new MoneyError('not_found', 'Device not found', 404);
    if (d.device_hash === user._device_hash) throw new MoneyError('current_device', 'You cannot remove the device you are using', 409);
    this.db.run('UPDATE devices SET revoked_at = ? WHERE id = ?', now(), d.id);
    this.db.run('DELETE FROM sessions WHERE user_id = ? AND device_hash = ?', user.id, d.device_hash);
    this.audit(user.id, 'device.revoked', d.id, {});
    return { ok: true };
  }

  logout(token) { this.db.run('DELETE FROM sessions WHERE token_hash = ?', sha256(token)); }

  updateProfile(user, { name, handle }) {
    if (name != null) {
      if (typeof name !== 'string' || name.trim().length < 2 || name.length > 60) throw new MoneyError('invalid_name', 'Enter your full name');
      this.db.run('UPDATE users SET name = ? WHERE id = ?', name.trim(), user.id);
    }
    if (handle != null) {
      const h = String(handle).replace(/^@/, '').toLowerCase();
      if (!/^[a-z0-9_]{3,20}$/.test(h)) throw new MoneyError('invalid_handle', 'Howtags are 3 to 20 letters, numbers or _');
      const taken = this.db.one('SELECT id FROM users WHERE handle = ? AND id != ?', h, user.id);
      if (taken) throw new MoneyError('handle_taken', 'That Howtag is taken');
      this.db.run('UPDATE users SET handle = ? WHERE id = ?', h, user.id);
    }
    return this.presentUser(this.db.one('SELECT * FROM users WHERE id = ?', user.id));
  }

  // ---------- PIN (transaction authorisation) ----------
  setPin(user, pin, currentPin, { faceVerified = false } = {}) {
    if (!/^\d{4,6}$/.test(String(pin || ''))) throw new MoneyError('invalid_pin', 'PIN must be 4 to 6 digits');
    if (/^(\d)\1+$/.test(pin) || '0123456789'.includes(pin) || '9876543210'.includes(pin)) throw new MoneyError('weak_pin', 'Pick a PIN that is harder to guess');
    if (user.pin_hash && !faceVerified) this.checkPin(user, currentPin);
    const salt = crypto.randomBytes(16);
    const hash = crypto.scryptSync(String(pin), salt, 32);
    this.db.run('UPDATE users SET pin_hash = ?, pin_attempts = 0, pin_locked_until = 0 WHERE id = ?', salt.toString('hex') + ':' + hash.toString('hex'), user.id);
    return { ok: true };
  }
  checkPin(user, pin) {
    const u = this.db.one('SELECT * FROM users WHERE id = ?', user.id);
    if (!u.pin_hash) throw new MoneyError('pin_not_set', 'Set a transaction PIN first', 403);
    if (u.pin_locked_until > now()) throw new MoneyError('pin_locked', 'PIN locked after too many attempts. Try again in 15 minutes.', 423);
    const [salt, hash] = u.pin_hash.split(':');
    const got = crypto.scryptSync(String(pin || ''), Buffer.from(salt, 'hex'), 32);
    if (!crypto.timingSafeEqual(got, Buffer.from(hash, 'hex'))) {
      const attempts = u.pin_attempts + 1;
      this.db.run('UPDATE users SET pin_attempts = ?, pin_locked_until = ? WHERE id = ?', attempts >= 5 ? 0 : attempts, attempts >= 5 ? now() + 15 * 60_000 : 0, u.id);
      throw new MoneyError('pin_invalid', attempts >= 5 ? 'PIN locked for 15 minutes' : `Wrong PIN. ${5 - attempts} attempts left.`, 401);
    }
    if (u.pin_attempts) this.db.run('UPDATE users SET pin_attempts = 0 WHERE id = ?', u.id);
    return true;
  }

  // ---------- Identity (sandbox Dojah-style). Raw NIN/BVN is never stored, only a peppered hash. ----------
  async verifyIdentity(user, { type, value, first_name, last_name, dob, selfie, selfie_image }) {
    if (!['nin', 'bvn'].includes(type)) throw new MoneyError('invalid_type', 'type must be nin or bvn');
    const v = String(value || '').replace(/\D/g, '');
    if (v.length !== 11) throw new MoneyError('invalid_identity', `${type.toUpperCase()} is 11 digits`);
    if (!first_name || !last_name) throw new MoneyError('invalid_identity', 'Enter your first and last name as on your ID');
    if (selfie_image && (typeof selfie_image !== 'string' || selfie_image.length > 2_000_000)) throw new MoneyError('invalid_selfie', 'Selfie must be a JPEG under 1.5MB');
    this.kycAttempt(user);
    const hash = sha256(type + '|' + v + '|' + this.ctx.config.identityPepper);
    const dupe = this.db.one('SELECT id FROM users WHERE identity_hash = ? AND id != ?', hash, user.id);
    if (dupe) { this.audit(user.id, 'identity.duplicate', type, {}); throw new MoneyError('identity_in_use', 'This identity is already linked to another Howfar account', 409); }
    // A selfie must come from a live person before it is matched against the NIMC/NIBSS photo.
    let live = null;
    if (selfie_image) {
      live = await this.checkLiveness(user, selfie_image);
      if (live.decision === 'rejected') return this.identityOutcome(user, type, hash, { status: 'rejected', reason: live.reason }, first_name, last_name, live);
    }
    let r;
    try { r = await this.ctx.providers.identity.identity({ type, value: v, first_name, last_name, dob, selfie: !!(selfie || selfie_image), selfie_image: selfie_image ? String(selfie_image).replace(/^data:image\/\w+;base64,/, '') : undefined }); }
    catch (e) { throw new MoneyError('identity_unavailable', 'Identity check is unavailable right now. Try again in a few minutes.', 503); }
    if (live?.decision === 'review' && r.status === 'verified') r = { ...r, status: 'review', reason: 'liveness_borderline' };
    return this.identityOutcome(user, type, hash, r, first_name, last_name, live, { selfie, selfie_image });
  }

  identityOutcome(user, type, hash, r, first_name, last_name, live, { selfie, selfie_image } = {}) {
    // Selfie bytes are not stored anywhere; only the decision and confidence persist.
    const status = r.status;
    const selfiePassed = r.selfie_passed ?? (!!(selfie || selfie_image) && status === 'verified');
    const tier = status === 'verified' ? (selfiePassed ? 3 : 2) : user.tier;
    const name = `${String(first_name).trim()} ${String(last_name).trim()}`;
    this.db.run('UPDATE users SET identity_hash = ?, kyc_status = ?, tier = MAX(tier, ?), name = COALESCE(name, ?) WHERE id = ?', status === 'rejected' ? null : hash, status, tier, name, user.id);
    this.audit(user.id, 'identity.verify', type, { status, tier, reason: r.reason || null, confidence: r.confidence ?? null, liveness: live?.probability ?? null, provider: this.ctx.providers.identity.name });
    const u = this.db.one('SELECT * FROM users WHERE id = ?', user.id);
    return { status, reason: r.reason || null, tier: u.tier, limits: this.limits(u), reference: id('idv') };
  }

  // At most 5 identity or document checks per account per 24 hours: stops people cycling stolen NINs or photos.
  kycAttempt(user) {
    const n = this.db.one("SELECT COUNT(*) c FROM audit WHERE actor = ? AND action IN ('identity.verify','identity.document') AND created_at > ?", user.id, now() - 86400_000).c;
    if (n >= 5) throw new MoneyError('kyc_attempts', 'Too many verification attempts today. Try again tomorrow or contact support.', 429);
  }
  cleanImage(img, field) {
    if (typeof img !== 'string' || !img) throw new MoneyError('invalid_image', `${field} is required`);
    const b64 = img.replace(/^data:image\/(jpeg|jpg|png|webp);base64,/, '');
    if (b64.length > 4_000_000) throw new MoneyError('invalid_image', `${field} must be under 3MB`);
    if (!this.ctx.config.sandbox && !/^[A-Za-z0-9+/=\s]+$/.test(b64)) throw new MoneyError('invalid_image', `${field} must be a JPEG or PNG image`);
    return b64;
  }
  async checkLiveness(user, selfie_image) {
    const img = this.cleanImage(selfie_image, 'Selfie');
    let r;
    try { r = await this.ctx.providers.identity.liveness({ image: img }); }
    catch (e) { throw new MoneyError('identity_unavailable', 'Face check is unavailable right now. Try again in a few minutes.', 503); }
    const pass = Number(this.ctx.config.livenessPass || 90);
    if (!r.face_detected) return { decision: 'rejected', reason: 'no_face', probability: r.probability };
    if (r.multiple_faces) return { decision: 'rejected', reason: 'multiple_faces', probability: r.probability };
    if (!r.live || r.probability < 50) { this.audit(user.id, 'identity.spoof_suspected', null, { probability: r.probability }); return { decision: 'rejected', reason: 'liveness_failed', probability: r.probability }; }
    return { decision: r.probability >= pass ? 'passed' : 'review', probability: r.probability };
  }

  // ---------- ID document upload: authenticity, expiry, live selfie, face match, name check ----------
  async verifyDocument(user, { document_type, front_image, back_image, selfie_image }) {
    const TYPES = ['PASSPORT', 'DRIVING_LICENSE', 'NIN_SLIP', 'VOTER_CARD', 'NATIONAL_ID', 'RESIDENCE_PERMIT'];
    const type = String(document_type || '').toUpperCase();
    if (!TYPES.includes(type)) throw new MoneyError('invalid_document_type', 'document_type must be one of ' + TYPES.join(', '));
    this.kycAttempt(user);
    const front = this.cleanImage(front_image, 'Front of the document');
    const back = back_image ? this.cleanImage(back_image, 'Back of the document') : undefined;
    const selfie = this.cleanImage(selfie_image, 'Selfie');
    const live = await this.checkLiveness(user, selfie);
    const done = (status, reason, extra = {}) => {
      const rec = { id: id('kyd'), status, reason };
      this.db.run('INSERT INTO kyc_documents (id, user_id, doc_type, doc_number_hash, status, reason, face_confidence, liveness, provider, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
        rec.id, user.id, type, extra.numberHash || null, status, reason, extra.face ?? null, live.probability ?? null, this.ctx.providers.identity.name, now());
      if (status === 'verified') this.db.run("UPDATE users SET doc_status = 'verified', tier = CASE WHEN tier >= 2 THEN 3 ELSE tier END WHERE id = ?", user.id);
      else if (user.doc_status !== 'verified') this.db.run('UPDATE users SET doc_status = ? WHERE id = ?', status, user.id);
      this.audit(user.id, 'identity.document', type, { status, reason, face: extra.face ?? null, liveness: live.probability ?? null });
      const u = this.db.one('SELECT * FROM users WHERE id = ?', user.id);
      return { id: rec.id, status, reason, document_type: type, tier: u.tier, limits: this.limits(u),
        next: status === 'verified' && u.tier < 3 ? 'Verify your NIN or BVN to reach Tier 3' : undefined };
    };
    if (live.decision === 'rejected') return done('rejected', live.reason);
    let r;
    try { r = await this.ctx.providers.identity.document({ document_type: type, front_image: front, back_image: back, selfie_image: selfie, first_name: user.name?.split(' ')[0], last_name: user.name?.split(' ').slice(1).join(' ') }); }
    catch (e) { throw new MoneyError('identity_unavailable', 'Document check is unavailable right now. Try again in a few minutes.', 503); }
    if (r.status === 'rejected') return done('rejected', r.reason);
    const d = r.document || {};
    const numberHash = d.number ? sha256('doc|' + type + '|' + String(d.number).toUpperCase() + '|' + this.ctx.config.identityPepper) : null;
    if (numberHash && this.db.one("SELECT 1 FROM kyc_documents WHERE doc_number_hash = ? AND user_id != ? AND status = 'verified'", numberHash, user.id)) {
      this.audit(user.id, 'identity.duplicate', type, {});
      return done('rejected', 'document_in_use', { numberHash });
    }
    if (!d.valid) return done('rejected', 'document_not_authentic', { numberHash });
    if (d.expiry && new Date(d.expiry) < new Date()) return done('rejected', 'document_expired', { numberHash });
    if (!r.face_match || r.face_confidence < 60) return done('rejected', 'face_mismatch', { numberHash, face: r.face_confidence });
    if (r.face_confidence < 90 || live.decision === 'review' || r.blurry) return done('review', r.blurry ? 'image_quality' : 'low_confidence', { numberHash, face: r.face_confidence });
    return done('verified', null, { numberHash, face: r.face_confidence });
  }

  // ---------- Limits, enforced on the server at posting time ----------
  limits(user) {
    const t = TIERS[user.tier];
    const used = this.spentTodayNgn(user.id);
    return {
      tier: user.tier, label: t.label, daily_limit_ngn: t.daily, single_limit_ngn: t.single, balance_cap_ngn: t.balance,
      used_today_ngn: used, remaining_today_ngn: Math.max(0, t.daily - used), international: t.international, multi_currency: t.multiCurrency,
      new_phone: user._new_phone && user._new_phone.until > now() ? this.newPhoneInfo(user, user._new_phone) : null
    };
  }
  toNgnMinor(amount, ccy) { return ccy === 'NGN' ? amount : Math.round(amount / factor(ccy) * this.ctx.fx.mid(ccy, 'NGN') * 100); }
  spentTodayNgn(userId) { return this.spentSinceNgn(userId, now() - 86400_000); }
  spentSinceNgn(userId, since) {
    const rows = this.db.all(`SELECT e.amount, e.currency FROM entries e JOIN accounts a ON a.id = e.account_id JOIN transactions t ON t.id = e.txn_id
      WHERE a.owner_id = ? AND a.id LIKE 'wallet:%' AND e.direction = 'D' AND e.created_at >= ? AND t.type IN ('P2P','PAYOUT','CHECKOUT','CARD_SPEND','AUTH_HOLD','AGENT_CASH_OUT_HOLD','BILL')`, userId, since);
    return rows.reduce((s, r) => s + this.toNgnMinor(r.amount, r.currency), 0);
  }
  assertCanSpend(user, amount, ccy, { international = false } = {}) {
    const t = TIERS[user.tier];
    if (international && !t.international) throw new MoneyError('tier_required', 'Verify your BVN or NIN to send money abroad', 403, { required_tier: 2 });
    const ngn = this.toNgnMinor(amount, ccy);
    if (ngn > t.single) throw new MoneyError('limit_single', `That is above your single-transfer limit for ${t.label}`, 403, { limit_ngn: t.single });
    if (this.spentTodayNgn(user.id) + ngn > t.daily) throw new MoneyError('limit_daily', `That would pass your daily limit for ${t.label}`, 403, { limit_ngn: t.daily });
    if (user._new_phone && user._new_phone.until > now() && this.spentSinceNgn(user.id, user._new_phone.since) + ngn > this.newPhoneLimit())
      throw new MoneyError('limit_new_phone', `On a new phone you can send up to ${format(this.newPhoneLimit(), 'NGN')} until you confirm it's you with a quick selfie.`, 403, { limit_ngn: this.newPhoneLimit(), confirm: true });
  }
  assertCanReceive(userId, amount, ccy) {
    const u = this.db.one('SELECT * FROM users WHERE id = ?', userId);
    const cap = TIERS[u.tier].balance;
    if (cap == null) return;
    const total = this.walletTotalNgn(userId) + this.toNgnMinor(amount, ccy);
    if (total > cap) throw new MoneyError('limit_balance', 'This would take the wallet above its tier balance cap. Verify identity to raise it.', 403, { cap_ngn: cap });
  }
  walletTotalNgn(userId) {
    return this.db.all("SELECT currency, credits - debits b FROM accounts WHERE owner_id = ? AND id LIKE 'wallet:%'", userId)
      .reduce((s, r) => s + this.toNgnMinor(r.b, r.currency), 0);
  }
  assertCurrencyAllowed(user, ccy) {
    if (ccy !== 'NGN' && !TIERS[user.tier].multiCurrency) throw new MoneyError('tier_required', 'Verify your BVN or NIN to open foreign currency accounts', 403, { required_tier: 2 });
  }

  // In-app account deletion (App Store 5.1.1(v), Play account deletion policy). Ledger history is kept for the
  // statutory retention period; personal details are removed and the login is freed.
  closeAccount(user, pin) {
    if (user.pin_hash || this.ctx.config.features.wallet !== false) this.checkPin(user, pin);       // bills-only accounts never set a PIN
    if (this.db.one("SELECT 1 FROM bill_payments WHERE user_id = ? AND charge_id IS NOT NULL AND (status = 'processing' OR refund_status IN ('due','needs_attention','failed'))", user.id)) throw new MoneyError('order_open', 'Wait for your purchase or refund in progress to finish', 409);
    const money = this.db.all("SELECT currency, credits - debits b FROM accounts WHERE owner_id = ? AND (id LIKE 'wallet:%' OR id LIKE 'vault:%' OR id LIKE 'merchant_%') AND credits - debits != 0", user.id);
    if (money.length) throw new MoneyError('balance_remaining', 'Move or withdraw all balances (wallets, vaults, business) before closing', 409, { balances: money });
    if (this.db.one("SELECT 1 FROM loans WHERE user_id = ? AND status IN ('active','overdue')", user.id)) throw new MoneyError('loan_open', 'Repay your loan before closing your account', 409);
    if (this.db.one("SELECT 1 FROM ajo_members m JOIN ajo_circles c ON c.id = m.circle_id WHERE m.user_id = ? AND c.status IN ('forming','active')", user.id)) throw new MoneyError('ajo_open', 'Finish or leave your Ajo circles before closing', 409);
    if (this.db.one("SELECT 1 FROM transfers WHERE user_id = ? AND status IN ('queued','dispatching','processing','in_review')", user.id)) throw new MoneyError('transfer_open', 'Wait for your transfers in progress to finish', 409);
    this.db.tx(() => {
      this.db.run("UPDATE users SET phone = NULL, email = NULL, name = NULL, handle = ?, pin_hash = NULL, kyc_status = 'closed' WHERE id = ?", 'closed_' + user.id.slice(-10), user.id);
      this.db.run('DELETE FROM sessions WHERE user_id = ?', user.id);
      this.db.run('DELETE FROM beneficiaries WHERE user_id = ?', user.id);
      this.db.run("UPDATE cards SET status = 'terminated' WHERE user_id = ?", user.id);
      this.db.run("UPDATE agents SET status = 'closed' WHERE user_id = ?", user.id);
      this.audit(user.id, 'account.closed', user.id, {});
    });
    return { closed: true };
  }

  presentUser(u) {
    return { id: u.id, name: u.name, handle: u.handle, phone: u.phone, email: u.email, country: u.country, tier: u.tier, tier_label: TIERS[u.tier].label, kyc_status: u.kyc_status, doc_status: u.doc_status || 'none', has_pin: !!u.pin_hash, created_at: new Date(u.created_at).toISOString() };
  }
  notify(userId, kind, title, body, ref) {
    this.db.run('INSERT INTO notifications (id, user_id, kind, title, body, ref, created_at) VALUES (?,?,?,?,?,?,?)', id('ntf'), userId, kind, title, body, ref, now());
  }
  audit(actor, action, subject, detail) {
    this.db.run('INSERT INTO audit (actor, action, subject, detail, created_at) VALUES (?,?,?,?,?)', actor, action, subject, JSON.stringify(detail || {}), now());
  }
}
module.exports = { Core, TIERS, normaliseIdentifier, sha256, CURRENCIES };
