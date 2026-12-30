// End-to-end tests against LOCAL MOCKS of Claude and LinkedIn. They never call the real services.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'liai-test-'));
const li = { posts: [], mode: 'ok' };

const listen = (handler) => new Promise((resolve) => { const s = http.createServer(handler).listen(0, '127.0.0.1', () => resolve(s)); });
const readAll = async (req) => { const c = []; for await (const x of req) c.push(x); return Buffer.concat(c); };
const json = (res, status, body, headers = {}) => { res.writeHead(status, { 'Content-Type': 'application/json', ...headers }); res.end(JSON.stringify(body)); };

let ai = { stop: 'end_turn', requests: [] };
function aiReply(schema) {
  const p = schema.properties;
  if (p.category) return { category: 'HOT', reason: 'Clear requirement with a timeline.', service_required: 'AI chatbot', missing_information: ['budget'] };
  if (p.theme) return { theme: 'Mock theme', goals: ['goal'], items: [{ date: new Date().toISOString().slice(0, 10), category: 'technical', topic: 'Mock topic', audience: 'CEOs', format: 'text' }] };
  if (p.slides) return { title: 'Mock', slides: [{ heading: 'One', body: 'a' }], caption: 'Caption', hashtags: ['AI'] };
  if (p.suggestions) return { summary: 'Mock summary', suggestions: ['Post more'] };
  if (p.subject) return { subject: 'Re: enquiry', body: 'Thank you for writing.' };
  return { title: `Mock post ${ai.requests.length}`, body: `Mock body ${ai.requests.length}`, hashtags: ['AI', '#Automation'], image_brief: 'Blue card' };
}

const claude = await listen(async (req, res) => {
  const body = JSON.parse(await readAll(req));
  ai.requests.push(body);
  const text = JSON.stringify(aiReply(body.output_config.format.schema));
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  send('message_start', { message: { id: 'msg_mock', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
  send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
  send('content_block_delta', { index: 0, delta: { type: 'text_delta', text } });
  send('content_block_stop', { index: 0 });
  send('message_delta', { delta: { stop_reason: ai.stop, stop_sequence: null }, usage: { output_tokens: 10 } });
  send('message_stop', {});
  res.end();
});

const linkedin = await listen(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const raw = await readAll(req);
  if (url.pathname === '/oauth/v2/accessToken') return json(res, 200, { access_token: 'mock-token', expires_in: 3600 });
  if (url.pathname === '/v2/userinfo') return json(res, 200, { sub: 'abc123' });
  if (url.pathname === '/rest/images') return json(res, 200, { value: { uploadUrl: `http://127.0.0.1:${linkedin.address().port}/upload`, image: 'urn:li:image:1' } });
  if (url.pathname === '/upload') { res.writeHead(201); return res.end(); }
  if (url.pathname === '/rest/posts') {
    if (li.mode === 'rate') return json(res, 429, { message: 'slow down' });
    if (li.mode === 'crash') return json(res, 500, { message: 'oops' });
    li.posts.push({ body: JSON.parse(raw), headers: req.headers });
    res.writeHead(201, { 'x-restli-id': `urn:li:share:${1000 + li.posts.length}` });
    return res.end();
  }
  if (url.pathname === '/rest/organizationalEntityShareStatistics') {
    const t = { impressionCount: 50, likeCount: 4, commentCount: 1, shareCount: 2, clickCount: 3, engagement: 0.2 };
    return json(res, 200, { elements: [url.search.includes('shares=List') ? { share: 'urn:li:share:1001', totalShareStatistics: t } : { totalShareStatistics: t }] });
  }
  if (url.pathname.startsWith('/rest/networkSizes/')) return json(res, 200, { firstDegreeSize: 321 });
  if (url.pathname === '/rest/organizationPageStatistics') return json(res, 403, { message: 'not allowed' });
  if (url.pathname === '/rest/leadFormResponses') {
    return json(res, 200, { elements: url.search.includes('COMPANY') ? [{ id: 'resp-1', versionedLeadGenFormUrn: 'urn:li:versionedLeadGenForm:(urn:li:leadGenForm:7,1)', formResponse: { answers: [
      { questionId: 1, answerDetails: { textQuestionAnswer: { answer: 'Asha' } } },
      { questionId: 2, answerDetails: { textQuestionAnswer: { answer: 'asha@example.com' } } },
      { questionId: 3, answerDetails: { textQuestionAnswer: { answer: 'Need a CRM' } } }] } }] : [] });
  }
  if (url.pathname === '/rest/leadForms/7') return json(res, 200, { content: { questions: [{ questionId: 1, predefinedField: 'FIRST_NAME' }, { questionId: 2, predefinedField: 'EMAIL' }, { questionId: 3, question: { localized: { en_US: 'What do you need?' } } }] } });
  json(res, 404, { message: 'mock: unknown path' });
});

Object.assign(process.env, {
  APP_HOME: tmp, ENV_FILE: path.join(tmp, 'none'), DATABASE_URL: '',
  APP_SECRET: 'test-secret-0123456789', SERVICE_TOKEN: 'test-service-0123456789', SETUP_CODE: 'setupcode1',
  ANTHROPIC_API_KEY: 'mock-key', ANTHROPIC_BASE_URL: `http://127.0.0.1:${claude.address().port}`,
  LINKEDIN_API_BASE: `http://127.0.0.1:${linkedin.address().port}`, LINKEDIN_AUTH_BASE: `http://127.0.0.1:${linkedin.address().port}`,
  LINKEDIN_ORG_CLIENT_ID: 'id', LINKEDIN_ORG_CLIENT_SECRET: 's', LINKEDIN_LEADS_CLIENT_ID: 'id', LINKEDIN_LEADS_CLIENT_SECRET: 's',
  LINKEDIN_ORGANIZATION_ID: '555',
});
delete process.env.ANTHROPIC_AUTH_TOKEN;

const { start } = await import('../backend/src/server.js');
const { closeDb, q, one } = await import('../backend/src/db.js');
const { escapeCommentary } = await import('../backend/src/linkedin.js');

let app;
let base;
let cookie = '';
before(async () => { app = await start({ port: 0, host: '127.0.0.1' }); base = `http://127.0.0.1:${app.address().port}`; });
after(async () => {
  for (const s of [app, claude, linkedin]) { s.close(); s.closeAllConnections(); }
  await closeDb();
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function call(pathname, { method = 'GET', body, headers = {}, auth = true, raw = false } = {}) {
  const res = await fetch(base + pathname, {
    method,
    redirect: 'manual',
    headers: { 'X-Requested-With': 'dashboard', ...(body ? { 'Content-Type': 'application/json' } : {}), ...(auth && cookie ? { Cookie: cookie } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const set = res.headers.get('set-cookie');
  if (set && auth) cookie = set.split(';')[0];
  return { status: res.status, headers: res.headers, data: raw ? await res.text() : await res.json().catch(() => null) };
}
const post = (p, body = {}, o = {}) => call(p, { method: 'POST', body, ...o });
const auto = (p, body = {}) => post(`/api/auto/${p}`, body, { auth: false, headers: { 'X-Service-Token': 'test-service-0123456789' } });
const newPost = async (n) => (await post('/api/posts', { title: `T${n}`, body: `Unique body ${n}` })).data;

test('security: setup, authentication, authorisation, CSRF, rate limit', async () => {
  assert.equal((await call('/api/dashboard')).status, 401);
  assert.equal((await post('/api/setup', { setupCode: 'wrong', email: 'a@b.co', name: 'A', password: 'longpassword1' })).status, 403);
  assert.equal((await post('/api/setup', { setupCode: 'setupcode1', email: 'admin@example.com', name: 'Admin', password: 'longpassword1' })).status, 200);
  assert.equal((await post('/api/setup', { setupCode: 'setupcode1', email: 'x@example.com', name: 'X', password: 'longpassword1' })).status, 409);
  const user = await one('SELECT password_hash FROM users');
  assert.match(user.password_hash, /^scrypt\$/);
  assert.equal((await post('/api/posts', { title: 't', body: 'b' }, { headers: { 'X-Requested-With': 'evil' } })).status, 403);
  assert.equal((await post('/api/auto/daily-content', {}, { auth: false })).status, 401);
  assert.equal((await call('/..%2f..%2fbackend/src/config.js', { raw: true })).status, 404);

  await post('/api/users', { email: 'staff@example.com', name: 'Staff', password: 'staffpassword1', role: 'staff' });
  const adminCookie = cookie;
  await post('/api/login', { email: 'staff@example.com', password: 'staffpassword1' });
  const draft = await newPost('staff');
  assert.equal((await post(`/api/posts/${draft.id}/approve`)).status, 403);
  assert.equal((await call('/api/settings')).status, 403);
  cookie = adminCookie;

  assert.equal((await post('/api/password', { current: 'wrong', password: 'anotherlongpass1' })).status, 403);
  assert.equal((await post('/api/password', { current: 'longpassword1', password: 'anotherlongpass1' })).status, 200);
  assert.equal((await call('/api/dashboard')).status, 200, 'stays signed in after changing password');

  let last;
  for (let i = 0; i < 11; i++) last = await post('/api/login', { email: 'no@example.com', password: 'x' }, { auth: false });
  assert.equal(last.status, 429);
});

test('AI generation saves a draft awaiting approval and queues one email', async () => {
  const { data, status } = await post('/api/posts/generate', { category: 'educational', topic: 'chatbots' });
  assert.equal(status, 200);
  assert.equal(data.status, 'pending_approval');
  assert.equal(data.hashtags, '#AI #Automation');
  const sent = ai.requests.at(-1);
  assert.equal(sent.model, 'claude-opus-5-6');
  assert.equal(sent.fallbacks, 'default');
  assert.equal((await one(`SELECT count(*)::int AS n FROM notifications WHERE dedupe_key LIKE $1`, [`approval-${data.id}-%`])).n, 1);

  ai.stop = 'refusal';
  assert.equal((await post('/api/posts/generate', {})).status, 422);
  ai.stop = 'end_turn';
});

test('daily job creates at most one draft; weekly plan is not duplicated', async () => {
  assert.ok((await auto('daily-content')).data.created);
  assert.ok((await auto('daily-content')).data.skipped);
  assert.equal((await auto('weekly-calendar')).status, 200);
  assert.ok((await auto('weekly-calendar')).data.skipped);
});

test('approval, scheduling, cancellation and LinkedIn publishing', async () => {
  const connect = await call('/api/linkedin/connect/organization');
  assert.equal(connect.status, 302);
  const state = new URL(connect.headers.get('location')).searchParams.get('state');
  assert.equal((await call(`/api/linkedin/callback?code=c&state=wrong`)).status, 401);
  assert.equal((await call(`/api/linkedin/callback?code=c&state=${state}`)).status, 302);
  const stored = await one(`SELECT * FROM linkedin_connections WHERE target='organization'`);
  assert.ok(!stored.access_token_enc.includes('mock-token'), 'token is encrypted at rest');

  const p = await newPost('publish');
  await auto('publish-queued');
  assert.equal(li.posts.length, 0, 'unapproved posts are never published');

  const future = new Date(Date.now() + 3600_000).toISOString();
  assert.equal((await post(`/api/posts/${p.id}/approve`, { scheduled_at: '2000-01-01T00:00:00Z' })).status, 400);
  assert.equal((await post(`/api/posts/${p.id}/approve`, { scheduled_at: future })).data.status, 'approved');
  await auto('publish-scheduled');
  assert.equal(li.posts.length, 0, 'not due yet');
  assert.equal((await post(`/api/posts/${p.id}/cancel`)).data.status, 'pending_approval');

  await post(`/api/posts/${p.id}/approve`);
  assert.equal((await call(`/api/posts/${p.id}`, { method: 'PATCH', body: { body: 'Edited (v2) #AI' } })).data.status, 'pending_approval', 'editing removes approval');
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]).toString('base64');
  assert.equal((await post(`/api/posts/${p.id}/asset`, { filename: 'x.exe', data: Buffer.from('MZ').toString('base64') })).status, 400);
  assert.equal((await post(`/api/posts/${p.id}/asset`, { filename: 'x.png', data: png })).status, 200);
  await post(`/api/posts/${p.id}/approve`);

  const [a, b] = await Promise.all([auto('publish-queued'), auto('publish-queued')]);
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.equal(li.posts.length, 1, 'concurrent runs publish only once');
  const sent = li.posts[0];
  assert.equal(sent.body.author, 'urn:li:organization:555');
  assert.equal(sent.body.content.media.id, 'urn:li:image:1');
  assert.ok(sent.body.commentary.startsWith('Edited \\(v2\\) #AI'));
  assert.equal(sent.headers['linkedin-version'], '202611');
  assert.equal((await one('SELECT status FROM posts WHERE id=$1', [p.id])).status, 'published');

  const copy = (await post('/api/posts', { title: 'copy', body: 'Edited (v2) #AI' })).data;
  assert.equal((await post(`/api/posts/${copy.id}/approve`)).status, 409, 'duplicate text is blocked');
});

test('failed publishing: rate limit retries safely, unknown outcome never auto-retries', async () => {
  const limited = await newPost('limited');
  await post(`/api/posts/${limited.id}/approve`);
  li.mode = 'rate';
  await auto('publish-queued');
  let row = await one('SELECT * FROM posts WHERE id=$1', [limited.id]);
  assert.equal(row.status, 'approved');
  assert.ok(row.next_attempt_at);
  await q(`UPDATE posts SET status='rejected' WHERE id=$1`, [limited.id]);

  const unknown = await newPost('unknown');
  await post(`/api/posts/${unknown.id}/approve`);
  li.mode = 'crash';
  await auto('publish-queued');
  li.mode = 'ok';
  await auto('publish-queued');
  row = await one('SELECT * FROM posts WHERE id=$1', [unknown.id]);
  assert.equal(row.status, 'needs_check');
  assert.equal((await post(`/api/posts/${unknown.id}/retry`)).status, 409);
  assert.equal((await post(`/api/posts/${unknown.id}/retry`, { confirmed_not_published: true })).data.status, 'approved');
});

test('website enquiry: validation, honeypot, duplicates', async () => {
  const lead = { name: 'Ravi', email: 'ravi@example.com', message: '=HYPERLINK("x") We need a chatbot next month', company: 'Acme' };
  assert.equal((await post('/api/public/enquiry', { name: 'R', email: 'bad', message: 'm' }, { auth: false })).status, 400);
  assert.equal((await post('/api/public/enquiry', { ...lead, company_url_confirm: 'spam' }, { auth: false })).status, 200);
  assert.equal((await one('SELECT count(*)::int AS n FROM leads')).n, 0);
  assert.equal((await post('/api/public/enquiry', lead, { auth: false })).status, 200);
  assert.equal((await auto('website-enquiry', lead)).status, 200);
  assert.equal((await one('SELECT count(*)::int AS n FROM leads')).n, 1, 'no duplicate');
  const csv = await call('/api/leads/export', { raw: true });
  assert.ok(csv.data.includes(`"'=HYPERLINK`), 'spreadsheet formulas are neutralised');
});

test('LinkedIn Lead Sync maps form answers and prevents duplicates', async () => {
  const connect = await call('/api/linkedin/connect/leads');
  await call(`/api/linkedin/callback?code=c&state=${new URL(connect.headers.get('location')).searchParams.get('state')}`);
  assert.equal((await auto('linkedin-leads')).data.created, 1);
  assert.equal((await auto('linkedin-leads')).data.created, 0);
  const row = await one(`SELECT * FROM leads WHERE source='linkedin'`);
  assert.equal(row.email, 'asha@example.com');
  assert.equal(row.requirement, 'What do you need?: Need a CRM');
});

test('AI scoring, CRM updates, drafts, reminders and Sheets sync', async () => {
  assert.equal((await auto('qualify-leads')).data.qualified, 2);
  const lead = await one(`SELECT * FROM leads WHERE source='website'`);
  assert.equal(lead.score, 'HOT');
  assert.match(lead.score_reason, /Missing: budget/);
  assert.ok(!JSON.stringify(ai.requests.map((r) => r.messages)).includes('ravi@example.com'), 'contact details are not sent to the AI');

  const updated = (await call(`/api/leads/${lead.id}`, { method: 'PATCH', body: { status: 'contacted', follow_up_date: '2020-01-01', note: 'Called', assigned_to: 1, meeting_at: new Date(Date.now() + 86400000).toISOString() } })).data;
  assert.equal(updated.status, 'contacted');
  assert.ok(updated.activities.some((a) => a.detail === 'new → contacted'));
  assert.equal((await call(`/api/leads/${lead.id}`, { method: 'PATCH', body: { status: 'bogus' } })).status, 400);

  assert.equal((await auto('follow-ups')).data.due, 1);
  await auto('follow-ups');
  assert.equal((await one(`SELECT count(*)::int AS n FROM notifications WHERE kind='follow_up'`)).n, 1);

  assert.equal((await auto('reply-drafts')).data.drafted, 1);
  const draft = await one('SELECT * FROM drafts');
  assert.equal((await call(`/api/drafts/${draft.id}`, { method: 'PATCH', body: { status: 'approved' } })).data.status, 'approved');

  const pending = (await auto('crm/pending')).data.items;
  assert.equal(pending.length, 2);
  await auto('crm/ack', { ids: pending.map((l) => l.id) });
  assert.equal((await auto('crm/pending')).data.items.length, 0);
});

test('email outbox is claimed once and acknowledged', async () => {
  const first = (await auto('notifications/claim')).data.items;
  assert.ok(first.length > 0);
  assert.equal(first[0].to, 'info@innovativeais.com');
  const second = (await auto('notifications/claim')).data.items;
  assert.ok(!second.some((n) => first.some((f) => f.id === n.id)));
  await auto('notifications/ack', { id: first[0].id, ok: true });
  assert.equal((await one('SELECT status FROM notifications WHERE id=$1', [first[0].id])).status, 'sent');
});

test('analytics, CSV import, weekly report, error log, dashboard', async () => {
  const collected = (await auto('analytics')).data;
  assert.ok(collected.saved > 0);
  assert.equal(collected.errors.length, 1, 'a forbidden metric is reported, not invented');
  const data = (await call('/api/analytics')).data;
  assert.equal(data.page.find((m) => m.name === 'followers').value, 321);
  assert.ok(!data.page.some((m) => m.name === 'page_views'));
  assert.equal((await post('/api/analytics/import', { csv: 'date,impressions\n2026-01-05,abc' })).status, 400);
  assert.equal((await post('/api/analytics/import', { csv: 'date,impressions\n2026-01-05,"1,200"' })).data.saved, 1);

  assert.equal((await auto('weekly-report')).status, 200);
  const report = await one('SELECT * FROM reports');
  assert.match(report.body, /Suggested strategy/);
  assert.equal((await one(`SELECT status FROM notifications WHERE kind='weekly_report'`)).status, 'held');
  await post(`/api/reports/${report.id}/send`);
  assert.equal((await one(`SELECT status FROM notifications WHERE kind='weekly_report'`)).status, 'pending');

  await auto('errors', { workflow: 'WF05', message: 'boom' });
  await auto('errors', { workflow: 'WF05', message: 'boom again' });
  assert.equal((await one(`SELECT count(*)::int AS n FROM notifications WHERE kind='workflow_error'`)).n, 1);

  assert.equal((await auto('repurpose')).status, 200);
  const files = (await auto('assets/pending')).data.items;
  assert.equal(files.length, 1);
  assert.equal((await call(`/api/auto/assets/${files[0].id}`, { auth: false, raw: true, headers: { 'X-Service-Token': 'test-service-0123456789' } })).status, 200);
  assert.equal((await call(`/api/auto/assets/${files[0].id}`, { auth: false })).status, 401);

  const dash = (await call('/api/dashboard')).data;
  assert.equal(dash.leads.total, 2);
  assert.equal(dash.content.published, 1);
});

test('LinkedIn text escaping keeps hashtags', () => {
  assert.equal(escapeCommentary('a_b (x) #Tag #'), 'a\\_b \\(x\\) #Tag \\#');
});
