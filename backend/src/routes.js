import fs from 'node:fs';
import path from 'node:path';
import { config, randomSecret } from './config.js';
import { q, one, audit, notify } from './db.js';
import * as content from './content.js';
import * as leads from './leads.js';
import * as reporting from './reporting.js';
import * as li from './linkedin.js';
import { aiConfigured, companyProfile } from './ai.js';
import { CATEGORIES, TONES, LENGTHS, REPLY_KINDS } from './prompts.js';
import { HttpError, bad, str, oneOf, int, email, dateOnly, dateTime, sha256, safeEqual, hashPassword, verifyPassword, rateLimit } from './util.js';

export const routes = [];
// auth: 'public' | 'user' | 'admin' | 'service'
const route = (method, pattern, auth, handler) => {
  const keys = [];
  const regex = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; })}$`);
  routes.push({ method, regex, keys, auth, handler });
};

const SESSION_HOURS = 12;
const cookie = (value, maxAge) => `session=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${config.secureCookies ? '; Secure' : ''}`;

async function startSession(res, user) {
  const token = randomSecret();
  await q('DELETE FROM sessions WHERE expires_at < now()');
  await q('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES ($1,$2,$3)', [sha256(token), user.id, new Date(Date.now() + SESSION_HOURS * 3600_000).toISOString()]);
  res.setHeader('Set-Cookie', cookie(token, SESSION_HOURS * 3600));
}

const password = (v) => {
  if (typeof v !== 'string' || v.length < 10 || v.length > 200) throw bad('Password must be at least 10 characters');
  return v;
};

const hasUsers = async () => (await one('SELECT count(*)::int AS n FROM users')).n > 0;

// ---------- public ----------
route('GET', '/health', 'public', async () => { await q('SELECT 1'); return { ok: true }; });

route('GET', '/api/session', 'public', async ({ user }) => ({
  needsSetup: !(await hasUsers()),
  user: user && { id: user.id, name: user.name, email: user.email, role: user.role },
}));

route('POST', '/api/setup', 'public', async ({ body, res, ip }) => {
  rateLimit(`setup:${ip}`, 10, 900_000);
  if (await hasUsers()) throw new HttpError(409, 'Setup is already complete.');
  if (!safeEqual(body.setupCode || '', config.setupCode)) throw new HttpError(403, 'Wrong setup code. It is the SETUP_CODE line in your settings file.');
  const user = await one(`INSERT INTO users(email,name,password_hash,role) VALUES ($1,$2,$3,'admin') RETURNING *`,
    [email(body.email, 'email', true), str(body.name, 'name', { max: 100, required: true }), hashPassword(password(body.password))]);
  await audit(user.email, 'setup.admin_created');
  await startSession(res, user);
  return { ok: true };
});

route('POST', '/api/login', 'public', async ({ body, res, ip }) => {
  rateLimit(`login:${ip}`, 10, 900_000);
  const user = await one('SELECT * FROM users WHERE email=$1 AND active', [String(body.email || '').trim().toLowerCase()]);
  if (!user || !verifyPassword(String(body.password || ''), user.password_hash)) {
    await audit(String(body.email || '').slice(0, 100), 'login.failed', ip);
    throw new HttpError(401, 'Wrong email or password');
  }
  await startSession(res, user);
  await audit(user.email, 'login');
  return { ok: true };
});

route('POST', '/api/logout', 'public', async ({ res, sessionToken }) => {
  if (sessionToken) await q('DELETE FROM sessions WHERE token_hash=$1', [sha256(sessionToken)]);
  res.setHeader('Set-Cookie', cookie('', 0));
  return { ok: true };
});

route('POST', '/api/password', 'user', async ({ body, res, user }) => {
  rateLimit(`password:${user.id}`, 5, 900_000);
  if (!verifyPassword(String(body.current || ''), user.password_hash)) throw new HttpError(403, 'Your current password is wrong');
  await q('UPDATE users SET password_hash=$2 WHERE id=$1', [user.id, hashPassword(password(body.password))]);
  await q('DELETE FROM sessions WHERE user_id=$1', [user.id]);
  await startSession(res, user);
  await audit(user.email, 'password.changed');
  return { ok: true };
});

// Website enquiry form. Public, so it is validated, rate limited and has a honeypot field.
export async function enquiry(body, source = 'website') {
  if (body.company_url_confirm) return { ok: true }; // bots fill hidden fields
  const input = {
    contact_name: body.name || body.contact_name, email: body.email, phone: body.phone, company_name: body.company || body.company_name,
    job_title: body.job_title, website: body.website, industry: body.industry, service: body.service,
    requirement: body.message || body.requirement, budget: body.budget, timeline: body.timeline,
  };
  if (!str(input.requirement, 'message', { max: 4000 })) throw bad('Please tell us what you need.');
  await leads.createLead(input, { source });
  return { ok: true };
}
route('POST', '/api/public/enquiry', 'public', async ({ body, ip }) => {
  rateLimit(`enquiry:${ip}`, 5, 600_000);
  rateLimit('enquiry:all', 200, 3600_000);
  return enquiry(body);
});

// ---------- LinkedIn OAuth ----------
const oauthStates = new Map();
route('GET', '/api/linkedin/connect/:target', 'admin', async ({ params, res }) => {
  const target = oneOf(params.target, ['member', 'organization', 'leads'], 'target');
  const state = randomSecret(16);
  oauthStates.set(state, { target, expires: Date.now() + 600_000 });
  res.writeHead(302, { Location: li.authorizeUrl(target, state) });
  res.end();
});
route('GET', '/api/linkedin/callback', 'public', async ({ query, res }) => {
  const pending = oauthStates.get(query.state);
  oauthStates.delete(query.state);
  let message = 'connected';
  if (!pending || pending.expires < Date.now()) throw new HttpError(401, 'This sign-in link expired. Start again from Settings.');
  if (query.error) message = query.error_description || query.error;
  else {
    try { await li.completeAuthorization(pending.target, String(query.code || '')); } catch (e) { message = e.message; }
  }
  res.writeHead(302, { Location: `/?linkedin=${encodeURIComponent(message)}#settings` });
  res.end();
});

// ---------- content ----------
route('GET', '/api/meta', 'user', async () => ({
  categories: CATEGORIES, tones: TONES, lengths: Object.keys(LENGTHS), replyKinds: REPLY_KINDS, leadStatuses: leads.STATUSES, scores: leads.SCORES,
  aiConfigured: aiConfigured(), users: await q('SELECT id,name FROM users WHERE active ORDER BY name'),
}));
route('GET', '/api/dashboard', 'user', () => reporting.dashboard());

route('GET', '/api/posts', 'user', async ({ query }) => {
  const where = [];
  const params = [];
  if (query.status) {
    const list = String(query.status).split(',');
    where.push(`status IN (${list.map((s) => { params.push(s); return `$${params.length}`; }).join(',')})`);
  }
  if (query.search) { params.push(`%${String(query.search).slice(0, 100).replace(/[%_\\]/g, '\\$&')}%`); where.push(`(title ILIKE $${params.length} OR body ILIKE $${params.length})`); }
  if (query.from) { params.push(dateTime(query.from, 'from')); where.push(`COALESCE(scheduled_at,published_at) >= $${params.length}`); }
  if (query.to) { params.push(dateTime(query.to, 'to')); where.push(`COALESCE(scheduled_at,published_at) < $${params.length}`); }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const size = Math.min(300, Math.max(1, Number(query.size) || 10));
  const page = Math.max(1, Number(query.page) || 1);
  const total = (await one(`SELECT count(*)::int AS n FROM posts ${clause}`, params)).n;
  const rows = await q(`SELECT p.*, (SELECT id FROM assets a WHERE a.post_id=p.id ORDER BY a.id DESC LIMIT 1) AS asset_id,
    (SELECT mime FROM assets a WHERE a.post_id=p.id ORDER BY a.id DESC LIMIT 1) AS asset_mime
    FROM posts p ${clause} ORDER BY p.updated_at DESC, p.id DESC LIMIT ${size} OFFSET ${(page - 1) * size}`, params);
  return { rows, total, page, size };
});
route('GET', '/api/posts/:id', 'user', ({ params }) => content.getPost(params.id));
route('POST', '/api/posts', 'user', ({ body, user }) => content.createPost(body, { actor: user.email, status: body.draft ? 'draft' : 'pending_approval' }));
route('POST', '/api/posts/generate', 'user', ({ body, user }) => content.generatePost(body, { actor: user.email }));
route('PATCH', '/api/posts/:id', 'user', ({ params, body, user }) => content.updatePost(params.id, body, user.email));
route('POST', '/api/posts/:id/approve', 'admin', ({ params, body, user }) => content.approve(params.id, body, user));
route('POST', '/api/posts/:id/reject', 'admin', ({ params, body, user }) => content.reject(params.id, body, user));
route('POST', '/api/posts/:id/schedule', 'admin', ({ params, body, user }) => content.schedule(params.id, body, user));
route('POST', '/api/posts/:id/cancel', 'admin', ({ params, user }) => content.cancel(params.id, user));
route('POST', '/api/posts/:id/retry', 'admin', ({ params, body, user }) => content.retry(params.id, body, user));
route('POST', '/api/posts/:id/mark-published', 'admin', ({ params, body, user }) => content.markPublished(params.id, body, user));
route('POST', '/api/posts/:id/publish-now', 'admin', async ({ params }) => content.publishOne(int(params.id, 'post id')));
route('POST', '/api/posts/:id/regenerate', 'user', ({ params, body, user }) => content.regenerate(params.id, body, user));
route('POST', '/api/posts/:id/asset', 'user', ({ params, body, user }) => content.saveAsset(params.id, body, user.email));
route('DELETE', '/api/posts/:id/asset', 'user', async ({ params, user }) => { await content.removeAsset(params.id, user.email); return { ok: true }; });
route('GET', '/api/assets/:id', 'user', async ({ params, res }) => {
  const asset = await one('SELECT * FROM assets WHERE id=$1', [int(params.id, 'asset id')]);
  if (!asset) throw new HttpError(404, 'File not found');
  res.writeHead(200, { 'Content-Type': asset.mime, 'Content-Disposition': `inline; filename="${asset.stored_name}"` });
  fs.createReadStream(path.join(content.uploadsDir(), asset.stored_name)).on('error', () => res.end()).pipe(res);
});

route('GET', '/api/plans', 'user', () => q('SELECT * FROM plans ORDER BY period_start DESC, kind LIMIT 24'));
route('POST', '/api/plans', 'user', ({ body }) => content.createPlan(body));
route('GET', '/api/carousels', 'user', () => q('SELECT * FROM carousels ORDER BY id DESC LIMIT 20'));
route('POST', '/api/carousels', 'user', ({ body }) => (body.slides && Array.isArray(body.slides) ? content.saveCarousel(body.topic, body.slides, body.caption) : content.createCarousel(body)));
route('POST', '/api/repurpose', 'user', ({ body, user }) => content.repurpose(body, { actor: user.email }));

// ---------- leads & CRM ----------
route('GET', '/api/leads', 'user', ({ query }) => leads.listLeads(query));
route('GET', '/api/leads/export', 'admin', async ({ res, user }) => {
  await audit(user.email, 'leads.exported');
  res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="leads.csv"' });
  res.end(`\uFEFF${await leads.exportCsv()}`);
});
route('GET', '/api/leads/:id', 'user', ({ params }) => leads.getLead(params.id));
route('POST', '/api/leads', 'user', ({ body, user }) => leads.createLead(body, { source: 'manual', userId: user.id }));
route('PATCH', '/api/leads/:id', 'user', ({ params, body, user }) => leads.updateLead(params.id, body, user));
route('DELETE', '/api/leads/:id', 'admin', async ({ params, user }) => { await leads.deleteLead(params.id, user); return { ok: true }; });
route('POST', '/api/leads/:id/qualify', 'user', ({ params }) => leads.qualifyLead(params.id));
route('GET', '/api/follow-ups', 'user', () => leads.followUps());
route('POST', '/api/drafts', 'user', ({ body }) => leads.createDraft(body));
route('GET', '/api/drafts', 'user', () => q(`SELECT d.*, l.contact_name, l.email FROM drafts d LEFT JOIN leads l ON l.id=d.lead_id WHERE d.status<>'discarded' ORDER BY d.id DESC LIMIT 50`));
route('PATCH', '/api/drafts/:id', 'user', ({ params, body, user }) => leads.updateDraft(params.id, body, user));

// ---------- analytics ----------
route('GET', '/api/analytics', 'user', () => reporting.analytics());
route('POST', '/api/analytics/collect', 'admin', () => reporting.collectAnalytics());
route('POST', '/api/analytics/import', 'admin', ({ body, user }) => reporting.importCsv(body.csv, user));
route('GET', '/api/reports', 'user', () => q('SELECT * FROM reports ORDER BY week_start DESC LIMIT 12'));
route('POST', '/api/reports', 'admin', () => reporting.weeklyReport({ force: true }));
route('POST', '/api/reports/:id/send', 'admin', async ({ params }) => {
  const report = await one('SELECT * FROM reports WHERE id=$1', [int(params.id, 'report id')]);
  if (!report) throw new HttpError(404, 'Report not found');
  await q(`UPDATE notifications SET status='pending', body=$2 WHERE dedupe_key=$1 AND status IN ('held','failed')`, [`report-${report.week_start}`, report.body]);
  return { queued: true };
});

// ---------- automation, settings ----------
route('GET', '/api/automation', 'user', async () => ({
  runs: await q('SELECT * FROM workflow_runs ORDER BY id DESC LIMIT 50'),
  latest: await q('SELECT DISTINCT ON (workflow) workflow, ok, created_at, detail FROM workflow_runs ORDER BY workflow, id DESC'),
  notifications: await q('SELECT id,kind,subject,status,created_at,sent_at FROM notifications ORDER BY id DESC LIMIT 30'),
}));

route('GET', '/api/settings', 'admin', async () => ({
  companyProfile: await companyProfile(),
  autoSendReport: (await one(`SELECT value FROM settings WHERE key='auto_send_report'`))?.value === 'true',
  linkedin: await li.connections(),
  redirectUri: config.linkedin.redirectUri,
  organizationId: config.linkedin.organizationId,
  aiConfigured: aiConfigured(),
  aiModel: config.ai.model,
  notifyEmail: config.notifyEmail,
  timezone: config.timezone,
  users: await q('SELECT id,name,email,role,active FROM users ORDER BY id'),
  audit: await q('SELECT actor,action,detail,created_at FROM audit_log ORDER BY id DESC LIMIT 30'),
}));
route('PATCH', '/api/settings', 'admin', async ({ body, user }) => {
  const set = (k, v) => q('INSERT INTO settings(key,value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value=$2', [k, v]);
  if (body.companyProfile !== undefined) await set('company_profile', str(body.companyProfile, 'company profile', { max: 6000, required: true }));
  if (body.autoSendReport !== undefined) await set('auto_send_report', String(body.autoSendReport === true));
  await audit(user.email, 'settings.updated');
  return { ok: true };
});
route('DELETE', '/api/settings/linkedin/:target', 'admin', async ({ params }) => { await li.disconnect(params.target); return { ok: true }; });
route('POST', '/api/users', 'admin', async ({ body, user }) => {
  const mail = email(body.email, 'email', true);
  if (await one('SELECT 1 FROM users WHERE email=$1', [mail])) throw new HttpError(409, 'That email already has an account');
  await q('INSERT INTO users(email,name,password_hash,role) VALUES ($1,$2,$3,$4)',
    [mail, str(body.name, 'name', { max: 100, required: true }), hashPassword(password(body.password)), oneOf(body.role, ['admin', 'staff'], 'role', 'staff')]);
  await audit(user.email, 'user.created', mail);
  return { ok: true };
});
route('PATCH', '/api/users/:id', 'admin', async ({ params, body, user }) => {
  const id = int(params.id, 'user id');
  if (id === user.id) throw bad('You cannot disable your own account');
  await q('UPDATE users SET active=$2 WHERE id=$1', [id, body.active === true]);
  if (body.active !== true) await q('DELETE FROM sessions WHERE user_id=$1', [id]);
  await audit(user.email, 'user.updated', `#${id}`);
  return { ok: true };
});

// ---------- n8n (service token) ----------
const auto = (path, workflow, handler) => route('POST', `/api/auto/${path}`, 'service', async (ctx) => {
  try {
    const result = await handler(ctx);
    const failed = result?.results?.filter((r) => r.error) || [];
    await q('INSERT INTO workflow_runs(workflow,ok,detail) VALUES ($1,$2,$3)', [workflow, !failed.length, JSON.stringify(result ?? {}).slice(0, 500)]);
    return result;
  } catch (err) {
    await q('INSERT INTO workflow_runs(workflow,ok,detail) VALUES ($1,false,$2)', [workflow, String(err.message).slice(0, 500)]);
    throw err;
  }
});

auto('daily-content', 'WF01', () => content.dailyDraft());
auto('weekly-calendar', 'WF02', () => content.createPlan({ kind: 'weekly' }, { auto: true }));
auto('monthly-plan', 'WF03', () => content.createPlan({ kind: 'monthly' }, { auto: true }));
auto('notifications/claim', 'WF04', async () => {
  // Claimed rows that were never acknowledged are NOT resent automatically.
  await q(`UPDATE notifications SET status='failed' WHERE status='sending' AND claimed_at < now() - interval '30 minutes'`);
  const items = await q(`UPDATE notifications SET status='sending', claimed_at=now() WHERE id IN (SELECT id FROM notifications WHERE status='pending' ORDER BY id LIMIT 10) AND status='pending' RETURNING id,subject,body`);
  return { items: items.map((n) => ({ ...n, to: config.notifyEmail })) };
});
auto('notifications/ack', 'WF04', async ({ body }) => {
  await q(`UPDATE notifications SET status=$2, sent_at=CASE WHEN $2='sent' THEN now() END WHERE id=$1 AND status='sending'`, [int(body.id, 'id'), body.ok === false ? 'failed' : 'sent']);
  return { ok: true };
});
auto('publish-queued', 'WF05', () => content.processQueue('queued'));
auto('publish-scheduled', 'WF06', () => content.processQueue('scheduled'));
auto('linkedin-leads', 'WF07', async () => {
  const connected = (await li.connections()).find((c) => c.target === 'leads').connected;
  if (!connected) return { skipped: 'LinkedIn Lead Sync is not connected' };
  const last = (await one(`SELECT value FROM settings WHERE key='lead_sync_at'`))?.value;
  const started = Date.now();
  // Overlap by a day; duplicates are ignored by LinkedIn response ID.
  const found = await li.fetchLeadResponses(last ? Number(last) - 86400000 : started - 30 * 86400000);
  let created = 0;
  for (const lead of found) {
    const r = await leads.createLead(lead, { source: 'linkedin', externalId: lead.external_id, isTest: lead.is_test });
    if (!r.duplicate) created++;
  }
  await q(`INSERT INTO settings(key,value) VALUES ('lead_sync_at',$1) ON CONFLICT (key) DO UPDATE SET value=$1`, [String(started)]);
  return { received: found.length, created };
});
auto('website-enquiry', 'WF08', ({ body }) => enquiry(body));
auto('qualify-leads', 'WF09', () => leads.qualifyPending());
auto('crm/pending', 'WF10', async () => ({ items: await leads.leadsToSync() }));
auto('crm/ack', 'WF10', ({ body }) => leads.markSynced(body.ids));
auto('follow-ups', 'WF11', () => leads.sendReminders());
auto('reply-drafts', 'WF12', () => leads.draftPending());
auto('analytics', 'WF13', async () => {
  if (!(await li.connections()).find((c) => c.target === 'organization').connected) return { skipped: 'LinkedIn company page is not connected' };
  return reporting.collectAnalytics();
});
auto('weekly-report', 'WF14', async () => ({ id: (await reporting.weeklyReport()).id }));
auto('errors', 'WF15', async ({ body }) => {
  const name = str(body.workflow, 'workflow', { max: 100 }) || 'unknown workflow';
  const message = String(body.message || 'unknown error').slice(0, 1000);
  await audit('n8n', 'workflow.error', `${name}: ${message}`);
  // One alert per workflow per hour.
  await notify('workflow_error', `Automation error in ${name}`, `${message}\n\n${config.appUrl}/#automation`, { dedupeKey: `err-${name}-${new Date().toISOString().slice(0, 13)}` });
  return { ok: true };
});
auto('repurpose', 'WF16', () => content.repurpose({}, {}));
auto('assets/pending', 'WF17', async () => ({ items: await q('SELECT id, filename, mime FROM assets WHERE drive_file_id IS NULL ORDER BY id LIMIT 10') }));
auto('assets/ack', 'WF17', async ({ body }) => {
  await q('UPDATE assets SET drive_file_id=$2 WHERE id=$1', [int(body.id, 'id'), str(body.drive_file_id, 'drive file id', { max: 200, required: true })]);
  return { ok: true };
});
route('GET', '/api/auto/assets/:id', 'service', async (ctx) => routes.find((r) => r.method === 'GET' && r.regex.test('/api/assets/1')).handler(ctx));
