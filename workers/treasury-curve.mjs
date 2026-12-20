import { nextLinksSchema } from './next-routes.mjs';
import { chargeForResult, failure, isRouteHealthProbe, logRouteHealthFailure } from './pay-per-call.mjs';

export const treasuryCurvePath = '/api/mpp/treasury-curve';
export const treasuryCurveDocs = 'https://phantompipe.com/docs/#treasury-curve';
export const treasuryCurvePrice = '0.0015';
export const treasuryCurveDescription = 'Read the latest published U.S. Treasury daily par yields and the 10-year minus 2-year spread.';
export const treasuryCurveSource = 'https://home.treasury.gov/resource-center/data-chart-center/interest-rates';
const source = 'U.S. Department of the Treasury';
const columns = { '1m': '1 Mo', '6w': '1.5 Month', '2m': '2 Mo', '3m': '3 Mo', '4m': '4 Mo', '6m': '6 Mo',
  '1y': '1 Yr', '2y': '2 Yr', '3y': '3 Yr', '5y': '5 Yr', '7y': '7 Yr', '10y': '10 Yr', '20y': '20 Yr', '30y': '30 Yr' };
const yields = { type: 'object', required: Object.keys(columns), properties: Object.fromEntries(
  Object.keys(columns).map((tenor) => [tenor, { type: ['number', 'null'] }])) };
const properties = {
  curve_date: { type: 'string', format: 'date' }, yields_pct: yields, spread_10y_2y_bps: { type: 'integer' },
  upstream_source: { const: treasuryCurveSource }, source_retrieved_at: { type: 'string', format: 'date-time' },
  amount_usd: { const: treasuryCurvePrice },
};
export const treasuryCurveDiscovery = {
  queryParams: {},
  querySchema: { type: 'object', additionalProperties: false, properties: {}, required: [] },
  outputSchema: { type: 'object', required: Object.keys(properties), properties: { ...properties, next: nextLinksSchema } },
  outputExample: {
    curve_date: '2026-12-18',
    yields_pct: { '1m': 4.31, '6w': 4.35, '2m': 4.44, '3m': 4.42, '4m': 4.52, '6m': 4.61,
      '1y': 4.74, '2y': 4.81, '3y': 4.82, '5y': 4.82, '7y': 4.88, '10y': 4.98, '20y': 5.41, '30y': 5.37 },
    spread_10y_2y_bps: 17, upstream_source: treasuryCurveSource,
    source_retrieved_at: '2026-12-20T14:00:00.000Z', amount_usd: treasuryCurvePrice, next: [],
  },
};

async function readYear(year, today, allowMissing = false) {
  const url = treasuryCurveSource + '/daily-treasury-rates.csv/' + year +
    '/all?type=daily_treasury_yield_curve&field_tdr_date_value=' + year + '&_format=csv';
  const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(5000) });
  if (response.status === 404 && allowMissing) return null;
  if (!response.ok) throw new Error('upstream_http_error', { cause: { upstreamStatus: response.status } });
  const [header, ...rows] = (await response.text()).trim().split(/\r?\n/);
  const fields = header.split(',').map((field) => field.replace(/^"|"$/g, ''));
  const dates = fields.indexOf('Date');
  const indices = Object.entries(columns).map(([tenor, label]) => [tenor, fields.indexOf(label)]);
  if (dates < 0 || indices.some(([, index]) => index < 0)) throw new Error('invalid_treasury_csv');
  let latest;
  for (const row of rows) {
    const cells = row.split(',');
    const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(cells[dates]);
    if (!match || match[3] !== String(year)) continue;
    const date = `${match[3]}-${match[1]}-${match[2]}`;
    const midnight = Date.parse(date);
    if (!Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0, 10) !== date ||
        date > today || (latest && date <= latest.date)) continue;
    latest = { date, cells };
  }
  if (!latest) {
    if (rows.length) throw new Error('invalid_treasury_csv');
    return null;
  }
  const rates = Object.fromEntries(indices.map(([tenor, index]) => {
    const cell = latest.cells[index]?.trim();
    if (cell === '' || cell === 'N/A') return [tenor, null];
    if (!/^-?\d{1,3}(?:\.\d{1,2})?$/.test(cell ?? '')) throw new Error('invalid_treasury_csv');
    return [tenor, Number(cell)];
  }));
  if (rates['2y'] === null || rates['10y'] === null) throw new Error('invalid_treasury_csv');
  return { curve_date: latest.date, yields_pct: rates, spread_10y_2y_bps: Math.round((rates['10y'] - rates['2y']) * 100) };
}

const fail = (error, status, headers) => failure(error, status, null, headers, source);

export async function handleTreasuryCurve(request, env) {
  if (request.method !== 'GET') {
    const response = fail('method_not_allowed', 405, { Allow: 'GET' });
    return request.method === 'HEAD' ? new Response(null, response) : response;
  }
  if (new URL(request.url).searchParams.size) return fail('invalid_query', 400);
  return chargeForResult(request, env, {
    amount: treasuryCurvePrice, description: treasuryCurveDescription, docsUrl: treasuryCurveDocs,
    source, discovery: treasuryCurveDiscovery, scope: treasuryCurvePath + ':latest',
    free: false, allowPrepaid: false, perPayment: true, deferLookup: true,
    checkLookup: async () => {
      if (isRouteHealthProbe(request) || !['Authorization', 'Payment-Signature', 'X-Payment'].some((header) => request.headers.has(header))) return;
      const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
      if (!(await env.UK_COMPANY_LOOKUPS.limit({ key: 'treasury-curve:' + ip })).success) {
        return fail('treasury_curve_rate_limited', 429, { 'Retry-After': '60' });
      }
    },
    result: async (now) => {
      const today = new Date(now).toISOString().slice(0, 10);
      const year = Number(today.slice(0, 4));
      try {
        const january = today.slice(5, 7) === '01';
        const curve = await readYear(year, today, january) ?? (january && await readYear(year - 1, today));
        if (!curve) throw new Error('invalid_treasury_csv');
        return { ...curve, upstream_source: treasuryCurveSource, source_retrieved_at: new Date().toISOString(), amount_usd: treasuryCurvePrice };
      } catch (error) {
        logRouteHealthFailure(request, new URL(treasuryCurveSource).hostname, error);
        return fail({ message: 'source_unavailable', details: { charged: false, retry_after_seconds: 30 } },
          503, { 'Retry-After': '30' });
      }
    },
  });
}
