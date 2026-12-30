// Generates n8n/workflows/*.json. Usage: node scripts/build-workflows.mjs [backend-url] [output-folder]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BACKEND = process.argv[2] || 'http://127.0.0.1:4000';
const OUT = process.argv[3] || path.join(root, 'n8n', 'workflows');
const ERROR_ID = 'wf15errormonitor';
const credential = { httpHeaderAuth: { id: 'platformToken', name: 'Platform service token' } };
const RETRY = { retryOnFail: true, maxTries: 3, waitBetweenTries: 5000 };

const node = (name, type, typeVersion, parameters, extra = {}) => ({ name, type: `n8n-nodes-base.${type}`, typeVersion, parameters, ...extra });
const cron = (expression) => node('Schedule', 'scheduleTrigger', 1.2, { rule: { interval: [{ field: 'cronExpression', expression }] } });
const manual = () => node('Run manually', 'manualTrigger', 1, {});

function http(name, endpoint, { method = 'POST', body, extra = {}, options = {} } = {}) {
  return node(name, 'httpRequest', 4.2, {
    method,
    url: endpoint.startsWith('=') ? `=${BACKEND}${endpoint.slice(1)}` : `${BACKEND}${endpoint}`,
    authentication: 'genericCredentialType',
    genericAuthType: 'httpHeaderAuth',
    ...(method === 'POST' ? { sendBody: true, specifyBody: 'json', jsonBody: body || '={{ "{}" }}' } : {}),
    options: { timeout: 300000, ...options },
  }, { credentials: credential, ...extra });
}
const split = (name) => node(name, 'splitOut', 1, { fieldToSplitOut: 'items', options: {} });

// links: [from, to, outputIndex]
function workflow(number, slug, name, nodes, links) {
  const id = number === 15 ? ERROR_ID : `wf${String(number).padStart(2, '0')}${slug}`.slice(0, 16);
  const connections = {};
  for (const [from, to, output = 0] of links) {
    const main = ((connections[from] ||= { main: [] }).main);
    while (main.length <= output) main.push([]);
    main[output].push({ node: to, type: 'main', index: 0 });
  }
  return {
    file: `WF${String(number).padStart(2, '0')}-${slug}.json`,
    json: {
      id,
      name: `WF${String(number).padStart(2, '0')} - ${name}`,
      active: false,
      nodes: nodes.map((n, i) => ({
        id: `${id}-n${i}`,
        position: [(i % 6) * 240, Math.floor(i / 6) * 180 + (i % 6 === 0 ? 0 : 40)],
        ...(n.type.endsWith('.webhook') ? { webhookId: `${id}-hook` } : {}),
        ...n,
      })),
      connections,
      settings: { executionOrder: 'v1', timezone: 'Asia/Kolkata', ...(number === 15 ? {} : { errorWorkflow: ERROR_ID }) },
      pinData: {},
    },
  };
}

const simple = (number, slug, name, expression, endpoint) => workflow(number, slug, name,
  [cron(expression), manual(), http('Call platform', endpoint, { extra: RETRY })],
  [['Schedule', 'Call platform'], ['Run manually', 'Call platform']]);

const list = [
  simple(1, 'daily-content', 'Daily AI Content Generation', '0 8 * * 1-6', '/api/auto/daily-content'),
  simple(2, 'weekly-calendar', 'Weekly Content Calendar', '30 7 * * 1', '/api/auto/weekly-calendar'),
  simple(3, 'monthly-plan', 'Monthly Content Planning', '0 7 1 * *', '/api/auto/monthly-plan'),

  workflow(4, 'notify-email', 'Content Approval and Alert Emails', [
    cron('*/5 * * * *'), manual(),
    http('Claim emails', '/api/auto/notifications/claim'),
    split('Each email'),
    node('Send with Gmail', 'gmail', 2.1, { sendTo: '={{ $json.to }}', subject: '={{ $json.subject }}', emailType: 'text', message: '={{ $json.body }}', options: { appendAttribution: false } }, { onError: 'continueErrorOutput' }),
    http('Mark sent', '/api/auto/notifications/ack', { body: '={{ JSON.stringify({ id: $("Each email").item.json.id, ok: true }) }}', extra: RETRY }),
    http('Mark failed', '/api/auto/notifications/ack', { body: '={{ JSON.stringify({ id: $("Each email").item.json.id, ok: false }) }}', extra: RETRY }),
  ], [['Schedule', 'Claim emails'], ['Run manually', 'Claim emails'], ['Claim emails', 'Each email'], ['Each email', 'Send with Gmail'], ['Send with Gmail', 'Mark sent', 0], ['Send with Gmail', 'Mark failed', 1]]),

  simple(5, 'publish-approved', 'Approved LinkedIn Post Publishing', '*/5 * * * *', '/api/auto/publish-queued'),
  simple(6, 'publish-scheduled', 'Scheduled Post Publishing', '2-59/5 * * * *', '/api/auto/publish-scheduled'),
  simple(7, 'linkedin-leads', 'LinkedIn Lead Gen Form Integration', '*/15 * * * *', '/api/auto/linkedin-leads'),

  workflow(8, 'website-enquiry', 'Website Enquiry Integration', [
    node('Website form', 'webhook', 2, { httpMethod: 'POST', path: 'website-enquiry', responseMode: 'responseNode', options: {} }),
    http('Save enquiry', '/api/auto/website-enquiry', { body: '={{ JSON.stringify($json.body) }}', extra: { onError: 'continueErrorOutput' } }),
    node('Reply OK', 'respondToWebhook', 1.1, { respondWith: 'json', responseBody: '={{ JSON.stringify({ ok: true }) }}', options: {} }),
    node('Reply error', 'respondToWebhook', 1.1, { respondWith: 'json', responseBody: '={{ JSON.stringify({ ok: false, error: "Please check the form and try again." }) }}', options: { responseCode: 400 } }),
  ], [['Website form', 'Save enquiry'], ['Save enquiry', 'Reply OK', 0], ['Save enquiry', 'Reply error', 1]]),

  simple(9, 'lead-scoring', 'AI Lead Qualification', '*/10 * * * *', '/api/auto/qualify-leads'),

  workflow(10, 'crm-sheets', 'CRM Lead Synchronization (Google Sheets)', [
    cron('*/30 * * * *'), manual(),
    http('Changed leads', '/api/auto/crm/pending', { extra: RETRY }),
    split('Each lead'),
    node('Upsert in Sheet', 'googleSheets', 4.5, {
      operation: 'appendOrUpdate',
      documentId: { __rl: true, mode: 'id', value: 'REPLACE_WITH_SPREADSHEET_ID' },
      sheetName: { __rl: true, mode: 'name', value: 'Leads' },
      columns: { mappingMode: 'autoMapInputData', matchingColumns: ['id'], value: {}, schema: [] },
      options: { cellFormat: 'RAW' },
    }, RETRY),
    http('Mark synced', '/api/auto/crm/ack', { body: '={{ JSON.stringify({ ids: $("Each lead").all().map(i => i.json.id) }) }}', extra: { ...RETRY, executeOnce: true } }),
  ], [['Schedule', 'Changed leads'], ['Run manually', 'Changed leads'], ['Changed leads', 'Each lead'], ['Each lead', 'Upsert in Sheet'], ['Upsert in Sheet', 'Mark synced']]),

  simple(11, 'follow-ups', 'Follow-up Reminder Automation', '0 9 * * 1-6', '/api/auto/follow-ups'),
  simple(12, 'reply-drafts', 'AI Email Reply Draft Generator', '15 * * * *', '/api/auto/reply-drafts'),
  simple(13, 'analytics', 'LinkedIn Analytics Collection', '0 6 * * *', '/api/auto/analytics'),
  simple(14, 'weekly-report', 'Weekly Performance Report', '0 9 * * 1', '/api/auto/weekly-report'),

  workflow(15, 'errors', 'Error Monitoring and Notifications', [
    node('On workflow error', 'errorTrigger', 1, {}),
    http('Record error', '/api/auto/errors', { body: '={{ JSON.stringify({ workflow: $json.workflow?.name, message: $json.execution?.error?.message || $json.trigger?.error?.message }) }}', extra: RETRY }),
  ], [['On workflow error', 'Record error']]),

  simple(16, 'repurpose', 'Content Repurposing', '0 11 * * 5', '/api/auto/repurpose'),

  workflow(17, 'carousel-assets', 'AI Carousel and Image Archive (Google Drive)', [
    cron('*/30 * * * *'), manual(),
    http('New files', '/api/auto/assets/pending', { extra: RETRY }),
    split('Each file'),
    http('Download file', '=/api/auto/assets/{{ $json.id }}', { method: 'GET', options: { response: { response: { responseFormat: 'file' } } }, extra: RETRY }),
    node('Upload to Drive', 'googleDrive', 3, {
      name: '={{ $("Each file").item.json.filename }}',
      driveId: { __rl: true, mode: 'list', value: 'My Drive' },
      folderId: { __rl: true, mode: 'id', value: 'REPLACE_WITH_DRIVE_FOLDER_ID' },
      options: {},
    }),
    http('Mark uploaded', '/api/auto/assets/ack', { body: '={{ JSON.stringify({ id: $("Each file").item.json.id, drive_file_id: $json.id }) }}', extra: RETRY }),
  ], [['Schedule', 'New files'], ['Run manually', 'New files'], ['New files', 'Each file'], ['Each file', 'Download file'], ['Download file', 'Upload to Drive'], ['Upload to Drive', 'Mark uploaded']]),
];

fs.mkdirSync(OUT, { recursive: true });
for (const { file, json } of list) fs.writeFileSync(path.join(OUT, file), `${JSON.stringify(json, null, 2)}\n`);
console.log(`Wrote ${list.length} workflows to ${OUT}`);
