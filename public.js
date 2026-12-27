// PUBLIC app: marketing site, client accounts, KYC upload, card + crypto payments. No admin routes.
import { db } from './db.js';
import * as K from './core.js';
import { DEFAULTS } from './defaults.js';
import { SETTINGS0 } from './settings-defaults.js';
import { INDEX, CLIENT, AUTH } from './templates.js';
import { ledger, kycOf, pub, avail, limited, updClient } from './shared.js';
const { esc, clean, iso, uid, crypto } = K;
const CSP = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";
const { send, json } = K.mkJson(CSP), S = K.sessions('kc', 'client', true, 14 * 864e5);
const EM = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const content = () => db.kvGet('content', DEFAULTS), settings = () => db.kvGet('settings', SETTINGS0);
const usable = s => s.coins.filter(c => c.enabled && c.address && c.rate > 0);
export async function sitePage() {
  const c = await content(), cl = Math.round(+c.split.client) || 80, w = String(c.brand).split(' '), logo = w.length > 1 ? esc(w[0]) + '<span>' + esc(w.slice(1).join(' ')) + '</span>' : esc(c.brand);
  const html = INDEX.replace(/\{\{CLIENT\}\}/g, () => cl).replace(/\{\{DESK\}\}/g, () => 100 - cl).replace(/\{\{LOGO\}\}/g, () => logo).replace(/\{\{BRAND\}\}/g, () => esc(c.brand))
    .replace('{{HEADLINE}}', () => esc(c.headline)).replace('{{LEAD}}', () => esc(c.lead))
    .replace(/<!--FAQ-->[\s\S]*<!--\/FAQ-->/, () => c.faq.map(f => '<details><summary>' + esc(f.q) + '</summary><p>' + esc(f.a) + '</p></details>').join('\n    '))
    .replace('<!--CONTENT-->', () => '<script>window.__C=' + JSON.stringify(c).replace(/</g, '\\u003c') + '</script>');
  return send(200, html, 'text/html; charset=utf-8', { 'Cache-Control': 'public, s-maxage=30, stale-while-revalidate=60' });
}
export const accountPage = () => send(200, CLIENT, 'text/html; charset=utf-8');
export const authPage = () => send(200, AUTH, 'text/html; charset=utf-8', { 'Referrer-Policy': 'no-referrer' });
const UUID = /^[\w-]{36}$/, tok = () => crypto.randomBytes(32).toString('hex'), th = t => crypto.createHash('sha256').update(String(t)).digest('hex');
const needVerify = c => K.hasMail() && c.emailVerified !== true;
function verifyMail(ctx, c, t) { ctx.defer(K.mail(c.email, 'Verify your email', 'Hi ' + c.name + ', confirm your email address within 48 hours: ' + ctx.origin + '/verify?id=' + c.id + '&token=' + t)); }
const checkout = async (c, origin) => K.stripe('POST', '/checkout/sessions', { mode: 'subscription', success_url: origin + '/account?paid=1', cancel_url: origin + '/account?cancelled=1', customer_email: c.email, client_reference_id: c.id, 'line_items[0][quantity]': '1', 'line_items[0][price_data][currency]': 'usd', 'line_items[0][price_data][unit_amount]': String(Math.round(c.plan.price * 100)), 'line_items[0][price_data][recurring][interval]': 'month', 'line_items[0][price_data][product_data][name]': (await content()).brand + ' ' + c.plan.label + ' managed account' });
function verifyStripe(rb, h) {
  const WH = process.env.STRIPE_WEBHOOK_SECRET; if (!WH || !h) return false;
  const parts = h.split(','), t = (parts.find(x => x.startsWith('t=')) || '').slice(2); if (!t || Math.abs(Date.now() / 1000 - +t) > 300) return false;
  const exp = crypto.createHmac('sha256', WH).update(t + '.' + rb).digest('hex');
  return parts.filter(x => x.startsWith('v1=')).some(x => { const v = x.slice(3); return v.length === exp.length && crypto.timingSafeEqual(Buffer.from(v), Buffer.from(exp)); });
}
async function onStripe(ev, ctx) {
  const o = ev.data.object;
  if (ev.type === 'checkout.session.completed') {
    const c = await updClient(o.client_reference_id, x => { if (x.status !== 'refunded') { x.status = 'active'; x.paidUntil = Date.now() + 35 * 864e5; x.stripe = { customer: o.customer, subscription: o.subscription }; } });
    if (c && c.status === 'active') { await ledger({ type: 'payment_card', direction: 'in', clientId: c.id, name: c.name, email: c.email, usd: c.plan.price, coin: 'USD', note: 'Stripe checkout ' + c.plan.label }); ctx.defer(K.mail(c.email, 'Your account is active', 'Hi ' + c.name + ', your ' + c.plan.label + ' plan is active. Log in to follow your account.')); ctx.defer(K.notifyAdmin('New subscriber (card)', c.name + ' (' + c.email + ') ' + c.plan.label)); }
  } else if (ev.type === 'invoice.payment_failed') { const c = await db.findClientByStripe('customer', o.customer); if (c && c.status === 'active') await updClient(c.id, x => { x.status = 'past_due'; }); }
  else if (ev.type === 'invoice.paid') {
    const c = await db.findClientByStripe('customer', o.customer);
    if (c && c.status !== 'refunded') { await updClient(c.id, x => { if (x.status === 'past_due') x.status = 'active'; x.paidUntil = Date.now() + 35 * 864e5; }); if (o.billing_reason === 'subscription_cycle') await ledger({ type: 'payment_card', direction: 'in', clientId: c.id, name: c.name, email: c.email, usd: (o.amount_paid || 0) / 100, coin: 'USD', note: 'Stripe renewal' }); }
  } else if (ev.type === 'customer.subscription.deleted') { const c = await db.findClientByStripe('subscription', o.id); if (c && c.status !== 'refunded') await updClient(c.id, x => { x.status = 'cancelled'; }); }
}
const IMG = { jpeg: b => b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF, png: b => b.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) };
const age = d => { const t = new Date(d), n = new Date(); let a = n.getFullYear() - t.getFullYear(); if (n < new Date(n.getFullYear(), t.getMonth(), t.getDate())) a--; return a; };
export async function runJobs(ctx) {
  let expired = 0, lapsed = [];
  for (const i of await db.list('invoices', { status: 'awaiting_payment' })) if (Date.parse(i.expires) < Date.now()) { i.status = 'expired'; if (await db.swap('invoices', i.id, ['awaiting_payment'], i)) expired++; }
  for (const c of await db.list('clients')) if (c.status === 'active' && c.paidUntil && c.paidUntil < Date.now()) { c.status = 'past_due'; await db.put('clients', c); lapsed.push(c); ctx.defer(K.mail(c.email, 'Your plan payment is due', 'Hi ' + c.name + ', your plan period ended. Log in to pay and keep your account active.')); }
  if (lapsed.length) ctx.defer(K.notifyAdmin('Lapsed subscriptions', lapsed.map(c => c.email).join(', ')));
  await db.purge(); return { expired, lapsed: lapsed.length };
}
const fail = e => { if (e.message === 'too large') return json(413, { error: 'Request too large' }); if (e.message === 'bad json') return json(400, { error: 'Bad request' }); console.error('public error', e); return json(500, { error: 'Server error. Please try again.' }); };
export async function publicHandle(ctx) {
  try {
    const { p, m } = ctx;
    if (m === 'GET' && p === '/api/content') return json(200, await content());
    if (m === 'POST' && p === '/api/stripe/webhook') { const rb = await ctx.text(); if (!verifyStripe(rb, ctx.sig)) return json(400, { error: 'bad signature' }); await onStripe(JSON.parse(rb), ctx); return json(200, { received: true }); }
    if (m === 'POST' && p === '/api/signup') {
      if (await limited('su:' + ctx.ip, 6, 3600e3)) return json(429, { error: 'Too many attempts. Please try later.' });
      const r0 = await ctx.body(), b = clean(r0), pl = (await content()).plans.find(x => x.label === b.plan), em = String(b.email || '').trim().toLowerCase(), pw = r0.password;
      if (!pl || !b.name || !EM.test(em) || typeof pw !== 'string' || pw.length < 8 || pw.length > 200) return json(400, { error: 'Enter your name, a valid email and a password of at least 8 characters.' });
      if (await db.findClientByEmail(em)) return json(409, { error: 'An account with this email already exists. Please log in.' });
      const c = { id: uid(), created: iso(), name: b.name, email: em, hash: await K.hashPw(pw), plan: { label: pl.label, size: pl.size, price: pl.price }, status: 'pending', trader: '', balance: 0, payouts: [], stripe: null, paidUntil: null, wallet: null, kyc: { status: 'none', files: {} }, emailVerified: false };
      const vt = tok(); c.verify = { h: th(vt), exp: Date.now() + 48 * 36e5 };
      try { await db.put('clients', c); } catch (e) { if (e.code === 'DUP') return json(409, { error: 'An account with this email already exists. Please log in.' }); throw e; }
      if (K.hasMail()) verifyMail(ctx, c, vt);
      ctx.defer(K.notifyAdmin('New sign-up', c.name + ' (' + em + ') chose ' + pl.label)); return json(200, { ok: true }, { 'Set-Cookie': S.issue(c.id) });
    }
    if (m === 'POST' && p === '/api/client/login') {
      const b = await ctx.body(), em = String(b.email || '').trim().toLowerCase();
      if (await limited('cl:' + ctx.ip, 10, 900e3) || await limited('cl:' + em, 10, 900e3)) return json(429, { error: 'Too many attempts. Try again in 15 minutes.' });
      const c = await db.findClientByEmail(em);
      if (!c || typeof b.password !== 'string' || !(await K.checkPw(b.password, c.hash))) return json(401, { error: 'Wrong email or password' });
      return json(200, { ok: true }, { 'Set-Cookie': S.issue(c.id) });
    }
    if (m === 'POST' && p === '/api/forgot') {
      const b = await ctx.body(), em = String(b.email || '').trim().toLowerCase();
      if (await limited('fg:' + ctx.ip, 5, 3600e3) || await limited('fg:' + em, 3, 3600e3)) return json(429, { error: 'Too many requests. Try again later.' });
      const c = EM.test(em) ? await db.findClientByEmail(em) : null;
      if (c) { const t = tok(); c.reset = { h: th(t), exp: Date.now() + 36e5 }; await db.put('clients', c); ctx.defer(K.mail(c.email, 'Reset your password', 'Hi ' + c.name + ', use this link within 1 hour to choose a new password: ' + ctx.origin + '/reset?id=' + c.id + '&token=' + t + '\n\nIf you did not ask for this, you can ignore this email.')); }
      return json(200, { ok: true }); // same answer whether or not the account exists
    }
    if (m === 'POST' && p === '/api/reset') {
      if (await limited('rs:' + ctx.ip, 10, 3600e3)) return json(429, { error: 'Too many attempts. Try again later.' });
      const b = await ctx.body(), c = UUID.test(String(b.id || '')) && await db.get('clients', b.id), bad = { error: 'This link is invalid or expired, or the password is too short (use 8 or more characters).' };
      if (!c || !c.reset || c.reset.exp < Date.now() || !K.same(th(b.token), c.reset.h) || typeof b.password !== 'string' || b.password.length < 8 || b.password.length > 200) return json(400, bad);
      c.hash = await K.hashPw(b.password); c.pwChangedAt = Date.now(); c.emailVerified = true; delete c.reset; delete c.verify; await db.put('clients', c);
      ctx.defer(K.mail(c.email, 'Your password was changed', 'Hi ' + c.name + ', your password was just changed. If this was not you, contact support right away.')); return json(200, { ok: true });
    }
    if (m === 'POST' && p === '/api/verify') {
      if (await limited('vf:' + ctx.ip, 20, 3600e3)) return json(429, { error: 'Too many attempts. Try again later.' });
      const b = await ctx.body(), c = UUID.test(String(b.id || '')) && await db.get('clients', b.id);
      if (!c || !c.verify || c.verify.exp < Date.now() || !K.same(th(b.token), c.verify.h)) return json(400, { error: 'This verification link is invalid or has expired.' });
      c.emailVerified = true; delete c.verify; await db.put('clients', c); return json(200, { ok: true });
    }
    if (m === 'POST' && p === '/api/client/logout') return json(200, { ok: true }, { 'Set-Cookie': S.clear });
    if (p.startsWith('/api/client/')) {
      const id = S.who(ctx), c = id && await db.get('clients', id); if (!c) return json(401, { error: 'Not logged in' });
      if (c.pwChangedAt && ctx.sessAt < c.pwChangedAt) return json(401, { error: 'Please log in again.' });
      const con = await content(), k = kycOf(c), ST = await settings();
      if (m === 'GET' && p === '/api/client/me') {
        const cc = pub(c); cc.kyc = { status: k.status, note: k.note || '', files: Object.keys(k.files || {}) };
        return json(200, { emailRequired: K.hasMail(), client: cc, traders: con.traders.map(t => t.name), brand: con.brand, split: con.split.client, billing: K.hasStripe(), available: avail(c), coins: usable(ST).map(x => ({ id: x.id, name: x.name, network: x.network })), allCoins: ST.coins.map(x => ({ id: x.id, name: x.name, network: x.network })), invoices: await db.list('invoices', { clientId: c.id }), withdrawals: await db.list('withdrawals', { clientId: c.id }), refunds: await db.list('refunds', { clientId: c.id }) });
      }
      if (m !== 'POST') return json(404, { error: 'Not found' });
      if (p === '/api/client/kyc/upload') {
        const b = await ctx.body(4.4e6);
        if (k.status === 'pending' || k.status === 'approved') return json(400, { error: 'Verification is already ' + k.status + '.' });
        if (await limited('ku:' + c.id, 30, 3600e3)) return json(429, { error: 'Too many uploads. Try later.' });
        const mt = /^data:image\/(jpeg|png);base64,([A-Za-z0-9+\/=]+)$/.exec(b.data || ''); if (!['id_front', 'id_back', 'selfie'].includes(b.kind) || !mt) return json(400, { error: 'Upload a JPEG or PNG photo.' });
        const buf = Buffer.from(mt[2], 'base64'); if (buf.length < 2000 || buf.length > 3.2e6) return json(400, { error: 'Photo is too small or too large.' }); if (!IMG[mt[1]](buf)) return json(400, { error: 'File is not a valid image.' });
        await db.fput(c.id + '/' + b.kind + '.bin', K.enc(buf));
        await updClient(c.id, x => { kycOf(x).files[b.kind] = { type: mt[1], size: buf.length, at: iso() }; }); return json(200, { ok: true });
      }
      const b = clean(await ctx.body());
      if (p === '/api/client/verify/send') {
        if (c.emailVerified === true || !K.hasMail()) return json(200, { ok: true });
        if (await limited('vs:' + c.id, 3, 3600e3)) return json(429, { error: 'Too many emails requested. Try again later.' });
        const t = tok(); await updClient(c.id, x => { x.verify = { h: th(t), exp: Date.now() + 48 * 36e5 }; }); verifyMail(ctx, c, t); return json(200, { ok: true });
      }
      if (p === '/api/client/kyc/submit') {
        if (needVerify(c)) return json(400, { error: 'Please verify your email address first. Check your inbox for the link.' });
        if (k.status === 'pending' || k.status === 'approved') return json(400, { error: 'Verification is already ' + k.status + '.' });
        if (!k.files.id_front || !k.files.selfie) return json(400, { error: 'Upload the front of your ID and a selfie first.' });
        const nm = String(b.fullName || '').trim(), co = String(b.country || '').trim();
        if (nm.length < 2 || nm.length > 120 || co.length < 2 || co.length > 60 || !['Passport', 'National ID', 'Driver licence'].includes(b.docType) || !/^\d{4}-\d{2}-\d{2}$/.test(b.dob || '') || age(b.dob) < 18 || age(b.dob) > 110 || b.consent !== true) return json(400, { error: 'Complete all fields, be 18 or older, and tick the consent box.' });
        await updClient(c.id, x => { const kk = kycOf(x); kk.status = 'pending'; kk.details = { fullName: nm, dob: b.dob, country: co, docType: b.docType }; kk.submittedAt = iso(); kk.consentAt = iso(); kk.note = ''; });
        ctx.defer(K.notifyAdmin('KYC submitted', c.name + ' (' + c.email + ') submitted verification documents.')); return json(200, { ok: true });
      }
      if (p === '/api/client/trader') { if (!con.traders.some(t => t.name === b.name)) return json(400, { error: 'Unknown trader' }); await updClient(c.id, x => { x.trader = b.name; }); return json(200, { ok: true }); }
      if (p === '/api/client/wallet') { const co = ST.coins.find(x => x.id === b.coinId), ad = String(b.address || '').trim(); if (!co || !/^[A-Za-z0-9]{10,100}$/.test(ad)) return json(400, { error: 'Choose a coin and enter a valid wallet address.' }); await updClient(c.id, x => { x.wallet = { coinId: co.id, coin: co.name, network: co.network, address: ad }; }); return json(200, { ok: true }); }
      if (p === '/api/client/withdraw') {
        if (needVerify(c)) return json(400, { error: 'Please verify your email address first. Check your inbox for the link.' });
        if (c.status !== 'active') return json(400, { error: 'Your account must be active to withdraw.' }); if (k.status !== 'approved') return json(400, { error: 'Complete identity verification before withdrawing.' }); if (!c.wallet) return json(400, { error: 'Save your payout wallet first.' });
        const a = avail(c); if (a <= 0) return json(400, { error: 'Nothing is available to withdraw yet.' });
        const w = { id: uid(), clientId: c.id, name: c.name, email: c.email, amount: a, wallet: c.wallet, created: iso(), status: 'pending' };
        await updClient(c.id, x => { x.payouts.forEach(y => { if (y.status === 'available') { y.status = 'requested'; y.wid = w.id; } }); }); await db.put('withdrawals', w);
        ctx.defer(K.notifyAdmin('Withdrawal request', c.name + ' requested $' + a.toFixed(2))); return json(200, { ok: true });
      }
      if (p === '/api/client/refund') {
        if (c.status === 'refunded') return json(400, { error: 'This account has already been refunded.' });
        if ((await db.list('refunds', { clientId: c.id, status: 'pending' })).length) return json(400, { error: 'You already have a refund request in review.' });
        await db.put('refunds', { id: uid(), clientId: c.id, name: c.name, email: c.email, plan: c.plan.label, reason: String(b.reason || '').slice(0, 1000), status: 'pending', created: iso(), note: '' });
        ctx.defer(K.notifyAdmin('Refund request', c.name + ': ' + String(b.reason || '').slice(0, 300))); ctx.defer(K.mail(c.email, 'We received your refund request', 'Hi ' + c.name + ', your refund request is in review. We will email you with the outcome.')); return json(200, { ok: true });
      }
      if (p === '/api/client/crypto/invoice') {
        if (c.status === 'refunded') return json(400, { error: 'This account has been refunded.' });
        const co = usable(ST).find(x => x.id === b.coinId); if (!co) return json(400, { error: 'That coin is not available.' });
        if (await limited('inv:' + c.id, 10, 3600e3)) return json(429, { error: 'Too many invoices. Try later.' });
        const f = 10 ** (co.decimals || 2), amt = Math.ceil(c.plan.price / co.rate * f) / f;
        for (const i of await db.list('invoices', { clientId: c.id, status: 'awaiting_payment' })) { const old = i.status; i.status = 'expired'; await db.swap('invoices', i.id, [old], i); }
        const inv = { id: uid(), ref: crypto.randomBytes(3).toString('hex').toUpperCase(), clientId: c.id, name: c.name, email: c.email, plan: c.plan.label, usd: c.plan.price, coinId: co.id, coin: co.name, network: co.network, address: co.address, explorer: co.explorer, amount: amt, status: 'awaiting_payment', txid: '', created: iso(), expires: new Date(Date.now() + (ST.invoiceHours || 24) * 36e5).toISOString(), note: '' };
        await db.put('invoices', inv); return json(200, { ok: true, invoice: inv });
      }
      if (p === '/api/client/crypto/txid') {
        const inv = await db.get('invoices', String(b.invoiceId || '')), tx = String(b.txid || '').trim();
        if (!inv || inv.clientId !== c.id || !['awaiting_payment', 'expired'].includes(inv.status)) return json(400, { error: 'This invoice cannot accept a transaction ID.' });
        if (!/^(0x)?[A-Za-z0-9]{16,128}$/.test(tx)) return json(400, { error: 'Enter a valid transaction ID (hash).' });
        const prev = inv.status; inv.txid = tx; inv.status = 'awaiting_confirmation'; inv.submitted = iso();
        try { if (!(await db.swap('invoices', inv.id, [prev], inv))) return json(409, { error: 'This invoice was already updated.' }); } catch (e) { if (e.code === 'DUP') return json(409, { error: 'That transaction ID has already been submitted.' }); throw e; }
        ctx.defer(K.notifyAdmin('Crypto payment to verify', c.name + ' submitted ' + inv.amount + ' ' + inv.coin + ' (' + inv.network + '), ref ' + inv.ref)); return json(200, { ok: true });
      }
      if (p === '/api/client/billing') { if (!K.hasStripe() || !c.stripe) return json(400, { error: 'Card billing is not available for this account.' }); try { return json(200, { url: (await K.stripe('POST', '/billing_portal/sessions', { customer: c.stripe.customer, return_url: ctx.origin + '/account' })).url }); } catch (e) { return json(502, { error: e.message }); } }
      if (p === '/api/client/checkout') { if (!K.hasStripe() || c.status === 'refunded') return json(400, { error: 'Card payment is not available.' }); try { return json(200, { url: (await checkout(c, ctx.origin)).url }); } catch (e) { return json(502, { error: e.message }); } }
      return json(404, { error: 'Not found' });
    }
    return json(404, { error: 'Not found' });
  } catch (e) { return fail(e); }
}
