// Supabase (Postgres + Storage) implementation. Server-side only, uses the service role key.
import { createClient } from '@supabase/supabase-js';
import { DUP } from './core.js';
let sb;
const client = () => sb || (sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } }));
const COLS = {
  clients: o => ({ email: o.email }),
  invoices: o => ({ client_id: o.clientId, status: o.status, txid_key: o.txid ? String(o.txid).toLowerCase() : null }),
  withdrawals: o => ({ client_id: o.clientId, status: o.status }),
  refunds: o => ({ client_id: o.clientId, status: o.status }),
  transactions: () => ({}),
};
const FILTER = { clientId: 'client_id', status: 'status' };
const fail = (e, what) => { if (e && e.code === '23505') throw DUP(); throw new Error(what + ': ' + (e && e.message)); };
export const db = {
  async kvGet(key, def) { const { data, error } = await client().from('kv').select('value').eq('key', key).maybeSingle(); if (error) fail(error, 'kvGet'); return data ? data.value : def; },
  async kvSet(key, value) { const { error } = await client().from('kv').upsert({ key, value, updated_at: new Date().toISOString() }); if (error) fail(error, 'kvSet'); },
  async get(t, id) { const { data, error } = await client().from(t).select('data').eq('id', id).maybeSingle(); if (error) fail(error, 'get ' + t); return data ? data.data : null; },
  async list(t, f = {}) {
    let q = client().from(t).select('data').order('created_at', { ascending: false }).limit(5000);
    for (const [k, v] of Object.entries(f)) q = q.eq(FILTER[k], v);
    const { data, error } = await q; if (error) fail(error, 'list ' + t); return data.map(r => r.data);
  },
  async put(t, o) { const { error } = await client().from(t).upsert({ id: o.id, data: o, ...COLS[t](o) }); if (error) fail(error, 'put ' + t); },
  async findClientByEmail(email) { const { data, error } = await client().from('clients').select('data').eq('email', email).maybeSingle(); if (error) fail(error, 'findClientByEmail'); return data ? data.data : null; },
  async findClientByStripe(field, val) { const { data, error } = await client().from('clients').select('data').eq('data->stripe->>' + field, val).limit(1); if (error) fail(error, 'findClientByStripe'); return data[0] ? data[0].data : null; },
  // Update only if the row is still in one of the expected statuses. Returns true if it applied.
  async swap(t, id, from, o) { const { data, error } = await client().from(t).update({ data: o, ...COLS[t](o) }).eq('id', id).in('status', from).select('id'); if (error) fail(error, 'swap ' + t); return data.length === 1; },
  async hit(key, ms) {
    const c = client(); await c.from('rate_limits').insert({ key });
    const { count, error } = await c.from('rate_limits').select('id', { count: 'exact', head: true }).eq('key', key).gte('at', new Date(Date.now() - ms).toISOString());
    if (error) fail(error, 'hit'); return count || 0;
  },
  async purge() { await client().from('rate_limits').delete().lt('at', new Date(Date.now() - 864e5).toISOString()); },
  async audit(who, action, detail) { await client().from('audit_log').insert({ who, action, detail: String(detail || '').slice(0, 500) }); },
  async fput(path, buf) { const { error } = await client().storage.from('kyc').upload(path, buf, { contentType: 'application/octet-stream', upsert: true }); if (error) fail(error, 'fput'); },
  async fget(path) { const { data, error } = await client().storage.from('kyc').download(path); if (error || !data) return null; return Buffer.from(await data.arrayBuffer()); },
  async fdel(paths) { if (paths.length) await client().storage.from('kyc').remove(paths); },
};
