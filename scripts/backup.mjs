// Copies the database, uploads and settings to a dated folder. Stop the app first (PC install).
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { HOME, ENV_FILE, config } from '../backend/src/config.js';

const running = await new Promise((resolve) => {
  const s = net.connect(config.port, '127.0.0.1', () => { s.destroy(); resolve(true); });
  s.on('error', () => resolve(false));
});
if (running) {
  console.error('Please close the running app window first, then run the backup again.');
  process.exit(1);
}
const target = path.join(HOME, 'backups', new Date().toISOString().replace(/[:.]/g, '-'));
fs.mkdirSync(target, { recursive: true });
for (const [from, to] of [[config.dataDir, 'data'], [path.join(HOME, 'n8n'), 'n8n'], [ENV_FILE, '.env']]) {
  if (fs.existsSync(from)) fs.cpSync(from, path.join(target, to), { recursive: true });
}
console.log(`Backup saved to ${target}\nIt contains your secrets and customer data: keep it private.`);
