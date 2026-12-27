// Plain Node server (no framework, no Docker). Works on Render, Railway, Fly, a VPS, or locally.
// APP_MODE=site  -> public site + client area
// APP_MODE=admin -> admin panel (deploy as a second service)
import http from 'node:http';
import { makeCtx } from './lib/core.js';
import { apiRoute, pageRoute } from './lib/router.js';
import { runJobs } from './lib/public.js';

const PORT = Number(process.env.PORT) || 3000;
const MODE = process.env.APP_MODE === 'admin' ? 'admin' : 'site';
const MAX_BODY = 6 * 1024 * 1024;

const server = http.createServer(async (req, res) => {
  try {
    const host = req.headers.host || 'localhost';
    if (req.url === '/healthz') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('ok'); }
    let body;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const chunks = []; let n = 0;
      for await (const c of req) { n += c.length; if (n > 50 * MAX_BODY) return req.destroy(); if (n <= MAX_BODY) chunks.push(c); }
      if (n > MAX_BODY) { res.writeHead(413, { 'Content-Type': 'application/json' }); return res.end('{"error":"Request too large"}'); }
      body = Buffer.concat(chunks);
    }
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
    const webReq = new Request('http://' + host + req.url, { method: req.method, headers, body });
    const ctx = makeCtx(webReq);
    const r = ctx.p.startsWith('/api/') ? await apiRoute(ctx) : await pageRoute(ctx);
    const out = {};
    r.headers.forEach((v, k) => { if (k !== 'set-cookie') out[k] = v; });
    const cookies = r.headers.getSetCookie ? r.headers.getSetCookie() : [];
    if (cookies.length) out['set-cookie'] = cookies;
    res.writeHead(r.status, out);
    res.end(req.method === 'HEAD' ? undefined : Buffer.from(await r.arrayBuffer()));
    Promise.allSettled(ctx.tasks); // emails etc. finish in the background (long-running server)
  } catch (e) {
    console.error('server error', e);
    if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end('{"error":"Server error"}');
  }
});
server.listen(PORT, '0.0.0.0', () => console.log(`Managed platform (${MODE} mode) listening on port ${PORT}`));

// Daily housekeeping (expire unpaid crypto invoices, flag lapsed plans). Also callable at /api/cron with CRON_SECRET.
if (MODE === 'site' && process.env.DB_DRIVER !== 'memory') {
  const job = () => runJobs({ defer: p => Promise.resolve(p).catch(() => {}) }).catch(e => console.error('job', e.message));
  setTimeout(job, 30_000).unref(); setInterval(job, 6 * 36e5).unref();
}
