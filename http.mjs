// Starts the real server twice (site + admin) and checks it over HTTP. Uses the in-memory database.
import { spawn } from 'node:child_process';
import { totp } from '../lib/core.js';
const env = { ...process.env, DB_DRIVER: 'memory', SESSION_SECRET: 'test-session-secret-0123456789', KYC_KEY: 'test-kyc-key-0123456789', CRON_SECRET: 'cron-secret-x', ADMIN_PASSWORD: 'a-long-admin-password', ADMIN_TOTP_SECRET: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ' };
const start = (mode, port) => spawn('node', ['server.js'], { env: { ...env, APP_MODE: mode, PORT: String(port) }, stdio: 'ignore' });
const site = start('site', 3991), admin = start('admin', 3992);
let pass = 0, bad = 0; const ok = (n, c) => { c ? pass++ : bad++; console.log((c ? 'PASS ' : 'FAIL ') + n); };
const wait = async u => { for (let i = 0; i < 40; i++) { try { if ((await fetch(u)).ok) return; } catch (e) {} await new Promise(r => setTimeout(r, 150)); } throw new Error('server did not start'); };
const S = 'http://127.0.0.1:3991', A = 'http://127.0.0.1:3992';
const j = (url, method, body, cookie) => fetch(url, { method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
const cookieOf = r => (r.headers.getSetCookie()[0] || '').split(';')[0];
try {
  await wait(S + '/healthz'); await wait(A + '/healthz');
  let r = await fetch(S + '/'); ok('site home over HTTP', r.status === 200 && (await r.text()).includes('Keystone'));
  r = await fetch(S + '/account'); ok('/account over HTTP', r.status === 200);
  r = await fetch(S + '/api/clients'); ok('site has no admin api', r.status === 404);
  r = await j(S + '/api/signup', 'POST', { name: 'Ann', email: 'ann@t.com', password: 'password1', plan: '$25K' }); const ck = cookieOf(r);
  ok('signup sets a session cookie', r.status === 200 && ck.startsWith('kc='));
  const sc = r.headers.getSetCookie()[0]; ok('cookie is HttpOnly + Secure + Lax', /HttpOnly/.test(sc) && /Secure/.test(sc) && /SameSite=Lax/.test(sc));
  r = await j(S + '/api/client/me', 'GET', null, ck); ok('client session works over HTTP', r.status === 200 && (await r.json()).client.email === 'ann@t.com');
  r = await j(S + '/api/client/kyc/upload', 'POST', { kind: 'id_front', data: 'data:image/png;base64,' + 'A'.repeat(7 * 1024 * 1024) }, ck); ok('oversized upload refused', r.status === 413);
  r = await fetch(S + '/api/cron'); ok('cron refuses anonymous', r.status === 401);
  r = await fetch(S + '/api/cron', { headers: { authorization: 'Bearer cron-secret-x' } }); ok('cron works with secret', r.status === 200);
  r = await fetch(S + '/healthz'); ok('health check', (await r.text()) === 'ok');
  r = await fetch(A + '/'); ok('admin panel over HTTP', r.status === 200 && (await r.text()).includes('Admin'));
  r = await fetch(A + '/account'); ok('admin service has no client area', r.status === 404);
  r = await j(A + '/api/login', 'POST', { password: 'a-long-admin-password', code: totp('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ') }); const ak = cookieOf(r);
  ok('admin login with 2FA', r.status === 200 && ak.startsWith('ka=') && /SameSite=Strict/.test(r.headers.getSetCookie()[0]));
  r = await j(A + '/api/content', 'GET', null, ak); const c = await r.json(); c.brand = 'Apex Desk';
  r = await j(A + '/api/content', 'PUT', c, ak); ok('admin saves content over HTTP', r.status === 200);
  r = await j(A + '/api/content', 'GET', null, ak); ok('content persisted', (await r.json()).brand === 'Apex Desk');
  r = await j(A + '/api/clients', 'GET', null, ck); ok('client cookie rejected by admin', r.status === 401);
} catch (e) { console.log('FAIL ' + e.message); bad++; }
site.kill(); admin.kill();
console.log(`\n${pass} passed, ${bad} failed`); process.exit(bad ? 1 : 0);
