// Sets a new temporary password. Close the app first (PC install).
import { initDb, closeDb, q, one, audit } from '../backend/src/db.js';
import { hashPassword } from '../backend/src/util.js';
import { randomSecret } from '../backend/src/config.js';

const email = (process.argv[2] || '').toLowerCase();
await initDb();
const user = email && (await one('SELECT id FROM users WHERE email=$1', [email]));
if (!user) {
  console.log('Usage: node scripts/reset-password.mjs your@email.com (no account found for that address)');
} else {
  const temporary = randomSecret(8);
  await q('UPDATE users SET password_hash=$2, active=TRUE WHERE id=$1', [user.id, hashPassword(temporary)]);
  await q('DELETE FROM sessions WHERE user_id=$1', [user.id]);
  await audit('cli', 'password.reset', email);
  console.log(`Temporary password: ${temporary}\nSign in and change it under Settings.`);
}
await closeDb();
