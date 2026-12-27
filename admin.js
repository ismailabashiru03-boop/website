// ADMIN app: separate Vercel project (APP_MODE=admin). Own login, optional 2FA, own cookie.
import { db } from './db.js';
import * as K from './core.js';
import { DEFAULTS } from './defaults.js';
import { SETTINGS0 } from './settings-defaults.js';
import { ADMIN } from './templates.js';
import { ledger, kycOf, pub, limited, updClient } from './shared.js';
const { clean, num, iso, uid } = K;
const CSP = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
const { send, json } = K.mkJson(CSP), S = K.sessions('ka', 'admin', false, 8 * 36e5);
const KINDS = ['id_front', 'id_back', 'selfie'], UUID = /^[\w-]{36}$/;
const content = () => db.kvGet('content', DEFAULTS), settings = () => db.kvGet('settings', SETTINGS0);
const allowed = ctx => { const a = (process.env.ADMIN_IPS || '').split(',').map(s => s.trim()).filter(Boolean); return !a.length || a.includes(ctx.ip); };
export const adminPage = ctx => allowed(ctx) ? send(200, ADMIN, 'text/html; charset=utf-8', { 'X-Robots-Tag': 'noindex' }) : send(404, 'Not found', 'text/plain');
export function validContent(c) {
  if (!c || typeof c.brand !== 'string' || !c.brand.trim()) return 'Brand name is required';
  if (typeof c.headline !== 'string' || typeof c.lead !== 'string') return 'Headline and intro text are required';
  if (!c.split || !num(c.split.client, 1, 99)) return 'Profit split must be between 1 and 99';
  if (!Array.isArray(c.plans) || c.plans.length < 1 || c.plans.length > 8 || !c.plans.every(p => p.label && num(p.size, 1, 1e9) && num(p.price, 0, 1e7))) return 'Plans need a label, size and price (1 to 8 plans)';
  if (!Array.isArray(c.traders) || c.traders.length > 24 || !c.traders.every(t => t.name && num(t.years, 0, 80) && (t.weeks || []).every(w => /^\d{4}-\d{2}-\d{2}$/.test(w.week) && num(w.pct, -100, 10000)))) return 'Each trader needs a name, years, and valid weekly dates and growth numbers';
  if (!Array.isArray(c.risk) || c.risk.length < 1 || c.risk.length > 4 || !c.risk.every(r => r.name && num(r.daily, 0, 100) && num(r.total, 0, 100) && num(r.trade, 0, 100) && num(r.meter, 1, 3))) return 'Risk levels need a name, percentages and a meter from 1 to 3 (1 to 4 levels)';
  if (!Array.isArray(c.faq) || c.faq.length > 30 || !c.faq.every(f => f.q && f.a)) return 'Each FAQ needs a question and answer';
  return null;
}
export function validSettings(s) {
  if (!s || !num(s.invoiceHours, 1, 168) || !Array.isArray(s.coins) || s.coins.length > 12) return 'Invalid settings';
  for (const c of s.coins) {
    if (!/^[a-z0-9-]{2,30}$/.test(c.id || '') || !c.name || !c.network || (c.address && !/^[A-Za-z0-9]{10,100}$/.test(c.address)) || !num(c.rate, 0, 1e9) || !num(c.decimals, 0, 8) || !/^https:\/\//.test(c.explorer || '') || typeof c.enabled !== 'boolean') return 'Each coin needs an id, name, network, a valid address (letters and numbers only), rate, decimals and an https explorer link';
    if (c.enabled && (!c.address || c.rate <= 0)) return c.name + ' (' + c.network + ') is enabled but has no address or rate';
  }
  if (new Set(s.coins.map(c => c.id)).size !== s.coins.length) return 'Coin ids must be unique'; return null;
}
const csvCell = v => { v = String(v == null ? '' : v); if (/^[=+\-@\t\r]/.test(v)) v = "'" + v; return '"' + v.replace(/"/g, '""') + '"'; };
const fail = e => { if (e.message === 'too large') return json(413, { error: 'Request too large' }); if (e.message === 'bad json') return json(400, { error: 'Bad request' }); console.error('admin error', e); return json(500, { error: 'Server error' }); };
export async function adminHandle(ctx) {
  try {
    const { p, m } = ctx;
    if (!allowed(ctx)) return json(404, { error: 'Not found' });
    if (m === 'POST' && p === '/api/login') {
      if (await limited('al:' + ctx.ip, 6, 15 * 60e3)) return json(429, { error: 'Too many attempts. Try again in 15 minutes.' });
      const b = await ctx.body(), PASS = process.env.ADMIN_PASSWORD, TOTP = process.env.ADMIN_TOTP_SECRET;
      if (!PASS || typeof b.password !== 'string' || !K.same(b.password, PASS) || (TOTP && !K.totpOk(TOTP, b.code))) return json(401, { error: TOTP ? 'Wrong password or code' : 'Wrong password' });
      await db.audit('admin', 'login', ctx.ip); return json(200, { ok: true, totp: !!TOTP }, { 'Set-Cookie': S.issue('admin') });
    }
    if (m === 'POST' && p === '/api/logout') return json(200, { ok: true }, { 'Set-Cookie': S.clear });
    if (!p.startsWith('/api/')) return json(404, { error: 'Not found' });
    if (S.who(ctx) !== 'admin') return json(401, { error: 'Not logged in' });
    if (m !== 'GET' && !/json/.test(ctx.ctype)) return json(415, { error: 'JSON only' });
    const audit = (a, d) => db.audit('admin', a, d);
    if (m === 'GET' && p === '/api/me') return json(200, { ok: true, stripe: K.hasStripe(), totp: !!process.env.ADMIN_TOTP_SECRET });
    if (m === 'GET' && p === '/api/summary') {
      const T = await db.list('transactions'), since = Date.now() - 30 * 864e5, sum = d => Math.round(T.filter(t => t.direction === d && t.status === 'completed' && Date.parse(t.date) >= since).reduce((a, t) => a + (+t.usd || 0), 0) * 100) / 100, C = await db.list('clients');
      return json(200, { kyc: C.filter(c => kycOf(c).status === 'pending').length, invoices: (await db.list('invoices', { status: 'awaiting_confirmation' })).length, withdrawals: (await db.list('withdrawals', { status: 'pending' })).length, refunds: (await db.list('refunds', { status: 'pending' })).length, active: C.filter(c => c.status === 'active').length, clients: C.length, in30: sum('in'), out30: sum('out') });
    }
    if (p === '/api/content') { if (m === 'GET') return json(200, await content()); if (m === 'PUT') { const c = clean(await ctx.body()), e = validContent(c); if (e) return json(400, { error: e }); await db.kvSet('content', c); await audit('content.save', ''); return json(200, { ok: true }); } }
    if (p === '/api/settings') { if (m === 'GET') return json(200, await settings()); if (m === 'PUT') { const s = clean(await ctx.body()), e = validSettings(s); if (e) return json(400, { error: e }); await db.kvSet('settings', s); await audit('settings.save', 'wallets or invoice settings changed'); return json(200, { ok: true }); } }
    if (m === 'GET' && p === '/api/clients') return json(200, (await db.list('clients')).map(pub));
    let mm = /^\/api\/clients\/([\w-]+)$/.exec(p);
    if (mm && m === 'PATCH') {
      const raw = await ctx.body(), b = clean(raw), c = await db.get('clients', mm[1]); if (!c) return json(404, { error: 'Not found' }); let on = false;
      if (raw.newPassword !== undefined) { if (typeof raw.newPassword !== 'string' || raw.newPassword.length < 8 || raw.newPassword.length > 200) return json(400, { error: 'Use a password of 8 or more characters.' }); c.hash = await K.hashPw(raw.newPassword); c.pwChangedAt = Date.now(); delete c.reset; await audit('client.password_set', c.email); }
      if (b.status !== undefined) { if (!['pending', 'active', 'past_due', 'cancelled', 'refunded'].includes(b.status)) return json(400, { error: 'Bad status' }); on = b.status === 'active' && c.status !== 'active'; c.status = b.status; }
      if (b.trader !== undefined) c.trader = String(b.trader).slice(0, 100);
      if (b.balance !== undefined) { if (!num(b.balance, -1e9, 1e9)) return json(400, { error: 'Bad balance' }); c.balance = b.balance; }
      if (b.paidUntil !== undefined) { if (!b.paidUntil) c.paidUntil = null; else { const t = Date.parse(b.paidUntil); if (!isFinite(t)) return json(400, { error: 'Bad date' }); c.paidUntil = t; } }
      if (b.addPayout) { const w = b.addPayout; if (!/^\d{4}-\d{2}-\d{2}$/.test(w.week) || !num(w.profit, -1e9, 1e9)) return json(400, { error: 'Enter a date and a profit amount' }); const cl = (await content()).split.client; c.payouts.unshift({ id: uid(), week: w.week, profit: w.profit, share: w.profit > 0 ? Math.round(w.profit * cl) / 100 : 0, status: w.profit > 0 ? 'available' : 'loss' }); }
      if (b.removePayout) c.payouts = c.payouts.filter(x => x.id !== b.removePayout || x.status === 'requested' || x.status === 'paid');
      await db.put('clients', c); await audit('client.update', c.email); if (on) ctx.defer(K.mail(c.email, 'Your account is active', 'Hi ' + c.name + ', your ' + c.plan.label + ' account is now active.')); return json(200, pub(c));
    }
    if (m === 'GET' && p === '/api/kyc') { const o = { pending: 0, rejected: 1, approved: 2 }; return json(200, (await db.list('clients')).filter(c => kycOf(c).status !== 'none' || Object.keys(kycOf(c).files).length).map(c => ({ id: c.id, name: c.name, email: c.email, kyc: c.kyc })).sort((a, b) => (o[a.kyc.status] ?? 3) - (o[b.kyc.status] ?? 3))); }
    mm = /^\/api\/kyc\/file\/([\w-]+)\/(\w+)$/.exec(p);
    if (mm && m === 'GET') {
      const c = UUID.test(mm[1]) && await db.get('clients', mm[1]), f = c && KINDS.includes(mm[2]) && kycOf(c).files[mm[2]]; if (!f) return json(404, { error: 'Not found' });
      const raw = await db.fget(c.id + '/' + mm[2] + '.bin'); if (!raw) return json(404, { error: 'File missing' });
      try { const buf = K.dec(raw); await audit('kyc.view', c.email + ' ' + mm[2]); return send(200, buf, 'image/' + f.type, { 'Content-Disposition': 'inline' }); } catch (e) { return json(404, { error: 'File unreadable' }); }
    }
    mm = /^\/api\/kyc\/([\w-]+)$/.exec(p);
    if (mm && m === 'POST') {
      const b = clean(await ctx.body()), c = await db.get('clients', mm[1]); if (!c) return json(404, { error: 'Not found' }); const k = kycOf(c);
      const wipe = async () => { await db.fdel(KINDS.map(x => c.id + '/' + x + '.bin')); k.files = {}; };
      if (b.action === 'approve') { if (k.status !== 'pending') return json(400, { error: 'Not awaiting review' }); k.status = 'approved'; k.decidedAt = iso(); k.note = ''; ctx.defer(K.mail(c.email, 'Identity verified', 'Hi ' + c.name + ', your identity verification is approved. You can now request withdrawals.')); }
      else if (b.action === 'reject') { const n = String(b.note || '').trim(); if (k.status !== 'pending' || n.length < 3) return json(400, { error: 'Give a reason (at least 3 characters).' }); k.status = 'rejected'; k.decidedAt = iso(); k.note = n.slice(0, 500); await wipe(); ctx.defer(K.mail(c.email, 'Identity verification needs attention', 'Hi ' + c.name + ', we could not approve your verification: ' + k.note + '. Please upload new documents from your account page.')); }
      else if (b.action === 'delete_files') await wipe();
      else return json(400, { error: 'Bad action' });
      await db.put('clients', c); await audit('kyc.' + b.action, c.email); return json(200, { ok: true });
    }
    if (m === 'GET' && p === '/api/invoices') return json(200, await db.list('invoices'));
    mm = /^\/api\/invoices\/([\w-]+)$/.exec(p);
    if (mm && m === 'POST') {
      const b = clean(await ctx.body()), inv = await db.get('invoices', mm[1]); if (!inv || !['awaiting_confirmation', 'awaiting_payment', 'expired'].includes(inv.status)) return json(400, { error: 'Cannot update this invoice' });
      const prev = inv.status;
      if (b.action === 'confirm') {
        if (!inv.txid) return json(400, { error: 'No transaction ID submitted yet. Wait for the client or reject.' });
        const c = await db.get('clients', inv.clientId); if (!c) return json(404, { error: 'Client missing' });
        inv.status = 'confirmed'; inv.confirmedAt = iso(); inv.note = String(b.note || '').slice(0, 300);
        if (!(await db.swap('invoices', inv.id, [prev], inv))) return json(409, { error: 'This invoice was already handled.' });
        c.status = c.status === 'refunded' ? 'refunded' : 'active'; c.paidUntil = Math.max(Date.now(), c.paidUntil || 0) + 30 * 864e5; await db.put('clients', c);
        await ledger({ type: 'payment_crypto', direction: 'in', clientId: c.id, name: c.name, email: c.email, usd: inv.usd, coin: inv.coin + ' (' + inv.network + ')', amount: inv.amount, txid: inv.txid, note: 'Invoice ' + inv.ref + ' ' + inv.plan });
        await audit('invoice.confirm', inv.ref); ctx.defer(K.mail(c.email, 'Payment confirmed', 'Hi ' + c.name + ', we confirmed your payment (' + inv.amount + ' ' + inv.coin + '). Your plan is active until ' + new Date(c.paidUntil).toDateString() + '.'));
      } else if (b.action === 'reject') {
        inv.status = 'rejected'; inv.note = String(b.note || '').slice(0, 300); inv.confirmedAt = iso(); if (!(await db.swap('invoices', inv.id, [prev], inv))) return json(409, { error: 'This invoice was already handled.' });
        await audit('invoice.reject', inv.ref); ctx.defer(K.mail(inv.email, 'Payment not confirmed', 'Hi ' + inv.name + ', we could not confirm your crypto payment (ref ' + inv.ref + ').' + (inv.note ? ' Note: ' + inv.note : '') + ' Please contact support.'));
      } else return json(400, { error: 'Bad action' });
      return json(200, { ok: true });
    }
    if (m === 'GET' && p === '/api/transactions') return json(200, await db.list('transactions'));
    if (m === 'GET' && p === '/api/transactions.csv') { const cols = ['date', 'type', 'direction', 'status', 'name', 'email', 'usd', 'coin', 'amount', 'txid', 'note'], T = await db.list('transactions'); await audit('transactions.export', ''); return send(200, cols.join(',') + '\n' + T.map(t => cols.map(c => csvCell(t[c])).join(',')).join('\n'), 'text/csv; charset=utf-8', { 'Content-Disposition': 'attachment; filename="transactions.csv"' }); }
    if (m === 'POST' && p === '/api/transactions') {
      const b = clean(await ctx.body()); if (!['payment_crypto', 'payment_card', 'withdrawal', 'refund', 'fee', 'adjustment'].includes(b.type) || !['in', 'out'].includes(b.direction) || !num(b.usd, 0, 1e9)) return json(400, { error: 'Choose a type, direction and a USD amount' });
      await ledger({ type: b.type, direction: b.direction, usd: b.usd, coin: String(b.coin || '').slice(0, 60), amount: num(b.amount, 0, 1e15) ? b.amount : '', txid: String(b.txid || '').slice(0, 140), email: String(b.email || '').slice(0, 150), name: String(b.name || '').slice(0, 100), note: String(b.note || '').slice(0, 300), manual: true }); await audit('transaction.add', b.type + ' ' + b.usd); return json(200, { ok: true });
    }
    mm = /^\/api\/transactions\/([\w-]+)$/.exec(p);
    if (mm && m === 'PATCH') {
      const b = clean(await ctx.body()), t = await db.get('transactions', mm[1]); if (!t) return json(404, { error: 'Not found' });
      if (b.status !== undefined) { if (!['completed', 'pending', 'failed', 'voided'].includes(b.status)) return json(400, { error: 'Bad status' }); t.status = b.status; }
      if (b.note !== undefined) t.note = String(b.note).slice(0, 300); await db.put('transactions', t); await audit('transaction.update', t.id); return json(200, { ok: true });
    }
    if (m === 'GET' && p === '/api/withdrawals') return json(200, await db.list('withdrawals'));
    mm = /^\/api\/withdrawals\/([\w-]+)$/.exec(p);
    if (mm && m === 'PATCH') {
      const b = clean(await ctx.body()), w = await db.get('withdrawals', mm[1]); if (!w || w.status !== 'pending' || !['paid', 'rejected'].includes(b.status)) return json(400, { error: 'Cannot update this request' });
      const tx = String(b.txid || '').trim(); if (b.status === 'paid' && !/^(0x)?[A-Za-z0-9]{10,140}$/.test(tx)) return json(400, { error: 'Enter the payout transaction ID to mark this paid.' });
      w.status = b.status; w.txid = tx; w.decided = iso(); if (!(await db.swap('withdrawals', w.id, ['pending'], w))) return json(409, { error: 'This request was already handled.' });
      await updClient(w.clientId, c => { c.payouts.forEach(x => { if (x.wid === w.id) x.status = b.status === 'paid' ? 'paid' : 'available'; }); });
      if (b.status === 'paid') await ledger({ type: 'withdrawal', direction: 'out', clientId: w.clientId, name: w.name, email: w.email, usd: w.amount, coin: w.wallet ? w.wallet.coin + ' (' + w.wallet.network + ')' : '', txid: tx, note: w.wallet ? 'To ' + w.wallet.address : '' });
      await audit('withdrawal.' + b.status, w.email + ' $' + w.amount); ctx.defer(K.mail(w.email, b.status === 'paid' ? 'Your withdrawal was paid' : 'Your withdrawal was not processed', 'Hi ' + w.name + ', your withdrawal of $' + w.amount.toFixed(2) + (b.status === 'paid' ? ' was sent. Transaction ID: ' + tx : ' could not be processed. The funds are back in your available balance.'))); return json(200, { ok: true });
    }
    if (m === 'GET' && p === '/api/refunds') return json(200, await db.list('refunds'));
    mm = /^\/api\/refunds\/([\w-]+)$/.exec(p);
    if (mm && m === 'PATCH') {
      const b = clean(await ctx.body()), r = await db.get('refunds', mm[1]); if (!r || r.status !== 'pending' || !['approve', 'reject'].includes(b.action)) return json(400, { error: 'Cannot update this request' }); let note = String(b.note || '').slice(0, 500), led = null;
      if (b.action === 'approve') {
        const c = await db.get('clients', r.clientId); let how = 'manual';
        if (K.hasStripe() && c && c.stripe && c.stripe.customer) { try { const ch = await K.stripe('GET', '/charges?limit=1&customer=' + encodeURIComponent(c.stripe.customer)); if (ch.data[0]) { await K.stripe('POST', '/refunds', { charge: ch.data[0].id }, 'refund-' + r.id); how = 'stripe'; } if (c.stripe.subscription) await K.stripe('DELETE', '/subscriptions/' + encodeURIComponent(c.stripe.subscription), null, 'cancel-' + r.id); } catch (e) { return json(502, { error: 'Stripe error: ' + e.message }); } }
        if (how === 'manual') note = (note + ' Refund this client manually (crypto or bank) and record the transaction.').trim();
        r.status = 'approved'; led = { type: 'refund', direction: 'out', clientId: r.clientId, name: r.name, email: r.email, usd: c ? c.plan.price : 0, coin: how === 'stripe' ? 'USD (Stripe)' : '', txid: String(b.txid || '').slice(0, 140), status: how === 'stripe' || b.txid ? 'completed' : 'pending', note: 'Refund ' + r.plan };
        r.note = note; r.processed = iso(); if (!(await db.swap('refunds', r.id, ['pending'], r))) return json(409, { error: 'This request was already handled.' });
        await updClient(r.clientId, x => { x.status = 'refunded'; }); await ledger(led);
      } else { r.status = 'rejected'; r.note = note; r.processed = iso(); if (!(await db.swap('refunds', r.id, ['pending'], r))) return json(409, { error: 'This request was already handled.' }); }
      await audit('refund.' + b.action, r.email); ctx.defer(K.mail(r.email, 'Your refund request was ' + r.status, 'Hi ' + r.name + ', your refund request was ' + r.status + '.' + (note && b.action === 'reject' ? ' Note: ' + note : ''))); return json(200, { ok: true });
    }
    return json(404, { error: 'Not found' });
  } catch (e) { return fail(e); }
}
