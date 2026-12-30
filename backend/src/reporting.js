// Dashboard numbers, analytics collection/import and the weekly report. No estimated or invented values.
import { config } from './config.js';
import { q, one, audit, notify } from './db.js';
import { generate, aiConfigured } from './ai.js';
import { PROMPTS } from './prompts.js';
import * as li from './linkedin.js';
import { bad, today, addDays, mondayOf, parseCsv, dateOnly } from './util.js';

const METRICS = ['impressions', 'reactions', 'comments', 'shares', 'clicks', 'engagement_rate', 'followers', 'page_views'];

export async function dashboard() {
  const content = await one(`SELECT count(*)::int AS generated,
    count(*) FILTER (WHERE status='pending_approval')::int AS pending,
    count(*) FILTER (WHERE status='approved' AND scheduled_at > now())::int AS scheduled,
    count(*) FILTER (WHERE status='published')::int AS published,
    count(*) FILTER (WHERE status IN ('failed','needs_check'))::int AS problems FROM posts`);
  const leads = await one(`SELECT count(*)::int AS total,
    count(*) FILTER (WHERE score='HOT' AND status NOT IN ('won','lost'))::int AS hot,
    count(*) FILTER (WHERE follow_up_date <= $1 AND status NOT IN ('won','lost'))::int AS due,
    count(*) FILTER (WHERE meeting_at IS NOT NULL)::int AS meetings,
    count(*) FILTER (WHERE quotation_amount IS NOT NULL OR status IN ('quotation_sent','negotiation'))::int AS quotations,
    count(*) FILTER (WHERE status='won')::int AS won, count(*) FILTER (WHERE status='lost')::int AS lost FROM leads WHERE NOT is_test`, [today()]);
  const pipeline = await q('SELECT status, count(*)::int AS n FROM leads WHERE NOT is_test GROUP BY status');
  const upcoming = await q(`SELECT id,title,scheduled_at FROM posts WHERE status='approved' ORDER BY scheduled_at NULLS FIRST LIMIT 5`);
  const meetings = await q(`SELECT id,contact_name,company_name,meeting_at FROM leads WHERE meeting_at >= now() AND NOT is_test ORDER BY meeting_at LIMIT 5`);
  return { content, leads: { ...leads, conversion: leads.total ? Math.round((leads.won / leads.total) * 1000) / 10 : null }, pipeline, upcoming, meetings };
}

async function saveMetric(date, scope, postId, name, value, source) {
  if (value === undefined || value === null || !Number.isFinite(Number(value))) return 0;
  await q(`INSERT INTO metrics(metric_date,scope,post_id,name,value,source) VALUES ($1,$2,$3,$4,$5,$6)
    ON CONFLICT (metric_date,scope,name) DO UPDATE SET value=$5, source=$6, updated_at=now()`, [date, scope, postId, name, Number(value), source]);
  return 1;
}

export async function collectAnalytics() {
  const posts = await q(`SELECT id,linkedin_post_id FROM posts WHERE status='published' AND target='organization' AND published_at > now() - interval '90 days' ORDER BY published_at DESC`);
  const stats = await li.organizationStats(posts);
  const day = today();
  let saved = 0;
  for (const [name, value] of Object.entries(stats.totals)) saved += await saveMetric(day, 'page', null, name, value, 'linkedin_api');
  for (const p of stats.posts) for (const name of METRICS) saved += await saveMetric(day, `post:${p.id}`, p.id, name, p[name], 'linkedin_api');
  await audit('analytics', 'analytics.collected', `${saved} values, ${stats.errors.length} errors`);
  if (!saved && stats.errors.length) throw Object.assign(new Error(stats.errors.join('; ')), { status: 502 });
  return { saved, errors: stats.errors };
}

// CSV columns: date, post_id (blank for page totals), then any metric names.
export async function importCsv(text, user) {
  const rows = parseCsv(String(text || ''));
  if (!rows.length) throw bad('The CSV file has no data rows.');
  if (rows.length > 2000) throw bad('Import at most 2000 rows at a time.');
  if (!METRICS.some((m) => m in rows[0]) || !('date' in rows[0])) throw bad(`The CSV needs a "date" column and at least one of: ${METRICS.join(', ')}`);
  let saved = 0;
  for (const [i, row] of rows.entries()) {
    const date = dateOnly(row.date, `row ${i + 2} date`);
    if (!date) throw bad(`Row ${i + 2} has no date`);
    let postId = null;
    if (row.post_id) {
      postId = (await one('SELECT id FROM posts WHERE id=$1', [Number(row.post_id) || 0]))?.id;
      if (!postId) throw bad(`Row ${i + 2}: there is no post with ID ${row.post_id}`);
    }
    for (const name of METRICS) {
      if (row[name] === undefined || row[name] === '') continue;
      const value = Number(row[name].replace(/,/g, ''));
      if (!Number.isFinite(value) || value < 0) throw bad(`Row ${i + 2}: ${name} is not a valid number`);
      saved += await saveMetric(date, postId ? `post:${postId}` : 'page', postId, name, value, 'csv_import');
    }
  }
  await audit(user.email, 'analytics.imported', `${saved} values`);
  return { saved };
}

export async function analytics() {
  // Values are lifetime snapshots, so the latest one per metric is the current figure.
  const page = await q(`SELECT DISTINCT ON (name) name, value::float AS value, metric_date, source FROM metrics WHERE scope='page' ORDER BY name, metric_date DESC`);
  const history = await q(`SELECT metric_date, name, value::float AS value FROM metrics WHERE scope='page' AND metric_date >= $1 ORDER BY metric_date`, [addDays(today(), -90)]);
  const posts = await q(`SELECT p.id, p.title, p.category, p.published_at, m.name, m.value::float AS value FROM posts p
    JOIN LATERAL (SELECT DISTINCT ON (name) name, value FROM metrics WHERE post_id=p.id ORDER BY name, metric_date DESC) m ON TRUE
    WHERE p.status='published' ORDER BY p.published_at DESC LIMIT 800`);
  const byPost = new Map();
  for (const r of posts) {
    if (!byPost.has(r.id)) byPost.set(r.id, { id: r.id, title: r.title, category: r.category, published_at: r.published_at, metrics: {} });
    byPost.get(r.id).metrics[r.name] = r.value;
  }
  return { page, history, posts: [...byPost.values()] };
}

const interactions = (m) => (m.reactions || 0) + (m.comments || 0) + (m.shares || 0);

export async function weeklyReport({ force = false } = {}) {
  const weekStart = addDays(mondayOf(today()), -7);
  const weekEnd = addDays(weekStart, 7);
  const existing = await one('SELECT * FROM reports WHERE week_start=$1', [weekStart]);
  if (existing && !force) return existing;

  const range = [weekStart, weekEnd, config.timezone];
  const inWeek = (col) => `(${col} AT TIME ZONE $3)::date >= $1::date AND (${col} AT TIME ZONE $3)::date < $2::date`;
  const published = await q(`SELECT id,title FROM posts WHERE status='published' AND ${inWeek('published_at')}`, range);
  const metrics = (await analytics()).posts.filter((p) => published.some((x) => x.id === p.id));
  const best = metrics.sort((a, b) => interactions(b.metrics) - interactions(a.metrics))[0] || null;
  const counts = await one(`SELECT count(*) FILTER (WHERE ${inWeek('created_at')})::int AS new_leads,
    count(*) FILTER (WHERE score='HOT' AND status NOT IN ('won','lost'))::int AS hot_leads,
    count(*) FILTER (WHERE follow_up_date < $2::date AND status NOT IN ('won','lost'))::int AS pending_follow_ups,
    count(*) FILTER (WHERE meeting_at IS NOT NULL AND ${inWeek('meeting_at')})::int AS meetings,
    count(*) FILTER (WHERE status IN ('quotation_sent','negotiation'))::int AS open_quotations FROM leads WHERE NOT is_test`, range);
  const sent = await one(`SELECT count(DISTINCT lead_id)::int AS n FROM lead_activities WHERE type='status' AND detail LIKE '%→ quotation_sent' AND ${inWeek('created_at')}`, range);

  const won = await one(`SELECT count(DISTINCT lead_id)::int AS n FROM lead_activities WHERE type='status' AND detail LIKE '%→ won' AND ${inWeek('created_at')}`, range);
  const data = { week_start: weekStart, posts_published: published.length, best_post: best && { title: best.title, metrics: best.metrics }, engagement_available: metrics.length > 0, ...counts, quotations_sent: sent.n, won: won.n };
  let strategy = null;
  if (aiConfigured()) {
    try { strategy = await generate('strategy', PROMPTS.strategy({ ...data, published_titles: published.map((p) => p.title) })); } catch (e) { strategy = { summary: `Strategy suggestion unavailable: ${e.message}`, suggestions: [] }; }
  }
  data.strategy = strategy;

  const body = [
    `Weekly LinkedIn and lead report: week starting ${weekStart}`, '',
    `Posts published: ${data.posts_published}`,
    `Best-performing post: ${best ? `${best.title} (${interactions(best.metrics)} reactions, comments and shares)` : 'no engagement data available'}`,
    `New leads: ${data.new_leads}`, `Open HOT leads: ${data.hot_leads}`, `Pending follow-ups: ${data.pending_follow_ups}`,
    `Meetings: ${data.meetings}`, `Quotations sent: ${data.quotations_sent} (open: ${data.open_quotations})`, `Projects won: ${data.won}`, '',
    'Suggested strategy for next week:',
    strategy ? [strategy.summary, ...strategy.suggestions.map((s) => `• ${s}`)].join('\n') : 'AI is not configured, so no suggestion was generated.',
    '', `${config.appUrl}/#analytics`,
  ].join('\n');
  const report = await one(`INSERT INTO reports(week_start,data,body) VALUES ($1,$2,$3) ON CONFLICT (week_start) DO UPDATE SET data=$2, body=$3, created_at=now() RETURNING *`,
    [weekStart, JSON.stringify(data), body]);
  const autoSend = (await one(`SELECT value FROM settings WHERE key='auto_send_report'`))?.value === 'true';
  await notify('weekly_report', `Weekly report: ${weekStart}`, body, { dedupeKey: `report-${weekStart}`, status: autoSend ? 'pending' : 'held' });
  return report;
}
