// Lead capture, qualification, CRM pipeline, follow-ups and reply drafts.
import { config } from './config.js';
import { q, one, audit, notify } from './db.js';
import { generate } from './ai.js';
import { PROMPTS, REPLY_KINDS } from './prompts.js';
import { HttpError, bad, str, oneOf, int, email, dateOnly, dateTime, today, addDays, toCsv } from './util.js';

export const STATUSES = ['new', 'contacted', 'meeting_scheduled', 'requirement_received', 'quotation_sent', 'negotiation', 'won', 'lost'];
export const SCORES = ['HOT', 'WARM', 'COLD'];

const TEXT_FIELDS = {
  contact_name: 200, company_name: 200, phone: 40, job_title: 120, website: 300, industry: 120,
  service: 200, requirement: 4000, budget: 120, timeline: 120, meeting_status: 60, quotation_status: 60,
};

function clean(input) {
  const out = {};
  for (const [k, max] of Object.entries(TEXT_FIELDS)) if (input[k] !== undefined) out[k] = str(input[k], k.replace('_', ' '), { max });
  if (input.email !== undefined) out.email = email(input.email);
  return out;
}

export async function activity(leadId, type, detail, userId = null) {
  await q('INSERT INTO lead_activities(lead_id,user_id,type,detail) VALUES ($1,$2,$3,$4)', [leadId, userId, type, String(detail).slice(0, 2000)]);
}

export async function createLead(input, { source = 'manual', externalId = null, userId = null, isTest = false } = {}) {
  const data = clean(input);
  if (!data.contact_name) throw bad('Contact name is required');
  if (!data.email && !data.phone && source !== 'manual' && source !== 'linkedin') throw bad('An email or phone number is required');

  // Same external record, or the same person sending the same enquiry within a day.
  if (externalId) {
    const found = await one('SELECT id FROM leads WHERE source=$1 AND external_id=$2', [source, externalId]);
    if (found) return { id: found.id, duplicate: true };
  }
  if (data.email) {
    const found = await one(`SELECT id FROM leads WHERE lower(email)=$1 AND COALESCE(requirement,'')=$2 AND created_at > now() - interval '24 hours'`, [data.email, data.requirement || '']);
    if (found) return { id: found.id, duplicate: true };
  }

  const cols = { ...data, source, external_id: externalId, is_test: isTest, follow_up_date: dateOnly(input.follow_up_date, 'follow-up date') || addDays(today(), 1) };
  const names = Object.keys(cols);
  const row = await one(`INSERT INTO leads(${names.join(',')}) VALUES (${names.map((_, i) => `$${i + 1}`).join(',')}) ON CONFLICT (source, external_id) DO NOTHING RETURNING *`, Object.values(cols));
  if (!row) return { duplicate: true };
  await activity(row.id, 'created', `Lead received from ${source}`, userId);
  await audit(source, 'lead.created', `#${row.id}`);
  if (source !== 'manual') {
    await notify('new_lead', `New lead: ${row.contact_name}${row.company_name ? ` (${row.company_name})` : ''}`,
      `Source: ${source}\n\n${row.requirement || 'No requirement text provided.'}\n\n${config.appUrl}/#leads/${row.id}`, { dedupeKey: `lead-${row.id}` });
  }
  return { id: row.id, duplicate: false };
}

export async function listLeads(query) {
  const where = [];
  const params = [];
  const add = (sql, v) => { params.push(v); where.push(sql.replaceAll('?', `$${params.length}`)); };
  if (query.status) add('l.status=?', oneOf(query.status, STATUSES, 'status'));
  if (query.score) add('l.score=?', oneOf(query.score, SCORES, 'score'));
  if (query.assigned_to) add('l.assigned_to=?', int(query.assigned_to, 'assignee'));
  if (query.search) add(`(l.contact_name ILIKE ? OR l.company_name ILIKE ? OR l.email ILIKE ? OR l.requirement ILIKE ?)`, `%${str(query.search, 'search', { max: 100 }).replace(/[%_\\]/g, '\\$&')}%`);
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const size = Math.min(200, Math.max(1, Number(query.size) || 20));
  const page = Math.max(1, Number(query.page) || 1);
  const total = (await one(`SELECT count(*)::int AS n FROM leads l ${clause}`, params)).n;
  const rows = await q(`SELECT l.*, u.name AS assigned_name FROM leads l LEFT JOIN users u ON u.id=l.assigned_to ${clause} ORDER BY l.created_at DESC, l.id DESC LIMIT ${size} OFFSET ${(page - 1) * size}`, params);
  return { rows, total, page, size };
}

export async function getLead(id) {
  const lead = await one('SELECT l.*, u.name AS assigned_name FROM leads l LEFT JOIN users u ON u.id=l.assigned_to WHERE l.id=$1', [int(id, 'lead id')]);
  if (!lead) throw new HttpError(404, 'Lead not found');
  lead.activities = await q('SELECT a.*, u.name AS user_name FROM lead_activities a LEFT JOIN users u ON u.id=a.user_id WHERE lead_id=$1 ORDER BY a.id DESC LIMIT 100', [lead.id]);
  lead.drafts = await q('SELECT * FROM drafts WHERE lead_id=$1 ORDER BY id DESC', [lead.id]);
  return lead;
}

export async function updateLead(id, input, user) {
  const lead = await getLead(id);
  const set = clean(input);
  if ('contact_name' in set && !set.contact_name) throw bad('Contact name is required');
  if (input.status !== undefined) set.status = oneOf(input.status, STATUSES, 'status');
  if (input.score !== undefined) { set.score = input.score ? oneOf(input.score, SCORES, 'score') : null; if (set.score !== lead.score) set.score_reason = `Set manually by ${user.name}`; }
  if (input.follow_up_date !== undefined) set.follow_up_date = dateOnly(input.follow_up_date, 'follow-up date');
  if (input.meeting_at !== undefined) set.meeting_at = dateTime(input.meeting_at, 'meeting time');
  if (input.assigned_to !== undefined) {
    set.assigned_to = input.assigned_to ? int(input.assigned_to, 'assignee') : null;
    if (set.assigned_to && !(await one('SELECT 1 FROM users WHERE id=$1 AND active', [set.assigned_to]))) throw bad('Unknown employee');
  }
  if (input.quotation_amount !== undefined) {
    const n = input.quotation_amount === '' || input.quotation_amount === null ? null : Number(input.quotation_amount);
    if (n !== null && !(n >= 0)) throw bad('Quotation amount must be a number');
    set.quotation_amount = n;
  }
  const names = Object.keys(set);
  if (names.length) {
    await q(`UPDATE leads SET ${names.map((n, i) => `${n}=$${i + 2}`).join(', ')}, updated_at=now() WHERE id=$1`, [lead.id, ...names.map((n) => set[n])]);
  }
  if (set.status && set.status !== lead.status) await activity(lead.id, 'status', `${lead.status} → ${set.status}`, user.id);
  const note = str(input.note, 'note', { max: 2000 });
  if (note) await activity(lead.id, 'note', note, user.id);
  await audit(user.email, 'lead.updated', `#${lead.id}`);
  return getLead(lead.id);
}

export async function deleteLead(id, user) {
  const row = await one('DELETE FROM leads WHERE id=$1 RETURNING id', [int(id, 'lead id')]);
  if (!row) throw new HttpError(404, 'Lead not found');
  await audit(user.email, 'lead.deleted', `#${row.id}`);
}

// Only business enquiry details are sent to the AI, not names, emails or phone numbers.
const forAi = (l) => ({ company: l.company_name, job_title: l.job_title, industry: l.industry, source: l.source, service: l.service, requirement: l.requirement, budget: l.budget, timeline: l.timeline });

export async function qualifyLead(id) {
  const lead = await getLead(id);
  const out = await generate('qualify', PROMPTS.qualify(forAi(lead)));
  const missing = out.missing_information.length ? ` Missing: ${out.missing_information.join(', ')}.` : '';
  await q('UPDATE leads SET score=$2, score_reason=$3, service=COALESCE(service,$4), updated_at=now() WHERE id=$1', [lead.id, out.category, `${out.reason}${missing}`, out.service_required || null]);
  await activity(lead.id, 'ai_score', `${out.category}: ${out.reason}`);
  if (out.category === 'HOT') {
    await notify('hot_lead', `HOT lead: ${lead.contact_name}`, `${out.reason}\n\n${config.appUrl}/#leads/${lead.id}`, { dedupeKey: `hot-${lead.id}` });
  }
  return getLead(lead.id);
}

export async function qualifyPending(limit = 10) {
  const rows = await q(`SELECT id FROM leads WHERE score IS NULL AND requirement IS NOT NULL AND NOT is_test ORDER BY id LIMIT ${Number(limit)}`);
  for (const r of rows) await qualifyLead(r.id);
  return { qualified: rows.length };
}

export async function createDraft(input) {
  const kind = oneOf(input.kind, REPLY_KINDS, 'reply type');
  const lead = input.leadId ? await getLead(input.leadId) : null;
  const incoming = str(input.incoming, 'message', { max: 5000 });
  if (!lead && !incoming) throw bad('Paste the message you want to reply to, or choose a lead.');
  const out = await generate('draft', PROMPTS.draft({ kind, incoming, note: str(input.note, 'note', { max: 500 }), lead: lead && { ...forAi(lead), contact_name: lead.contact_name, status: lead.status, meeting_at: lead.meeting_at } }));
  return one('INSERT INTO drafts(lead_id,kind,incoming,subject,body) VALUES ($1,$2,$3,$4,$5) RETURNING *', [lead?.id || null, kind, incoming, out.subject, out.body]);
}

export async function draftPending(limit = 5) {
  const rows = await q(`SELECT id FROM leads l WHERE status='new' AND NOT is_test AND requirement IS NOT NULL AND email IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM drafts d WHERE d.lead_id=l.id) ORDER BY id DESC LIMIT ${Number(limit)}`);
  for (const r of rows) await createDraft({ kind: 'business_enquiry', leadId: r.id });
  return { drafted: rows.length };
}

// Replies are reviewed and sent by a person; this only records the decision.
export async function updateDraft(id, input, user) {
  const draft = await one('SELECT * FROM drafts WHERE id=$1', [int(id, 'draft id')]);
  if (!draft) throw new HttpError(404, 'Draft not found');
  const status = oneOf(input.status, ['pending', 'approved', 'discarded'], 'status', draft.status);
  const row = await one('UPDATE drafts SET subject=$2, body=$3, status=$4 WHERE id=$1 RETURNING *',
    [draft.id, input.subject !== undefined ? str(input.subject, 'subject', { max: 300 }) || '' : draft.subject, input.body !== undefined ? str(input.body, 'body', { max: 8000, required: true }) : draft.body, status]);
  if (draft.lead_id && status === 'approved' && draft.status !== 'approved') await activity(draft.lead_id, 'draft', `Approved ${draft.kind.replace(/_/g, ' ')} draft`, user.id);
  return row;
}

export async function followUps() {
  return q(`SELECT l.id,l.contact_name,l.company_name,l.status,l.score,l.follow_up_date,l.meeting_at,u.name AS assigned_name,u.email AS assigned_email
    FROM leads l LEFT JOIN users u ON u.id=l.assigned_to
    WHERE l.follow_up_date IS NOT NULL AND l.status NOT IN ('won','lost') AND NOT l.is_test ORDER BY l.follow_up_date, l.id LIMIT 500`);
}

export async function sendReminders() {
  const day = today();
  const due = (await followUps()).filter((l) => l.follow_up_date <= day);
  if (!due.length) return { due: 0 };
  const lines = due.map((l) => `• ${l.contact_name}${l.company_name ? ` (${l.company_name})` : ''}: ${l.status.replace(/_/g, ' ')}, due ${l.follow_up_date}${l.assigned_name ? `, ${l.assigned_name}` : ''}\n  ${config.appUrl}/#leads/${l.id}`);
  await notify('follow_up', `${due.length} follow-up(s) due`, lines.join('\n'), { dedupeKey: `followup-${day}` });
  await q(`UPDATE leads SET reminded_on=$1 WHERE follow_up_date <= $1 AND status NOT IN ('won','lost')`, [day]);
  return { due: due.length };
}

const EXPORT_COLUMNS = ['id', 'contact_name', 'company_name', 'email', 'phone', 'job_title', 'website', 'industry', 'source', 'service', 'requirement', 'budget', 'timeline', 'created_at', 'status', 'score', 'score_reason', 'follow_up_date', 'assigned_name', 'meeting_at', 'meeting_status', 'quotation_status', 'quotation_amount'];

export async function exportCsv() {
  return toCsv(await q('SELECT l.*, u.name AS assigned_name FROM leads l LEFT JOIN users u ON u.id=l.assigned_to ORDER BY l.id'), EXPORT_COLUMNS);
}

// Google Sheets synchronisation (used by n8n WF10).
export async function leadsToSync() {
  const rows = await q(`SELECT l.*, u.name AS assigned_name FROM leads l LEFT JOIN users u ON u.id=l.assigned_to
    WHERE NOT l.is_test AND (l.sheet_synced_at IS NULL OR l.updated_at > l.sheet_synced_at) ORDER BY l.id LIMIT 100`);
  return rows.map((r) => Object.fromEntries(EXPORT_COLUMNS.map((c) => {
    let v = r[c] instanceof Date ? r[c].toISOString() : r[c] ?? '';
    if (/^[=+\-@]/.test(String(v))) v = `'${v}`;
    return [c, v];
  })));
}

export async function markSynced(ids) {
  if (!Array.isArray(ids)) throw bad('ids must be a list');
  for (const id of ids.slice(0, 200)) await q('UPDATE leads SET sheet_synced_at=now() WHERE id=$1', [int(id, 'id')]);
  return { synced: ids.length };
}
