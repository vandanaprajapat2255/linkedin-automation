// Starts the dashboard and, if installed, n8n. Close the window (or Ctrl+C) to stop both.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { HOME, ROOT, config } from '../backend/src/config.js';
import { n8nBin, n8nEnv } from './n8n-env.mjs';

const children = [spawn(process.execPath, [path.join(ROOT, 'backend', 'src', 'server.js')], { stdio: 'inherit' })];
if (fs.existsSync(n8nBin) && !process.argv.includes('--no-n8n')) {
  children.push(spawn(process.execPath, [n8nBin, 'start'], { stdio: 'inherit', env: n8nEnv() }));
  console.log('n8n is starting at http://localhost:5678 (this can take a minute or two)');
} else {
  console.log(`Running without n8n. Data folder: ${HOME}`);
}
console.log(`Dashboard: ${config.appUrl}`);

const stop = () => { for (const c of children) c.kill(); process.exit(); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
children[0].on('exit', (code) => { console.log('Dashboard stopped.'); for (const c of children) c.kill(); process.exit(code ?? 1); });
