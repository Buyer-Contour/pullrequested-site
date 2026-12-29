import { nextLinksSchema } from './next-routes.mjs';
import { chargeForResult, failure, isRouteHealthProbe, logRouteHealthFailure } from './pay-per-call.mjs';

export const fxRatePath = '/api/mpp/fx-rate';
export const fxRateDocs = 'https://phantompipe.com/docs/#fx-rate';
export const fxRatePrice = '0.0015';
const dataSource = 'European Central Bank (ECB) euro foreign exchange reference rates';
const dataLicense = 'ECB copyright terms: free reuse with attribution and disclosure of calculations';
const licenseUrl = 'https://www.ecb.europa.eu/services/using-our-site/disclaimer/html/index.en.html#c';
const freeData = 'The underlying reference rates are available free of charge from the ECB.';
const sourceEndpoint = 'https://data-api.ecb.europa.eu/service/data/EXR/';
const fallbackEndpoint = 'https://api.frankfurter.dev/v2/rates';
const earliestDate = '1999-01-04';
const ecbTimeoutMs = 5_000;
const fallbackTimeoutMs = 8_000;
const retryAfter = '30';
const currencies = new Set('AUD BRL CAD CHF CNY CZK DKK EUR GBP HKD HUF IDR ILS INR ISK JPY KRW MXN MYR NOK NZD PHP PLN RON SEK SGD THB TRY USD ZAR'.split(' '));
const latestCodes = [...currencies].filter((code) => code !== 'EUR');
const currencyPattern = /^[A-Za-z]{3}$/;
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const amountPattern = /^[0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/;
const params = {
  base: { type: 'string', pattern: currencyPattern.source, description: 'Base currency code in the ECB reference-rate set, or EUR.' },
  quote: { type: 'string', pattern: currencyPattern.source, description: 'Quote currency code in the ECB reference-rate set, or EUR.' },
  amount: { type: 'string', pattern: amountPattern.source, maxLength: 64, not: { pattern: '^0+(\\.0+)?([eE][+-]?[0-9]+)?$' },
    description: 'Positive finite decimal amount in the base currency, supplied as a string.' },
  date: { type: 'string', pattern: '^(\\d{4}-\\d{2}-\\d{2})?$',
    description: 'YYYY-MM-DD from 1999-01-04 through today (UTC). Omit or leave blank for the latest rate.' },
};
const properties = {
  base: { type: 'string', enum: [...currencies] },
  quote: { type: 'string', enum: [...currencies] },
  amount: { type: 'number', exclusiveMinimum: 0 },
  rate: { type: 'number', exclusiveMinimum: 0, description: 'Quote currency units per one base unit, calculated via EUR.' },
  converted_amount: { type: 'number', exclusiveMinimum: 0 },
  requested_date: { type: ['string', 'null'], format: 'date' },
  rate_date: { type: 'string', format: 'date', description: 'Latest common ECB observation date on or before the requested date.' },
  source_date: { type: 'string', format: 'date' },
  source_retrieved_at: { type: 'string', format: 'date-time' },
  snapshot_date: { type: 'string', format: 'date' },
  source_url: { type: 'string', format: 'uri' },
  data_source: { const: dataSource },
  data_license: { const: dataLicense },
  data_license_url: { const: licenseUrl },
  data_note: { const: freeData + ' The conversion is calculated by Phantom Pipe; it is not a transaction rate.' },
  amount_usd: { const: fxRatePrice },
};
const example = { base: 'EUR', quote: 'USD', amount: '100', date: '2025-01-05' };
const conversionQuerySchema = { type: 'object', required: ['base', 'quote', 'amount'], additionalProperties: false, properties: params };
const latestQuerySchema = { type: 'object', required: [], additionalProperties: false, properties: {} };
export const fxRateQuerySchema = { ...conversionQuerySchema, required: [],
  anyOf: [{ maxProperties: 0 }, { required: conversionQuerySchema.required }] };
export const fxRateDiscovery = {
  queryParams: example,
  querySchema: conversionQuerySchema,
  outputSchema: { type: 'object', required: Object.keys(properties), properties: { ...properties, next: nextLinksSchema } },
  outputExample: {
    base: 'EUR', quote: 'USD', amount: 100, rate: 1.0299, converted_amount: 102.99,
    requested_date: example.date, rate_date: '2025-01-03', source_date: '2025-01-03',
    source_retrieved_at: '2025-01-05T12:00:00.000Z', snapshot_date: '2025-01-05', source_url: ecbUrl(['USD'], example.date),
    data_source: dataSource, data_license: dataLicense, data_license_url: licenseUrl, data_note: properties.data_note.const,
    amount_usd: fxRatePrice,
  },
};

const latestProperties = {
  base: { const: 'EUR' },
  rates: { type: 'object', additionalProperties: false, required: [...currencies],
    properties: Object.fromEntries([...currencies].map((code) =>
      [code, code === 'EUR' ? { const: 1 } : { type: 'number', exclusiveMinimum: 0 }])) },
  rate_date: { ...properties.rate_date, description: 'Latest common ECB observation date.' },
  source_date: properties.source_date,
  source_retrieved_at: properties.source_retrieved_at,
  snapshot_date: properties.snapshot_date,
  source_url: properties.source_url,
  data_source: properties.data_source,
  data_license: properties.data_license,
  data_license_url: properties.data_license_url,
  data_note: { const: freeData + ' Rates are currency units per EUR, not transaction rates.' },
  amount_usd: properties.amount_usd,
};

export const fxLatestDiscovery = {
  queryParams: {},
  querySchema: latestQuerySchema,
  outputSchema: { type: 'object', required: Object.keys(latestProperties),
    properties: { ...latestProperties, next: nextLinksSchema } },
  outputExample: {
    base: 'EUR',
    rates: { AUD: 1.6556, BRL: 6.3478, CAD: 1.4842, CHF: 0.9362, CNY: 7.5371, CZK: 25.166, DKK: 7.4599,
      EUR: 1, GBP: 0.82993, HKD: 8.0122, HUF: 414.93, IDR: 16703.85, ILS: 3.7614, INR: 88.3335, ISK: 144.1,
      JPY: 161.77, KRW: 1512.7, MXN: 21.2331, MYR: 4.6346, NOK: 11.713, NZD: 1.8366, PHP: 59.835,
      PLN: 4.2725, RON: 4.9752, SEK: 11.4395, SGD: 1.4113, THB: 35.475, TRY: 36.4248, USD: 1.0299, ZAR: 19.2957 },
    rate_date: fxRateDiscovery.outputExample.rate_date, source_date: fxRateDiscovery.outputExample.source_date,
    source_retrieved_at: fxRateDiscovery.outputExample.source_retrieved_at, snapshot_date: fxRateDiscovery.outputExample.snapshot_date,
    source_url: ecbUrl(latestCodes, example.date), data_source: dataSource, data_license: dataLicense, data_license_url: licenseUrl,
    data_note: latestProperties.data_note.const, amount_usd: fxRatePrice,
  },
};

function isDate(value) {
  const ms = Date.parse(value);
  return datePattern.test(value) && Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

export function parseFxRate(input, today = new Date().toISOString().slice(0, 10)) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.entries(input).some(([key, value]) => !Object.hasOwn(params, key) || typeof value !== 'string')) {
    throw new Error('invalid_query');
  }
  if (!Object.keys(input).length) return null;
  const base = input.base?.toUpperCase();
  const quote = input.quote?.toUpperCase();
  if (!currencyPattern.test(input.base) || !currencyPattern.test(input.quote) || !currencies.has(base) || !currencies.has(quote)) {
    throw new Error('invalid_currency');
  }
  const amount = Number(input.amount);
  if (!amountPattern.test(input.amount) || input.amount.length > params.amount.maxLength || !Number.isFinite(amount) || amount <= 0) {
    throw new Error('invalid_amount');
  }
  const date = input.date || undefined;
  if (date && (!isDate(date) || date < earliestDate || date > today)) throw new Error('invalid_date');
  return { base, quote, amount: String(amount), ...(date && { date }) };
}

function ecbUrl(codes, date, recent = true) {
  const url = new URL(sourceEndpoint + 'D.' + codes.join('+') + '.EUR.SP00.A');
  url.search = new URLSearchParams({ endPeriod: date, ...(recent && { lastNObservations: '10' }), format: 'csvdata', detail: 'dataonly' });
  return url.href;
}

function frankfurterUrl(codes, date) {
  const url = new URL(fallbackEndpoint);
  const search = new URLSearchParams({ providers: 'ecb', base: 'EUR' });
  if (date) search.set('date', date);
  if (codes.length < latestCodes.length) search.set('quotes', codes.join(','));
  url.search = search;
  return url.href;
}

async function readInput(request) {
  const params = new URL(request.url).searchParams;
  if (params.size !== new Set(params.keys()).size || (params.size && request.body)) throw new Error('invalid_query');
  if (!request.body) return Object.fromEntries(params);
  const reader = request.body.getReader();
  const bytes = new Uint8Array(2048);
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (length + value.byteLength > bytes.length) throw new Error();
      bytes.set(value, length);
      length += value.byteLength;
    }
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length));
    return text.trim() ? JSON.parse(text) : {};
  } catch {
    throw new Error('invalid_body');
  } finally {
    void reader.cancel().catch(() => {});
  }
}

async function readObservations(sourceUrl, codes, end) {
  const response = await fetch(sourceUrl, { redirect: 'manual', signal: AbortSignal.timeout(ecbTimeoutMs) });
  const cause = { upstreamStatus: response.status, upstreamRay: response.headers.get('CF-Ray') };
  if (!response.ok) throw new Error('ecb_unavailable', { cause });
  const [header, ...rows] = (await response.text()).trim().split(/\r?\n/);
  if (header !== 'KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE') {
    throw new Error('invalid_ecb_csv', { cause });
  }
  const observations = new Map();
  for (const row of rows) {
    const [key, freq, code, denom, type, suffix, day, value, ...extra] = row.split(',');
    if (!codes.includes(code) || key !== `EXR.D.${code}.EUR.SP00.A` || freq !== 'D' || denom !== 'EUR' ||
        type !== 'SP00' || suffix !== 'A' || !isDate(day) || day < earliestDate || day > end ||
        value === undefined || extra.length) {
      throw new Error('invalid_ecb_observation', { cause });
    }
    if (!amountPattern.test(value)) continue;
    const rate = Number(value);
    if (!Number.isFinite(rate) || rate <= 0) throw new Error('invalid_ecb_observation', { cause });
    if (!observations.has(day)) observations.set(day, new Map());
    const rates = observations.get(day);
    if (rates.has(code)) throw new Error('duplicate_ecb_observation', { cause });
    rates.set(code, rate);
  }
  let rateDate;
  for (const [day, rates] of observations) {
    if (rates.size === codes.length && (!rateDate || day > rateDate)) rateDate = day;
  }
  return { rateDate, rates: observations.get(rateDate) };
}

async function readFrankfurterObservations(sourceUrl, codes, end) {
  const response = await fetch(sourceUrl, { redirect: 'manual', signal: AbortSignal.timeout(fallbackTimeoutMs) });
  const cause = { upstreamStatus: response.status, upstreamRay: response.headers.get('CF-Ray') };
  if (!response.ok) throw new Error('ecb_unavailable', { cause });
  let rows;
  try { rows = await response.json(); }
  catch { throw new Error('invalid_ecb_observation', { cause }); }
  if (!Array.isArray(rows)) throw new Error('invalid_ecb_observation', { cause });
  const observations = new Map();
  const latestByCode = new Map();
  for (const row of rows) {
    if (!row || typeof row !== 'object') throw new Error('invalid_ecb_observation', { cause });
    const { date: day, base, quote: code, rate } = row;
    if (base !== 'EUR' || !isDate(day) || day < earliestDate || day > end || typeof code !== 'string') {
      throw new Error('invalid_ecb_observation', { cause });
    }
    if (!codes.includes(code)) continue;
    if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) {
      throw new Error('invalid_ecb_observation', { cause });
    }
    if (!observations.has(day)) observations.set(day, new Map());
    const rates = observations.get(day);
    if (rates.has(code)) throw new Error('duplicate_ecb_observation', { cause });
    rates.set(code, rate);
    if (!latestByCode.has(code) || day > latestByCode.get(code)) latestByCode.set(code, day);
  }
  let rateDate;
  for (const [day, rates] of observations) {
    if (rates.size === codes.length && (!rateDate || day > rateDate)) rateDate = day;
  }
  const commonCandidate = !rateDate && latestByCode.size === codes.length
    ? [...latestByCode.values()].sort()[0] : undefined;
  return { rateDate, rates: observations.get(rateDate), commonCandidate };
}

async function readObservationsWithFallback(codes, end, { allowFullHistory = false, requestedDate } = {}) {
  let primaryError;
  try {
    let sourceUrl = ecbUrl(codes, end);
    let { rateDate, rates } = await readObservations(sourceUrl, codes, end);
    if (!rateDate && allowFullHistory) {
      sourceUrl = ecbUrl(codes, end, false);
      ({ rateDate, rates } = await readObservations(sourceUrl, codes, end));
    }
    if (rateDate) return { sourceUrl, rateDate, rates };
  } catch (error) {
    primaryError = error;
  }
  let fallbackError;
  try {
    let sourceUrl = frankfurterUrl(codes, requestedDate);
    let { rateDate, rates, commonCandidate } = await readFrankfurterObservations(sourceUrl, codes, end);
    if (!rateDate && allowFullHistory && commonCandidate && commonCandidate < end) {
      sourceUrl = frankfurterUrl(codes, commonCandidate);
      ({ rateDate, rates } = await readFrankfurterObservations(sourceUrl, codes, commonCandidate));
    }
    if (rateDate) return { sourceUrl, rateDate, rates };
  } catch (error) {
    fallbackError = error;
  }
  throw primaryError ?? fallbackError ?? new Error('ecb_rate_unavailable');
}

async function readRate({ base, quote, amount, date }, today) {
  const codes = [...new Set([base, quote])].filter((code) => code !== 'EUR').sort();
  if (!codes.length) codes.push('USD');
  const end = date ?? today;
  const { sourceUrl, rateDate, rates } = await readObservationsWithFallback(codes, end, {
    allowFullHistory: true, requestedDate: date && date < today ? date : undefined,
  });
  const rate = (quote === 'EUR' ? 1 : rates.get(quote)) / (base === 'EUR' ? 1 : rates.get(base));
  if (!Number.isFinite(rate) || rate <= 0) throw new Error('invalid_ecb_rate');
  const converted = Number(amount) * rate;
  if (!Number.isFinite(converted) || converted <= 0) return fail('conversion_out_of_range', 400);
  return {
    base, quote, amount: Number(amount), rate, converted_amount: converted, requested_date: date ?? null,
    rate_date: rateDate, source_date: rateDate, source_retrieved_at: new Date().toISOString(), snapshot_date: today,
    source_url: sourceUrl, data_source: dataSource, data_license: dataLicense, data_license_url: licenseUrl,
    data_note: properties.data_note.const, amount_usd: fxRatePrice,
  };
}

async function readLatestRates(today) {
  const { sourceUrl, rateDate, rates } = await readObservationsWithFallback(latestCodes, today);
  return {
    base: 'EUR', rates: Object.fromEntries([...currencies].map((code) => [code, code === 'EUR' ? 1 : rates.get(code)])),
    rate_date: rateDate, source_date: rateDate, source_retrieved_at: new Date().toISOString(), snapshot_date: today,
    source_url: sourceUrl, data_source: dataSource, data_license: dataLicense, data_license_url: licenseUrl,
    data_note: latestProperties.data_note.const, amount_usd: fxRatePrice,
  };
}

const fail = (error, status, headers) => failure(error, status, null, headers, dataSource);
export const fxRateDescription = 'ECB reference rates for price conversion, invoicing and multi-currency pricing. Get the latest rates against EUR without parameters, or request a conversion. ' + freeData;
const terms = { amount: fxRatePrice, description: fxRateDescription,
  docsUrl: fxRateDocs, source: dataSource, discovery: fxRateDiscovery };

export async function handleFxRate(request, env) {
  if (request.method !== 'GET' && request.method !== 'POST') {
    const response = fail('method_not_allowed', 405, { Allow: 'GET, POST' });
    return request.method === 'HEAD' ? new Response(null, response) : response;
  }
  const today = new Date().toISOString().slice(0, 10);
  let query;
  try { query = parseFxRate(await readInput(request), today); }
  catch (error) { return fail(error.message, 400); }
  const result = async () => {
    try {
      return query ? await readRate(query, today) : await readLatestRates(today);
    } catch (error) {
      logRouteHealthFailure(request, query ? 'fx-rate:conversion' : 'fx-rate:latest', error);
      return fail({ message: 'source_unavailable', details: { charged: false, retry_after_seconds: Number(retryAfter) } },
        503, { 'Retry-After': retryAfter });
    }
  };
  return chargeForResult(request, env, { ...terms, scope: fxRatePath + ':' + new URLSearchParams(query),
    ...(query ? {} : { discovery: fxLatestDiscovery, exposeInputSchema: true }),
    deferLookup: true,
    checkLookup: async () => {
      if (!(request.headers.has('Authorization') || request.headers.has('Payment-Signature') ||
          request.headers.has('X-Payment')) || isRouteHealthProbe(request)) return;
      const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
      if (!(await env.UK_COMPANY_LOOKUPS.limit({ key: 'fx-rate:' + ip })).success) {
        return fail('fx_rate_rate_limited', 429, { 'Retry-After': '60' });
      }
    },
    result, free: false, recoverX402: true, replaySnapshot: today });
}
