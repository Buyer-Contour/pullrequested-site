import { chargeForResult, failure } from './pay-per-call.mjs';
import { nextLinksSchema } from './next-routes.mjs';
import { CompaniesHouseThrottle, companiesAttribution, companiesLicenceUrl, companiesRegisterUrl, companiesSource,
  fetchCompaniesHouse } from './uk-company-query.mjs';

export const ukCompanyPath = '/api/mpp/uk-company';
export const ukCompanyDocs = 'https://phantompipe.com/docs/#uk-company';
export const ukCompanyPrice = '0.0015';
export const ukCompanyExample = '00445790';
const numberPattern = /^(?:[0-9]{1,8}|[A-Za-z]{2}[0-9]{1,6})$/;
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const sicPattern = /^[0-9]{5}$/;
const addressFields = ['premises', 'address_line_1', 'address_line_2', 'locality', 'region', 'postal_code', 'country', 'po_box'];
const querySchema = {
  type: 'object', required: ['number'], additionalProperties: false,
  properties: { number: { type: 'string', pattern: numberPattern.source,
    description: 'UK company number: 1–8 digits, or two letters and 1–6 digits. Normalized to eight characters.' } },
};
const profileProperties = {
  company_number: { type: 'string', pattern: '^(?:[0-9]{8}|[A-Z]{2}[0-9]{6})$' },
  name: { type: 'string' },
  status: { type: 'string' },
  incorporated_on: { type: ['string', 'null'], format: 'date' },
  registered_office_address: { type: ['object', 'null'], additionalProperties: false,
    properties: Object.fromEntries(addressFields.map((field) => [field, { type: 'string' }])) },
  sic_codes: { type: 'array', items: { type: 'string', pattern: sicPattern.source } },
  register_url: { type: 'string', format: 'uri' },
};
const outputProperties = {
  company: { type: ['object', 'null'], required: Object.keys(profileProperties), properties: profileProperties },
  source_date: { type: 'string', format: 'date' },
  source_retrieved_at: { type: 'string', format: 'date-time' },
  data_source: { const: companiesSource },
  attribution: { const: companiesAttribution },
  licence_url: { const: companiesLicenceUrl },
};

function sourced(company, retrievedAt) {
  return { company, source_date: retrievedAt.slice(0, 10), source_retrieved_at: retrievedAt,
    data_source: companiesSource, attribution: companiesAttribution, licence_url: companiesLicenceUrl };
}

export const ukCompanyDiscovery = {
  queryParams: { number: ukCompanyExample },
  querySchema,
  outputSchema: { type: 'object', required: Object.keys(outputProperties), properties: { ...outputProperties, next: nextLinksSchema } },
  outputExample: sourced({
    company_number: ukCompanyExample, name: 'TESCO PLC', status: 'active', incorporated_on: '1947-11-27',
    registered_office_address: { address_line_1: 'Tesco House', locality: 'Welwyn Garden City', postal_code: 'AL7 1GA' },
    sic_codes: ['47110'], register_url: companiesRegisterUrl + ukCompanyExample,
  }, '2026-01-01T12:00:00.000Z'),
};

export function normalizeCompanyNumber(value) {
  if (typeof value !== 'string' || !numberPattern.test(value)) throw new Error('invalid_company_number');
  const number = value.toUpperCase();
  return /^[A-Z]/.test(number) ? number.slice(0, 2) + number.slice(2).padStart(6, '0') : number.padStart(8, '0');
}

async function readNumber(request) {
  const params = new URL(request.url).searchParams;
  if (request.method === 'GET') {
    if (!params.size) return null;
    if (params.size !== 1 || !params.has('number')) throw new Error('invalid_query');
    return normalizeCompanyNumber(params.get('number'));
  }
  if (params.size) throw new Error('invalid_query');
  if (!request.body) return null;
  const reader = request.body.getReader();
  const bytes = new Uint8Array(2048);
  let length = 0;
  let body;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.byteLength > bytes.length - length) {
        void reader.cancel().catch(() => {});
        throw new Error();
      }
      bytes.set(value, length);
      length += value.byteLength;
    }
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length));
    body = text.trim() ? JSON.parse(text) : {};
  } catch {
    throw new Error('invalid_body');
  } finally {
    reader.releaseLock();
  }
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).some((key) => key !== 'number')) throw new Error('invalid_body');
  return Object.hasOwn(body, 'number') ? normalizeCompanyNumber(body.number) : null;
}

function profile(item, number) {
  const { company_name: name, company_status: status, date_of_creation: incorporated = null,
    registered_office_address: address = null, sic_codes: sic = [] } = item ?? {};
  if (item?.company_number !== number || typeof name !== 'string' || !name.trim() ||
      typeof status !== 'string' || !status.trim() ||
      (incorporated !== null && (typeof incorporated !== 'string' || !datePattern.test(incorporated))) ||
      (address !== null && (typeof address !== 'object' || Array.isArray(address))) ||
      !Array.isArray(sic) || !sic.every((code) => typeof code === 'string' && sicPattern.test(code))) {
    throw new Error('invalid_companies_house_profile');
  }
  const publicAddress = address && Object.fromEntries(addressFields.filter((field) => typeof address[field] === 'string')
    .map((field) => [field, address[field]]));
  return { company_number: number, name, status, incorporated_on: incorporated, registered_office_address: publicAddress,
    sic_codes: sic, register_url: companiesRegisterUrl + number };
}

const fail = (error, status, headers) => failure(error, status, null, headers, companiesSource);
const terms = { amount: ukCompanyPrice, description: 'UK company profile from Companies House',
  docsUrl: ukCompanyDocs, source: companiesSource, discovery: ukCompanyDiscovery };

function sourceUnavailable(error) {
  const throttled = error instanceof CompaniesHouseThrottle;
  const retryAfter = throttled ? 60 : 30;
  return fail({ message: throttled ? 'companies_house_throttled' : 'source_unavailable',
    details: { charged: false, retry_after_seconds: retryAfter } }, 503, { 'Retry-After': String(retryAfter) });
}

async function lookup(request, env, number) {
  try {
    const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
    if (!(await env.UK_COMPANY_LOOKUPS.limit({ key: ip })).success) {
      return fail('company_lookup_rate_limited', 429, { 'Retry-After': '60' });
    }
    if (!env.COMPANIES_HOUSE_API_KEY) throw new Error('missing_companies_house_api_key');
    const quota = env.PAY_PER_CALL_STATE.getByName('companies-house-quota');
    const response = await fetchCompaniesHouse('/company/' + number, env.COMPANIES_HOUSE_API_KEY,
      async () => (await quota.fetch('https://results.internal/quota', { method: 'POST' })).ok);
    if (response.status === 429) throw new CompaniesHouseThrottle();
    if (response.status === 404) {
      return Response.json(sourced(null, new Date().toISOString()), { headers: { 'Cache-Control': 'no-store' } });
    }
    if (!response.ok) throw new Error('companies_house_unavailable');
    return sourced(profile(await response.json(), number), new Date().toISOString());
  } catch (error) {
    return sourceUnavailable(error);
  }
}

export async function handleUkCompany(request, env) {
  if (request.method !== 'GET' && request.method !== 'POST') {
    const response = fail('method_not_allowed', 405, { Allow: 'GET, POST' });
    return request.method === 'HEAD' ? new Response(null, response) : response;
  }
  let number;
  try { number = await readNumber(request); }
  catch (error) { return fail(error.message, 400); }
  if (number === null) {
    return chargeForResult(request, env, { ...terms, scope: ukCompanyPath + ':discovery',
      discoveryOnly: { error: 'company_number_required',
        hint: 'Discovery only. Supply a UK company number without credentials to get a payable challenge.' },
    });
  }
  const scope = ukCompanyPath + ':' + number;
  const x402 = request.headers.has('Payment-Signature') || request.headers.has('X-Payment');
  const snapshot = () => env.PAY_PER_CALL_STATE.getByName('x402-quote:' + scope);
  const snapshotUrl = 'https://results.internal/';
  let quoted;
  const response = await chargeForResult(request, env, { ...terms, scope, result: async () => {
    try {
      if (x402) {
        const saved = await snapshot().fetch(snapshotUrl);
        if (saved.ok) return (await saved.json()).result;
        if (saved.status !== 404) return sourceUnavailable();
      }
      const result = await lookup(request, env, number);
      if (!(result instanceof Response)) quoted = result;
      return result;
    } catch (error) {
      return sourceUnavailable(error);
    }
  } });
  if (!x402 && quoted && response.status === 402 && response.headers.has('Payment-Required')) {
    try {
      const saved = await snapshot().fetch(snapshotUrl, { method: 'POST', body: JSON.stringify({ result: quoted }) });
      if (!saved.ok) return sourceUnavailable();
    } catch (error) {
      return sourceUnavailable(error);
    }
  }
  return response;
}
