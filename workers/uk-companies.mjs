import { createHmac, timingSafeEqual } from 'node:crypto';
import { formatUnits } from 'viem';
import { chargeForResult, failure } from './pay-per-call.mjs';
import { acceptsBrowserHtml, renderCompanyPaywall, renderCompanyResults } from './uk-company-paywall.mjs';
import { CompaniesHouseThrottle, companiesDiscovery, companiesPath, companiesPrice, companiesSource, defaultCompanyLimit, largeCompanyTagLength, parseCompanyQuery, searchCompanies } from './uk-company-query.mjs';
import { usdUnits } from './pay-per-call-x402.mjs';

const fail = (error, status, sourceAt, headers) => failure(error, status, sourceAt, headers, companiesSource);
const description = 'Poll UK incorporations for free daily: save next_since, then GET the same filter with since=<cursor>. changed:false is free; repeat pulls return and charge only for newly added companies at 0.0015 USDC per returned row on Base or 0.0015 OUSD per returned row on Tempo.';
const changeCheck = {
  query_parameter: 'since',
  response_field: 'next_since',
  delta_only: true,
  instructions: 'Save next_since from any result and send it as since=<next_since> with the same filter. HTTP 200 with changed=false means no new companies and no charge. When new companies appear, only the newly added companies are returned and charged (0.0015 per returned row on Base x402, Tempo MPP, or prepaid).',
};

function companyTag(secret, scope, companyNumber, tagLength) {
  return sign(secret, 'company', scope, companyNumber).slice(0, tagLength);
}

function companyTags(secret, scope, companies, tagLength) {
  return companies.map(({ company_number }) => companyTag(secret, scope, company_number, tagLength)).sort();
}

function sign(secret, purpose, scope, payload) {
  return createHmac('sha256', secret).update(JSON.stringify(['uk-companies-since-v1', purpose, scope, payload])).digest('base64url');
}

function readSince(secret, scope, since, limit, tagLength) {
  if (!new RegExp(`^[\\w-]{43}(?:\\.[\\w-]{${tagLength}}){0,${limit}}$`).test(since)) return null;
  const [signature, ...tags] = since.split('.');
  return timingSafeEqual(Buffer.from(signature), Buffer.from(sign(secret, 'cursor', scope, tags))) ? new Set(tags) : null;
}

function nextSince(secret, scope, tags) {
  return [sign(secret, 'cursor', scope, tags), ...tags].join('.');
}

export async function handleUkCompanies(request, env) {
  if (request.method !== 'GET') {
    const response = fail('method_not_allowed', 405, null, { Allow: 'GET' });
    return request.method === 'HEAD' ? new Response(null, response) : response;
  }
  const params = new URL(request.url).searchParams;
  if (!params.size) {
    return chargeForResult(request, env, {
      amount: companiesPrice, scope: companiesPath + ':discovery', description, challengeMetadata: { change_check: changeCheck },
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
  const since = params.get('since');
  try {
    if (params.getAll('since').length > 1) return fail('invalid_since', 400);
    params.delete('since');
    sample = params.getAll('sample').length === 1 && params.get('sample') === 'true';
    if (sample) params.delete('sample');
    query = parseCompanyQuery(params);
  } catch (error) {
    return fail(error, 400);
  }
  const scope = companiesPath + ':' + JSON.stringify(query);
  const secret = env.MPP_SECRET_KEY;
  const limit = query.limit ?? defaultCompanyLimit;
  const tagLength = limit <= defaultCompanyLimit ? 43 : largeCompanyTagLength;
  const tagFor = (companyNumber) => companyTag(secret, scope, companyNumber, tagLength);
  const tagsFor = (companies) => companyTags(secret, scope, companies, tagLength);
  const previous = since === null ? null : secret && readSince(secret, scope, since, limit, tagLength);
  if (since !== null && !previous) return fail('invalid_since', 400);
  const paymentScope = previous ? scope + ':since-delta:' + since.split('.', 1)[0] : scope;
  const wantsHtml = acceptsBrowserHtml(request);
  const response = await chargeForResult(request, env, {
    amount: companiesPrice,
    amountForResult: ({ companies }) => formatUnits(BigInt(companies.length) * BigInt(usdUnits(companiesPrice)), 6),
    scope: paymentScope, description, challengeMetadata: { change_check: changeCheck },
    source: companiesSource, filter: query, sample, legacyTempoFallback: true, recoverX402: Boolean(previous),
    free: (result) => result.changed === false || result.companies.length === 0,
    docsUrl: 'https://phantompipe.com/docs/#uk-new-companies', supportsSample: true, discovery: companiesDiscovery,
    browserPaywall: wantsHtml ? renderCompanyPaywall : (response) => response,
    checkLookup: async () => {
      const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
      if (!(await env.UK_COMPANY_LOOKUPS.limit({ key: ip })).success) {
        return fail('company_lookup_rate_limited', 429, null, { 'Retry-After': '60' });
      }
    },
    result: async (now) => {
      const full = await lookup(env, query, scope, now);
      if (full instanceof Response) return full;
      if (!previous) {
        const companies = sample && limit > defaultCompanyLimit ? full.companies.slice(0, defaultCompanyLimit) : full.companies;
        return { ...full, companies, ...(secret && { next_since: nextSince(secret, scope, tagsFor(companies)) }) };
      }
      const added = full.companies.filter(({ company_number }) => !previous.has(tagFor(company_number)));
      if (added.length === 0) {
        const { data_source, source_retrieved_at } = full;
        return { changed: false, next_since: since, data_source, source_retrieved_at };
      }
      const companies = sample && limit > defaultCompanyLimit ? added.slice(0, defaultCompanyLimit) : added;
      const seen = sample && limit > defaultCompanyLimit
        ? full.companies.filter(({ company_number }) => previous.has(tagFor(company_number)) || companies.some((row) => row.company_number === company_number))
        : full.companies;
      return { ...full, companies, next_since: nextSince(secret, scope, tagsFor(seen)) };
    },
  });
  if (!response.ok) return response;
  const completed = secret ? await ensureNextSince(response, secret, scope, tagsFor) : response;
  return wantsHtml && request.headers.has('Payment-Signature')
    ? renderCompanyResults(completed) : completed;
}

async function ensureNextSince(response, secret, scope, tagsFor) {
  if (!response.headers.get('Content-Type')?.includes('application/json')) return response;
  const body = await response.clone().json();
  if ('next_since' in body || !Array.isArray(body.companies)) return response;
  const headers = new Headers(response.headers);
  headers.delete('Content-Length');
  return new Response(JSON.stringify({ ...body, next_since: nextSince(secret, scope, tagsFor(body.companies)) }), {
    status: response.status, headers,
  });
}

async function lookup(env, query, scope, now) {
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
