import { setTimeout as delay } from 'node:timers/promises';
import { nextLinksSchema } from './next-routes.mjs';

export const usBusinessesPath = '/api/mpp/us-new-businesses';
export const usBusinessesPrice = '0.0015';
export const usBusinessesDocs = 'https://phantompipe.com/docs/#us-new-businesses';
export const usBusinessesSource = 'Official state business filing datasets (Socrata)';

const datasets = {
  CO: {
    dataset: 'Business Entities in Colorado', source_url: 'https://data.colorado.gov/d/4ykn-tg5h',
    licence: 'Public Domain', licence_url: 'https://data.colorado.gov/api/views/4ykn-tg5h.json',
    fields: ['entityid', 'entityname', 'entitytype', 'entityformdate'],
  },
  NY: {
    dataset: 'Active Corporations: Beginning 1800', source_url: 'https://data.ny.gov/d/n9v6-gdp6',
    licence: 'OPEN-NY Terms of Use', licence_url: 'https://data.ny.gov/d/77gx-ii52',
    fields: ['dos_id', 'current_entity_name', 'entity_type', 'initial_dos_filing_date'],
  },
};
const states = Object.keys(datasets);
const maxRows = 10;
const dayMs = 86_400_000;
const date = (ms) => new Date(ms).toISOString().slice(0, 10);
const textFilter = /^[\p{L}\p{M}\p{N} .,'’"&()+:/!-]{1,80}$/u;
const input = {
  state: { type: 'string', description: 'CO or NY (case-insensitive); omit for both states.' },
  days: { type: 'string', pattern: '^(?:[1-9]|[1-8][0-9]|90)$', default: '7', description: 'UTC calendar dates including today.' },
  entity_type: { type: 'string', maxLength: 80, description: 'Exact source entity type, case-insensitive (e.g. DLLC in CO).' },
  keyword: { type: 'string', maxLength: 80, description: 'Case-insensitive literal substring of the registered entity name.' },
};
const invalid = 'Use state CO or NY (omit for both), days 1–90 (default 7), and optional entity_type and keyword text (up to 80 characters).';

export function parseUsBusinessQuery(params) {
  for (const key of params.keys()) {
    if (!Object.hasOwn(input, key) || params.getAll(key).length !== 1) throw new Error(invalid);
  }
  const state = params.has('state') ? params.get('state').trim().toUpperCase() : null;
  const days = params.get('days') ?? input.days.default;
  const normalize = (key) => params.has(key) ? params.get(key).trim().normalize('NFC').toLowerCase() : null;
  const entity_type = normalize('entity_type');
  const keyword = normalize('keyword');
  if ((state !== null && !states.includes(state)) || !new RegExp(input.days.pattern).test(days)
    || [entity_type, keyword].some((field) => field !== null && !textFilter.test(field))) throw new Error(invalid);
  return { state, days: Number(days), entity_type, keyword };
}

export function usBusinessSources(query) {
  return (query?.state ? [query.state] : states).map((state) => {
    const { dataset, source_url, licence, licence_url } = datasets[state];
    return { state, dataset, source_url, licence, licence_url };
  });
}

const socrataRetryDelays = [100, 200];
const socrataAttemptTimeout = 8000;
const socrataLookupTimeout = 12000;

async function socrataJson(url, deadline) {
  for (let attempt = 0; ; attempt++) {
    deadline.throwIfAborted();
    const signal = AbortSignal.any([deadline, AbortSignal.timeout(socrataAttemptTimeout)]);
    let response;
    try {
      response = await fetch(url, { headers: { Accept: 'application/json' }, redirect: 'manual', signal });
      if (response.ok) return await response.json();
    } catch (error) {
      if (error instanceof SyntaxError || attempt === socrataRetryDelays.length) throw error;
    }
    if (response && !response.ok) {
      void response.body?.cancel().catch(() => {});
      if ((response.status !== 429 && (response.status < 500 || response.status >= 600))
        || attempt === socrataRetryDelays.length) throw new Error('Socrata request failed');
    }
    await delay(socrataRetryDelays[attempt], undefined, { signal: deadline });
  }
}

const literal = (text) => "'" + text.replace(/'/g, "''") + "'";
const filingId = { type: 'string', pattern: '^[0-9]+$' };

async function stateFilings(source, query, from, until, deadline) {
  const origin = new URL(source.source_url).origin;
  const id = source.source_url.split('/').at(-1);
  const [filingIdField, name, type, filed] = datasets[source.state].fields;
  const where = [
    `${filed} >= '${from}T00:00:00.000'`, `${filed} < '${until}T00:00:00.000'`,
    ...[filingIdField, name, type].map((field) => `${field} IS NOT NULL`),
    ...(query.entity_type ? [`lower(${type}) = ${literal(query.entity_type)}`] : []),
    ...(query.keyword ? [`contains(lower(${name}), ${literal(query.keyword)})`] : []),
  ];
  const url = new URL(`/resource/${id}.json`, origin);
  url.search = new URLSearchParams({
    $select: [filingIdField, name, type, filed].join(','), $where: where.join(' AND '),
    $order: `${filed} DESC,${filingIdField} ASC`, $limit: String(maxRows),
  });
  const [rows, metadata] = await Promise.all([
    socrataJson(url, deadline), socrataJson(new URL(`/api/views/${id}.json`, origin), deadline),
  ]);
  if (!Array.isArray(rows) || rows.length > maxRows || !Number.isSafeInteger(metadata?.rowsUpdatedAt) || metadata.rowsUpdatedAt <= 0) {
    throw new Error('Invalid Socrata data or metadata');
  }
  const filings = rows.map((row) => {
    const filing_id = row?.[filingIdField];
    const filed_on = typeof row?.[filed] === 'string' ? row[filed].slice(0, 10) : '';
    if (typeof filing_id !== 'string' || !new RegExp(filingId.pattern).test(filing_id)
      || !/^\d{4}-\d{2}-\d{2}$/.test(filed_on) || filed_on < from || filed_on >= until
      || typeof row[name] !== 'string' || !row[name].trim() || typeof row[type] !== 'string' || !row[type].trim()) {
      throw new Error('Invalid state filing');
    }
    return { state: source.state, filing_id, name: row[name], entity_type: row[type], filed_on };
  });
  return { source: { ...source, data_updated_at: new Date(metadata.rowsUpdatedAt * 1000).toISOString() }, filings };
}

export async function searchUsBusinesses(query, now) {
  const today = Date.parse(date(now));
  const from = date(today - (query.days - 1) * dayMs);
  const until = date(today + dayMs);
  const deadline = AbortSignal.timeout(socrataLookupTimeout);
  const snapshots = await Promise.all(usBusinessSources(query).map((source) => stateFilings(source, query, from, until, deadline)));
  return {
    businesses: snapshots.flatMap(({ filings }) => filings).sort((a, b) =>
      b.filed_on.localeCompare(a.filed_on) || a.state.localeCompare(b.state) || a.filing_id.localeCompare(b.filing_id)).slice(0, maxRows),
    sources: snapshots.map(({ source }) => source),
    data_source: usBusinessesSource,
    source_retrieved_at: new Date(now).toISOString(),
  };
}

const string = { type: 'string' };
const state = { type: 'string', enum: states };
const isoDate = { type: 'string', format: 'date' };
const timestamp = { type: 'string', format: 'date-time' };
const uri = { type: 'string', format: 'uri' };
const schemaObject = (properties) => ({ type: 'object', required: Object.keys(properties), properties });
const jsonArray = (items) => ({ type: 'array', items });
const optionalText = { type: ['string', 'null'], maxLength: 80 };
const sourcesSchema = {
  ...jsonArray(schemaObject({ state, dataset: string, source_url: uri, licence: string, licence_url: uri, data_updated_at: timestamp })),
  minItems: 1, maxItems: states.length,
};
const outputSchema = schemaObject({
  businesses: { ...jsonArray(schemaObject({ state, filing_id: filingId, name: string, entity_type: string, filed_on: isoDate })), maxItems: maxRows },
  sources: sourcesSchema,
  data_source: { type: 'string', const: usBusinessesSource },
  source_retrieved_at: timestamp,
  filter: schemaObject({
    state: { type: ['string', 'null'], enum: [...states, null] }, days: { type: 'integer', minimum: 1, maximum: 90 },
    entity_type: optionalText, keyword: optionalText,
  }),
  snapshot_date: isoDate,
});
export const usBusinessesDiscovery = {
  queryParams: { state: 'CO', days: '7' },
  querySchema: { type: 'object', required: [], additionalProperties: false, properties: {
    ...input, sample: { type: 'string', enum: ['true'], description: 'Redeem the shared free sample with a funded prepaid Bearer key.' },
  } },
  outputExample: {
    businesses: [{ state: 'CO', filing_id: '20268474029', name: 'N&M Services, LLC', entity_type: 'DLLC', filed_on: '2026-12-03' }],
    sources: [{ ...usBusinessSources({ state: 'CO' })[0], data_updated_at: '2026-12-03T12:16:04.000Z' }],
    data_source: usBusinessesSource, source_retrieved_at: '2026-12-04T12:00:00.000Z',
    filter: { state: 'CO', days: 7, entity_type: null, keyword: null }, snapshot_date: '2026-12-04',
  },
  outputSchema: { ...outputSchema, properties: { ...outputSchema.properties, next: nextLinksSchema } },
};
