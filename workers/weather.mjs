import { chargeForResult, failure } from './pay-per-call.mjs';
import { prepaidKeyHash, prepaidRequest } from './prepaid.mjs';
import cities from './weather-cities.mjs';
import { cityKey } from './weather-city-key.mjs';

export const weatherPath = '/api/mpp/weather';
export const weatherDocs = 'https://phantompipe.com/docs/#weather';
export const weatherPrice = '0.0015';
const endpoint = 'https://api.met.no/weatherapi/locationforecast/2.0/compact';
const userAgent = 'Phantom Pipe weather/1.0 (https://phantompipe.com; dane@phantompipe.com)';
const dataSource = 'MET Norway Locationforecast 2.0';
const retryAfter = 30;
const hour = 3600_000;
const cacheSlots = 4096;
const decimal = /^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)$/;
const countryCode = /^[A-Za-z]{2}$/;
const iso = { type: 'string', format: 'date-time' };
const attribution = [
  { credit: 'MET Norway', source: dataSource, url: 'https://api.met.no/weatherapi/locationforecast/2.0/documentation',
    licenses: ['NLOD 2.0', 'CC BY 4.0'], license_urls: ['https://data.norge.no/nlod/en/2.0', 'https://creativecommons.org/licenses/by/4.0/'],
    changes: 'Forecast hours selected and formatted.' },
  { credit: 'GeoNames', source: 'GeoNames cities15000', url: 'https://www.geonames.org/',
    licenses: ['CC BY 4.0'], license_urls: ['https://creativecommons.org/licenses/by/4.0/'],
    changes: 'Names indexed, coordinates rounded.' },
];
const params = {
  lat: { type: 'string', maxLength: 32, pattern: decimal.source, description: 'Latitude, -90 to 90.' },
  lon: { type: 'string', maxLength: 32, pattern: decimal.source, description: 'Longitude, -180 to 180.' },
  city: { type: 'string', minLength: 1, maxLength: 200, description: 'City or "City, CC".' },
  country: { type: 'string', pattern: countryCode.source, description: 'Two-letter country code.' },
};
const fields = {
  temperature_c: 'air_temperature',
  relative_humidity_pct: 'relative_humidity',
  wind_speed_m_s: 'wind_speed',
  wind_from_degrees: 'wind_from_direction',
  cloud_cover_pct: 'cloud_area_fraction',
  sea_level_pressure_hpa: 'air_pressure_at_sea_level',
};
const conditionSchema = { type: 'object', required: ['time', 'temperature_c'], properties: {
  time: iso, ...Object.fromEntries(Object.keys(fields).map((field) => [field, { type: 'number' }])),
  symbol_code: { type: 'string' },
  precipitation_next_hour_mm: { type: 'number' },
} };
const properties = {
  location: { type: 'object', required: ['lat', 'lon'], properties: {
    lat: { type: 'number' }, lon: { type: 'number' }, name: { type: 'string' }, country: { type: 'string' },
    elevation_m: { type: 'number', description: 'MET Norway model elevation, when provided.' },
  } },
  current: { ...conditionSchema, description: 'Forecast for the current UTC hour, not a station observation.' },
  hourly: { type: 'array', minItems: 24, maxItems: 24, items: {
    type: 'object', description: 'Same fields as current.', required: conditionSchema.required,
    properties: { time: iso, temperature_c: { type: 'number' } },
  } },
  attribution: { type: 'array', items: {
    type: 'object', required: ['credit', 'licenses'],
    properties: { credit: { type: 'string' }, licenses: { type: 'array', items: { type: 'string' } } },
  } },
  source_date: { type: 'string', format: 'date', description: 'UTC date of the MET Norway forecast update.' },
  source_updated_at: iso,
  source_retrieved_at: iso,
  snapshot_date: { type: 'string', format: 'date' },
  source_url: { type: 'string', format: 'uri' },
  amount_usd: { const: weatherPrice },
};
export const weatherDiscovery = {
  queryParams: { city: 'Oslo', country: 'NO' },
  querySchema: {
    type: 'object', required: [], additionalProperties: false, properties: params,
    oneOf: [
      { required: ['lat', 'lon'], not: { anyOf: [{ required: ['city'] }, { required: ['country'] }] } },
      { required: ['city'], not: { anyOf: [{ required: ['lat'] }, { required: ['lon'] }] } },
    ],
  },
  outputSchema: { type: 'object', required: Object.keys(properties), properties: { ...properties, next: { type: 'array', maxItems: 0 } } },
  outputExample: {
    location: { lat: 59.9127, lon: 10.7461, name: 'Oslo', country: 'NO', elevation_m: 12 },
    current: { time: '2026-01-01T12:00:00Z', temperature_c: -1, symbol_code: 'cloudy' },
    hourly: Array.from({ length: 24 }, (_, i) => ({ time: new Date(Date.UTC(2026, 0, 1, 13 + i)).toISOString().replace('.000Z', 'Z'), temperature_c: -2 })),
    attribution: attribution.map(({ credit, url, licenses }) => ({ credit, url, licenses })),
    source_date: '2026-01-01', source_updated_at: '2026-01-01T11:25:00.000Z', source_retrieved_at: '2026-01-01T12:30:00.000Z',
    snapshot_date: '2026-01-01', source_url: endpoint + '?lat=59.9127&lon=10.7461', amount_usd: weatherPrice,
  },
};

export function parseWeather(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.entries(input).some(([key, value]) => !Object.hasOwn(params, key) || typeof value !== 'string')) throw new Error('invalid_query');
  if (!Object.keys(input).length) return null;
  if ('city' in input) {
    if ('lat' in input || 'lon' in input || input.city.length > params.city.maxLength) throw new Error('invalid_location');
    const suffix = /^(.*),\s*([A-Za-z]{2})\s*$/.exec(input.city);
    const country = input.country?.trim().toUpperCase();
    const suffixCountry = suffix?.[2].toUpperCase();
    if (country !== undefined && (!countryCode.test(country) || (suffixCountry && country !== suffixCountry))) {
      throw new Error('invalid_country');
    }
    const key = cityKey(suffix?.[1] ?? input.city);
    const matches = Object.hasOwn(cities, key) ? cities[key] : [];
    const code = country ?? suffixCountry;
    const place = code ? matches.find((entry) => entry[1] === code) : matches[0];
    if (!place) throw new Error('unknown_city');
    const [name, resolvedCountry, lat, lon, id] = place;
    return { location: { lat, lon, name, country: resolvedCountry }, key: 'city=' + id };
  }
  const coordinate = (value, limit) => {
    if (typeof value !== 'string' || value.length > 32 || !decimal.test(value) || Math.abs(Number(value)) > limit) {
      throw new Error('invalid_coordinates');
    }
    return Number(Number(value).toFixed(4)) || 0;
  };
  if ('country' in input) throw new Error('invalid_location');
  const lat = coordinate(input.lat, 90);
  const lon = coordinate(input.lon, 180);
  return { location: { lat, lon }, key: new URLSearchParams({ lat, lon }).toString() };
}

function instant(row) {
  const data = row?.data?.instant?.details;
  const time = Date.parse(row?.time);
  if (!Number.isFinite(time) || time % hour !== 0 || !Number.isFinite(data?.air_temperature)) return;
  const condition = { time: new Date(time).toISOString() };
  for (const [output, field] of Object.entries(fields)) {
    if (Number.isFinite(data[field])) condition[output] = data[field];
  }
  const oneHour = row.data.next_1_hours;
  const symbol = oneHour?.summary?.symbol_code;
  const precipitation = oneHour?.details?.precipitation_amount;
  if (typeof symbol === 'string' && symbol) condition.symbol_code = symbol;
  if (Number.isFinite(precipitation)) condition.precipitation_next_hour_mm = precipitation;
  return condition;
}

function forecast(entry, now) {
  const start = Math.floor(now / hour) * hour;
  const periods = Array.from({ length: 25 }, (_, i) => entry.periods.get(start + i * hour));
  if (periods.some((period) => !period)) throw new Error('incomplete_forecast');
  return {
    current: periods[0], hourly: periods.slice(1), elevation_m: entry.elevation,
    source_date: entry.updatedAt.slice(0, 10), source_updated_at: entry.updatedAt,
    source_retrieved_at: entry.retrievedAt,
  };
}

const fail = (error, status, headers) => failure(error, status, null, headers, dataSource);
const unavailable = (seconds = retryAfter) => fail({
  message: 'source_unavailable', details: { charged: false, retry_after_seconds: seconds },
}, 503, { 'Retry-After': String(seconds) });
const terms = { amount: weatherPrice, description: 'Current-hour weather forecast and next 24 hourly forecasts from MET Norway.',
  docsUrl: weatherDocs, source: dataSource, discovery: weatherDiscovery };

async function isEmptyProbe(request) {
  if (!request.body) return true;
  const reader = request.body.getReader();
  const bytes = new Uint8Array(64);
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.length > bytes.length) return false;
      bytes.set(value, size);
      size += value.length;
    }
    const body = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size)).trim();
    return !body || /^\{\s*\}$/.test(body);
  } catch { return false; }
  finally { void reader.cancel().catch(() => {}); }
}

export async function handleWeather(request, env) {
  const { search, searchParams: params } = new URL(request.url);
  if (request.method !== 'GET' && !(request.method === 'POST' && !params.size && await isEmptyProbe(request))) {
    const response = fail('method_not_allowed', 405, { Allow: 'GET' });
    return request.method === 'HEAD' ? new Response(null, response) : response;
  }
  // x402 clients may echo both the resource URL and full Bazaar extension in their credential.
  if (search.length > 256 || params.size !== new Set(params.keys()).size) return fail('invalid_query', 400);
  let query;
  try { query = parseWeather(Object.fromEntries(params)); }
  catch (error) { return fail(error.message, 400); }
  if (!query) {
    const probe = request.method === 'GET' ? request : new Request(request.url, { headers: request.headers });
    return chargeForResult(probe, env, { ...terms, scope: weatherPath + ':discovery',
      discoveryOnly: { error: 'location_required', hint: 'Discovery only. GET with lat and lon, or city with optional country.' },
    });
  }
  const scope = weatherPath + ':' + query.key;
  return chargeForResult(request, env, {
    ...terms, scope, free: false, recoverX402: true,
    result: async () => {
      const keyHash = await prepaidKeyHash(request.headers.get('Authorization'));
      if (keyHash) {
        const snapshot = new Date().toISOString().slice(0, 10);
        const paid = await prepaidRequest(env, '/prepaid/paid-purchase', { keyHash, scope, snapshot });
        if (paid.status !== 404) return paid;
      }
      try {
        const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
        if (!(await env.UK_COMPANY_LOOKUPS.limit({ key: 'weather:' + ip })).success) {
          return fail('weather_rate_limited', 429, { 'Retry-After': '60' });
        }
        const { lat, lon } = query.location;
        const coords = new URLSearchParams({ lat, lon });
        const met = env.MET_WEATHER.getByName('met-weather');
        for (let attempt = 0; attempt < 2; attempt++) {
          const source = await met.fetch('https://weather.internal/?' + coords);
          if (!source.ok) return unavailable(Number(source.headers.get('Retry-After')) || retryAfter);
          const { elevation_m, ...data } = await source.json();
          const snapshot = data.current.time.slice(0, 10);
          if (snapshot !== new Date().toISOString().slice(0, 10)) continue;
          return { location: { ...query.location, ...(Number.isFinite(elevation_m) && { elevation_m }) },
            ...data, attribution: query.location.name ? attribution : attribution.slice(0, 1),
            source_url: endpoint + '?' + coords, snapshot_date: snapshot, amount_usd: weatherPrice };
        }
        return unavailable();
      } catch { return unavailable(); }
    },
  });
}

function backoffSeconds(value, now) {
  if (!value) return retryAfter;
  const seconds = /^[0-9]+$/.test(value) ? Number(value) : (Date.parse(value) - now) / 1000;
  return Number.isFinite(seconds) ? Math.max(1, Math.ceil(seconds)) : retryAfter;
}

export class MetWeather {
  constructor(ctx) {
    this.storage = ctx.storage;
    this.inFlight = new Map();
  }

  async load(url, cached) {
    for (;;) {
      const now = Date.now();
      if ((this.storage.kv.get('blocked-until') ?? 0) > now) throw new Error('met_backoff');
      const delay = (this.storage.kv.get('next-request-at') ?? 0) - now;
      if (delay <= 0) {
        this.storage.kv.put('next-request-at', now + 100);
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
    const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(5000), headers: {
      'User-Agent': userAgent, Accept: 'application/json', ...(cached?.lastModified && { 'If-Modified-Since': cached.lastModified }),
    } });
    const now = Date.now();
    if (response.status === 403 || response.status === 429 || response.headers.has('Retry-After')) {
      const until = now + backoffSeconds(response.headers.get('Retry-After'), now) * 1000;
      this.storage.kv.put('blocked-until', Math.max(until, this.storage.kv.get('blocked-until') ?? 0));
    }
    const expires = Date.parse(response.headers.get('Expires')) || now + retryAfter * 1000;
    if (response.status === 304 && cached) return { ...cached, expires };
    if (!response.ok) throw new Error('met_unavailable');
    const body = await response.json();
    const updatedAt = new Date(body.properties.meta.updated_at || NaN).toISOString();
    const periods = new Map();
    for (const row of body.properties.timeseries) {
      const period = instant(row);
      if (period) periods.set(Date.parse(period.time), period);
    }
    return { periods, updatedAt, retrievedAt: new Date(now).toISOString(), elevation: body.geometry?.coordinates?.[2],
      expires, lastModified: response.headers.get('Last-Modified') };
  }

  async getForecast(url) {
    const kv = this.storage.kv;
    const key = 'forecast:' + url;
    const now = Date.now();
    const cached = kv.get(key);
    if (cached?.expires > now) return forecast(cached, now);
    if (this.inFlight.has(url)) return this.inFlight.get(url);
    if (this.inFlight.size >= 8) throw new Error('met_busy');
    if (!cached) {
      const next = kv.get('next-cache-slot') ?? 0;
      const slot = 'cache-slot:' + next;
      const previous = kv.get(slot);
      if (previous) {
        if (this.inFlight.has(previous) || kv.get('forecast:' + previous)?.expires > now) throw new Error('met_cache_full');
        kv.delete('forecast:' + previous);
      }
      kv.put(slot, url);
      kv.put('next-cache-slot', (next + 1) % cacheSlots);
      kv.put(key, {});
    }
    const pending = this.load(url, cached).then((entry) => {
      kv.put(key, entry);
      return forecast(entry, Date.now());
    });
    this.inFlight.set(url, pending);
    try { return await pending; }
    finally { this.inFlight.delete(url); }
  }

  async fetch(request) {
    try {
      const { lat, lon } = parseWeather(Object.fromEntries(new URL(request.url).searchParams)).location;
      return Response.json(await this.getForecast(endpoint + '?' + new URLSearchParams({ lat, lon })));
    } catch {
      const remaining = Math.ceil(((this.storage.kv.get('blocked-until') ?? 0) - Date.now()) / 1000);
      return unavailable(remaining > 0 ? remaining : retryAfter);
    }
  }
}
