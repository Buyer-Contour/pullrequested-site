import { nextLinksSchema } from './next-routes.mjs';
import { chargeForResult, failure } from './pay-per-call.mjs';
import { basePayTo, baseUsdc } from './pay-per-call-x402.mjs';
import { addressPattern, invalidAddress, logSanctionsError, normalizedWords, normalizeSanctionsAddress, safeSanctionsSourceError, sanctionsSources } from './sanctions-sources.mjs';

export const sanctionsCheckPath = '/api/mpp/sanctions-check';
export const sanctionsCheckDocs = 'https://phantompipe.com/docs/#sanctions-check';
export const sanctionsCheckPrice = '0.0015';
export const sanctionsCheckExample = baseUsdc.toLowerCase();
export const sanctionsNotice = 'Informational list match with each list’s publication date, not a compliance determination or screening of record.';
export const sanctionsChargeOncePer = ['payer', 'normalized_query', 'utc_source_snapshot_date'];

const source = 'OFAC SDN and FCDO UK Sanctions List';
const description = 'OFAC SDN and UK sanctions check. ' + sanctionsNotice;
const noListDates = { ofac_sdn: null, uk_sanctions_list: null };
const inputProperties = {
  address: { type: 'string', pattern: addressPattern.source, not: { pattern: invalidAddress.source },
    description: 'A nonzero EVM address or a listed digital-currency address in its native format.' },
  name: { type: 'string', minLength: 1, maxLength: 200, description: 'A person, entity or vessel name (exact or close full-name match).' },
};
const date = { type: 'string', format: 'date' };
const properties = {
  notice: { const: sanctionsNotice },
  match: { type: 'boolean' },
  matches: { type: 'array', items: { type: 'object', required: ['list', 'name', 'program', 'listed_date', 'score'], properties: {
    list: { enum: Object.keys(sanctionsSources) }, name: { type: 'string' }, program: { type: 'string' },
    listed_date: { anyOf: [date, { type: 'null' }] }, score: { type: 'integer', minimum: 1, maximum: 100 },
  } } },
  list_dates: { type: 'object', required: Object.keys(sanctionsSources),
    properties: { ofac_sdn: date, uk_sanctions_list: date } },
  sources: { type: 'object', required: Object.keys(sanctionsSources),
    properties: { ofac_sdn: { const: sanctionsSources.ofac_sdn }, uk_sanctions_list: { const: sanctionsSources.uk_sanctions_list } } },
  data_source: { const: source },
  source_retrieved_at: { type: 'string', format: 'date-time' },
  snapshot_date: date,
  amount_usd: { const: sanctionsCheckPrice },
};
export const sanctionsCheckDiscovery = {
  queryParams: { address: sanctionsCheckExample },
  querySchema: { type: 'object', additionalProperties: false, minProperties: 1, maxProperties: 1, required: [], properties: inputProperties },
  outputSchema: { type: 'object', required: Object.keys(properties), properties: { ...properties, next: nextLinksSchema } },
  outputExample: { notice: sanctionsNotice, match: false, matches: [],
    list_dates: { ofac_sdn: '2026-12-02', uk_sanctions_list: '2026-12-02' }, sources: sanctionsSources,
    data_source: source, source_retrieved_at: '2026-12-03T01:00:00.000Z', snapshot_date: '2026-12-03', amount_usd: sanctionsCheckPrice },
};

export function parseSanctionsQuery(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length !== 1) throw new Error('invalid_query');
  if (typeof input.address === 'string') return { address: normalizeSanctionsAddress(input.address) };
  if (typeof input.name === 'string') {
    const name = normalizedWords(input.name);
    if (name && input.name.length <= 200 && name.length <= 200) return { name };
  }
  throw new Error('invalid_query');
}

async function readQuery(request) {
  const params = new URL(request.url).searchParams;
  let text = '', length = 0;
  if (request.body) {
    const reader = request.body.getReader();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    try {
      for (;;) {
        const { value, done } = await reader.read();
        length += value?.byteLength ?? 0;
        if (length > 2048) throw new Error();
        text += decoder.decode(value, { stream: !done });
        if (done) break;
      }
    } catch {
      void reader.cancel().catch(() => {});
      throw new Error('invalid_body');
    } finally {
      reader.releaseLock();
    }
  }
  if (params.size) {
    if (params.size !== 1 || length) throw new Error('invalid_query');
    return parseSanctionsQuery(Object.fromEntries(params));
  }
  if (!text.trim()) return null;
  let body;
  try { body = JSON.parse(text); }
  catch { throw new Error('invalid_body'); }
  return body && typeof body === 'object' && !Array.isArray(body) && !Object.keys(body).length ? null : parseSanctionsQuery(body);
}

const terms = { amount: sanctionsCheckPrice, description, docsUrl: sanctionsCheckDocs, source, discovery: sanctionsCheckDiscovery };
const fail = (error, status, headers) => failure(error, status, null, headers, source);
const unavailable = (code) => fail({ message: 'source_unavailable',
  details: { charged: false, retry_after_seconds: 60, source_error: safeSanctionsSourceError(code) } }, 503, { 'Retry-After': '60' });

async function labelResponse(response, listDates) {
  if (response.ok) return response;
  const body = await response.json();
  const headers = new Headers(response.headers);
  headers.delete('Content-Length');
  return new Response(JSON.stringify({ ...body, notice: sanctionsNotice, list_dates: listDates, sources: sanctionsSources }), {
    status: response.status, headers,
  });
}

export async function runSanctionsCheck(env, query) {
  const snapshot = await env.SANCTIONS_SNAPSHOTS.getByName('sanctions-check').fetch('https://sanctions.internal/', {
    method: 'POST', body: JSON.stringify(query),
  });
  if (snapshot.status === 503) {
    const error = new Error('source_unavailable');
    error.sourceError = (await snapshot.json()).source_error;
    throw error;
  }
  if (!snapshot.ok) throw new Error('Unexpected sanctions snapshot HTTP status: ' + snapshot.status);
  const result = await snapshot.json();
  return { ...result, notice: sanctionsNotice, sources: sanctionsSources, data_source: source, amount_usd: sanctionsCheckPrice };
}

export async function handleSanctionsCheck(request, env) {
  let listDates = noListDates;
  async function prepare() {
    if (!['GET', 'POST'].includes(request.method)) return fail('method_not_allowed', 405, { Allow: 'GET, POST' });
    let query;
    try { query = await readQuery(request); }
    catch (error) { return fail(error.message, 400); }
    const paymentEnv = { ...env, MPP_PAY_TO: basePayTo };
    if (!query) {
      return chargeForResult(request, paymentEnv, { ...terms, scope: sanctionsCheckPath + ':discovery',
        discoveryOnly: { error: 'query_required', hint: 'Discovery only. Supply one address or name without credentials for a payable challenge.' } });
    }
    return chargeForResult(request, paymentEnv, {
      ...terms, scope: sanctionsCheckPath + ':' + JSON.stringify(query), free: false,
      checkLookup: async () => {
        try {
          const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
          if (!(await env.UK_COMPANY_LOOKUPS.limit({ key: 'sanctions-check:' + ip })).success) {
            return fail('sanctions_check_rate_limited', 429, { 'Retry-After': '60' });
          }
        } catch (error) {
          if (error?.sourceError !== undefined) return unavailable(error.sourceError);
          logSanctionsError('sanctions_rate_limit_failed', error);
          const code = 'rate_limit_failed:' + error?.name;
          return unavailable(safeSanctionsSourceError(code) === code ? code : 'rate_limit_failed:Error');
        }
      },
      result: async () => {
        try {
          const result = await runSanctionsCheck(env, query);
          listDates = result.list_dates;
          return result;
        } catch (error) {
          if (error?.sourceError !== undefined) return unavailable(error.sourceError);
          logSanctionsError('sanctions_snapshot_request_failed', error);
          const code = 'snapshot_request_failed:' + error?.name;
          return unavailable(safeSanctionsSourceError(code) === code ? code : 'snapshot_request_failed:Error');
        }
      },
    });
  }
  const response = await prepare();
  if (request.method === 'HEAD') {
    const headers = new Headers(response.headers);
    headers.set('X-Sanctions-Notice', sanctionsNotice.replace('’', "'"));
    return new Response(null, { status: response.status, headers });
  }
  return labelResponse(response, listDates);
}
