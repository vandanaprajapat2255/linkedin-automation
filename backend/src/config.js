import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// Secrets and data live outside the project folder so they are never synced to OneDrive or committed.
export const HOME = process.env.APP_HOME
  || path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share'), 'linkedin-ai');

export const ENV_FILE = process.env.ENV_FILE || path.join(HOME, '.env');

if (fs.existsSync(ENV_FILE)) {
  for (const line of fs.readFileSync(ENV_FILE, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && m[2] && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}

const env = (name, fallback = '') => process.env[name] || fallback;
const port = Number(env('PORT', '4000'));
const appUrl = env('APP_URL', `http://localhost:${port}`).replace(/\/$/, '');

export const config = {
  port,
  host: env('HOST', '127.0.0.1'),
  appUrl,
  dataDir: env('DATA_DIR', path.join(HOME, 'data')),
  databaseUrl: env('DATABASE_URL'),
  appSecret: env('APP_SECRET'),
  serviceToken: env('SERVICE_TOKEN'),
  setupCode: env('SETUP_CODE'),
  timezone: env('TIMEZONE', 'Asia/Kolkata'),
  secureCookies: appUrl.startsWith('https://'),
  trustProxy: env('TRUST_PROXY') === 'true',
  notifyEmail: env('NOTIFY_EMAIL', 'info@innovativeais.com'),
  ai: {
    model: env('AI_MODEL', 'claude-opus-5-6'),
    effort: env('AI_EFFORT', 'medium'),
    baseURL: env('ANTHROPIC_BASE_URL'),
  },
  linkedin: {
    version: env('LINKEDIN_VERSION', '202611'),
    apiBase: env('LINKEDIN_API_BASE', 'https://api.linkedin.com'),
    authBase: env('LINKEDIN_AUTH_BASE', 'https://www.linkedin.com'),
    redirectUri: env('LINKEDIN_REDIRECT_URI', `${appUrl}/api/linkedin/callback`),
    organizationId: env('LINKEDIN_ORGANIZATION_ID'),
    sponsoredAccountId: env('LINKEDIN_SPONSORED_ACCOUNT_ID'),
    apps: {
      member: { id: env('LINKEDIN_MEMBER_CLIENT_ID'), secret: env('LINKEDIN_MEMBER_CLIENT_SECRET'), scopes: env('LINKEDIN_MEMBER_SCOPES', 'openid profile w_member_social') },
      organization: { id: env('LINKEDIN_ORG_CLIENT_ID'), secret: env('LINKEDIN_ORG_CLIENT_SECRET'), scopes: env('LINKEDIN_ORG_SCOPES', 'w_organization_social r_organization_social rw_organization_admin') },
      leads: { id: env('LINKEDIN_LEADS_CLIENT_ID'), secret: env('LINKEDIN_LEADS_CLIENT_SECRET'), scopes: env('LINKEDIN_LEADS_SCOPES', 'r_marketing_leadgen_automation') },
    },
  },
};

export function assertSecrets() {
  const missing = ['appSecret', 'serviceToken', 'setupCode'].filter((k) => !config[k] || config[k].length < 8);
  if (missing.length) throw new Error(`Missing secrets (${missing.join(', ')}). Run: node scripts/setup.mjs`);
}

export const randomSecret = (bytes = 32) => crypto.randomBytes(bytes).toString('hex');
