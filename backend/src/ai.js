import Anthropic from '@anthropic-ai/sdk';
import { config } from './config.js';
import { one } from './db.js';
import { DEFAULT_PROFILE, SCHEMAS, systemPrompt } from './prompts.js';
import { HttpError, rateLimit } from './util.js';

let client;

export const aiConfigured = () => Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN || process.env.ANTHROPIC_PROFILE);

export async function companyProfile() {
  return (await one(`SELECT value FROM settings WHERE key='company_profile'`))?.value || DEFAULT_PROFILE;
}

// Calls Claude and returns JSON matching the named schema.
export async function generate(kind, prompt) {
  if (!aiConfigured()) {
    throw new HttpError(503, 'AI is not set up yet. Add ANTHROPIC_API_KEY to your settings file, then restart (see docs/setup-guide.md).');
  }
  rateLimit('ai', 120, 3600_000); // cost guard: 120 AI calls per hour
  client ||= new Anthropic(config.ai.baseURL ? { baseURL: config.ai.baseURL } : {});

  const request = {
    model: config.ai.model,
    max_tokens: 16000,
    system: systemPrompt(await companyProfile()),
    messages: [{ role: 'user', content: prompt }],
    output_config: { format: { type: 'json_schema', schema: SCHEMAS[kind] } },
  };
  if (!/haiku-4/.test(config.ai.model)) request.output_config.effort = config.ai.effort;
  // Models that support server-side refusal fallbacks.
  if (/(fable-5|opus-5|sonnet-5-[56])/.test(config.ai.model)) {
    request.betas = ['server-side-fallback-2026-07-01'];
    request.fallbacks = 'default';
  }

  let message;
  try {
    message = await client.beta.messages.stream(request).finalMessage();
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) throw new HttpError(502, 'Claude rejected the API key. Check ANTHROPIC_API_KEY.');
    if (err instanceof Anthropic.RateLimitError) throw new HttpError(429, 'Claude is rate limiting requests. Try again in a minute.');
    if (err instanceof Anthropic.APIError) throw new HttpError(502, `Claude API error (${err.status ?? 'network'}): ${err.message}`);
    throw new HttpError(502, `AI response could not be read: ${err.message}`);
  }
  if (message.stop_reason === 'refusal') throw new HttpError(422, 'The AI declined this request. Try rewording the topic.');
  if (message.stop_reason !== 'end_turn') throw new HttpError(502, `The AI response was incomplete (${message.stop_reason}). Please try again.`);
  const text = message.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(502, 'The AI returned an unreadable answer. Please try again.');
  }
}
