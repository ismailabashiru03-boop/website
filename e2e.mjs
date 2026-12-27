// End-to-end test of the real handlers against the in-memory database. Run: npm test
process.env.DB_DRIVER = 'memory';
process.env.SESSION_SECRET = 'test-session-secret-0123456789';
process.env.KYC_KEY = 'test-kyc-key-0123456789';
process.env.CRON_SECRET = 'test-cron-secret';
process.env.ADMIN_PASSWORD = 'a-long-admin-password';
process.env.ADMIN_TOTP_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
process.env.APP_MODE = 'site';
process.env.RESEND_API_KEY = 're_test'; process.env.ADMIN_EMAIL = 'admin@test.com';
// capture outgoing emails instead of sending them
const sent = [], realFetch = globalThis.fetch;
globalThis.fetch = async (u, o) => { if (String(u).includes('api.resend.com')) { sent.push(JSON.parse(o.body)); return new Response('{}', { status: 200 }); } return realFetch(u, o); };
const lastMail = (to, subj) => [...sent].reverse().find(m => m.to.includes(to) && (!subj || m.subject.includes(subj)));
const linkOf = m => { const x = m && /id=([\w-]{36})&token=([a-f0-9]{64})/.exec(m.text); return x ? { id: x[1], token: x[2] } : null; };
const K = await import('../lib/core.js');
const { apiRoute, pageRoute } = await import('../lib/router.js');
const { db } = await import('../lib/db.js');
let pass = 0, fail = 0;
const ok = (n, c) => { c ? pass++ : fail++; console.log((c ? 'PASS ' : 'FAIL ') + n); };
async function call(mode, method, path, body, cookie, raw) {
  process.env.APP_MODE = mode;
  const headers = { 'content-type': 'application/json', host: 't.test', 'x-forwarded-for': '1.2.3.4' };
  if (cookie) headers.cookie = cookie;
  if (path === '/api/cron') headers.authorization = body && body.auth || '';
  const req = new Request('https://t.test' + path, { method, headers, body: body !== undefined && method !== 'GET' && path !== '/api/cron' ? JSON.stringify(body) : undefined });
  const ctx = K.makeCtx(req);
  const res = path.startsWith('/api') ? await apiRoute(ctx) : await pageRoute(ctx);
  await Promise.all(ctx.tasks);
  const sc = res.headers.get('set-cookie'), ct = res.headers.get('content-type') || '';
  const data = raw ? Buffer.from(await res.arrayBuffer()) : ct.includes('json') ? await res.json() : await res.text();
  return [res.status, data, sc ? sc.split(';')[0] : null, res];
}
const S = (...a) => call('site', ...a), A = (...a) => call('admin', ...a);
const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), K.crypto.randomBytes(5000)]), du = 'data:image/png;base64,' + png.toString('base64');
// ---- mode separation
let r = await S('GET', '/'); ok('site mode serves site', r[0] === 200 && r[1].includes('Keystone'));
ok('site page is cacheable briefly', (r[3].headers.get('cache-control') || '').includes('s-maxage'));
r = await S('GET', '/account'); ok('site mode serves /account', r[0] === 200 && r[1].includes('My account'));
r = await S('GET', '/api/clients'); ok('site mode has no admin api', r[0] === 404);
r = await S('POST', '/api/login', { password: process.env.ADMIN_PASSWORD }); ok('site mode has no admin login', r[0] === 404);
r = await A('GET', '/'); ok('admin mode serves admin panel', r[0] === 200 && r[1].includes('Admin') && !r[1].includes('Keystone'));
r = await A('GET', '/account'); ok('admin mode has no client area', r[0] === 404);
r = await A('GET', '/api/clients'); ok('admin api needs login', r[0] === 401);
r = await A('GET', '/api/content'); ok('admin mode does not expose content without login', r[0] === 401);
// ---- cron auth
r = await S('GET', '/api/cron', { auth: 'Bearer wrong' }); ok('cron rejects wrong secret', r[0] === 401);
r = await S('GET', '/api/cron', { auth: 'Bearer ' + process.env.CRON_SECRET }); ok('cron runs with secret', r[0] === 200);
// ---- admin login
const code = () => K.totp(process.env.ADMIN_TOTP_SECRET);
r = await A('POST', '/api/login', { password: process.env.ADMIN_PASSWORD, code: '000000' }); ok('rejects wrong 2FA', r[0] === 401);
r = await A('POST', '/api/login', { password: 'x'.repeat(14), code: code() }); ok('rejects wrong password', r[0] === 401);
r = await A('POST', '/api/login', { password: process.env.ADMIN_PASSWORD, code: code() }); const ak = r[2]; ok('admin login with password + 2FA', r[0] === 200 && ak);
// ---- client signup
r = await S('POST', '/api/signup', { name: 'Ann Client', email: 'Ann@Test.com', password: 'password1', plan: '$25K' }); const ck = r[2]; ok('signup', r[0] === 200 && ck);
r = await S('POST', '/api/signup', { name: 'x', email: 'ann@test.com', password: 'password1', plan: '$25K' }); ok('duplicate email rejected', r[0] === 409);
r = await S('POST', '/api/signup', { name: 'x', email: 'a@b.com', password: 'password1', plan: '$1K' }); ok('unknown plan rejected', r[0] === 400);
r = await A('GET', '/api/clients', undefined, ck); ok('client cookie rejected by admin app', r[0] === 401);
r = await S('POST', '/api/client/login', { email: 'ann@test.com', password: 'nope' }); ok('wrong client password', r[0] === 401);
r = await S('POST', '/api/client/login', { email: 'ann@test.com', password: 'password1' }); ok('client login', r[0] === 200 && r[2]);
// ---- KYC
r = await S('POST', '/api/client/kyc/upload', { kind: 'id_front', data: 'data:image/png;base64,AAAA' }, ck); ok('kyc rejects tiny file', r[0] === 400);
r = await S('POST', '/api/client/kyc/upload', { kind: 'id_front', data: 'data:image/png;base64,' + Buffer.alloc(5000, 120).toString('base64') }, ck); ok('kyc rejects wrong magic bytes', r[0] === 400);
for (const k of ['id_front', 'selfie']) { r = await S('POST', '/api/client/kyc/upload', { kind: k, data: du }, ck); ok('kyc upload ' + k, r[0] === 200); }
const cid = (await A('GET', '/api/clients', undefined, ak))[1][0].id;
const stored = await db.fget(cid + '/id_front.bin'); ok('stored file is encrypted', stored && !stored.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) && !stored.includes(png.subarray(20, 60)));
const sub = { fullName: 'Ann Client', dob: '1990-05-05', country: 'UK', docType: 'Passport', consent: true };
// ---- email verification
r = await S('POST', '/api/client/kyc/submit', sub, ck); ok('kyc blocked until email verified', r[0] === 400 && r[1].error.includes('verify your email'));
const vm = linkOf(lastMail('ann@test.com', 'Verify')); ok('verification email sent with link', !!vm);
r = await S('POST', '/api/verify', { id: vm.id, token: '0'.repeat(64) }); ok('wrong verify token rejected', r[0] === 400);
r = await S('POST', '/api/verify', vm); ok('email verified', r[0] === 200);
r = await S('POST', '/api/verify', vm); ok('verify link is single use', r[0] === 400);
r = await S('GET', '/api/client/me', undefined, ck); ok('me shows verified', r[1].client.emailVerified === true && r[1].emailRequired === true);
r = await S('POST', '/api/client/kyc/submit', { ...sub, dob: '2012-01-01' }, ck); ok('kyc rejects under 18', r[0] === 400);
r = await S('POST', '/api/client/kyc/submit', { ...sub, consent: false }, ck); ok('kyc requires consent', r[0] === 400);
r = await S('POST', '/api/client/kyc/submit', sub, ck); ok('kyc submit', r[0] === 200);
r = await S('GET', '/api/client/me', undefined, ck); ok('me: pending, no hash', r[1].client.kyc.status === 'pending' && !('hash' in r[1].client));
r = await A('GET', '/api/kyc', undefined, ak); ok('admin sees kyc queue', r[1].length === 1 && r[1][0].kyc.status === 'pending');
r = await A('GET', `/api/kyc/file/${cid}/id_front`, undefined, ak, true); ok('admin views decrypted document', r[0] === 200 && r[1].equals(png));
r = await A('GET', `/api/kyc/file/${cid}/id_front`); ok('document needs admin login', r[0] === 401);
r = await A('GET', '/api/kyc/file/..%2F..%2Fx/id_front', undefined, ak); ok('path traversal blocked', r[0] === 404);
r = await S('POST', '/api/client/withdraw', {}, ck); ok('withdraw blocked while inactive', r[0] === 400);
r = await A('POST', '/api/kyc/' + cid, { action: 'approve' }, ak); ok('admin approves kyc', r[0] === 200);
r = await A('POST', '/api/kyc/' + cid, { action: 'approve' }, ak); ok('cannot approve twice', r[0] === 400);
// ---- crypto payments
r = await S('POST', '/api/client/crypto/invoice', { coinId: 'usdt-trc20' }, ck); ok('no invoice while no wallet configured', r[0] === 400);
let st = (await A('GET', '/api/settings', undefined, ak))[1];
st.coins[0].address = 'TXYZabcdefghijklmnopqrstuvwxyz1234'; st.coins[0].enabled = true;
r = await A('PUT', '/api/settings', st, ak); ok('admin saves wallet', r[0] === 200);
st.coins[3].enabled = true; r = await A('PUT', '/api/settings', st, ak); ok('enabling coin without address/rate rejected', r[0] === 400);
r = await S('POST', '/api/client/crypto/invoice', { coinId: 'usdt-trc20' }, ck); const inv = r[1].invoice; ok('invoice created for $250', r[0] === 200 && inv.amount === 250 && inv.address.startsWith('TXYZ'));
r = await A('POST', '/api/invoices/' + inv.id, { action: 'confirm' }, ak); ok('cannot confirm without txid', r[0] === 400);
r = await S('POST', '/api/client/crypto/txid', { invoiceId: inv.id, txid: 'abc' }, ck); ok('bad txid rejected', r[0] === 400);
const tx = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';
r = await S('POST', '/api/client/crypto/txid', { invoiceId: inv.id, txid: tx }, ck); ok('txid submitted', r[0] === 200);
await S('POST', '/api/signup', { name: 'Bob', email: 'bob@test.com', password: 'password1', plan: '$5K' });
const bck = (await S('POST', '/api/client/login', { email: 'bob@test.com', password: 'password1' }))[2];
await S('POST', '/api/verify', linkOf(lastMail('bob@test.com', 'Verify')));
const binv = (await S('POST', '/api/client/crypto/invoice', { coinId: 'usdt-trc20' }, bck))[1].invoice;
r = await S('POST', '/api/client/crypto/txid', { invoiceId: binv.id, txid: tx.toUpperCase() }, bck); ok('duplicate txid rejected', r[0] === 409);
r = await S('POST', '/api/client/crypto/txid', { invoiceId: inv.id, txid: 'f'.repeat(40) }, ck); ok('cannot resubmit a handled invoice', r[0] === 400);
r = await A('POST', '/api/invoices/' + inv.id, { action: 'confirm', note: 'checked' }, ak); ok('admin confirms payment', r[0] === 200);
r = await A('POST', '/api/invoices/' + inv.id, { action: 'confirm' }, ak); ok('cannot confirm twice', r[0] === 400);
r = await S('GET', '/api/client/me', undefined, ck); ok('client active with paidUntil', r[1].client.status === 'active' && r[1].client.paidUntil > Date.now());
// ---- weekly results + withdrawals
r = await A('PATCH', '/api/clients/' + cid, { addPayout: { week: '2026-11-13', profit: 1000 } }, ak); ok('payout share is 800', r[0] === 200 && r[1].payouts[0].share === 800);
r = await S('POST', '/api/client/withdraw', {}, ck); ok('withdraw needs a wallet', r[0] === 400);
r = await S('POST', '/api/client/wallet', { coinId: 'usdt-trc20', address: 'TWalletaddress1234567890abcdef' }, ck); ok('wallet saved', r[0] === 200);
r = await S('POST', '/api/client/withdraw', {}, ck); ok('withdrawal requested', r[0] === 200);
r = await S('POST', '/api/client/withdraw', {}, ck); ok('no double withdrawal', r[0] === 400);
const w = (await A('GET', '/api/withdrawals', undefined, ak))[1][0];
r = await A('PATCH', '/api/withdrawals/' + w.id, { status: 'paid' }, ak); ok('paid needs payout txid', r[0] === 400);
r = await A('PATCH', '/api/withdrawals/' + w.id, { status: 'paid', txid: 'f'.repeat(40) }, ak); ok('withdrawal paid', r[0] === 200);
r = await A('PATCH', '/api/withdrawals/' + w.id, { status: 'rejected' }, ak); ok('cannot change a decided withdrawal', r[0] === 400);
// ---- ledger
let T = (await A('GET', '/api/transactions', undefined, ak))[1]; ok('ledger has one in and one out', T.length === 2 && new Set(T.map(t => t.direction)).size === 2);
r = await A('POST', '/api/transactions', { type: 'fee', direction: 'out', usd: 12.5, note: '=HYPERLINK("x")', name: 'Network fee' }, ak); ok('manual transaction added', r[0] === 200);
r = await A('GET', '/api/transactions.csv', undefined, ak); ok('csv neutralizes formulas', r[0] === 200 && r[1].includes('"\'=HYPERLINK'));
r = await A('GET', '/api/summary', undefined, ak); ok('summary totals', r[1].in30 === 250 && r[1].out30 === 812.5 && r[1].active === 1);
// ---- KYC rejection wipes files
for (const k of ['id_front', 'selfie']) await S('POST', '/api/client/kyc/upload', { kind: k, data: du }, bck);
await S('POST', '/api/client/kyc/submit', { fullName: 'Bob', dob: '1985-01-01', country: 'US', docType: 'National ID', consent: true }, bck);
const bid = (await A('GET', '/api/clients', undefined, ak))[1].find(x => x.email === 'bob@test.com').id;
r = await A('POST', '/api/kyc/' + bid, { action: 'reject' }, ak); ok('reject needs a reason', r[0] === 400);
r = await A('POST', '/api/kyc/' + bid, { action: 'reject', note: 'Photo is blurry' }, ak); ok('reject with reason', r[0] === 200);
ok('rejected files wiped', (await db.fget(bid + '/id_front.bin')) === null);
r = await S('GET', '/api/client/me', undefined, bck); ok('client sees rejection reason', r[1].client.kyc.status === 'rejected' && r[1].client.kyc.note.includes('blurry'));
// ---- refunds
await S('POST', '/api/client/refund', { reason: 'not happy' }, ck);
r = await S('POST', '/api/client/refund', { reason: 'again' }, ck); ok('one refund request at a time', r[0] === 400);
const rf = (await A('GET', '/api/refunds', undefined, ak))[1][0];
r = await A('PATCH', '/api/refunds/' + rf.id, { action: 'approve' }, ak); ok('refund approved (manual path)', r[0] === 200);
r = await A('PATCH', '/api/refunds/' + rf.id, { action: 'approve' }, ak); ok('cannot approve refund twice', r[0] === 400);
T = (await A('GET', '/api/transactions', undefined, ak))[1]; ok('refund in ledger as pending', T.some(t => t.type === 'refund' && t.status === 'pending'));
r = await S('GET', '/api/client/me', undefined, ck); ok('client marked refunded', r[1].client.status === 'refunded');
// ---- password reset
let nb = sent.length; r = await S('POST', '/api/forgot', { email: 'nobody@test.com' }); ok('forgot: unknown email gives the same answer, sends nothing', r[0] === 200 && sent.length === nb);
r = await S('POST', '/api/forgot', { email: 'ann@test.com' }); ok('forgot: known email ok', r[0] === 200);
const rm = linkOf(lastMail('ann@test.com', 'Reset')); ok('reset email has a link', !!rm);
r = await S('POST', '/api/reset', { ...rm, token: '0'.repeat(64), password: 'newpassword1' }); ok('reset: wrong token rejected', r[0] === 400);
r = await S('POST', '/api/reset', { ...rm, password: 'short' }); ok('reset: short password rejected', r[0] === 400);
await new Promise(x => setTimeout(x, 15));
r = await S('POST', '/api/reset', { ...rm, password: 'new<pass>word1' }); ok('reset: succeeds (password with symbols)', r[0] === 200);
r = await S('POST', '/api/reset', { ...rm, password: 'another-pass1' }); ok('reset link is single use', r[0] === 400);
r = await S('GET', '/api/client/me', undefined, ck); ok('reset signs out old sessions', r[0] === 401);
r = await S('POST', '/api/client/login', { email: 'ann@test.com', password: 'password1' }); ok('old password no longer works', r[0] === 401);
r = await S('POST', '/api/client/login', { email: 'ann@test.com', password: 'new<pass>word1' }); ok('new password works', r[0] === 200);
ok('password-changed email sent', !!lastMail('ann@test.com', 'changed'));
r = await S('GET', '/reset'); ok('/reset page served', r[0] === 200 && r[1].includes('Reset your password'));
r = await S('GET', '/verify'); ok('/verify page served', r[0] === 200);
r = await A('GET', '/reset'); ok('admin service has no reset page', r[0] === 404);
// ---- admin sets a client password
r = await A('PATCH', '/api/clients/' + cid, { newPassword: 'short' }, ak); ok('admin: short password rejected', r[0] === 400);
await new Promise(x => setTimeout(x, 15));
const nck = (await S('POST', '/api/client/login', { email: 'ann@test.com', password: 'new<pass>word1' }))[2];
await new Promise(x => setTimeout(x, 15));
r = await A('PATCH', '/api/clients/' + cid, { newPassword: 'Admin<set>pass1' }, ak); ok('admin sets a client password', r[0] === 200);
r = await S('GET', '/api/client/me', undefined, nck); ok('admin reset signs the client out', r[0] === 401);
r = await S('POST', '/api/client/login', { email: 'ann@test.com', password: 'Admin<set>pass1' }); ok('client logs in with the admin-set password', r[0] === 200);
// ---- no email configured: verification is not required
const keepKey = process.env.RESEND_API_KEY; delete process.env.RESEND_API_KEY;
await S('POST', '/api/signup', { name: 'Dee', email: 'dee@test.com', password: 'password1', plan: '$5K' });
const dck = (await S('POST', '/api/client/login', { email: 'dee@test.com', password: 'password1' }))[2];
for (const k of ['id_front', 'selfie']) await S('POST', '/api/client/kyc/upload', { kind: k, data: du }, dck);
r = await S('POST', '/api/client/kyc/submit', sub, dck); ok('without email configured, verification is not required', r[0] === 200);
r = await S('GET', '/api/client/me', undefined, dck); ok('me reports email not required', r[1].emailRequired === false);
process.env.RESEND_API_KEY = keepKey;
// ---- site content connection (admin edits appear on site)
let c = (await A('GET', '/api/content', undefined, ak))[1];
c.brand = 'Apex Desk'; c.split.client = 70; c.traders[0].weeks = [{ week: '2026-11-13', pct: 2.5 }, { week: '2026-11-06', pct: -1.2 }];
r = await A('PUT', '/api/content', c, ak); ok('admin saves site content', r[0] === 200);
r = await S('GET', '/'); ok('site reflects admin edits (brand, split, weekly growth)', r[1].includes('Apex<span>Desk</span>') && r[1].includes('70% of weekly') && r[1].includes('"pct":2.5'));
c.traders[0].weeks[0].pct = 'abc'; r = await A('PUT', '/api/content', c, ak); ok('invalid weekly growth rejected', r[0] === 400);
r = await A('POST', '/api/content', c, ak); ok('non-PUT on content is not accepted', r[0] === 404);
// ---- Stripe webhook signature
const evt = JSON.stringify({ type: 'checkout.session.completed', data: { object: { client_reference_id: bid, customer: 'cus_1', subscription: 'sub_1' } } });
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test'; const t = Math.floor(Date.now() / 1000), sig = K.crypto.createHmac('sha256', 'whsec_test').update(t + '.' + evt).digest('hex');
async function hook(signature) { process.env.APP_MODE = 'site'; const req = new Request('https://t.test/api/stripe/webhook', { method: 'POST', headers: { 'stripe-signature': signature, host: 't.test' }, body: evt }); const ctx = K.makeCtx(req); const res = await apiRoute(ctx); await Promise.all(ctx.tasks); return res.status; }
ok('webhook rejects bad signature', await hook('t=' + t + ',v1=deadbeef') === 400);
ok('webhook accepts valid signature', await hook('t=' + t + ',v1=' + sig) === 200);
r = await S('GET', '/api/client/me', undefined, bck); ok('webhook activated the client', r[1].client.status === 'active' && r[1].client.stripe.customer === 'cus_1');
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
