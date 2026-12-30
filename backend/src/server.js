import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { config, ROOT, assertSecrets } from './config.js';
import { initDb, closeDb, one } from './db.js';
import { routes } from './routes.js';
import { HttpError, sha256, safeEqual, rateLimit } from './util.js';

const PUBLIC_DIR = path.join(ROOT, 'frontend', 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

async function readBody(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, 'Request is too large');
    chunks.push(chunk);
  }
  if (!size) return {};
  if (!/^application\/json/.test(req.headers['content-type'] || '')) throw new HttpError(415, 'Send JSON');
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new HttpError(400, 'Invalid JSON'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Send a JSON object');
  return body;
}

function send(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data ?? { ok: true }));
}

function serveStatic(res, pathname) {
  const file = path.join(PUBLIC_DIR, pathname === '/' ? 'index.html' : pathname);
  if (!file.startsWith(PUBLIC_DIR + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, { error: 'Not found' });
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
}

async function handle(req, res) {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
  const url = new URL(req.url, 'http://localhost');
  const ip = (config.trustProxy && req.headers['x-forwarded-for']?.split(',').pop().trim()) || req.socket.remoteAddress;

  const match = routes.find((r) => r.method === req.method && r.regex.test(url.pathname));
  if (!match) {
    if (req.method === 'GET' && !url.pathname.startsWith('/api/')) return serveStatic(res, url.pathname);
    if (req.method === 'OPTIONS' && url.pathname === '/api/public/enquiry') { res.writeHead(204, cors()); return res.end(); }
    return send(res, 404, { error: 'Not found' });
  }
  if (url.pathname === '/api/public/enquiry') for (const [k, v] of Object.entries(cors())) res.setHeader(k, v);

  const sessionToken = /(?:^|;\s*)session=([a-f0-9]{64})/.exec(req.headers.cookie || '')?.[1] || null;
  const user = sessionToken
    ? await one('SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at > now() AND u.active', [sha256(sessionToken)])
    : null;

  if (match.auth === 'service') {
    const token = req.headers['x-service-token'];
    if (!token || !safeEqual(token, config.serviceToken)) {
      rateLimit(`service-fail:${ip}`, 20, 900_000);
      throw new HttpError(401, 'Invalid service token');
    }
  } else {
    // Browsers cannot add this header cross-site without permission, which blocks CSRF.
    if (req.method !== 'GET' && url.pathname !== '/api/public/enquiry' && req.headers['x-requested-with'] !== 'dashboard') throw new HttpError(403, 'Missing request header');
    if (match.auth !== 'public' && !user) throw new HttpError(401, 'Please sign in');
    if (match.auth === 'admin' && user.role !== 'admin') throw new HttpError(403, 'Only an administrator can do this');
    if (user) rateLimit(`user:${user.id}`, 600, 60_000);
  }

  const values = url.pathname.match(match.regex).slice(1);
  const params = Object.fromEntries(match.keys.map((k, i) => [k, values[i]]));
  const limit = /\/asset$/.test(url.pathname) ? 15_000_000 : /\/import$/.test(url.pathname) ? 2_000_000 : 100_000;
  const body = req.method === 'GET' ? {} : await readBody(req, limit);
  const result = await match.handler({ req, res, body, params, query: Object.fromEntries(url.searchParams), user, ip, sessionToken });
  if (!res.headersSent && !res.writableEnded) send(res, 200, result);
}

const cors = () => ({
  'Access-Control-Allow-Origin': process.env.WEBSITE_ORIGIN || 'https://innovativeais.com',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
});

export async function start({ port = config.port, host = config.host } = {}) {
  assertSecrets();
  await initDb();
  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      const status = err.status >= 400 && err.status < 600 ? err.status : 500;
      if (status === 500) console.error(new Date().toISOString(), req.method, req.url.split('?')[0], err);
      if (res.headersSent) return res.end();
      send(res, status, { error: status === 500 ? 'Something went wrong. See the server log.' : err.message });
    });
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(port, host, resolve));
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  const server = await start();
  console.log(`Dashboard running at ${config.appUrl}`);
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => server.close(async () => { await closeDb(); process.exit(0); }) && server.closeAllConnections());
  }
}
