import { drawSlide, pngBase64, pdfBase64 } from './slides.js';

const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const label = (v) => String(v ?? '').replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
const badge = (v) => (v ? `<span class="badge ${esc(v)}">${esc(label(v))}</span>` : '<span class="muted">—</span>');
const when = (v) => (v ? new Date(v).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '—');
const localInput = (v) => { if (!v) return ''; const d = new Date(v); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
const ymd = (d) => new Intl.DateTimeFormat('en-CA').format(d);
const options = (list, selected, blank) => (blank !== undefined ? `<option value="">${esc(blank)}</option>` : '') +
  list.map((o) => { const [v, t] = Array.isArray(o) ? o : [o, label(o)]; return `<option value="${esc(v)}"${String(v) === String(selected ?? '') ? ' selected' : ''}>${esc(t)}</option>`; }).join('');
const table = (heads, rows, empty = 'Nothing here yet.') => (rows.length
  ? `<div class="table-wrap"><table><thead><tr>${heads.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`
  : `<p class="empty">${esc(empty)}</p>`);
const formData = (form) => Object.fromEntries(new FormData(form));

let me = null;
let meta = null;
const state = { leads: {}, approvals: {}, published: {}, month: new Date(), carousel: null };

function toast(message, isError) {
  const el = document.createElement('div');
  el.className = `toast${isError ? ' bad' : ''}`;
  el.textContent = message;
  $('#toast').append(el);
  setTimeout(() => el.remove(), 6000);
}

async function api(path, method = 'GET', body) {
  const res = await fetch(path, { method, headers: { 'X-Requested-With': 'dashboard', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && me) { me = null; await boot(); }
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

// ---------- pages ----------
const PAGES = [
  ['dashboard', 'Dashboard'], ['generator', 'AI Content Generator'], ['calendar', 'Content Calendar'], ['approvals', 'Approval Queue'],
  ['published', 'Published Posts'], ['leads', 'Lead Management'], ['pipeline', 'CRM Pipeline'], ['followups', 'Follow-up Tasks'],
  ['analytics', 'Analytics'], ['assistant', 'AI Assistant'], ['automation', 'Automation Workflows'], ['settings', 'Settings'],
];

const aiNotice = () => (meta.aiConfigured ? '' : '<div class="notice">AI is not set up yet. Add your Claude API key to the settings file and restart. You can still write posts and manage leads manually. See docs/setup-guide.md.</div>');

const pager = (data, key) => {
  const pages = Math.max(1, Math.ceil(data.total / data.size));
  return `<div class="row between"><span class="muted">${data.total} total · page ${data.page} of ${pages}</span><span class="row">
    <button class="alt small" data-action="page" data-key="${key}" data-page="${data.page - 1}" ${data.page <= 1 ? 'disabled' : ''}>Previous</button>
    <button class="alt small" data-action="page" data-key="${key}" data-page="${data.page + 1}" ${data.page >= pages ? 'disabled' : ''}>Next</button></span></div>`;
};

const postRows = (rows) => rows.map((p) => `<tr class="click" data-action="open-post" data-id="${p.id}">
  <td><b>${esc(p.title)}</b><div class="muted">${esc(p.body.slice(0, 110))}…</div>${p.last_error ? `<div class="error muted">${esc(p.last_error)}</div>` : ''}</td>
  <td>${badge(p.category)}</td><td>${esc(p.target === 'member' ? 'Personal' : 'Company page')}</td><td>${badge(p.status)}</td>
  <td>${when(p.published_at || p.scheduled_at || p.created_at)}</td></tr>`);

const views = {
  async dashboard() {
    const d = await api('/api/dashboard');
    const stats = [['Content generated', d.content.generated], ['Pending approvals', d.content.pending], ['Scheduled posts', d.content.scheduled], ['Published posts', d.content.published],
      ['Total leads', d.leads.total], ['Hot leads', d.leads.hot], ['Follow-ups due', d.leads.due], ['Meetings', d.leads.meetings], ['Quotations', d.leads.quotations],
      ['Projects won', d.leads.won], ['Conversion rate', d.leads.conversion === null ? '—' : `${d.leads.conversion}%`]];
    const max = Math.max(1, ...d.pipeline.map((p) => p.n));
    return `<h1>Dashboard</h1>${aiNotice()}
      ${d.content.problems ? `<div class="notice">${d.content.problems} post(s) need attention. <a href="#published">View them</a></div>` : ''}
      <div class="grid">${stats.map(([t, v]) => `<div class="stat"><b>${v}</b><span>${t}</span></div>`).join('')}</div>
      <div class="two">
        <div class="card"><h2>Lead pipeline</h2>${d.pipeline.length ? meta.leadStatuses.map((s) => { const n = d.pipeline.find((p) => p.status === s)?.n || 0; return `<div class="muted">${label(s)} (${n})</div><div class="bar" style="width:${(n / max) * 100}%"></div>`; }).join('') : '<p class="empty">No leads yet.</p>'}</div>
        <div class="card"><h2>Upcoming posts</h2>${table(['Post', 'When'], d.upcoming.map((p) => `<tr class="click" data-action="open-post" data-id="${p.id}"><td>${esc(p.title)}</td><td>${p.scheduled_at ? when(p.scheduled_at) : 'Next publishing run'}</td></tr>`), 'No approved posts waiting.')}
          <h2>Upcoming meetings</h2>${table(['Contact', 'When'], d.meetings.map((m) => `<tr class="click" data-action="open-lead" data-id="${m.id}"><td>${esc(m.contact_name)}</td><td>${when(m.meeting_at)}</td></tr>`), 'No meetings booked.')}</div>
      </div>`;
  },

  async generator() {
    const carousels = await api('/api/carousels');
    return `<h1>AI Content Generator</h1>${aiNotice()}
      <form class="card form" data-submit="generate">
        <h2 class="wide">Generate a post</h2>
        <label class="wide">Topic (leave empty and the AI picks one)<input name="topic" maxlength="500" placeholder="e.g. How AI calling agents qualify real estate enquiries"></label>
        <label>Category<select name="category">${options(meta.categories)}</select></label>
        <label>Tone<select name="tone">${options(meta.tones)}</select></label>
        <label>Length<select name="length">${options(meta.lengths, 'medium')}</select></label>
        <label>Language<input name="language" value="English" maxlength="40"></label>
        <label>Audience<input name="audience" value="Business owners and founders" maxlength="200"></label>
        <label>Publish as<select name="target">${options([['organization', 'Company page'], ['member', 'Personal profile']])}</select></label>
        <div class="wide"><button class="gold">Generate draft</button></div>
      </form>
      <form class="card form" data-submit="manual">
        <h2 class="wide">Or write your own</h2>
        <label class="wide">Internal title<input name="title" required maxlength="200"></label>
        <label class="wide">Post text<textarea name="body" required maxlength="2900"></textarea></label>
        <label>Hashtags<input name="hashtags" placeholder="#AI #Automation"></label>
        <label>Category<select name="category">${options(meta.categories)}</select></label>
        <div class="wide"><button>Save for approval</button></div>
      </form>
      <form class="card form" data-submit="carousel">
        <h2 class="wide">Carousel generator</h2>
        <label class="wide">Carousel topic<input name="topic" required maxlength="300"></label>
        <label>Slides<input name="slides" type="number" min="4" max="10" value="7"></label>
        <label>Audience<input name="audience" value="Business owners"></label>
        <div class="wide row"><button class="gold">Generate with AI</button><button type="button" class="alt" data-action="blank-carousel">Start a blank carousel</button></div>
      </form>
      <div id="carousel-editor">${state.carousel ? carouselEditor() : ''}</div>
      <div class="card"><h2>Saved carousels</h2>${table(['Topic', 'Slides', 'Created', ''], carousels.map((c) => `<tr><td>${esc(c.topic)}</td><td>${c.slides.length}</td><td>${when(c.created_at)}</td><td><button class="alt small" data-action="load-carousel" data-id="${c.id}">Open</button></td></tr>`), 'No carousels yet.')}</div>`;
  },

  async calendar() {
    const m = state.month;
    const first = new Date(m.getFullYear(), m.getMonth(), 1);
    const next = new Date(m.getFullYear(), m.getMonth() + 1, 1);
    const [posts, plans] = await Promise.all([api(`/api/posts?from=${first.toISOString()}&to=${next.toISOString()}&size=300`), api('/api/plans')]);
    const items = plans.flatMap((p) => p.data.items);
    const blanks = (first.getDay() + 6) % 7;
    let cells = '<div class="day blank"></div>'.repeat(blanks);
    for (let d = new Date(first); d < next; d.setDate(d.getDate() + 1)) {
      const key = ymd(d);
      cells += `<div class="day${key === ymd(new Date()) ? ' today' : ''}"><b>${d.getDate()} <span class="muted">${d.toLocaleDateString([], { weekday: 'short' })}</span></b>
        ${posts.rows.filter((p) => ymd(new Date(p.scheduled_at || p.published_at)) === key).map((p) => `<button class="chip" data-action="open-post" data-id="${p.id}" title="${esc(p.title)}">${esc(label(p.status))}: ${esc(p.title)}</button>`).join('')}
        ${items.filter((i) => i.date === key).map((i) => `<button class="chip plan" data-action="use-idea" data-topic="${esc(i.topic)}" data-category="${esc(i.category)}" title="${esc(i.topic)}">Idea: ${esc(i.topic)}</button>`).join('')}</div>`;
    }
    return `<h1>Content Calendar</h1>${aiNotice()}
      <form class="card form" data-submit="plan">
        <label>Plan type<select name="kind">${options([['weekly', 'Weekly calendar'], ['monthly', 'Monthly strategy']])}</select></label>
        <label>Starting date<input type="date" name="start" value="${ymd(new Date())}"></label>
        <label>Business focus (optional)<input name="focus" maxlength="500"></label>
        <div class="wide"><button class="gold">Generate plan</button> <span class="muted">Click a yellow idea to turn it into a draft.</span></div>
      </form>
      <div class="row between"><h2>${first.toLocaleDateString([], { month: 'long', year: 'numeric' })}</h2><span class="row">
        <button class="alt small" data-action="month" data-step="-1">Previous</button><button class="alt small" data-action="month" data-step="1">Next</button></span></div>
      <div class="calendar">${cells}</div>
      ${plans.slice(0, 3).map((p) => `<div class="card"><h2>${label(p.kind)} plan from ${esc(p.period_start)}: ${esc(p.data.theme)}</h2><ul>${p.data.goals.map((g) => `<li>${esc(g)}</li>`).join('')}</ul></div>`).join('')}`;
  },

  async approvals() {
    const f = state.approvals;
    const data = await api(`/api/posts?${new URLSearchParams({ status: f.status || 'pending_approval,draft,approved,rejected', search: f.search || '', page: f.page || 1 })}`);
    return `<h1>Approval Queue</h1><form class="card form" data-submit="filter-approvals">
      <label>Search<input name="search" value="${esc(f.search)}"></label>
      <label>Status<select name="status">${options(['pending_approval', 'draft', 'approved', 'rejected'], f.status, 'All waiting and approved')}</select></label>
      <div class="wide"><button class="alt">Apply</button></div></form>
      <div class="card">${table(['Post', 'Category', 'Publish as', 'Status', 'Date'], postRows(data.rows), 'No posts to review.')}${pager(data, 'approvals')}</div>`;
  },

  async published() {
    const f = state.published;
    const data = await api(`/api/posts?${new URLSearchParams({ status: f.status || 'published,failed,needs_check,publishing', search: f.search || '', page: f.page || 1 })}`);
    return `<h1>Published Posts</h1><form class="card form" data-submit="filter-published">
      <label>Search<input name="search" value="${esc(f.search)}"></label>
      <label>History<select name="status">${options(['published', 'failed', 'needs_check'], f.status, 'All')}</select></label>
      <div class="wide"><button class="alt">Apply</button></div></form>
      <div class="card">${table(['Post', 'Category', 'Publish as', 'Status', 'Date'], postRows(data.rows), 'Nothing published yet.')}${pager(data, 'published')}</div>`;
  },

  async leads() {
    const f = state.leads;
    const data = await api(`/api/leads?${new URLSearchParams({ status: f.status || '', score: f.score || '', search: f.search || '', page: f.page || 1 })}`);
    return `<h1>Lead Management</h1>
      <form class="card form" data-submit="filter-leads">
        <label>Search<input name="search" value="${esc(f.search)}" placeholder="name, company, email"></label>
        <label>Status<select name="status">${options(meta.leadStatuses, f.status, 'All')}</select></label>
        <label>Score<select name="score">${options(meta.scores, f.score, 'All')}</select></label>
        <div class="wide row"><button class="alt">Apply</button><button type="button" data-action="new-lead">Add lead</button>${me.role === 'admin' ? '<a class="btn alt" href="/api/leads/export">Export CSV</a>' : ''}</div>
      </form>
      <div class="card">${table(['Contact', 'Source', 'Requirement', 'Score', 'Status', 'Follow-up'], data.rows.map((l) => `<tr class="click" data-action="open-lead" data-id="${l.id}">
        <td><b>${esc(l.contact_name)}</b>${l.is_test ? ' <span class="badge">test</span>' : ''}<div class="muted">${esc(l.company_name)} ${esc(l.email)}</div></td><td>${esc(label(l.source))}</td>
        <td>${esc((l.requirement || '').slice(0, 90))}</td><td>${badge(l.score)}</td><td>${badge(l.status)}</td><td>${esc(l.follow_up_date || '—')}</td></tr>`), 'No leads found.')}${pager(data, 'leads')}</div>`;
  },

  async pipeline() {
    const { rows, total } = await api('/api/leads?size=200');
    return `<h1>CRM Pipeline</h1>${total > rows.length ? `<p class="muted">Showing the newest ${rows.length} of ${total} leads.</p>` : ''}<div class="pipeline">${meta.leadStatuses.map((s) => {
      const list = rows.filter((l) => l.status === s);
      return `<div class="column"><h3>${label(s)} (${list.length})</h3>${list.map((l) => `<div class="lead-card">
        <a href="#leads/${l.id}" data-action="open-lead" data-id="${l.id}"><b>${esc(l.contact_name)}</b></a><div class="muted">${esc(l.company_name)}</div>${badge(l.score)}
        <select data-change="move-lead" data-id="${l.id}" aria-label="Move ${esc(l.contact_name)}">${options(meta.leadStatuses, l.status)}</select></div>`).join('')}</div>`;
    }).join('')}</div>`;
  },

  async followups() {
    const rows = await api('/api/follow-ups');
    const today = ymd(new Date());
    const section = (title, list) => `<div class="card"><h2>${title} (${list.length})</h2>${table(['Contact', 'Stage', 'Score', 'Due', 'Assigned'], list.map((l) => `<tr class="click" data-action="open-lead" data-id="${l.id}"><td><b>${esc(l.contact_name)}</b><div class="muted">${esc(l.company_name)}</div></td><td>${badge(l.status)}</td><td>${badge(l.score)}</td><td>${esc(l.follow_up_date)}</td><td>${esc(l.assigned_name || '—')}</td></tr>`))}</div>`;
    return `<h1>Follow-up Tasks</h1>${section('Overdue', rows.filter((r) => r.follow_up_date < today))}${section('Due today', rows.filter((r) => r.follow_up_date === today))}${section('Upcoming', rows.filter((r) => r.follow_up_date > today))}`;
  },

  async analytics() {
    const [a, reports] = await Promise.all([api('/api/analytics'), api('/api/reports')]);
    const value = (name) => a.page.find((p) => p.name === name);
    const names = ['impressions', 'reactions', 'comments', 'shares', 'engagement_rate', 'followers', 'page_views'];
    return `<h1>Analytics</h1><p class="muted">Only figures returned by LinkedIn or imported by you are shown. A dash means there is no data.</p>
      <div class="grid">${names.map((n) => { const v = value(n); return `<div class="stat"><b>${v ? (n === 'engagement_rate' ? `${(v.value * 100).toFixed(2)}%` : v.value.toLocaleString()) : '—'}</b><span>${label(n)}${v ? ` · ${esc(v.metric_date)}` : ''}</span></div>`; }).join('')}</div>
      <div class="card"><h2>Post performance</h2>${table(['ID', 'Post', 'Impressions', 'Reactions', 'Comments', 'Shares'], a.posts.map((p) => `<tr><td>${p.id}</td><td>${esc(p.title)}</td>${['impressions', 'reactions', 'comments', 'shares'].map((n) => `<td>${p.metrics[n] ?? '—'}</td>`).join('')}</tr>`), 'No post metrics yet.')}</div>
      ${me.role === 'admin' ? `<form class="card" data-submit="import"><h2>Get data</h2>
        <p class="row"><button type="button" class="alt" data-action="collect">Fetch from LinkedIn</button></p>
        <label>Or import a CSV file (columns: date, post_id (optional), ${names.join(', ')})<input type="file" name="file" accept=".csv,text/csv" required></label><button>Import CSV</button></form>` : ''}
      <div class="card"><div class="row between"><h2>Weekly reports</h2>${me.role === 'admin' ? '<button class="gold small" data-action="make-report">Generate last week\'s report</button>' : ''}</div>
      ${reports.length ? reports.map((r) => `<details><summary>Week of ${esc(r.week_start)}</summary><p class="pre">${esc(r.body)}</p>${me.role === 'admin' ? `<button class="small" data-action="send-report" data-id="${r.id}">Approve and email</button>` : ''}</details>`).join('') : '<p class="empty">No reports yet.</p>'}</div>`;
  },

  async assistant() {
    const drafts = await api('/api/drafts');
    return `<h1>AI Assistant</h1>${aiNotice()}<p class="muted">Drafts only. You review, copy and send them yourself; nothing is sent automatically.</p>
      <form class="card form" data-submit="draft">
        <label>Reply type<select name="kind">${options(meta.replyKinds)}</select></label>
        <label>Note for the AI (optional)<input name="note" maxlength="500"></label>
        <label class="wide">Message or comment you are replying to<textarea name="incoming" required maxlength="5000"></textarea></label>
        <div class="wide"><button class="gold">Draft reply</button></div>
      </form>${drafts.map(draftCard).join('') || '<div class="card empty">No drafts yet.</div>'}`;
  },

  async automation() {
    const a = await api('/api/automation');
    const names = ['Daily AI content', 'Weekly content calendar', 'Monthly content planning', 'Approval and alert emails', 'Publish approved posts', 'Publish scheduled posts', 'LinkedIn lead forms', 'Website enquiries', 'AI lead qualification', 'CRM to Google Sheets', 'Follow-up reminders', 'Email reply drafts', 'LinkedIn analytics', 'Weekly report', 'Error monitoring', 'Content repurposing', 'Images to Google Drive'];
    return `<h1>Automation Workflows</h1><p class="muted">Workflows run in n8n. Turn them on there after connecting accounts: <a href="http://localhost:5678" target="_blank" rel="noopener">open n8n</a>.</p>
      <div class="card">${table(['ID', 'Workflow', 'Last run', 'Result'], names.map((n, i) => { const id = `WF${String(i + 1).padStart(2, '0')}`; const r = a.latest.find((x) => x.workflow === id); return `<tr><td>${id}</td><td>${n}</td><td>${r ? when(r.created_at) : 'Never'}</td><td>${r ? `${badge(r.ok ? 'ok' : 'failed')} <span class="muted">${esc((r.detail || '').slice(0, 120))}</span>` : '—'}</td></tr>`; }))}</div>
      <div class="card"><h2>Email notifications</h2>${table(['Subject', 'Status', 'Created'], a.notifications.map((n) => `<tr><td>${esc(n.subject)}</td><td>${badge(n.status)}</td><td>${when(n.created_at)}</td></tr>`), 'No notifications yet.')}</div>`;
  },

  async settings() {
    if (me.role !== 'admin') return `<h1>Settings</h1>${passwordForm}<div class="card">Only an administrator can change other settings.</div>`;
    const s = await api('/api/settings');
    return `<h1>Settings</h1>${passwordForm}
      <div class="card"><h2>Connections</h2>${table(['Service', 'Status', ''], [
        `<tr><td>Claude AI (${esc(s.aiModel)})</td><td>${badge(s.aiConfigured ? 'ok' : 'failed')} ${s.aiConfigured ? 'Key present' : 'Add ANTHROPIC_API_KEY'}</td><td></td></tr>`,
        ...s.linkedin.map((c) => `<tr><td>LinkedIn ${c.target === 'organization' ? 'company page' : c.target === 'member' ? 'personal profile' : 'lead forms'}</td>
          <td>${c.connected ? `${badge('ok')} until ${when(c.expiresAt)}` : c.appConfigured ? 'Ready to connect' : 'App keys not added'}</td>
          <td>${c.appConfigured ? `<a class="btn alt" href="/api/linkedin/connect/${c.target}">${c.connected ? 'Reconnect' : 'Connect'}</a>` : ''} ${c.connected ? `<button class="danger small" data-action="disconnect" data-target="${c.target}">Disconnect</button>` : ''}</td></tr>`)])}
        <p class="muted">LinkedIn redirect URL to register in your app: ${esc(s.redirectUri)} · Alert emails go to ${esc(s.notifyEmail)} · Time zone ${esc(s.timezone)}</p></div>
      <form class="card" data-submit="settings"><h2>Company profile used by the AI</h2>
        <label>Only add facts you can prove.<textarea name="companyProfile" rows="10" required maxlength="6000">${esc(s.companyProfile)}</textarea></label>
        <label><input type="checkbox" name="autoSendReport" ${s.autoSendReport ? 'checked' : ''}>Email the weekly report without asking me first</label>
        <button>Save</button></form>
      <div class="card"><h2>Team</h2>${table(['Name', 'Email', 'Role', 'Active'], s.users.map((u) => `<tr><td>${esc(u.name)}</td><td>${esc(u.email)}</td><td>${esc(u.role)}</td><td>${u.id === me.id ? 'You' : `<button class="small alt" data-action="toggle-user" data-id="${u.id}" data-active="${u.active}">${u.active ? 'Disable' : 'Enable'}</button>`}</td></tr>`))}
        <form class="form" data-submit="add-user"><label>Name<input name="name" required></label><label>Email<input name="email" type="email" required></label>
        <label>Temporary password<input name="password" type="password" minlength="10" required autocomplete="new-password"></label><label>Role<select name="role">${options(['staff', 'admin'])}</select></label><div class="wide"><button>Add team member</button></div></form></div>
      <div class="card"><h2>Recent activity log</h2>${table(['When', 'Who', 'Action', 'Detail'], s.audit.map((a) => `<tr><td>${when(a.created_at)}</td><td>${esc(a.actor)}</td><td>${esc(a.action)}</td><td>${esc(a.detail)}</td></tr>`))}</div>`;
  },
};

const passwordForm = `<form class="card form" data-submit="password"><h2 class="wide">Change my password</h2>
  <label>Current password<input name="current" type="password" required autocomplete="current-password"></label>
  <label>New password (at least 10 characters)<input name="password" type="password" minlength="10" required autocomplete="new-password"></label>
  <div class="wide"><button class="alt">Change password</button></div></form>`;

const draftCard = (d) => `<form class="card" data-submit="save-draft" data-id="${d.id}"><div class="row between"><h3>${label(d.kind)}${d.contact_name ? ` · ${esc(d.contact_name)}` : ''}</h3>${badge(d.status)}</div>
  <label>Subject<input name="subject" value="${esc(d.subject)}"></label><label>Reply<textarea name="body" rows="6" required>${esc(d.body)}</textarea></label>
  <div class="row"><button name="status" value="approved">Approve</button><button name="status" value="pending" class="alt">Save edit</button>
  <button type="button" class="alt" data-action="copy">Copy</button><button name="status" value="discarded" class="danger">Discard</button></div></form>`;

// ---------- carousel ----------
function carouselEditor() {
  const c = state.carousel;
  return `<form class="card" data-submit="save-carousel"><h2>Carousel editor</h2>
    <label>Topic<input name="topic" value="${esc(c.topic)}" required></label>
    ${c.slides.map((s, i) => `<div class="form"><label>Slide ${i + 1} heading<input name="h${i}" value="${esc(s.heading)}" required maxlength="120"></label><label>Slide ${i + 1} text<input name="b${i}" value="${esc(s.body)}" maxlength="500"></label></div>`).join('')}
    <label>Post caption<textarea name="caption">${esc(c.caption)}</textarea></label>
    <div class="row"><button type="button" class="alt" data-action="preview-carousel">Preview slides</button><button type="button" class="alt" data-action="add-slide">Add slide</button>
    <button class="alt">Save</button><button type="button" class="gold" data-action="carousel-to-post">Create post with PDF</button></div><div class="slides" id="slide-preview"></div></form>`;
}
function readCarousel() {
  const form = $('[data-submit="save-carousel"]');
  if (!form) return state.carousel;
  const data = formData(form);
  state.carousel = { topic: data.topic, caption: data.caption, slides: state.carousel.slides.map((_, i) => ({ heading: data[`h${i}`], body: data[`b${i}`] })) };
  return state.carousel;
}
const showCarousel = () => { $('#carousel-editor').innerHTML = carouselEditor(); $('#carousel-editor').scrollIntoView({ behavior: 'smooth' }); };
const slideCanvases = () => Promise.all(readCarousel().slides.map((s, i, all) => drawSlide(s, i, all.length)));

// ---------- dialogs ----------
const openModal = (html) => { $('#modal').innerHTML = `<div class="dialog" role="dialog" aria-modal="true">${html}</div>`; $('#modal').hidden = false; };
const closeModal = () => { $('#modal').hidden = true; $('#modal').innerHTML = ''; };

async function openPost(id) {
  const p = await api(`/api/posts/${id}`);
  const editable = !['published', 'publishing'].includes(p.status);
  const admin = me.role === 'admin';
  const asset = p.assets.at(-1);
  openModal(`<div class="row between"><h2>Post #${p.id} ${badge(p.status)}</h2><button class="alt small" data-action="close">Close</button></div>
    ${p.last_error ? `<div class="notice error">${esc(p.last_error)}</div>` : ''}${p.reject_reason ? `<div class="notice">Rejected: ${esc(p.reject_reason)}</div>` : ''}
    <form data-submit="save-post" data-id="${p.id}">
      <label>Title<input name="title" value="${esc(p.title)}" ${editable ? '' : 'readonly'}></label>
      <label>Post text<textarea name="body" rows="10" maxlength="2900" ${editable ? '' : 'readonly'}>${esc(p.body)}</textarea></label>
      <div class="form"><label>Hashtags<input name="hashtags" value="${esc(p.hashtags)}" ${editable ? '' : 'readonly'}></label>
      <label>Publish as<select name="target">${options([['organization', 'Company page'], ['member', 'Personal profile']], p.target)}</select></label></div>
      ${editable ? '<div class="row"><button class="alt">Save changes</button><span class="muted">Editing an approved post sends it back for approval.</span></div>' : ''}
    </form>
    <h3>Image or document</h3>
    ${p.image_brief ? `<p class="muted">Image idea: ${esc(p.image_brief)}</p>` : ''}
    ${asset ? (asset.mime === 'application/pdf' ? `<p><a href="/api/assets/${asset.id}" target="_blank">${esc(asset.filename)}</a></p>` : `<img class="preview" src="/api/assets/${asset.id}" alt="Attached image">`) : '<p class="muted">No attachment.</p>'}
    ${editable ? `<div class="row"><input type="file" data-change="upload" data-id="${p.id}" accept="image/png,image/jpeg,image/gif,application/pdf" aria-label="Upload image or PDF">
      <button class="alt small" data-action="brand-image" data-id="${p.id}" data-title="${esc(p.title)}">Make branded title image</button>
      ${asset ? `<button class="danger small" data-action="remove-asset" data-id="${p.id}">Remove</button>` : ''}</div>` : ''}
    <hr>
    ${editable && admin ? `<label>Publish at (leave empty for the next publishing run)<input type="datetime-local" id="when" value="${localInput(p.scheduled_at)}"></label>` : ''}
    <div class="row">
      ${admin && ['pending_approval', 'draft'].includes(p.status) ? `<button class="gold" data-action="approve" data-id="${p.id}">Approve</button>` : ''}
      ${admin && p.status === 'approved' ? `<button data-action="reschedule" data-id="${p.id}">Save schedule</button><button class="alt" data-action="publish-now" data-id="${p.id}">Publish now</button><button class="alt" data-action="cancel-post" data-id="${p.id}">Cancel schedule</button>` : ''}
      ${admin && ['pending_approval', 'draft', 'approved', 'failed'].includes(p.status) ? `<button class="danger" data-action="reject" data-id="${p.id}">Reject</button>` : ''}
      ${admin && ['failed', 'needs_check'].includes(p.status) ? `<button data-action="retry" data-id="${p.id}" data-status="${p.status}">Retry</button><button class="alt" data-action="mark-published" data-id="${p.id}">It is already on LinkedIn</button>` : ''}
      ${editable && meta.aiConfigured ? `<button class="alt" data-action="regenerate" data-id="${p.id}">Regenerate</button>` : ''}
      ${p.status === 'published' && meta.aiConfigured ? `<button class="alt" data-action="repurpose" data-id="${p.id}">Repurpose</button>` : ''}
    </div>`);
}

async function openLead(id) {
  const l = await api(`/api/leads/${id}`);
  const field = (name, title, type = 'text') => `<label>${title}<input name="${name}" type="${type}" value="${esc(l[name])}"></label>`;
  openModal(`<div class="row between"><h2>${esc(l.contact_name)} ${badge(l.score)}</h2><button class="alt small" data-action="close">Close</button></div>
    ${l.score_reason ? `<div class="notice">${esc(l.score_reason)}</div>` : ''}<p class="muted">Source: ${esc(label(l.source))} · received ${when(l.created_at)}</p>
    <form class="form" data-submit="save-lead" data-id="${l.id}">
      ${field('contact_name', 'Contact name')}${field('company_name', 'Company')}${field('email', 'Business email', 'email')}${field('phone', 'Phone')}${field('job_title', 'Job title')}
      ${field('website', 'Website')}${field('industry', 'Industry')}${field('service', 'Service required')}${field('budget', 'Budget (if shared)')}${field('timeline', 'Timeline')}
      <label class="wide">Requirement<textarea name="requirement">${esc(l.requirement)}</textarea></label>
      <label>Stage<select name="status">${options(meta.leadStatuses, l.status)}</select></label>
      <label>Score<select name="score">${options(meta.scores, l.score, 'Not scored')}</select></label>
      <label>Assigned to<select name="assigned_to">${options(meta.users.map((u) => [u.id, u.name]), l.assigned_to, 'Unassigned')}</select></label>
      ${field('follow_up_date', 'Follow-up date', 'date')}
      <label>Meeting time<input type="datetime-local" name="meeting_at" value="${localInput(l.meeting_at)}"></label>
      <label>Meeting status<select name="meeting_status">${options(['proposed', 'confirmed', 'completed', 'cancelled'], l.meeting_status, '—')}</select></label>
      <label>Quotation status<select name="quotation_status">${options(['preparing', 'sent', 'accepted', 'declined'], l.quotation_status, '—')}</select></label>
      ${field('quotation_amount', 'Quotation amount', 'number')}
      <label class="wide">Add a note<textarea name="note"></textarea></label>
      <div class="wide row"><button>Save</button>${meta.aiConfigured ? `<button type="button" class="alt" data-action="qualify" data-id="${l.id}">Score with AI</button>
        <button type="button" class="alt" data-action="lead-draft" data-id="${l.id}" data-kind="business_enquiry">Draft reply</button>
        <button type="button" class="alt" data-action="lead-draft" data-id="${l.id}" data-kind="follow_up_email">Draft follow-up</button>
        <button type="button" class="alt" data-action="lead-draft" data-id="${l.id}" data-kind="meeting_confirmation">Meeting confirmation</button>
        <button type="button" class="alt" data-action="lead-draft" data-id="${l.id}" data-kind="quotation_follow_up">Quotation follow-up</button>` : ''}
        ${me.role === 'admin' ? `<button type="button" class="danger" data-action="delete-lead" data-id="${l.id}">Delete</button>` : ''}</div>
    </form>
    ${l.drafts.filter((d) => d.status !== 'discarded').map(draftCard).join('')}
    <h3>History</h3>${table(['When', 'Who', 'What'], l.activities.map((a) => `<tr><td>${when(a.created_at)}</td><td>${esc(a.user_name || 'System')}</td><td class="pre">${esc(a.detail)}</td></tr>`))}`);
}

function newLead() {
  openModal(`<div class="row between"><h2>Add lead</h2><button class="alt small" data-action="close">Close</button></div>
    <form class="form" data-submit="new-lead"><label>Contact name<input name="contact_name" required></label><label>Company<input name="company_name"></label>
    <label>Business email<input name="email" type="email"></label><label>Phone<input name="phone"></label><label>Job title<input name="job_title"></label><label>Website<input name="website"></label>
    <label>Industry<input name="industry"></label><label>Budget (if shared)<input name="budget"></label><label>Timeline<input name="timeline"></label>
    <label class="wide">Requirement<textarea name="requirement"></textarea></label><div class="wide"><button>Save lead</button></div></form>`);
}

// ---------- actions ----------
const after = async (message, postId, leadId) => {
  if (message) toast(message);
  await render();
  if (postId) await openPost(postId);
  if (leadId) await openLead(leadId);
};
const post = (id, what, body = {}) => api(`/api/posts/${id}/${what}`, 'POST', body);
const scheduleValue = () => ($('#when')?.value ? new Date($('#when').value).toISOString() : null);

const actions = {
  close: closeModal,
  menu: () => $('aside').classList.toggle('open'),
  logout: async () => { await api('/api/logout', 'POST', {}); me = null; await boot(); },
  'open-post': (d) => openPost(d.id),
  'open-lead': (d) => openLead(d.id),
  'new-lead': newLead,
  page: async (d) => { state[d.key].page = Number(d.page); await render(); },
  month: async (d) => { state.month = new Date(state.month.getFullYear(), state.month.getMonth() + Number(d.step), 1); await render(); },
  'use-idea': async (d) => { const p = await api('/api/posts/generate', 'POST', { topic: d.topic, category: d.category }); await after('Draft created', p.id); },
  approve: async (d) => { await post(d.id, 'approve', { scheduled_at: scheduleValue() }); closeModal(); await after('Approved and added to the publishing queue'); },
  reschedule: async (d) => { await post(d.id, 'schedule', { scheduled_at: scheduleValue() }); await after('Schedule saved', d.id); },
  'publish-now': async (d) => { if (!confirm('Publish this post to LinkedIn now?')) return; const r = await post(d.id, 'publish-now'); await after(r.status === 'published' ? 'Published' : `Not published: ${r.error || r.status}`, d.id); },
  'cancel-post': async (d) => { await post(d.id, 'cancel'); await after('Schedule cancelled', d.id); },
  reject: async (d) => { const reason = prompt('Reason for rejecting (optional)'); if (reason === null) return; await post(d.id, 'reject', { reason }); closeModal(); await after('Rejected'); },
  retry: async (d) => {
    if (d.status === 'needs_check' && !confirm('Have you checked LinkedIn and confirmed this post is NOT there? Retrying otherwise may post it twice.')) return;
    await post(d.id, 'retry', { confirmed_not_published: true });
    await after('Queued again', d.id);
  },
  'mark-published': async (d) => { await post(d.id, 'mark-published'); await after('Marked as published', d.id); },
  regenerate: async (d) => { const instructions = prompt('What should change? (optional)'); if (instructions === null) return; await post(d.id, 'regenerate', { instructions }); await after('New version ready for review', d.id); },
  repurpose: async (d) => { const p = await api('/api/repurpose', 'POST', { postId: d.id }); await after('New draft created', p.id); },
  'brand-image': async (d) => {
    const canvas = await drawSlide({ heading: d.title, body: 'innovativeais.com' }, 0, 1);
    await post(d.id, 'asset', { filename: 'title-image.png', data: pngBase64(canvas) });
    await after('Image attached', d.id);
  },
  'remove-asset': async (d) => { await api(`/api/posts/${d.id}/asset`, 'DELETE'); await after('Attachment removed', d.id); },
  'blank-carousel': () => { state.carousel = { topic: '', caption: '', slides: [1, 2, 3, 4].map(() => ({ heading: '', body: '' })) }; showCarousel(); },
  'load-carousel': async (d) => { state.carousel = (await api('/api/carousels')).find((c) => String(c.id) === d.id); showCarousel(); },
  'add-slide': () => { readCarousel(); if (state.carousel.slides.length < 15) state.carousel.slides.push({ heading: '', body: '' }); showCarousel(); },
  'preview-carousel': async () => { const list = await slideCanvases(); $('#slide-preview').replaceChildren(...list); },
  'carousel-to-post': async () => {
    const c = readCarousel();
    if (c.slides.some((s) => !s.heading.trim())) throw new Error('Every slide needs a heading.');
    const canvases = await slideCanvases();
    const p = await api('/api/posts', 'POST', { title: c.topic || c.slides[0].heading, body: c.caption || c.topic || c.slides[0].heading, category: 'educational' });
    await post(p.id, 'asset', { filename: 'carousel.pdf', data: pdfBase64(canvases) });
    await after('Carousel post created and waiting for approval', p.id);
  },
  qualify: async (d) => { await api(`/api/leads/${d.id}/qualify`, 'POST', {}); await after('Lead scored', null, d.id); },
  'lead-draft': async (d) => { await api('/api/drafts', 'POST', { kind: d.kind, leadId: d.id }); await after('Draft ready below', null, d.id); },
  'delete-lead': async (d) => { if (!confirm('Delete this lead and its history permanently?')) return; await api(`/api/leads/${d.id}`, 'DELETE'); closeModal(); await after('Lead deleted'); },
  copy: async (d, el) => { const f = el.closest('form'); await navigator.clipboard.writeText([f.subject.value, f.body.value].filter(Boolean).join('\n\n')); toast('Copied'); },
  collect: async () => { const r = await api('/api/analytics/collect', 'POST', {}); await after(`Saved ${r.saved} values${r.errors.length ? `. Some failed: ${r.errors[0]}` : ''}`); },
  'make-report': async () => { await api('/api/reports', 'POST', {}); await after('Report generated'); },
  'send-report': async (d) => { await api(`/api/reports/${d.id}/send`, 'POST', {}); toast('Queued. It is sent when the email workflow (WF04) is active.'); },
  disconnect: async (d) => { if (!confirm('Disconnect this LinkedIn account?')) return; await api(`/api/settings/linkedin/${d.target}`, 'DELETE'); await after('Disconnected'); },
  'toggle-user': async (d) => { await api(`/api/users/${d.id}`, 'PATCH', { active: d.active !== 'true' }); await after('Updated'); },
};

const filter = (key) => async (data) => { state[key] = { ...data, page: 1 }; await render(); };
const submits = {
  setup: async (data) => { await api('/api/setup', 'POST', data); await boot(); },
  login: async (data) => { await api('/api/login', 'POST', data); await boot(); },
  generate: async (data) => { const p = await api('/api/posts/generate', 'POST', data); await after('Draft created and waiting for approval', p.id); },
  manual: async (data) => { const p = await api('/api/posts', 'POST', data); await after('Saved for approval', p.id); },
  carousel: async (data) => { state.carousel = await api('/api/carousels', 'POST', data); await render(); showCarousel(); },
  'save-carousel': async () => { const c = readCarousel(); await api('/api/carousels', 'POST', { ...c }); await after('Carousel saved'); },
  plan: async (data) => { await api('/api/plans', 'POST', data); await after('Plan created'); },
  'filter-approvals': filter('approvals'),
  'filter-published': filter('published'),
  'filter-leads': filter('leads'),
  'save-post': async (data, form) => { await api(`/api/posts/${form.dataset.id}`, 'PATCH', data); await after('Saved', form.dataset.id); },
  'save-lead': async (data, form) => {
    if (data.meeting_at) data.meeting_at = new Date(data.meeting_at).toISOString();
    await api(`/api/leads/${form.dataset.id}`, 'PATCH', data);
    await after('Lead saved', null, form.dataset.id);
  },
  'new-lead': async (data) => { const r = await api('/api/leads', 'POST', data); closeModal(); await after(r.duplicate ? 'This lead already exists' : 'Lead added', null, r.id); },
  draft: async (data) => { await api('/api/drafts', 'POST', data); await after('Draft ready'); },
  'save-draft': async (data, form) => {
    await api(`/api/drafts/${form.dataset.id}`, 'PATCH', data);
    const inModal = form.closest('#modal');
    toast(data.status === 'approved' ? 'Approved. Copy it and send it from your email.' : 'Saved');
    if (inModal) form.remove(); else await render();
  },
  import: async (_, form) => { const r = await api('/api/analytics/import', 'POST', { csv: await form.file.files[0].text() }); await after(`Imported ${r.saved} values`); },
  settings: async (data) => { await api('/api/settings', 'PATCH', { companyProfile: data.companyProfile, autoSendReport: data.autoSendReport === 'on' }); await after('Settings saved'); },
  password: async (data) => { await api('/api/password', 'POST', data); await after('Password changed'); },
  'add-user': async (data) => { await api('/api/users', 'POST', data); await after('Team member added'); },
};

async function guard(button, fn) {
  if (button) button.disabled = true;
  try { await fn(); } catch (e) { toast(e.message, true); } finally { if (button) button.disabled = false; }
}

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (!el) return;
  e.preventDefault();
  guard(el.tagName === 'BUTTON' ? el : null, () => actions[el.dataset.action](el.dataset, el));
});
document.addEventListener('submit', (e) => {
  e.preventDefault();
  const form = e.target;
  const data = formData(form);
  if (e.submitter?.name) data[e.submitter.name] = e.submitter.value;
  guard(e.submitter, () => submits[form.dataset.submit](data, form));
});
document.addEventListener('change', (e) => {
  const el = e.target.closest('[data-change]');
  if (!el) return;
  guard(null, async () => {
    if (el.dataset.change === 'move-lead') { await api(`/api/leads/${el.dataset.id}`, 'PATCH', { status: el.value }); await after('Lead moved'); }
    if (el.dataset.change === 'upload' && el.files[0]) {
      const file = el.files[0];
      if (file.size > 10 * 1024 * 1024) throw new Error('File is larger than 10 MB.');
      const data = await new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result.split(',')[1]); r.onerror = reject; r.readAsDataURL(file); });
      await post(el.dataset.id, 'asset', { filename: file.name, data });
      await after('File attached', el.dataset.id);
    }
  });
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });

let renderSeq = 0;
async function render() {
  if (!me) return;
  const [page, id] = location.hash.slice(1).split('/');
  const name = views[page] ? page : 'dashboard';
  const seq = ++renderSeq;
  document.querySelectorAll('nav a').forEach((a) => a.classList.toggle('active', a.hash === `#${name}`));
  try {
    const html = await views[name]();
    if (seq === renderSeq) $('main').innerHTML = html;
    if (id && name === 'leads') { history.replaceState(null, '', '#leads'); await openLead(id); }
  } catch (e) {
    if (seq === renderSeq && $('main')) $('main').innerHTML = `<div class="card error">${esc(e.message)}</div>`;
  }
}

async function boot() {
  closeModal();
  const session = await api('/api/session');
  me = session.user;
  if (!me) {
    const setup = session.needsSetup;
    $('#app').innerHTML = `<div class="auth"><form class="card" data-submit="${setup ? 'setup' : 'login'}"><h1>${setup ? 'Create your admin account' : 'Sign in'}</h1>
      ${setup ? '<label>Setup code (SETUP_CODE in your settings file)<input name="setupCode" required></label><label>Your name<input name="name" required></label>' : ''}
      <label>Email<input name="email" type="email" required autocomplete="username"></label>
      <label>Password${setup ? ' (at least 10 characters)' : ''}<input name="password" type="password" required minlength="${setup ? 10 : 1}" autocomplete="${setup ? 'new-password' : 'current-password'}"></label>
      <button class="gold">${setup ? 'Create account' : 'Sign in'}</button></form></div>`;
    return;
  }
  meta = await api('/api/meta');
  $('#app').innerHTML = `<div class="layout"><aside><div class="brand"><div>Innovative <span>AI</span> Solutions<div class="muted">${esc(me.name)}</div></div><button class="menu-btn" data-action="menu">Menu</button></div>
    <nav>${PAGES.map(([k, t]) => `<a href="#${k}">${t}</a>`).join('')}<a href="#" data-action="logout">Sign out</a></nav></aside><main><p class="loading">Loading…</p></main></div>`;
  await render();
  const result = new URLSearchParams(location.search).get('linkedin');
  if (result) { toast(`LinkedIn: ${result}`, result !== 'connected'); history.replaceState(null, '', `/${location.hash}`); }
}

window.addEventListener('hashchange', () => { closeModal(); $('aside')?.classList.remove('open'); render(); });
boot().catch((e) => { $('#app').innerHTML = `<p class="empty error">${esc(e.message)}</p>`; });
