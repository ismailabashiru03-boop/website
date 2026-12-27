// Picks the database driver. Production uses Supabase; tests set DB_DRIVER=memory.
let impl;
const get = async () => impl || (impl = process.env.DB_DRIVER === 'memory' ? (await import('./db-memory.js')).db : (await import('./db-supabase.js')).db);
export const db = new Proxy({}, { get: (_, k) => async (...a) => (await get())[k](...a) });
