import { companySicCodes } from './uk-company-sic.mjs';

export const companiesPath = '/api/mpp/uk-new-companies';
export const companiesPrice = '0.001';
export const companiesSource = 'Companies House public register';
export const maxSicCodes = 10;
const licenceUrl = 'https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/';
const registerUrl = 'https://find-and-update.company-information.service.gov.uk/company/';
const searchUrl = 'https://api.company-information.service.gov.uk/advanced-search/companies';
const pageSize = 500;
const limit = 10;
const dayMs = 86_400_000;
const townPattern = /^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} .’'&-]{0,59}$/u;
const invalidQuery = `Use 1–${maxSicCodes} comma-separated five-digit SIC codes, optionally 1–3 towns and days from 1 to 90 (default 30).`;
export class CompaniesHouseThrottle extends Error {}

class InvalidSicQuery extends Error {
  constructor(message, codes) {
    super(message);
    this.details = { max_sic_codes: maxSicCodes, invalid_sic_codes: codes };
  }
}

function normalTown(town) {
  return town.trim().normalize('NFC').replace(/\s+/g, ' ').toLowerCase();
}

export function parseCompanyQuery(params) {
  if ([...params.keys()].some((key) => !['days', 'sic', 'town'].includes(key) || params.getAll(key).length > 1)) {
    throw new Error(invalidQuery);
  }
  const days = params.get('days') ?? '30';
  const sic = (params.get('sic') ?? '').split(',').map((code) => code.trim());
  const towns = params.has('town') ? params.get('town').split(',').map(normalTown) : [];
  if (sic.length > maxSicCodes) {
    const extra = sic.slice(maxSicCodes);
    throw new InvalidSicQuery(`At most ${maxSicCodes} SIC codes per call; got ${sic.length}. Extra codes: ${extra.join(', ')}.`, extra);
  }
  if (!/^(?:[1-9]|[1-8][0-9]|90)$/.test(days) || !sic.every((code) => /^\d{5}$/.test(code))
    || towns.length > 3 || !towns.every((town) => townPattern.test(town))) throw new Error(invalidQuery);
  const unknown = [...new Set(sic.filter((code) => !companySicCodes.has(code)))];
  if (unknown.length) {
    const label = unknown.length === 1 ? 'Unknown UK SIC code' : 'Unknown UK SIC codes';
    throw new InvalidSicQuery(`${label}: ${unknown.join(', ')}. At most ${maxSicCodes} SIC codes per call.`, unknown);
  }
  return { days: Number(days), sic: [...new Set(sic)].sort(), towns: [...new Set(towns)].sort() };
}

const date = (ms) => new Date(ms).toISOString().slice(0, 10);
const newest = (a, b) => b.incorporated_on.localeCompare(a.incorporated_on) || a.company_number.localeCompare(b.company_number);
const topCompanies = (rows) => [...new Map(rows.map((row) => [row.company_number, row])).values()].sort(newest).slice(0, limit);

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
    register_url: registerUrl + number,
  };
}

export async function searchCompanies(query, apiKey, now, acquire) {
  let requests = 0;
  const authorization = 'Basic ' + btoa(apiKey + ':');
  async function search(town, start, end, index = 0) {
    if (++requests > 20) throw new Error('Search exceeded the upstream request limit');
    const from = date(start);
    const to = date(end);
    const url = new URL(searchUrl);
    url.search = new URLSearchParams({
      incorporated_from: from, incorporated_to: to, sic_codes: query.sic.join(','),
      company_status: 'active', size: String(pageSize), start_index: String(index),
      ...(town && { location: town }),
    });
    let response, total, items;
    try {
      if (acquire && !await acquire()) throw new CompaniesHouseThrottle();
      response = await fetch(url, {
        headers: { Authorization: authorization, Accept: 'application/json' },
        redirect: 'manual', signal: AbortSignal.timeout(5000),
      });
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

  const end = Date.parse(date(now));
  const rows = await Promise.all((query.towns.length ? query.towns : [null]).map((town) =>
    search(town, end - (query.days - 1) * dayMs, end)));
  return {
    companies: topCompanies(rows.flat()),
    data_source: companiesSource,
    source_retrieved_at: new Date(now).toISOString(),
    attribution: 'Contains public sector information licensed under the Open Government Licence v3.0.',
    licence_url: licenceUrl,
  };
}
