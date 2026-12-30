// Creates your private settings file with random secrets. Safe to run again: it never overwrites.
import fs from 'node:fs';
import path from 'node:path';
import { HOME, ENV_FILE, ROOT, randomSecret } from '../backend/src/config.js';

fs.mkdirSync(HOME, { recursive: true });
if (fs.existsSync(ENV_FILE)) {
  console.log(`Settings file already exists (left unchanged): ${ENV_FILE}`);
} else {
  const filled = { APP_SECRET: randomSecret(), SERVICE_TOKEN: randomSecret(), SETUP_CODE: randomSecret(6), N8N_ENCRYPTION_KEY: randomSecret(), POSTGRES_PASSWORD: randomSecret(18) };
  const text = fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8')
    .replace(/^([A-Z0-9_]+)=$/gm, (line, key) => (filled[key] ? `${key}=${filled[key]}` : line));
  fs.writeFileSync(ENV_FILE, text, { mode: 0o600 });
  console.log(`Created ${ENV_FILE}`);
}
