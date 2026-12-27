// In-memory stand-in for the database. Used only by tests (DB_DRIVER=memory).
import { DUP } from './core.js';
const T = { clients: new Map(), invoices: new Map(), withdrawals: new Map(), refunds: new Map(), transactions: new Map() };
const kv = new Map(), files = new Map(), rl = [], audits = [];
const cp = o => JSON.parse(JSON.stringify(o));
export const db = {
  async kvGet(k, d) { return kv.has(k) ? cp(kv.get(k)) : d; },
  async kvSet(k, v) { kv.set(k, cp(v)); },
  async get(t, id) { const r = T[t].get(id); return r ? cp(r) : null; },
  async list(t, f = {}) { return [...T[t].values()].filter(o => Object.entries(f).every(([k, v]) => o[k] === v)).map(cp).reverse(); },
  async put(t, o) {
    if (t === 'clients') for (const x of T.clients.values()) if (x.email === o.email && x.id !== o.id) throw DUP();
    if (t === 'invoices' && o.txid) for (const x of T.invoices.values()) if (x.txid && x.txid.toLowerCase() === o.txid.toLowerCase() && x.id !== o.id) throw DUP();
    T[t].set(o.id, cp(o));
  },
  async findClientByEmail(email) { const r = [...T.clients.values()].find(o => o.email === email); return r ? cp(r) : null; },
  async findClientByStripe(field, val) { const r = [...T.clients.values()].find(o => o.stripe && o.stripe[field] === val); return r ? cp(r) : null; },
  async swap(t, id, from, o) {
    const r = T[t].get(id); if (!r || !from.includes(r.status)) return false;
    if (t === 'invoices' && o.txid) for (const x of T.invoices.values()) if (x.txid && x.txid.toLowerCase() === o.txid.toLowerCase() && x.id !== id) throw DUP(); // mirrors the unique index
    T[t].set(id, cp(o)); return true;
  },
  async hit(key, ms) { const n = Date.now(); rl.push({ key, at: n }); return rl.filter(x => x.key === key && n - x.at < ms).length; },
  async purge() { const n = Date.now(); for (let i = rl.length - 1; i >= 0; i--) if (n - rl[i].at > 864e5) rl.splice(i, 1); },
  async audit(who, action, detail) { audits.push({ at: new Date().toISOString(), who, action, detail }); },
  async fput(p, b) { files.set(p, Buffer.from(b)); },
  async fget(p) { return files.has(p) ? Buffer.from(files.get(p)) : null; },
  async fdel(ps) { ps.forEach(p => files.delete(p)); },
  _files: files,
};
