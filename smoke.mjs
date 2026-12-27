// After deploying: node scripts/smoke.mjs https://yourdomain.com https://admin.yourdomain.com
const [site, admin] = process.argv.slice(2).map(u => (u || '').replace(/\/$/, ''));
if (!site || !admin) { console.error('Usage: node scripts/smoke.mjs <site-url> <admin-url>'); process.exit(1); }
let bad = 0;
const t = async (name, fn) => { try { const ok = await fn(); console.log((ok ? 'PASS ' : 'FAIL ') + name); if (!ok) bad++; } catch (e) { console.log('FAIL ' + name + ' (' + e.message + ')'); bad++; } };
const get = (u, o) => fetch(u, { redirect: 'manual', ...o });
await t('site home loads', async () => (await get(site + '/')).status === 200);
await t('site client area loads', async () => (await get(site + '/account')).status === 200);
await t('site content API works (database reachable)', async () => { const r = await get(site + '/api/content'); return r.status === 200 && (await r.json()).plans.length > 0; });
await t('site has NO admin login', async () => (await get(site + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status === 404);
await t('site has NO admin api', async () => (await get(site + '/api/clients')).status === 404);
await t('admin panel loads', async () => (await get(admin + '/')).status === 200);
await t('admin api requires login', async () => (await get(admin + '/api/clients')).status === 401);
await t('admin has NO client area', async () => (await get(admin + '/account')).status === 404);
await t('cron endpoint refuses anonymous calls', async () => (await get(site + '/api/cron')).status === 401);
await t('admin rejects a wrong password', async () => (await get(admin + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'definitely-wrong-password', code: '000000' }) })).status === 401);
console.log(bad ? `\n${bad} check(s) failed` : '\nAll checks passed. Now do the manual checklist in the README.'); process.exit(bad ? 1 : 0);
