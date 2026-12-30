// Content generation, approval, scheduling and publishing.
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { q, one, audit, notify } from './db.js';
import { generate } from './ai.js';
import * as li from './linkedin.js';
import { CATEGORIES, TONES, LENGTHS, PROMPTS } from './prompts.js';
import { HttpError, bad, str, oneOf, int, dateTime, dateOnly, sha256, today, mondayOf, addDays } from './util.js';

export const uploadsDir = () => path.join(config.dataDir, 'uploads');
const MIN_SCHEDULE_GRACE = 60_000;

const tags = (list) => [...new Set((Array.isArray(list) ? list : String(list || '').split(/[\s,]+/))
  .map((t) => String(t).replace(/^#+/, '').replace(/[^\p{L}\p{N}_]/gu, ''))
  .filter(Boolean))].slice(0, 8).map((t) => `#${t}`).join(' ');

function assertLength(body, hashtags) {
  if (body.length + hashtags.length + 2 > 3000) throw bad('The post is longer than LinkedIn allows (3000 characters).');
}

export async function getPost(id) {
  const post = await one('SELECT * FROM posts WHERE id=$1', [int(id, 'post id')]);
  if (!post) throw new HttpError(404, 'Post not found');
  post.assets = await q('SELECT id,filename,mime,size,drive_file_id FROM assets WHERE post_id=$1 ORDER BY id', [post.id]);
  return post;
}

export async function createPost(input, { source = 'manual', actor, dedupeKey = null, status = 'pending_approval' } = {}) {
  const title = str(input.title, 'title', { max: 200, required: true });
  const body = str(input.body, 'body', { max: 3000, required: true });
  const hashtags = tags(input.hashtags);
  assertLength(body, hashtags);
  const row = await one(
    `INSERT INTO posts(title,body,hashtags,category,tone,language,audience,topic,image_brief,target,status,source,dedupe_key)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT (dedupe_key) DO NOTHING RETURNING *`,
    [title, body, hashtags, oneOf(input.category, CATEGORIES, 'category', 'educational'), str(input.tone, 'tone', { max: 40 }),
      str(input.language, 'language', { max: 40 }), str(input.audience, 'audience', { max: 200 }), str(input.topic, 'topic', { max: 500 }),
      str(input.image_brief, 'image brief', { max: 2000 }), oneOf(input.target, ['organization', 'member'], 'target', 'organization'),
      status, source, dedupeKey],
  );
  if (row) await audit(actor || source, 'post.created', `#${row.id} ${title}`);
  if (row?.status === 'pending_approval') await requestApprovalNotice(row);
  return row;
}

export function generationOptions(input) {
  return {
    topic: str(input.topic, 'topic', { max: 500 }),
    category: oneOf(input.category, CATEGORIES, 'category', 'educational'),
    tone: oneOf(input.tone, TONES, 'tone', 'professional'),
    length: oneOf(input.length, Object.keys(LENGTHS), 'length', 'medium'),
    language: str(input.language, 'language', { max: 40 }) || 'English',
    audience: str(input.audience, 'audience', { max: 200 }) || 'Business owners and founders',
    target: oneOf(input.target, ['organization', 'member'], 'target', 'organization'),
  };
}

export async function generatePost(input, meta = {}) {
  const options = generationOptions(input);
  const avoid = (await q('SELECT title FROM posts ORDER BY id DESC LIMIT 8')).map((r) => r.title);
  const out = await generate('post', PROMPTS.post({ ...options, avoid }));
  const post = await createPost({ ...out, ...options, topic: options.topic || out.title, body: out.body.slice(0, 2900) }, { source: 'ai', ...meta });
  return post;
}

async function requestApprovalNotice(post) {
  await notify('approval', `Approval needed: ${post.title}`,
    `A new LinkedIn post is waiting for your review.\n\n${post.title}\n\n${post.body}\n\n${post.hashtags}\n\nReview it here: ${config.appUrl}/#approvals\nNothing is published until an admin approves it.`,
    { dedupeKey: `approval-${post.id}-${sha256(post.body).slice(0, 12)}` });
}

// Daily job: uses today's calendar item if one exists, and creates at most one draft per day.
export async function dailyDraft() {
  const day = today();
  if (await one('SELECT 1 FROM posts WHERE dedupe_key=$1', [`daily-${day}`])) return { skipped: 'A draft for today already exists' };
  const plan = await one(`SELECT data FROM plans WHERE kind='weekly' AND period_start=$1`, [mondayOf(day)]);
  const item = plan?.data.items.find((i) => i.date === day);
  const rotation = ['educational', 'technical', 'industry_trend', 'thought_leadership', 'promotional', 'storytelling', 'question'];
  const post = await generatePost(
    item ? { category: item.category, topic: item.topic, audience: item.audience } : { category: rotation[new Date(`${day}T00:00:00Z`).getUTCDay()] },
    { dedupeKey: `daily-${day}` },
  );
  return { created: post?.id };
}

export async function createPlan(input, { auto = false } = {}) {
  const kind = oneOf(input.kind, ['weekly', 'monthly'], 'kind', 'weekly');
  let start = dateOnly(input.start, 'start') || today();
  start = kind === 'weekly' ? mondayOf(start) : `${start.slice(0, 7)}-01`;
  if (auto) {
    const existing = await one('SELECT id FROM plans WHERE kind=$1 AND period_start=$2', [kind, start]);
    if (existing) return { skipped: 'Plan already exists', id: existing.id };
  }
  const data = await generate('plan', PROMPTS.plan({ kind, start, focus: str(input.focus, 'focus', { max: 500 }) }));
  const end = kind === 'weekly' ? addDays(start, 6) : addDays(start, 31);
  data.items = data.items.filter((i) => /^\d{4}-\d{2}-\d{2}$/.test(i.date) && i.date >= start && i.date < end);
  const row = await one(
    `INSERT INTO plans(kind,period_start,data) VALUES ($1,$2,$3) ON CONFLICT (kind,period_start) DO UPDATE SET data=$3, created_at=now() RETURNING *`,
    [kind, start, JSON.stringify(data)],
  );
  await audit(auto ? 'n8n' : 'user', `plan.${kind}`, start);
  return row;
}

export async function repurpose(input, meta = {}) {
  let source;
  if (input.postId) source = await getPost(input.postId);
  else {
    source = await one(
      `SELECT p.* FROM posts p LEFT JOIN metrics m ON m.post_id=p.id AND m.name IN ('reactions','comments','shares')
       WHERE p.status='published' AND NOT EXISTS (SELECT 1 FROM posts x WHERE x.dedupe_key = 'repurpose-' || p.id)
       GROUP BY p.id ORDER BY COALESCE(SUM(m.value),0) DESC, p.published_at DESC LIMIT 1`);
  }
  if (!source) return { skipped: 'No published post available to repurpose yet' };
  const format = str(input.format, 'format', { max: 60 }) || 'short practical checklist post';
  const out = await generate('post', PROMPTS.repurpose({ format, text: `${source.title}\n\n${source.body}` }));
  const post = await createPost({ ...out, category: source.category, target: source.target, body: out.body.slice(0, 2900) },
    { source: 'ai', dedupeKey: input.postId ? null : `repurpose-${source.id}`, ...meta });
  return post || { skipped: 'Already repurposed' };
}

export async function updatePost(id, input, actor) {
  const post = await getPost(id);
  if (['publishing', 'published'].includes(post.status)) throw bad('Published posts cannot be edited here.');
  const next = {
    title: input.title !== undefined ? str(input.title, 'title', { max: 200, required: true }) : post.title,
    body: input.body !== undefined ? str(input.body, 'body', { max: 3000, required: true }) : post.body,
    hashtags: input.hashtags !== undefined ? tags(input.hashtags) : post.hashtags,
    target: oneOf(input.target, ['organization', 'member'], 'target', post.target),
    category: oneOf(input.category, CATEGORIES, 'category', post.category),
  };
  assertLength(next.body, next.hashtags);
  const changed = ['title', 'body', 'hashtags', 'target'].some((k) => next[k] !== post[k]);
  // Any change to what would be published removes the approval.
  const status = changed && post.status !== 'draft' ? 'pending_approval' : post.status;
  await q(`UPDATE posts SET title=$2,body=$3,hashtags=$4,target=$5,category=$6,status=$7,
           approved_by=CASE WHEN $8 THEN NULL ELSE approved_by END, approved_at=CASE WHEN $8 THEN NULL ELSE approved_at END, updated_at=now() WHERE id=$1`,
    [post.id, next.title, next.body, next.hashtags, next.target, next.category, status, changed]);
  await audit(actor, 'post.edited', `#${post.id}`);
  return getPost(post.id);
}

async function transition(id, from, sql, params, actor, action) {
  const row = await one(`UPDATE posts SET ${sql}, updated_at=now() WHERE id=$1 AND status IN (${from.map((s) => `'${s}'`).join(',')}) RETURNING *`,
    [int(id, 'post id'), ...params]);
  if (!row) throw new HttpError(409, 'This post is not in a state that allows that action. Refresh the page.');
  await audit(actor, action, `#${row.id}`);
  return row;
}

function futureTime(value) {
  const at = dateTime(value, 'scheduled time');
  if (at && Date.parse(at) < Date.now() - MIN_SCHEDULE_GRACE) throw bad('The scheduled time is in the past.');
  return at;
}

export async function approve(id, input, user) {
  const post = await getPost(id);
  const duplicate = await one(
    `SELECT id FROM posts WHERE id<>$1 AND target=$2 AND body=$3 AND status IN ('approved','publishing','published','needs_check')`,
    [post.id, post.target, post.body]);
  if (duplicate) throw new HttpError(409, `The same text is already queued or published (post #${duplicate.id}). Change the wording first.`);
  return transition(post.id, ['pending_approval', 'draft'],
    `status='approved', approved_by=$2, approved_at=now(), scheduled_at=$3, attempts=0, next_attempt_at=NULL, last_error=NULL`,
    [user.id, futureTime(input.scheduled_at)], user.email, 'post.approved');
}

export const reject = (id, input, user) =>
  transition(id, ['pending_approval', 'draft', 'approved', 'failed'], `status='rejected', approved_by=NULL, approved_at=NULL, scheduled_at=NULL, reject_reason=$2`,
    [str(input.reason, 'reason', { max: 500 })], user.email, 'post.rejected');

export const schedule = (id, input, user) => {
  const at = futureTime(input.scheduled_at);
  return transition(id, ['approved'], `scheduled_at=$2, next_attempt_at=NULL`, [at], user.email, 'post.scheduled');
};

export const cancel = (id, user) =>
  transition(id, ['approved', 'failed'], `status='pending_approval', scheduled_at=NULL, approved_by=NULL, approved_at=NULL, next_attempt_at=NULL`, [], user.email, 'post.cancelled');

// Retry never resends a post whose outcome is unknown unless the admin confirms it is not on LinkedIn.
export async function retry(id, input, user) {
  const post = await getPost(id);
  if (post.status === 'needs_check' && input.confirmed_not_published !== true) {
    throw new HttpError(409, 'Check the LinkedIn page first. Confirm the post is NOT there before retrying.');
  }
  return transition(post.id, ['failed', 'needs_check'], `status='approved', attempts=0, next_attempt_at=NULL, scheduled_at=NULL, last_error=NULL`, [], user.email, 'post.retry');
}

export async function markPublished(id, input, user) {
  return transition(id, ['needs_check', 'approved', 'failed'], `status='published', published_at=now(), linkedin_post_id=$2, last_error=NULL`,
    [str(input.linkedin_post_id, 'LinkedIn post ID', { max: 200 })], user.email, 'post.marked_published');
}

export async function regenerate(id, input, user) {
  const post = await getPost(id);
  if (['publishing', 'published'].includes(post.status)) throw bad('Published posts cannot be regenerated.');
  const options = generationOptions({ ...post, length: input.length, topic: str(input.instructions, 'instructions', { max: 300 }) ? `${post.topic || post.title}. ${input.instructions}` : post.topic || post.title });
  const out = await generate('post', PROMPTS.post(options));
  return updatePost(post.id, { title: out.title, body: out.body.slice(0, 2900), hashtags: out.hashtags }, user.email);
}

// mode: 'queued' = approved with no time set, 'scheduled' = time reached, 'all' = both.
export async function processQueue(mode = 'all', limit = 5) {
  // A crash mid-publish leaves the outcome unknown; flag it rather than resend.
  await q(`UPDATE posts SET status='needs_check', last_error='Publishing was interrupted. Check LinkedIn before retrying.' WHERE status='publishing' AND updated_at < now() - interval '10 minutes'`);
  const filter = { queued: 'scheduled_at IS NULL', scheduled: 'scheduled_at <= now()', all: '(scheduled_at IS NULL OR scheduled_at <= now())' }[oneOf(mode, ['queued', 'scheduled', 'all'], 'mode', 'all')];
  const due = await q(`SELECT id FROM posts WHERE status='approved' AND ${filter} AND (next_attempt_at IS NULL OR next_attempt_at <= now()) ORDER BY COALESCE(scheduled_at, approved_at) LIMIT ${Number(limit)}`);
  const results = [];
  for (const { id } of due) results.push(await publishOne(id));
  return { processed: results.length, results };
}

export async function publishOne(id) {
  // Atomic claim: only one caller can move a post from approved to publishing.
  const post = await one(`UPDATE posts SET status='publishing', attempts=attempts+1, updated_at=now() WHERE id=$1 AND status='approved' AND approved_by IS NOT NULL RETURNING *`, [id]);
  if (!post) return { id, status: 'skipped' };
  try {
    const asset = await one('SELECT * FROM assets WHERE post_id=$1 ORDER BY id DESC LIMIT 1', [post.id]);
    let bytes;
    if (asset) {
      try { bytes = fs.readFileSync(path.join(uploadsDir(), asset.stored_name)); } catch { throw new li.LinkedInError('The attached file is missing. Upload it again.', 'rejected'); }
    }
    const linkedinId = await li.publish(post, asset, bytes);
    await q(`UPDATE posts SET status='published', published_at=now(), linkedin_post_id=$2, last_error=NULL, updated_at=now() WHERE id=$1`, [post.id, linkedinId]);
    await audit('publisher', 'post.published', `#${post.id} ${linkedinId}`);
    return { id, status: 'published' };
  } catch (err) {
    const outcome = err.outcome || 'unknown';
    const status = outcome === 'unknown' ? 'needs_check' : outcome === 'not_created' && post.attempts < 3 ? 'approved' : 'failed';
    await q(`UPDATE posts SET status=$2, last_error=$3, next_attempt_at=CASE WHEN $2='approved' THEN now() + interval '10 minutes' ELSE NULL END, updated_at=now() WHERE id=$1`,
      [post.id, status, err.message.slice(0, 500)]);
    await audit('publisher', 'post.publish_failed', `#${post.id} ${status}: ${err.message}`);
    if (status !== 'approved') {
      await notify('publish_error', `LinkedIn publishing ${status === 'needs_check' ? 'needs checking' : 'failed'}: ${post.title}`,
        `Post #${post.id} could not be confirmed as published.\n\n${err.message}\n\n${config.appUrl}/#published`, { dedupeKey: `publish-${post.id}-${post.attempts}-${Date.now()}` });
    }
    return { id, status, error: err.message };
  }
}

// ---- assets ----
const SIGNATURES = [
  ['image/png', [0x89, 0x50, 0x4e, 0x47], 'png'],
  ['image/jpeg', [0xff, 0xd8, 0xff], 'jpg'],
  ['image/gif', [0x47, 0x49, 0x46, 0x38], 'gif'],
  ['application/pdf', [0x25, 0x50, 0x44, 0x46], 'pdf'],
];

export async function saveAsset(postId, input, actor) {
  const post = await getPost(postId);
  if (['publishing', 'published'].includes(post.status)) throw bad('This post is already published.');
  const bytes = Buffer.from(str(input.data, 'file', { max: 14_000_000, required: true }), 'base64');
  const kind = SIGNATURES.find(([, sig]) => sig.every((b, i) => bytes[i] === b));
  if (!kind) throw bad('Only PNG, JPG, GIF or PDF files are allowed.');
  if (bytes.length > 10 * 1024 * 1024) throw bad('File is larger than 10 MB.');
  const [mime, , ext] = kind;
  const storedName = `${sha256(bytes).slice(0, 32)}.${ext}`;
  fs.mkdirSync(uploadsDir(), { recursive: true });
  fs.writeFileSync(path.join(uploadsDir(), storedName), bytes);
  await q('UPDATE assets SET post_id=NULL WHERE post_id=$1', [post.id]); // one attachment per post
  const asset = await one('INSERT INTO assets(post_id,filename,mime,size,stored_name) VALUES ($1,$2,$3,$4,$5) RETURNING id,filename,mime,size',
    [post.id, str(input.filename, 'filename', { max: 200 }) || storedName, mime, bytes.length, storedName]);
  await q(`UPDATE posts SET status=CASE WHEN status='draft' THEN status ELSE 'pending_approval' END, approved_by=NULL, approved_at=NULL, updated_at=now() WHERE id=$1`, [post.id]);
  await audit(actor, 'post.asset', `#${post.id} ${asset.filename}`);
  return asset;
}

export async function removeAsset(postId, actor) {
  const post = await getPost(postId);
  if (['publishing', 'published'].includes(post.status)) throw bad('This post is already published.');
  await q('UPDATE assets SET post_id=NULL WHERE post_id=$1', [post.id]);
  await q(`UPDATE posts SET status=CASE WHEN status='draft' THEN status ELSE 'pending_approval' END, approved_by=NULL, approved_at=NULL, updated_at=now() WHERE id=$1`, [post.id]);
  await audit(actor, 'post.asset_removed', `#${post.id}`);
}

// ---- carousels ----
export async function createCarousel(input) {
  const topic = str(input.topic, 'topic', { max: 300, required: true });
  const slides = Math.min(10, Math.max(4, Number(input.slides) || 7));
  const out = await generate('carousel', PROMPTS.carousel({ topic, slides, audience: str(input.audience, 'audience', { max: 200 }) || 'Business owners', language: str(input.language, 'language', { max: 40 }) || 'English' }));
  return saveCarousel(topic, out.slides, `${out.caption}\n\n${tags(out.hashtags)}`);
}

export async function saveCarousel(topic, slides, caption) {
  if (!Array.isArray(slides) || !slides.length || slides.length > 15) throw bad('A carousel needs 1 to 15 slides.');
  const clean = slides.map((s) => ({ heading: str(s.heading, 'slide heading', { max: 120, required: true }), body: str(s.body, 'slide text', { max: 500 }) || '' }));
  return one('INSERT INTO carousels(topic,slides,caption) VALUES ($1,$2,$3) RETURNING *', [str(topic, 'topic', { max: 300, required: true }), JSON.stringify(clean), str(caption, 'caption', { max: 3000 })]);
}
