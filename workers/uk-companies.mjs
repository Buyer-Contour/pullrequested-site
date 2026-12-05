import { chargeForResult, failure } from './pay-per-call.mjs';
import { acceptsBrowserHtml, renderCompanyPaywall, renderCompanyResults } from './uk-company-paywall.mjs';
import { CompaniesHouseThrottle, companiesDiscovery, companiesPath, companiesPrice, companiesSource, parseCompanyQuery, searchCompanies } from './uk-company-query.mjs';

const fail = (error, status, sourceAt, headers) => failure(error, status, sourceAt, headers, companiesSource);

export async function handleUkCompanies(request, env) {
  if (request.method !== 'GET') {
    const response = fail('method_not_allowed', 405, null, { Allow: 'GET' });
    return request.method === 'HEAD' ? new Response(null, response) : response;
  }
  const params = new URL(request.url).searchParams;
  if (!params.size) {
    return chargeForResult(request, env, {
      amount: companiesPrice, scope: companiesPath + ':discovery', description: 'Recent UK company incorporations from Companies House by SIC code and town',
      source: companiesSource, docsUrl: 'https://phantompipe.com/docs/#uk-new-companies', supportsSample: true,
      discovery: companiesDiscovery,
      discoveryOnly: {
        error: 'sic_required',
        hint: 'Discovery only. Supply 1–10 five-digit UK SIC codes (?sic=62012) without credentials to get a payable challenge.',
      },
    });
  }
  let query;
  let sample;
  try {
    sample = params.getAll('sample').length === 1 && params.get('sample') === 'true';
    if (sample) params.delete('sample');
    query = parseCompanyQuery(params);
  } catch (error) {
    return fail(error, 400);
  }
  const scope = companiesPath + ':' + JSON.stringify(query);
  const wantsHtml = acceptsBrowserHtml(request);
  const response = await chargeForResult(request, env, {
    amount: companiesPrice, scope, description: 'Recent UK company incorporations from Companies House by SIC code and town',
    source: companiesSource, filter: query, free: (result) => result.companies.length === 0, sample, legacyTempoFallback: true,
    docsUrl: 'https://phantompipe.com/docs/#uk-new-companies', supportsSample: true, discovery: companiesDiscovery,
    browserPaywall: wantsHtml ? renderCompanyPaywall : (response) => response,
    result: () => lookup(request, env, query, scope),
  });
  return wantsHtml && request.headers.has('Payment-Signature') && response.ok
    ? renderCompanyResults(response) : response;
}

async function lookup(request, env, query, scope) {
  const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
  if (!(await env.UK_COMPANY_LOOKUPS.limit({ key: ip })).success) {
    return fail('company_lookup_rate_limited', 429, null, { 'Retry-After': '60' });
  }
  const now = Date.now();
  const cache = env.PAY_PER_CALL_STATE.getByName('cache:' + new Date(now).toISOString().slice(0, 10) + ':' + scope);
  const cached = await cache.fetch('https://results.internal/');
  let result = cached.ok ? (await cached.json()).result : null;
  if (!result) {
    const quota = env.PAY_PER_CALL_STATE.getByName('companies-house-quota');
    const sourceAt = new Date(now).toISOString();
    try {
      result = await searchCompanies(query, env.COMPANIES_HOUSE_API_KEY, now, async () =>
        (await quota.fetch('https://results.internal/quota', { method: 'POST' })).ok);
    } catch (error) {
      if (error instanceof CompaniesHouseThrottle) {
        return fail('companies_house_throttled', 503, sourceAt, { 'Retry-After': '60' });
      }
      return fail('companies_house_unavailable', 502, sourceAt);
    }
    await cache.fetch('https://results.internal/cache', { method: 'POST', body: JSON.stringify({ result }) });
  }
  return result;
}
