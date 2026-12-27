// One codebase, two Vercel projects. APP_MODE=site serves the public app, APP_MODE=admin serves the admin app.
import * as K from './core.js';
import { publicHandle, sitePage, accountPage, authPage, runJobs } from './public.js';
import { adminHandle, adminPage } from './admin.js';
const mode = () => process.env.APP_MODE === 'admin' ? 'admin' : 'site';
const plain = (code, obj) => new Response(JSON.stringify(obj), { status: code, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
export async function apiRoute(ctx) {
  if (ctx.p === '/api/cron' && ctx.m === 'GET') {
    const s = process.env.CRON_SECRET; if (!s || !K.same(ctx.auth, 'Bearer ' + s)) return plain(401, { error: 'Unauthorized' });
    return plain(200, await runJobs(ctx));
  }
  return mode() === 'admin' ? adminHandle(ctx) : publicHandle(ctx);
}
export async function pageRoute(ctx) {
  if (ctx.m !== 'GET') return new Response('Method not allowed', { status: 405 });
  if (mode() === 'admin') return ctx.p === '/' ? adminPage(ctx) : new Response('Not found', { status: 404 });
  if (ctx.p === '/') return sitePage(ctx);
  if (ctx.p === '/account') return accountPage(ctx);
  if (ctx.p === '/verify' || ctx.p === '/reset') return authPage(ctx);
  return new Response('Not found', { status: 404 });
}
