import { chargeForResult, failure, isRouteHealthProbe } from './pay-per-call.mjs';
import { acceptsBrowserHtml, renderCompanyPaywall, renderCompanyResults } from './uk-company-paywall.mjs';
import { parseUsBusinessQuery, searchUsBusinesses, usBusinessSources,
  usBusinessesDiscovery, usBusinessesDocs, usBusinessesPath, usBusinessesPrice, usBusinessesSource } from './us-business-query.mjs';

const fail = (error, status, sourceAt, headers) => failure(error, status, sourceAt, headers, usBusinessesSource);
const sourceRetryAfter = 60;

export async function handleUsBusinesses(request, env) {
  let query, sample, bare, response;
  if (request.method !== 'GET') {
    response = fail('method_not_allowed', 405, null, { Allow: 'GET' });
  } else {
    try {
      const params = new URL(request.url).searchParams;
      sample = params.getAll('sample').length === 1 && params.get('sample') === 'true';
      if (sample) params.delete('sample');
      bare = !sample && params.size === 0;
      query = parseUsBusinessQuery(params);
    } catch (error) {
      response = fail(error, 400);
    }
    if (query) {
      const scope = usBusinessesPath + ':' + JSON.stringify(query);
      const wantsHtml = acceptsBrowserHtml(request);
      response = await chargeForResult(request, env, {
        amount: usBusinessesPrice, scope, description: 'Recent Colorado and New York business filings by state, type and name',
        source: usBusinessesSource, filter: query, free: (result) => result.businesses.length === 0,
        sample, legacyTempoFallback: true, docsUrl: usBusinessesDocs, supportsSample: true, discovery: usBusinessesDiscovery,
        deferLookup: bare,
        checkLookup: async () => {
          if (isRouteHealthProbe(request)) return;
          if (bare && !(request.headers.has('Authorization') || request.headers.has('Payment-Signature') ||
              request.headers.has('X-Payment'))) return;
          const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
          if (!(await env.UK_COMPANY_LOOKUPS.limit({ key: 'us:' + ip })).success) {
            return fail('us_business_lookup_rate_limited', 429, null, { 'Retry-After': '60' });
          }
        },
        browserPaywall: wantsHtml ? renderCompanyPaywall : (result) => result,
        result: () => lookup(env, query, scope),
      });
      if (wantsHtml && request.headers.has('Payment-Signature') && response.ok) {
        response = await renderCompanyResults(response, 'US new business filings');
      }
    }
  }
  const headers = new Headers(response.headers);
  for (const source of usBusinessSources(query)) {
    headers.append('Link', `<${source.source_url}>; rel="source"; title="${source.dataset}", <${source.licence_url}>; rel="license"; title="${source.licence}"`);
  }
  return new Response(request.method === 'HEAD' ? null : response.body, { status: response.status, headers });
}

async function lookup(env, query, scope) {
  const now = Date.now();
  const sourceAt = new Date(now).toISOString();
  const cache = env.PAY_PER_CALL_STATE.getByName('cache:' + sourceAt.slice(0, 10) + ':' + scope);
  const cached = await cache.fetch('https://results.internal/');
  if (cached.ok) return (await cached.json()).result;

  let result;
  try {
    result = await searchUsBusinesses(query, now);
  } catch {
    return fail({ message: 'source_unavailable', details: {
      source: 'socrata', message: 'The upstream data source is temporarily unavailable. You were not charged. Retry shortly.',
      charged: false, retry_after_seconds: sourceRetryAfter,
    } }, 503, sourceAt, { 'Retry-After': String(sourceRetryAfter) });
  }
  await cache.fetch('https://results.internal/cache', { method: 'POST', body: JSON.stringify({ result }) });
  return result;
}
