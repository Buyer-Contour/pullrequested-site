import { collectFundedJobs, fundedJobsExample, fundedJobVenues } from './funded-jobs-sources.mjs';
import { nextLinksSchema } from './next-routes.mjs';
import { chargeForResult, failure } from './pay-per-call.mjs';
import { isoWeek } from './rival-changes.mjs';
import archivedWeek from './funded-jobs-2026-W51.json' with { type: 'json' };

export const fundedJobsPath = '/api/mpp/funded-jobs';
export const fundedJobsWeeklyPath = '/project-log/funded-jobs-weekly.json';
export const fundedJobsDiffPath = '/project-log/funded-jobs-diff.json';
export const fundedJobsDocs = 'https://phantompipe.com/docs/#funded-jobs';
export const fundedJobsPrice = '0.006';
const description = 'Timestamped counts of open listings and funded jobs across nine agent marketplaces.';
const source = 'Public marketplace sources';
const hour = 3600000;
const weekMs = 7 * 24 * hour;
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
const missingWeek = () => fail('weekly_snapshot_not_found', 404);
const validWeek = (week) => /^\d{4}-W(?:0[1-9]|[1-4]\d|5[0-3])$/.test(week) &&
  week <= isoWeek(week.slice(0, 4) + '-12-28T00:00:00Z');
const weeklyHeaders = {
  'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*',
  'Cache-Control': 'public, max-age=300',
};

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

function readWeekly(env, week) {
  return snapshotRequest(env, week ? 'weekly?week=' + week : 'weekly');
}

function weeklyError(snapshot) {
  return snapshot?.status === 404 ? missingWeek() : unavailable();
}

function diffMarkets(before, after) {
  const previous = new Map(before.markets.map((row) => [row.marketplace, row]));
  const evidence = (row) => ({ reason: row.reason, evidence_url: row.evidence_url ?? row.source_url });
  const subtract = (from, to) => from === null || to === null ? null : to - from;
  return after.markets.map((to) => {
    const from = previous.get(to.marketplace);
    return {
      marketplace: to.marketplace,
      total_listings_delta: subtract(from.total_listings, to.total_listings),
      funded_jobs_delta: subtract(from.funded_jobs, to.funded_jobs),
      confirmed_funded_jobs_delta: subtract(from.confirmed_funded_jobs, to.confirmed_funded_jobs),
      ...(from.funded_jobs === null || to.funded_jobs === null ? { funding_unknown: {
        ...(from.funded_jobs === null && { from: evidence(from) }),
        ...(to.funded_jobs === null && { to: evidence(to) }),
      } } : {}),
    };
  });
}

async function weeklyResult(request, env, diff) {
  if (!['GET', 'HEAD'].includes(request.method)) return fail('method_not_allowed', 405, { Allow: 'GET, HEAD' });
  const params = new URL(request.url).searchParams;
  const week = params.get('week');
  if (params.size && (params.size !== 1 || !week || !validWeek(week))) return fail('invalid_week', 400);
  const snapshot = await readWeekly(env, week);
  if (!snapshot?.ok) return weeklyError(snapshot);
  if (!diff) return new Response(snapshot.body, { headers: weeklyHeaders });
  const after = await snapshot.json();
  const previous = await readWeekly(env, isoWeek(Date.parse(after.as_of) - weekMs));
  if (!previous?.ok) return weeklyError(previous);
  const before = await previous.json();
  const period = ({ week, as_of }) => ({ week, as_of });
  return Response.json({
    from: period(before), to: period(after),
    method: 'Later snapshot minus earlier snapshot. Only aggregate counts were stored; individual jobs opening or closing cannot be identified. Confirmed counts can be lower bounds.',
    markets: diffMarkets(before, after),
  }, { headers: weeklyHeaders });
}

async function handleWeekly(request, env, diff) {
  const response = await weeklyResult(request, env, diff);
  if (request.method === 'GET') return response;
  if (request.method !== 'HEAD') return response;
  await response.body?.cancel();
  return new Response(null, response);
}

export const handleWeeklyFundedJobs = (request, env) => handleWeekly(request, env, false);
export const handleFundedJobsDiff = (request, env) => handleWeekly(request, env, true);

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
    if (saved?.weekly && saved.weekly.week !== week) {
      await this.storage.put('weekly:' + saved.weekly.week, saved.weekly);
    }
    const snapshots = { latest, weekly };
    await this.storage.put('snapshots', snapshots);
    return snapshots;
  }

  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (request.method !== 'GET' || !['/latest', '/weekly'].includes(path)) return new Response(null, { status: 404 });
    const week = path === '/weekly' && url.searchParams.get('week');
    if (week) {
      const [saved, stored] = await Promise.all([this.storage.get('snapshots'), this.storage.get('weekly:' + week)]);
      const snapshot = stored ?? (saved?.weekly?.week === week ? saved.weekly : undefined) ??
        (archivedWeek.week === week ? archivedWeek : undefined);
      return snapshot ? Response.json(snapshot) : new Response(null, { status: 404 });
    }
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
