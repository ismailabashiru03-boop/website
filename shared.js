import { db } from './db.js';
import { uid, iso } from './core.js';
export async function ledger(e) { await db.put('transactions', Object.assign({ id: uid(), date: iso(), status: 'completed', note: '' }, e)); }
export const kycOf = c => c.kyc || (c.kyc = { status: 'none', files: {} });
export const pub = c => { const o = Object.assign({}, c); delete o.hash; return o; };
export const avail = c => Math.round(c.payouts.filter(x => x.status === 'available').reduce((a, x) => a + x.share, 0) * 100) / 100;
export const limited = async (key, max, ms) => (await db.hit(key, ms)) > max;
export async function updClient(id, fn) { const x = await db.get('clients', id); if (!x) return null; await fn(x); await db.put('clients', x); return x; }
