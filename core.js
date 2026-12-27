// Shared helpers: crypto, sessions, TOTP, KYC encryption, responses, email, Stripe.
import crypto from 'node:crypto';
export { crypto };
export const iso = () => new Date().toISOString();
export const uid = () => crypto.randomUUID();
export const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export function clean(v) {
  if (typeof v === 'string') return v.replace(/[<>]/g, '').slice(0, 2000);
  if (Array.isArray(v)) return v.map(clean);
  if (v && typeof v === 'object') { const o = {}; for (const k of Object.keys(v)) o[k.replace(/[^\w]/g, '')] = clean(v[k]); return o; }
  return v;
}
export const num = (x, lo, hi) => typeof x === 'number' && isFinite(x) && x >= lo && x <= hi;
const need = n => { const v = process.env[n]; if (!v) throw new Error('Missing environment variable ' + n); return v; };
const h256 = s => crypto.createHash('sha256').update(String(s)).digest();
export const same = (a, b) => crypto.timingSafeEqual(h256(a), h256(b));

// ---- signed cookie sessions (stateless, works on serverless)
export function sessions(name, tag, lax, ttl) {
  const key = () => crypto.createHmac('sha256', need('SESSION_SECRET')).update(tag).digest();
  const sg = (id, e) => crypto.createHmac('sha256', key()).update(id + '.' + e).digest('hex');
  const ss = '; HttpOnly; Secure; SameSite=' + (lax ? 'Lax' : 'Strict') + '; Path=/';
  const rx = new RegExp('(?:^|;\\s*)' + name + '=([\\w-]+)\\.(\\d+)\\.([a-f0-9]{64})');
  return {
    issue(id) { const e = Date.now() + ttl; return name + '=' + id + '.' + e + '.' + sg(id, e) + ss + '; Max-Age=' + Math.floor(ttl / 1000); },
    clear: name + '=' + ss + '; Max-Age=0',
    who(ctx) {
      const m = rx.exec(ctx.cookie || ''); if (!m || +m[2] < Date.now()) return null;
      const a = Buffer.from(m[3]), b = Buffer.from(sg(m[1], m[2]));
      if (!(a.length === b.length && crypto.timingSafeEqual(a, b))) return null;
      ctx.sessAt = +m[2] - ttl; // when this session was issued
      return m[1];
    },
  };
}
// ---- passwords
const scryptP = (p, s) => new Promise((ok, no) => crypto.scrypt(p, s, 64, (e, k) => e ? no(e) : ok(k)));
export async function hashPw(p) { const s = crypto.randomBytes(16); return s.toString('hex') + ':' + (await scryptP(p, s)).toString('hex'); }
export async function checkPw(p, h) { const [s, k] = h.split(':'), d = await scryptP(p, Buffer.from(s, 'hex')), a = Buffer.from(k, 'hex'); return a.length === d.length && crypto.timingSafeEqual(a, d); }
// ---- TOTP (RFC 6238)
function b32(s) { const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = ''; for (const c of s.replace(/[=\s]/g, '').toUpperCase()) { const v = A.indexOf(c); if (v < 0) throw new Error('bad base32'); bits += v.toString(2).padStart(5, '0'); } const o = []; for (let i = 0; i + 8 <= bits.length; i += 8) o.push(parseInt(bits.slice(i, i + 8), 2)); return Buffer.from(o); }
export function totp(secret, t, digits) { t = t == null ? Date.now() : t; digits = digits || 6; const c = Buffer.alloc(8); c.writeBigUInt64BE(BigInt(Math.floor(t / 30000))); const h = crypto.createHmac('sha1', b32(secret)).update(c).digest(), o = h[19] & 15; return String((((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % (10 ** digits)).padStart(digits, '0'); }
export const totpOk = (secret, code) => /^\d{6}$/.test(String(code || '')) && [-1, 0, 1].some(d => same(totp(secret, Date.now() + d * 30000), String(code)));
// ---- KYC file encryption (AES-256-GCM) on top of private storage
const kycKey = () => crypto.createHash('sha256').update('kyc:' + need('KYC_KEY')).digest();
export function enc(buf) { const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', kycKey(), iv), ct = Buffer.concat([c.update(buf), c.final()]); return Buffer.concat([iv, c.getAuthTag(), ct]); }
export function dec(b) { const d = crypto.createDecipheriv('aes-256-gcm', kycKey(), b.subarray(0, 12)); d.setAuthTag(b.subarray(12, 28)); return Buffer.concat([d.update(b.subarray(28)), d.final()]); }
// ---- request context + responses
export function makeCtx(req) {
  const u = new URL(req.url);
  return {
    req, m: req.method, p: u.pathname, tasks: [],
    cookie: req.headers.get('cookie') || '',
    ip: (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'unknown',
    origin: process.env.BASE_URL ? process.env.BASE_URL.replace(/\/$/, '') : (req.headers.get('x-forwarded-proto') || 'https') + '://' + req.headers.get('host'),
    ctype: req.headers.get('content-type') || '',
    sig: req.headers.get('stripe-signature') || '',
    auth: req.headers.get('authorization') || '',
    defer(p) { this.tasks.push(Promise.resolve(p).catch(e => console.error('task', e && e.message))); },
    async body(max) { const t = await req.text(); if (t.length > (max || 200000)) throw new Error('too large'); try { return t ? JSON.parse(t) : {}; } catch (e) { throw new Error('bad json'); } },
    text: () => req.text(),
  };
}
export function mkJson(csp) {
  const send = (code, body, type, extra) => new Response(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body), {
    status: code, headers: Object.assign({ 'Content-Type': type || 'application/json', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'Content-Security-Policy': csp, 'Cache-Control': 'no-store' }, extra || {}),
  });
  return { send, json: (code, o, extra) => send(code, o, 'application/json', extra) };
}
// ---- email (Resend) and Stripe
export async function mail(to, subject, text) {
  const k = process.env.RESEND_API_KEY; if (!k || !to) return;
  try { const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: 'Bearer ' + k, 'Content-Type': 'application/json' }, body: JSON.stringify({ from: process.env.MAIL_FROM || 'onboarding@resend.dev', to: [to], subject, text }), signal: AbortSignal.timeout(15000) }); if (!r.ok) console.error('mail failed', r.status); }
  catch (e) { console.error('mail error', e.message); }
}
export const hasMail = () => !!process.env.RESEND_API_KEY;
export const notifyAdmin = (s, t) => mail(process.env.ADMIN_EMAIL, s, t);
export const hasStripe = () => !!process.env.STRIPE_SECRET_KEY;
export async function stripe(method, p, params, key) {
  const h = { Authorization: 'Bearer ' + process.env.STRIPE_SECRET_KEY, 'Content-Type': 'application/x-www-form-urlencoded' }; if (key) h['Idempotency-Key'] = key;
  const r = await fetch('https://api.stripe.com/v1' + p, { method, headers: h, body: params ? new URLSearchParams(params).toString() : undefined, signal: AbortSignal.timeout(20000) });
  const j = await r.json(); if (!r.ok) throw new Error((j.error && j.error.message) || 'Stripe error'); return j;
}
export const DUP = () => Object.assign(new Error('duplicate'), { code: 'DUP' });
