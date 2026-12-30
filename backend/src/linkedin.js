// Official LinkedIn REST APIs only (docs: learn.microsoft.com/linkedin).
import { config } from './config.js';
import { q, one, audit } from './db.js';
import { HttpError, encrypt, decrypt } from './util.js';

export class LinkedInError extends Error {
  // outcome: 'not_created' = safe to retry later, 'rejected' = fix needed, 'unknown' = may have been published.
  constructor(message, outcome, status) { super(message); this.outcome = outcome; this.status = status; }
}

export async function connections() {
  const rows = await q('SELECT target,expires_at,scopes,author_urn,updated_at FROM linkedin_connections');
  return ['organization', 'member', 'leads'].map((target) => {
    const row = rows.find((r) => r.target === target);
    return {
      target,
      appConfigured: Boolean(config.linkedin.apps[target].id && config.linkedin.apps[target].secret),
      connected: Boolean(row && new Date(row.expires_at) > new Date()),
      expiresAt: row?.expires_at || null,
      scopes: row?.scopes || null,
      author: row?.author_urn || null,
    };
  });
}

export function authorizeUrl(target, state) {
  const app = config.linkedin.apps[target];
  if (!app?.id || !app.secret) throw new HttpError(400, `The LinkedIn ${target} app is not configured yet (see docs/api-guide.md).`);
  const p = new URLSearchParams({ response_type: 'code', client_id: app.id, redirect_uri: config.linkedin.redirectUri, state, scope: app.scopes });
  return `${config.linkedin.authBase}/oauth/v2/authorization?${p}`;
}

export async function completeAuthorization(target, code) {
  const app = config.linkedin.apps[target];
  const res = await fetch(`${config.linkedin.authBase}/oauth/v2/accessToken`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: app.id, client_secret: app.secret, redirect_uri: config.linkedin.redirectUri }),
    signal: AbortSignal.timeout(20000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) throw new HttpError(502, `LinkedIn sign-in failed: ${data.error_description || res.status}`);

  let author = null;
  if (target === 'member') {
    const me = await fetch(`${config.linkedin.apiBase}/v2/userinfo`, { headers: { Authorization: `Bearer ${data.access_token}` }, signal: AbortSignal.timeout(20000) });
    const profile = await me.json().catch(() => ({}));
    if (!profile.sub) throw new HttpError(502, 'Could not read your LinkedIn member ID. Add the "Sign In with LinkedIn using OpenID Connect" product to the app.');
    author = `urn:li:person:${profile.sub}`;
  } else if (target === 'organization') {
    if (!config.linkedin.organizationId) throw new HttpError(400, 'Set LINKEDIN_ORGANIZATION_ID in your settings file first.');
    author = `urn:li:organization:${config.linkedin.organizationId}`;
  }
  await q(
    `INSERT INTO linkedin_connections(target,access_token_enc,expires_at,scopes,author_urn) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (target) DO UPDATE SET access_token_enc=$2, expires_at=$3, scopes=$4, author_urn=$5, updated_at=now()`,
    [target, encrypt(data.access_token), new Date(Date.now() + (data.expires_in || 0) * 1000).toISOString(), data.scope || app.scopes, author],
  );
  await audit('linkedin', 'connected', target);
}

export async function disconnect(target) {
  await q('DELETE FROM linkedin_connections WHERE target=$1', [target]);
}

async function connection(target) {
  const row = await one('SELECT * FROM linkedin_connections WHERE target=$1', [target]);
  if (!row) throw new LinkedInError(`LinkedIn ${target} account is not connected (Settings > LinkedIn).`, 'rejected');
  if (new Date(row.expires_at) <= new Date()) throw new LinkedInError(`LinkedIn ${target} connection expired. Reconnect in Settings.`, 'rejected');
  return { token: decrypt(row.access_token_enc), author: row.author_urn };
}

const headers = (token, extra = {}) => ({
  Authorization: `Bearer ${token}`,
  'Linkedin-Version': config.linkedin.version,
  'X-Restli-Protocol-Version': '2.0.0',
  ...extra,
});

async function api(token, path, { method = 'GET', body, creates = false } = {}) {
  let res;
  try {
    res = await fetch(`${config.linkedin.apiBase}${path}`, {
      method,
      headers: headers(token, body ? { 'Content-Type': 'application/json' } : {}),
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30000),
    });
  } catch (err) {
    const neverSent = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN'].includes(err.cause?.code);
    throw new LinkedInError(`Could not reach LinkedIn: ${err.cause?.code || err.message}`, creates && !neverSent ? 'unknown' : 'not_created');
  }
  if (!res.ok) {
    const info = await res.json().catch(() => ({}));
    const outcome = res.status === 429 ? 'not_created' : res.status >= 500 ? (creates ? 'unknown' : 'not_created') : 'rejected';
    throw new LinkedInError(`LinkedIn ${res.status}: ${info.message || res.statusText}`, outcome, res.status);
  }
  const text = await res.text();
  return { id: res.headers.get('x-restli-id'), data: text ? JSON.parse(text) : {} };
}

// "little text format": escape reserved characters, keep real #hashtags.
export const escapeCommentary = (text) =>
  text.replace(/[\\|{}@[\]()<>*_~]/g, '\\$&').replace(/#(?![\p{L}\p{N}])/gu, '\\#').replace(/(#[\p{L}\p{N}]+)\\_/gu, '$1_');

async function upload(token, author, asset, bytes) {
  const isDoc = asset.mime === 'application/pdf';
  const kind = isDoc ? 'documents' : 'images';
  const init = await api(token, `/rest/${kind}?action=initializeUpload`, { method: 'POST', body: { initializeUploadRequest: { owner: author } } });
  const value = init.data.value || {};
  const urn = isDoc ? value.document : value.image;
  if (!value.uploadUrl || !urn) throw new LinkedInError('LinkedIn did not return an upload address.', 'not_created');
  let res;
  try {
    res = await fetch(value.uploadUrl, { method: 'PUT', headers: { Authorization: `Bearer ${token}` }, body: bytes, signal: AbortSignal.timeout(60000) });
  } catch (err) {
    throw new LinkedInError(`Media upload failed: ${err.message}`, 'not_created');
  }
  if (!res.ok) throw new LinkedInError(`Media upload failed (${res.status}).`, res.status >= 500 || res.status === 429 ? 'not_created' : 'rejected');
  return urn;
}

export async function publish(post, asset, bytes) {
  const { token, author } = await connection(post.target);
  const commentary = escapeCommentary([post.body, post.hashtags].filter(Boolean).join('\n\n'));
  const body = {
    author,
    commentary,
    visibility: 'PUBLIC',
    distribution: { feedDistribution: 'MAIN_FEED', targetEntities: [], thirdPartyDistributionChannels: [] },
    lifecycleState: 'PUBLISHED',
    isReshareDisabledByAuthor: false,
  };
  if (asset) {
    const id = await upload(token, author, asset, bytes);
    body.content = { media: asset.mime === 'application/pdf' ? { id, title: post.title.slice(0, 100) } : { id, altText: post.title.slice(0, 100) } };
  }
  const res = await api(token, '/rest/posts', { method: 'POST', body, creates: true });
  if (!res.id) throw new LinkedInError('LinkedIn accepted the request but returned no post ID. Check the page before retrying.', 'unknown');
  return res.id;
}

// ---- analytics (company page only) ----
const enc = encodeURIComponent;

export async function organizationStats(posts) {
  const { token, author } = await connection('organization');
  const base = `/rest/organizationalEntityShareStatistics?q=organizationalEntity&organizationalEntity=${enc(author)}`;
  const out = { totals: {}, posts: [], errors: [] };
  const attempt = async (label, fn) => { try { await fn(); } catch (e) { out.errors.push(`${label}: ${e.message}`); } };

  await attempt('share statistics', async () => {
    const t = (await api(token, base)).data.elements?.[0]?.totalShareStatistics;
    if (t) out.totals = { impressions: t.impressionCount, reactions: t.likeCount, comments: t.commentCount, shares: t.shareCount, clicks: t.clickCount, engagement_rate: t.engagement };
  });
  for (const [param, type] of [['shares', 'share'], ['ugcPosts', 'ugcPost']]) {
    const subset = posts.filter((p) => p.linkedin_post_id?.startsWith(`urn:li:${type}:`)).slice(0, 20);
    if (!subset.length) continue;
    await attempt(`${type} statistics`, async () => {
      const list = subset.map((p) => enc(p.linkedin_post_id)).join(',');
      const elements = (await api(token, `${base}&${param}=List(${list})`)).data.elements || [];
      for (const e of elements) {
        const post = subset.find((p) => p.linkedin_post_id === (e[type] || e.share || e.ugcPost));
        const t = e.totalShareStatistics;
        if (post && t) out.posts.push({ id: post.id, impressions: t.impressionCount, reactions: t.likeCount, comments: t.commentCount, shares: t.shareCount, clicks: t.clickCount });
      }
    });
  }
  await attempt('followers', async () => {
    const d = (await api(token, `/rest/networkSizes/${enc(author)}?edgeType=COMPANY_FOLLOWED_BY_MEMBER`)).data;
    if (d.firstDegreeSize !== undefined) out.totals.followers = d.firstDegreeSize;
  });
  await attempt('page views', async () => {
    const d = (await api(token, `/rest/organizationPageStatistics?q=organization&organization=${enc(author)}`)).data;
    const views = d.elements?.[0]?.totalPageStatistics?.views?.allPageViews?.pageViews;
    if (views !== undefined) out.totals.page_views = views;
  });
  return out;
}

// ---- Lead Sync ----
export async function fetchLeadResponses(sinceMs) {
  const { token } = await connection('leads');
  const { sponsoredAccountId, organizationId } = config.linkedin;
  const owners = [];
  if (sponsoredAccountId) owners.push([`(sponsoredAccount:${enc(`urn:li:sponsoredAccount:${sponsoredAccountId}`)})`, 'SPONSORED']);
  if (organizationId) owners.push([`(organization:${enc(`urn:li:organization:${organizationId}`)})`, 'COMPANY']);
  if (!owners.length) throw new LinkedInError('Set LINKEDIN_SPONSORED_ACCOUNT_ID or LINKEDIN_ORGANIZATION_ID in your settings file.', 'rejected');

  const forms = new Map();
  const leads = [];
  for (const [owner, leadType] of owners) {
    for (let start = 0; start < 1000; start += 50) {
      const path = `/rest/leadFormResponses?q=owner&owner=${owner}&leadType=(leadType:${leadType})&limitedToTestLeads=false&submittedAtTimeRange=(start:${sinceMs},end:${Date.now()})&count=50&start=${start}`;
      const elements = (await api(token, path)).data.elements || [];
      for (const r of elements) {
        const formId = r.versionedLeadGenFormUrn?.match(/leadGenForm:(\d+)/)?.[1];
        if (formId && !forms.has(formId)) forms.set(formId, (await api(token, `/rest/leadForms/${formId}`)).data);
        leads.push(mapLeadResponse(r, forms.get(formId)));
      }
      if (elements.length < 50) break;
    }
  }
  return leads;
}

export function mapLeadResponse(response, form) {
  const questions = new Map((form?.content?.questions || []).map((x) => [String(x.questionId), x]));
  const fields = {};
  const extra = [];
  for (const a of response.formResponse?.answers || []) {
    const question = questions.get(String(a.questionId));
    let value = a.answerDetails?.textQuestionAnswer?.answer;
    if (value === undefined) {
      const chosen = a.answerDetails?.multipleChoiceAnswer?.options || [];
      const options = question?.questionDetails?.multipleChoiceQuestionDetails?.options || [];
      value = chosen.map((id) => {
        const o = options.find((x) => x.id === id);
        return Object.values(o?.text?.localized || {})[0] || `option ${id}`;
      }).join(', ');
    }
    const label = Object.values(question?.question?.localized || {})[0] || question?.name || `Question ${a.questionId}`;
    if (question?.predefinedField) fields[question.predefinedField] = value;
    else extra.push(`${label}: ${value}`);
  }
  const email = fields.WORK_EMAIL || fields.EMAIL || null;
  return {
    external_id: response.id,
    contact_name: [fields.FIRST_NAME, fields.LAST_NAME].filter(Boolean).join(' ') || email || 'LinkedIn lead',
    company_name: fields.COMPANY_NAME || null,
    email,
    phone: fields.PHONE_NUMBER || fields.WORK_PHONE_NUMBER || null,
    job_title: fields.TITLE || fields.JOB_TITLE || null,
    website: fields.COMPANY_WEBSITE || null,
    industry: fields.INDUSTRY || null,
    requirement: extra.join('\n') || null,
    is_test: Boolean(response.testLead),
  };
}
