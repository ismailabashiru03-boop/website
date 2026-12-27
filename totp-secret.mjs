import crypto from 'node:crypto';
const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
let bits = '', s = '';
for (const x of crypto.randomBytes(20)) bits += x.toString(2).padStart(8, '0');
for (let i = 0; i < bits.length; i += 5) s += A[parseInt(bits.slice(i, i + 5), 2)];
console.log('ADMIN_TOTP_SECRET=' + s + '\n\nAdd this to your authenticator app (enter the key manually):\n' + s);
