import { createHash } from 'node:crypto';
import { checkBusinessReachability, parseReachability, reachabilityExample, reachabilityQuerySchema, reachabilityVerdicts } from './business-reachability-sources.mjs';
import { nextLinksSchema } from './next-routes.mjs';
import { chargeForResult, failure, isRouteHealthProbe } from './pay-per-call.mjs';

export const businessReachabilityPath = '/api/mpp/business-reachability';
export const businessReachabilityDocs = 'https://phantompipe.com/docs/#business-reachability';
export const businessReachabilityPrice = '0.024';
const description = 'Check one business by domain, name and location, or Brazilian CNPJ for trading and public website, email, phone and WhatsApp evidence.';
const source = 'Public business websites, Companies House, Brazilian CNPJ data, and web search';
const text = { type: 'string' };
const uri = { type: 'string', format: 'uri' };
const nullable = (schema) => ({ anyOf: [schema, { type: 'null' }] });
const object = (properties) => ({ type: 'object', properties, required: Object.keys(properties) });
const links = { type: 'array', items: object({ url: uri, note: text }) };
const output = object({
  query: reachabilityQuerySchema, verdict: { enum: reachabilityVerdicts },
  website: nullable(uri), email: nullable(text), phone: nullable(text), whatsapp: nullable(text),
  evidence: object({ verdict: links, website: links, email: links, phone: links, whatsapp: links }), note: text,
  source_retrieved_at: { type: 'string', format: 'date-time' }, data_source: { const: source },
  snapshot_date: { type: 'string', format: 'date' }, amount_usd: { const: businessReachabilityPrice },
});
const exampleEvidence = { url: 'https://futuresgrove.co.uk/', note: 'Public business website.' };
export const businessReachabilityDiscovery = {
  queryParams: reachabilityExample, querySchema: reachabilityQuerySchema,
  outputSchema: { ...output, properties: { ...output.properties, next: nextLinksSchema } },
  outputExample: {
    query: reachabilityExample, verdict: 'trading', website: exampleEvidence.url, email: 'info@futuresgrove.co.uk', phone: null, whatsapp: null,
    evidence: { verdict: [{ ...exampleEvidence, note: 'The site invites businesses to work with Futures Grove.' }],
      website: [exampleEvidence], email: [{ ...exampleEvidence, note: 'The site publishes this email in its contact section.' }], phone: [], whatsapp: [] },
    note: 'Based on public web evidence, not a guarantee of current operations or contact delivery.',
    source_retrieved_at: '2026-12-19T06:00:00.000Z', snapshot_date: '2026-12-19', data_source: source,
    amount_usd: businessReachabilityPrice,
  },
};

const terms = {
  amount: businessReachabilityPrice, description, source, docsUrl: businessReachabilityDocs,
  discovery: businessReachabilityDiscovery, allowPrepaid: false, perPayment: true,
};
const fail = (error, status, headers) => failure(error, status, null, headers, source);

async function lookup(query, env, scope, probe) {
  const cache = probe ? null : env.PAY_PER_CALL_STATE.getByName('cache:v2:' + scope);
  const cached = await cache?.fetch('https://results.internal/');
  if (cached?.ok) return (await cached.json()).result;
  if (!probe && !query.domain) {
    const quota = env.PAY_PER_CALL_STATE.getByName('business-reachability-quota');
    if (!(await quota.fetch('https://results.internal/quota', { method: 'POST' })).ok) {
      return fail('business_reachability_rate_limited', 429, { 'Retry-After': '60' });
    }
  }
  try {
    const { result } = await checkBusinessReachability(query, { key: env.ANTHROPIC_AI_API_KEY });
    const at = new Date().toISOString();
    const answer = { ...result, data_source: source, source_retrieved_at: at, snapshot_date: at.slice(0, 10), amount_usd: businessReachabilityPrice };
    await cache?.fetch('https://results.internal/cache', { method: 'POST', body: JSON.stringify({ result: answer }) });
    return answer;
  } catch {
    return fail('business_reachability_sources_unavailable', 503, { 'Retry-After': '30' });
  }
}

export async function handleBusinessReachability(request, env) {
  if (request.method !== 'GET') return fail('method_not_allowed', 405, { Allow: 'GET' });
  let query;
  try { query = parseReachability(new URL(request.url).searchParams); }
  catch (error) { return fail(error.message, 400); }
  if (!query) {
    return chargeForResult(request, env, { ...terms, scope: businessReachabilityPath + ':discovery',
      discoveryOnly: { error: 'business_input_required', hint: 'Discovery only. Supply domain, Brazilian cnpj, or name plus city or country.' } });
  }
  const probe = isRouteHealthProbe(request);
  const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
  const scope = businessReachabilityPath + ':' + createHash('sha256').update(JSON.stringify(query)).digest('hex');
  return chargeForResult(request, env, { ...terms, scope, deferLookup: !query.domain, result: () => lookup(query, env, scope, probe),
    checkLookup: async () => {
      if (!probe && env.UK_COMPANY_LOOKUPS &&
          !(await env.UK_COMPANY_LOOKUPS.limit({ key: 'business-reachability:' + ip })).success) {
        return fail('business_reachability_rate_limited', 429, { 'Retry-After': '60' });
      }
    },
  });
}
