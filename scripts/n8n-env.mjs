import path from 'node:path';
import { HOME, config } from '../backend/src/config.js';

export const n8nBin = path.join(HOME, 'n8n-runtime', 'node_modules', 'n8n', 'bin', 'n8n');

export const n8nEnv = () => ({
  ...process.env,
  N8N_USER_FOLDER: path.join(HOME, 'n8n'),
  N8N_LISTEN_ADDRESS: '127.0.0.1',
  N8N_PORT: '5678',
  N8N_SECURE_COOKIE: 'false',
  N8N_DIAGNOSTICS_ENABLED: 'false',
  N8N_VERSION_NOTIFICATIONS_ENABLED: 'false',
  GENERIC_TIMEZONE: config.timezone,
  TZ: config.timezone,
});
