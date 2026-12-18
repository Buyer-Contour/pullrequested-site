import { collectFundedJobs, fundedJobsExample, fundedJobVenues } from './funded-jobs-sources.mjs';
import { nextLinksSchema } from './next-routes.mjs';
import { chargeForResult, failure } from './pay-per-call.mjs';
import { isoWeek } from './rival-changes.mjs';

export const fundedJobsPath = '/api/mpp/funded-jobs';
export const fundedJobsWeeklyPath = '/project-log/funded-jobs-weekly.json';
export const fundedJobsDocs = 'https://phantompipe.com/docs/#funded-jobs';
export const fundedJobsPrice = '0.006';
const description = 'Timestamped counts of open listings and funded jobs across nine agent marketplaces.';
const source = 'Public marketplace sources';
const hour = 3600000;
const uri = { type: 'string', format: 'uri' };
const dateTime = { type: 'string', format: 'date-time' };
const text = { type: 'string' };
const count = { type: 'integer', minimum: 0 };
const nullableCount = { anyOf: [count, { type: 'null' }] };
const object = (properties) => ({ type: 'object', properties, required: Object.keys(properties) });
const rowSchema = object({
  marketplace: { enum: fundedJobVenues }, as_of: dateTime, source_url: uri,
  status: { enum: ['counted', 'unknown'] }, total_listings: nullableCount, funded_jobs: nullableCount,
  confirmed_funded_jobs: nullableCount,
});
const output = object({
  as_of: dateTime, source_retrieved_at: dateTime, data_source: { const: source }, amount_usd: { const: fundedJobsPrice },
  markets: { type: 'array', minItems: fundedJobVenues.length, maxItems: fundedJobVenues.length, items: {
    ...rowSchema, properties: { ...rowSchema.properties, method: text, reason: text, evidence_url: uri },
    if: { properties: { status: { const: 'unknown' } } },
    then: { required: ['reason', 'evidence_url'], properties: { funded_jobs: { type: 'null' } } },
    else: { properties: { total_listings: count, funded_jobs: count, confirmed_funded_jobs: count } },
  } },
});

export const fundedJobsDiscovery = {
  queryParams: {}, querySchema: { ...object({}), additionalProperties: false },
  outputSchema: { ...output, properties: { ...output.properties, next: nextLinksSchema } },
  outputExample: { ...fundedJobsExample, amount_usd: fundedJobsPrice, next: [] },
};

const snapshotUrl = 'https://funded-jobs.internal';
function snapshotRequest(env, kind) {
  return env.FUNDED_JOBS_SNAPSHOTS?.getByName('marketplaces').fetch(snapshotUrl + '/' + kind);
}

export async function refreshFundedJobs(env) {
  const response = await snapshotRequest(env, 'latest');
  await response?.body?.cancel();
}

const fail = (error, status, headers) => failure(error, status, null, headers, source);
const unavailable = () => fail('marketplace_sources_unavailable', 503, { 'Retry-After': '120' });

export async function handleFundedJobs(request, env) {
  if (request.method !== 'GET') return fail('method_not_allowed', 405, { Allow: 'GET' });
  if (new URL(request.url).searchParams.size) return fail('unexpected_query_parameter', 400);
  return chargeForResult(request, env, {
    scope: fundedJobsPath, amount: fundedJobsPrice, source, description, docsUrl: fundedJobsDocs,
    discovery: fundedJobsDiscovery, allowPrepaid: false, perPayment: true,
    result: async () => {
      const response = await snapshotRequest(env, 'latest');
      return response?.ok ? { ...await response.json(), amount_usd: fundedJobsPrice } : unavailable();
    },
  });
}

export async function handleWeeklyFundedJobs(request, env) {
  if (!['GET', 'HEAD'].includes(request.method)) return fail('method_not_allowed', 405, { Allow: 'GET, HEAD' });
  const snapshot = await snapshotRequest(env, 'weekly');
  const response = snapshot?.ok ? new Response(snapshot.body, { headers: {
    'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'public, max-age=300',
  } }) : unavailable();
  if (request.method === 'GET') return response;
  await response.body?.cancel();
  return new Response(null, response);
}

export class FundedJobsSnapshots {
  constructor(state, _env, { collect = collectFundedJobs, now = Date.now } = {}) {
    this.storage = state.storage;
    this.collect = collect;
    this.now = now;
  }

  async refresh(saved, now) {
    await this.storage.put('last_attempt', now);
    const latest = await this.collect();
    if (!latest.markets.some(({ total_listings }) => total_listings !== null)) {
      console.warn('Funded jobs collection unavailable', latest.markets.map(({ marketplace, reason }) => [marketplace, reason]));
      return saved;
    }
    const week = isoWeek(latest.as_of);
    const weekly = saved?.weekly?.week === week ? saved.weekly : { week, ...latest };
    const snapshots = { latest, weekly };
    await this.storage.put('snapshots', snapshots);
    return snapshots;
  }

  async fetch(request) {
    const path = new URL(request.url).pathname;
    if (request.method !== 'GET' || !['/latest', '/weekly'].includes(path)) return new Response(null, { status: 404 });
    const now = this.now();
    const [saved, lastAttempt] = await Promise.all([this.storage.get('snapshots'), this.storage.get('last_attempt')]);
    let snapshots = saved;
    const needsRefresh = path === '/latest'
      ? !saved || Math.floor(Date.parse(saved.latest.as_of) / hour) < Math.floor(now / hour)
      : saved?.weekly?.week !== isoWeek(now);
    if (needsRefresh && (this.refreshing || lastAttempt === undefined || now - lastAttempt >= 120000)) {
      this.refreshing ??= this.refresh(saved, now).finally(() => { this.refreshing = undefined; });
      snapshots = await this.refreshing;
    }
    const answer = path === '/weekly' ? snapshots?.weekly : snapshots?.latest;
    if (!answer || (path === '/latest' && now - Date.parse(answer.as_of) >= 2 * hour)) {
      return new Response(null, { status: 503 });
    }
    return Response.json(answer);
  }
}
