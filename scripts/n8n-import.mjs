// Loads the service-token credential and all workflows into the local n8n. Workflows arrive switched off.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { HOME, ROOT, config } from '../backend/src/config.js';
import { n8nBin, n8nEnv } from './n8n-env.mjs';

if (!fs.existsSync(n8nBin)) throw new Error('n8n is not installed. Run INSTALL.bat first.');
if (!config.serviceToken) throw new Error('Run "node scripts/setup.mjs" first.');

const run = (args) => {
  const r = spawnSync(process.execPath, [n8nBin, ...args], { stdio: 'inherit', env: n8nEnv() });
  if (r.status !== 0) throw new Error(`n8n ${args[0]} failed`);
};

const file = path.join(HOME, 'credential.tmp.json');
fs.writeFileSync(file, JSON.stringify([{ id: 'platformToken', name: 'Platform service token', type: 'httpHeaderAuth', data: { name: 'X-Service-Token', value: config.serviceToken } }]), { mode: 0o600 });
try {
  run(['import:credentials', `--input=${file}`]);
} finally {
  fs.rmSync(file, { force: true });
}
run(['import:workflow', '--separate', `--input=${path.join(ROOT, 'n8n', 'workflows')}`]);
console.log('Imported. Note: importing again replaces your edits to these workflows.');
