import rows, { activityStartFrom, municipalities, snapshotDate, snapshotUrl } from './br-restaurants-data.mjs';
import { nextLinksSchema } from './next-routes.mjs';

export const brRestaurantsPath = '/api/mpp/br-new-restaurants';
export const brRestaurantsDocs = 'https://phantompipe.com/docs/#br-new-restaurants';
export const brRestaurantsPrice = '0.75';
export const brRestaurantsSource = 'Receita Federal CNPJ open data (Casa dos Dados mirror)';
export const brRestaurantsDescription = 'Newly registered restaurants and food businesses by Brazilian municipality and monthly CNPJ snapshot';
export const brRestaurantsExample = { city: 'Cotia', state: 'SP' };

const cnaes = ['5611-2/01', '5611-2/03', '5620-1/04'];
const cnaeDigits = (code) => code.replace(/[-/]/g, '');
const states = new Set('AC AL AP AM BA CE DF ES GO MA MT MS MG PA PB PR PE PI RJ RN RS RO RR SC SP SE TO'.split(' '));
const cityKey = (text) => text.trim().normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const byCode = new Map();
const byCity = new Map();
const byMunicipality = new Map();
for (const [code, state, city] of municipalities) {
  if (!states.has(state)) continue;
  const key = cityKey(city);
  const place = { code, state, city };
  if (!byCode.has(code)) byCode.set(code, []);
  if (!byCity.has(key)) byCity.set(key, []);
  byCode.get(code).push(place);
  byCity.get(key).push(place);
}
for (const { municipality_code: code, state, city, ...row } of rows) {
  const key = state + code;
  if (!byMunicipality.has(key)) byMunicipality.set(key, []);
  byMunicipality.get(key).push(row);
}

const input = {
  city: { type: 'string', minLength: 1, maxLength: 100, description: 'Brazilian municipality name (case- and accent-insensitive) or four-digit Receita municipality code.' },
  state: { type: 'string', pattern: '^[A-Za-z]{2}$', description: 'Brazilian UF (case-insensitive); required for municipality names shared by multiple states.' },
  cnae: { type: 'string', description: 'Comma-separated subset of 5611-2/01, 5611-2/03, 5620-1/04. Seven-digit forms also work. Default: all three.' },
  since: { type: 'string', format: 'date', default: activityStartFrom, description: `Activity start on or after this date, from ${activityStartFrom} through ${snapshotDate} inclusive.` },
  sample: { type: 'string', enum: ['true'], description: 'Return at most one row for free, without payment credentials, only for Cotia, SP (Receita code 6361).' },
};

export function parseBrRestaurantQuery(params) {
  for (const key of params.keys()) {
    if (!Object.hasOwn(input, key) || params.getAll(key).length !== 1) throw new Error('Invalid or repeated query parameter: ' + key);
  }
  if (params.has('sample') && params.get('sample') !== 'true') throw new Error('Use sample=true or omit sample.');
  const city = params.get('city')?.trim();
  if (!city || city.length > input.city.maxLength) throw new Error('Supply a municipality name or four-digit Receita code in city.');
  const state = params.get('state')?.trim().toUpperCase();
  if (state !== undefined && !states.has(state)) throw new Error('State must be a two-letter Brazilian UF.');
  const options = byCode.get(city) ?? byCity.get(cityKey(city)) ?? [];
  const matches = state ? options.filter((place) => place.state === state) : options;
  if (!matches.length) throw new Error('Municipality not found' + (state ? ' in ' + state : '') + '.');
  if (matches.length > 1) {
    const matchingStates = [...new Set(matches.map((place) => place.state))].sort();
    throw new Error('Ambiguous municipality. Matching states: ' + matchingStates.join(', ') + '. Supply state or a Receita code.');
  }
  const place = matches[0];
  if (params.has('sample') && (place.code !== '6361' || place.state !== 'SP')) {
    throw new Error('Sample is only available for the public demo city Cotia, SP (?city=Cotia&state=SP&sample=true).');
  }
  const since = params.get('since') ?? activityStartFrom;
  const parsed = new Date(since);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(since) || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== since ||
    since < activityStartFrom || since > snapshotDate) throw new Error(`Since must be a date from ${activityStartFrom} through ${snapshotDate}.`);
  const codes = params.has('cnae') ? params.get('cnae').split(',').map((token) => token.trim()) : cnaes;
  if (codes.some((code) => !cnaes.some((item) => code === item || code === cnaeDigits(item)))) {
    throw new Error('CNAE must be a comma-separated subset of 5611-2/01, 5611-2/03, 5620-1/04.');
  }
  return { city: place.code, state: place.state, cnae: cnaes.filter((code) => codes.includes(code) || codes.includes(cnaeDigits(code))), since };
}

export function searchBrRestaurants(query, sample = false) {
  const { city: code, state, cnae, since } = query;
  const place = byCode.get(code).find((item) => item.state === state);
  const matches = (byMunicipality.get(state + code) ?? []).filter((row) => cnae.includes(row.primary_cnae) && row.activity_start_date >= since);
  const restaurants = sample ? matches.slice(0, 1) : matches;
  return {
    snapshot_date: snapshotDate, snapshot_source: brRestaurantsSource, source_url: snapshotUrl,
    city: place.city, state, municipality_code: code, count: restaurants.length, restaurants, filters: { cnae, since }, next: [],
  };
}

const object = (properties) => ({ type: 'object', required: Object.keys(properties), properties });
const string = { type: 'string' };
const optionalText = { type: ['string', 'null'] };
const date = { type: 'string', format: 'date' };
const cnae = { type: 'string', enum: cnaes };
export const brRestaurantsDiscovery = {
  queryParams: brRestaurantsExample,
  querySchema: { ...object(input), required: ['city'], additionalProperties: false },
  outputExample: searchBrRestaurants(parseBrRestaurantQuery(new URLSearchParams(brRestaurantsExample)), true),
  outputSchema: object({
    snapshot_date: date, snapshot_source: string, source_url: { type: 'string', format: 'uri' },
    city: string, state: { type: 'string', enum: [...states] }, municipality_code: { type: 'string', pattern: '^[0-9]{4}$' },
    count: { type: 'integer', minimum: 0 },
    restaurants: { type: 'array', items: object({
      cnpj: { type: 'string', pattern: '^[0-9]{14}$' }, business_name: string, trade_name: optionalText,
      primary_cnae: cnae, activity_start_date: date, neighborhood: string, segment_signal: optionalText,
    }) },
    filters: object({ cnae: { type: 'array', items: cnae }, since: date }),
    next: nextLinksSchema,
  }),
};
