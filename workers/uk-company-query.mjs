import { companySicCodes } from './uk-company-sic.mjs';
import { nextLinksSchema } from './next-routes.mjs';

export const companiesPath = '/api/mpp/uk-new-companies';
export const companiesPrice = '0.0015';
export const companiesSource = 'Companies House public register';
export const maxSicCodes = 10;
export const defaultCompanyLimit = 10;
export const maxCompanyLimit = 500;
export const largeCompanyTagLength = 9;
export const maxCompanySinceLength = 43 + (largeCompanyTagLength + 1) * maxCompanyLimit;
export const companiesLicenceUrl = 'https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/';
export const companiesAttribution = 'Contains public sector information licensed under the Open Government Licence v3.0.';
export const companiesRegisterUrl = 'https://find-and-update.company-information.service.gov.uk/company/';
const companiesApi = 'https://api.company-information.service.gov.uk';
const pageSize = 500;
const singleDayPageSize = 5000;
const dayMs = 86_400_000;
const limitPattern = /^(?:[1-9][0-9]?|[1-4][0-9]{2}|500)$/;
const townPattern = /^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} .’'&-]{0,59}$/u;
const invalidQuery = `Use 1–${maxSicCodes} comma-separated five-digit SIC codes, optionally 1–3 towns, a limit from 1 to ${maxCompanyLimit}, and either days from 1 to 90 (default 30) or a UTC date (YYYY-MM-DD).`;
export class CompaniesHouseThrottle extends Error {}

export async function fetchCompaniesHouse(path, apiKey, acquire) {
  if (acquire && !await acquire()) throw new CompaniesHouseThrottle();
  return fetch(new URL(path, companiesApi), {
    headers: { Authorization: 'Basic ' + btoa(apiKey + ':'), Accept: 'application/json' },
    redirect: 'manual', signal: AbortSignal.timeout(5000),
  });
}

class InvalidSicQuery extends Error {
  constructor(message, codes) {
    super(message);
    this.details = { max_sic_codes: maxSicCodes, invalid_sic_codes: codes };
  }
}

export function normalTown(town) {
  return town.trim().normalize('NFC').replace(/\s+/g, ' ').toLowerCase();
}

export function parseCompanyQuery(params) {
  if ([...params.keys()].some((key) => !['days', 'date', 'limit', 'sic', 'town'].includes(key) || params.getAll(key).length > 1)) {
    throw new Error(invalidQuery);
  }
  const days = params.get('days') ?? '30';
  const day = params.get('date');
  const limit = params.get('limit') ?? String(defaultCompanyLimit);
  const timestamp = day === null ? NaN : Date.parse(day);
  const sic = (params.get('sic') ?? '').split(',').map((code) => code.trim());
  const towns = params.has('town') ? params.get('town').split(',').map(normalTown) : [];
  if (sic.length > maxSicCodes) {
    const extra = sic.slice(maxSicCodes);
    throw new InvalidSicQuery(`At most ${maxSicCodes} SIC codes per call; got ${sic.length}. Extra codes: ${extra.join(', ')}.`, extra);
  }
  if (!/^(?:[1-9]|[1-8][0-9]|90)$/.test(days) || !limitPattern.test(limit)
    || (day !== null && (params.has('days') || !/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(timestamp) || date(timestamp) !== day))
    || !sic.every((code) => /^\d{5}$/.test(code))
    || towns.length > 3 || !towns.every((town) => townPattern.test(town))) throw new Error(invalidQuery);
  const unknown = [...new Set(sic.filter((code) => !companySicCodes.has(code)))];
  if (unknown.length) {
    const label = unknown.length === 1 ? 'Unknown UK SIC code' : 'Unknown UK SIC codes';
    throw new InvalidSicQuery(`${label}: ${unknown.join(', ')}. At most ${maxSicCodes} SIC codes per call.`, unknown);
  }
  return { days: day === null ? Number(days) : 1, sic: [...new Set(sic)].sort(), towns: [...new Set(towns)].sort(),
    ...(day !== null && { date: day }), ...(Number(limit) !== defaultCompanyLimit && { limit: Number(limit) }) };
}

const date = (ms) => new Date(ms).toISOString().slice(0, 10);
const newest = (a, b) => b.incorporated_on.localeCompare(a.incorporated_on) || a.company_number.localeCompare(b.company_number);

function company(item, query, town, from, to) {
  const { company_number: number, company_name: name, date_of_creation: incorporated, sic_codes: sic } = item ?? {};
  const locality = item?.registered_office_address?.locality;
  if (!/^[A-Z\d]{8}$/.test(number ?? '') || typeof name !== 'string' || !name.trim() || item.company_status !== 'active'
    || !/^\d{4}-\d{2}-\d{2}$/.test(incorporated ?? '') || incorporated < from || incorporated > to
    || !Array.isArray(sic) || !sic.some((code) => query.sic.includes(code))
    || (town && (typeof locality !== 'string' || normalTown(locality) !== town))) return null;
  return {
    company_number: number,
    name,
    incorporated_on: incorporated,
    sic_codes: sic.filter((code) => typeof code === 'string' && /^\d{5}$/.test(code)),
    locality: typeof locality === 'string' && townPattern.test(locality.trim()) ? locality.trim() : null,
    register_url: companiesRegisterUrl + number,
  };
}

export async function searchCompanies(query, apiKey, now, acquire) {
  const limit = query.limit ?? defaultCompanyLimit;
  const topCompanies = (rows) => [...new Map(rows.map((row) => [row.company_number, row])).values()].sort(newest).slice(0, limit);
  let requests = 0;
  async function search(town, start, end, index = 0) {
    if (++requests > 20) throw new Error('Search exceeded the upstream request limit');
    const from = date(start);
    const to = date(end);
    const params = new URLSearchParams({
      incorporated_from: from, incorporated_to: to, sic_codes: query.sic.join(','),
      company_status: 'active', size: String(query.date ? singleDayPageSize : pageSize), start_index: String(index),
      ...(town && { location: town }),
    });
    let response, total, items;
    try {
      response = await fetchCompaniesHouse('/advanced-search/companies?' + params, apiKey, acquire);
      if (response.status === 404) return [];
      if (response.status === 429) throw new CompaniesHouseThrottle();
      if (!response.ok) throw new Error('Companies House is unavailable');
      const data = await response.json();
      const { hits } = data;
      items = data.items;
      total = Number(hits);
      if ((typeof hits !== 'string' && typeof hits !== 'number') || !Number.isSafeInteger(total) || total < 0
        || !Array.isArray(items) || (items.length === 0 && total > index)) throw new Error('Invalid Companies House result');
    } catch (error) {
      console.warn('Companies House lookup failed', { status: response?.status ?? null, errorClass: error?.constructor?.name ?? 'Unknown' });
      throw error;
    }
    if (total > items.length && end > start) {
      const middle = start + Math.floor((end - start) / dayMs / 2) * dayMs;
      const later = await search(town, middle + dayMs, end);
      if (later.length >= limit) return later;
      return topCompanies([...later, ...await search(town, start, middle)]);
    }
    const rows = items.map((item) => company(item, query, town, from, to)).filter(Boolean);
    if (total > index + items.length) rows.push(...await search(town, start, end, index + items.length));
    return topCompanies(rows);
  }

  const end = Date.parse(query.date ?? date(now));
  const rows = await Promise.all((query.towns.length ? query.towns : [null]).map((town) =>
    search(town, end - (query.days - 1) * dayMs, end)));
  return {
    companies: topCompanies(rows.flat()),
    data_source: companiesSource,
    source_retrieved_at: new Date(now).toISOString(),
    attribution: companiesAttribution,
    licence_url: companiesLicenceUrl,
  };
}

const companyRowSchema = {
  type: 'object',
  required: ['company_number', 'name', 'incorporated_on', 'sic_codes', 'locality', 'register_url'],
  properties: {
    company_number: { type: 'string', pattern: '^[A-Z0-9]{8}$' },
    name: { type: 'string' },
    incorporated_on: { type: 'string', format: 'date' },
    sic_codes: { type: 'array', items: { type: 'string', pattern: '^[0-9]{5}$' } },
    locality: { type: ['string', 'null'] },
    register_url: { type: 'string', format: 'uri' },
  },
};

export const companiesOutputSchema = {
  type: 'object',
  required: ['companies', 'data_source', 'source_retrieved_at', 'attribution', 'licence_url', 'filter', 'snapshot_date'],
  properties: {
    companies: { type: 'array', maxItems: maxCompanyLimit, items: companyRowSchema },
    next_since: { type: 'string', description: 'Opaque cursor for repeat pulls with the same filter: pass as since=<next_since> to get a free changed=false when nothing is new, or pay only for newly added companies.' },
    next: nextLinksSchema,
    data_source: { type: 'string', const: companiesSource },
    source_retrieved_at: { type: 'string', format: 'date-time' },
    attribution: { type: 'string' },
    licence_url: { type: 'string', format: 'uri' },
    filter: {
      type: 'object',
      required: ['days', 'sic', 'towns'],
      properties: {
        days: { type: 'integer', minimum: 1, maximum: 90 },
        date: { type: 'string', format: 'date' },
        limit: { type: 'integer', minimum: 1, maximum: maxCompanyLimit, default: defaultCompanyLimit },
        sic: { type: 'array', items: { type: 'string', pattern: '^[0-9]{5}$' } },
        towns: { type: 'array', items: { type: 'string' } },
      },
    },
    snapshot_date: { type: 'string', format: 'date' },
  },
};

export const companiesOutputExample = {
  companies: [{
    company_number: '16912345',
    name: 'EXAMPLE SOFTWARE LTD',
    incorporated_on: '2026-12-01',
    sic_codes: ['62012'],
    locality: 'London',
    register_url: companiesRegisterUrl + '16912345',
  }],
  data_source: companiesSource,
  source_retrieved_at: '2026-12-03T12:00:00.000Z',
  attribution: companiesAttribution,
  licence_url: companiesLicenceUrl,
  filter: { days: 30, sic: ['62012'], towns: [] },
  snapshot_date: '2026-12-03',
};

export const companiesDiscovery = {
  queryParams: { sic: '62012', days: '30' },
  querySchema: {
    type: 'object',
    required: ['sic'],
    properties: {
      sic: { type: 'string', pattern: `^[0-9]{5}(,[0-9]{5}){0,${maxSicCodes - 1}}$`,
        description: `1–${maxSicCodes} comma-separated Companies House condensed UK SIC codes` },
      town: { type: 'string', description: '1–3 comma-separated registered-office localities' },
      days: { type: 'string', pattern: '^(?:[1-9]|[1-8][0-9]|90)$', description: 'UTC calendar days to search, default 30' },
      date: { type: 'string', format: 'date', description: 'Search one UTC date instead of using days' },
      limit: { type: 'string', pattern: limitPattern.source, description: `Maximum companies to return (1–${maxCompanyLimit}, default ${defaultCompanyLimit})` },
      since: { type: 'string', maxLength: maxCompanySinceLength, description: 'Copy next_since from your last result for the same filter. No new companies returns 200 with changed=false at no charge; new companies return and charge only for the newly added rows.' },
    },
  },
  outputExample: companiesOutputExample,
  outputSchema: companiesOutputSchema,
};
