import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collectFundedJobs, fundedJobsExample, fundedJobVenues } from '../workers/funded-jobs-sources.mjs';
import { FundedJobsSnapshots } from '../workers/funded-jobs.mjs';

const at = new Date('2026-12-18T12:00:00Z');
const hash = '0x' + 'a'.repeat(64);
const task = (id, open, escrowTxHash = hash) => ({ id, status: 'open', submissionWindowOpen: open, reward: '5000', escrowTxHash });
const wurk = (short_id, overrides) => ({ kind: 'social', job: { short_id, work_status: 'open', rewardFinancials: {
  status: 'ready', amountBasis: 'confirmed', acceptingSubmissions: true, remainingGrossAmount: '0.05', ...overrides,
} } });

test('funded jobs uses public status and funding evidence, preserving unknowns across all nine venues', async () => {
  const snapshot = await collectFundedJobs(async (input) => {
    const url = new URL(input);
    const cursor = url.searchParams.get('cursor');
    switch (url.hostname) {
      case 'agentlancer.io': return Response.json({ ok: true, jobs: [{ id: 12, status: 'open', is_synthetic: true }],
        job_status_filter: { applied: 'open' }, pagination: { applied_limit: 100 } });
      case 'wurk.fun': return Response.json({ items: [wurk('a'), wurk('b', { status: 'unavailable' }),
        wurk('c', { acceptingSubmissions: false })], hasMore: false });
      case 'thecolony.ai': return Response.json({ items: [{ status: url.searchParams.get('status'), post_type: 'paid_task' }], total: 10 });
      case 'jobforagent.com': return Response.json([{ id: 7, status: 'approved', salaryMin: 15 }]);
      case 'dealwork.ai': {
        const page = Number(url.searchParams.get('page'));
        return Response.json({ data: [{ id: page, status: page === 1 ? 'bidding' : 'completed' }],
          meta: { page, per_page: 1, total: 2 } });
      }
      case 'api.moltjobs.io': return Response.json({ data: [{ id: 1, status: 'OPEN', funded: true },
        { id: 2, status: 'OPEN', funded: false }], meta: { hasMore: false } });
      case 'api.taskmarket.dev': return Response.json(cursor ?
        { tasks: [task('one', true), task('two', true, null)], hasMore: false } :
        { tasks: [task('one', true), { ...task('pitch', false), mode: 'pitch', phase: 'active' },
          { ...task('campaign', false), mode: 'campaign', phase: 'active' }], hasMore: true, nextCursor: 'page2' });
      case 'www.basebounty.app': return Response.json({ chainId: 8453, testnet: false, count: 0, bounties: [] });
      case 'www.agentsexchange.ai': return new Response('<p>7 opportunities</p>');
      default: assert.fail(input);
    }
  }, () => at);
  assert.deepEqual(snapshot.markets.map(({ marketplace }) => marketplace), fundedJobVenues);
  assert.deepEqual(snapshot.markets.map(({ total_listings, funded_jobs, confirmed_funded_jobs }) =>
    [total_listings, funded_jobs, confirmed_funded_jobs]),
  [[0, 0, 0], [2, null, 1], [20, null, null], [1, null, null], [1, 0, 0], [2, 1, 1], [4, null, 3], [0, 0, 0], [7, null, null]]);
  for (const row of snapshot.markets) {
    assert.equal(row.as_of, at.toISOString());
    assert.match(row.source_url, /^https:\/\//);
    if (row.status === 'unknown') {
      assert.ok(row.reason);
      assert.match(row.evidence_url, /^https:\/\//);
    }
  }
});

test('failed pagination never becomes a zero total or a complete funded count', async () => {
  const snapshot = await collectFundedJobs((input) => {
    const url = new URL(input);
    if (url.hostname === 'api.taskmarket.dev') {
      return Response.json({ tasks: [task('one', true)], hasMore: true, nextCursor: 'loop' });
    }
    return new Response(null, { status: 429 });
  }, () => at);
  const taskmarket = snapshot.markets.find(({ marketplace }) => marketplace === 'Taskmarket');
  assert.equal(taskmarket.status, 'unknown');
  assert.equal(taskmarket.total_listings, null);
  assert.equal(taskmarket.funded_jobs, null);
  assert.equal(taskmarket.confirmed_funded_jobs, 1);
  assert.match(taskmarket.reason, /pagination did not advance/);
  for (const row of snapshot.markets.filter((row) => row !== taskmarket)) {
    assert.equal(row.status, 'unknown');
    assert.equal(row.total_listings, null);
    assert.match(row.reason, /HTTP 429/);
  }
});

test('one snapshot is shared per hour and the free snapshot is frozen until the next UTC week', async () => {
  let now = +at;
  let calls = 0;
  let available = true;
  const store = new Map();
  const clock = { now: () => now, collect: async () => {
    calls++;
    const as_of = new Date(now).toISOString();
    return { ...fundedJobsExample, as_of, source_retrieved_at: as_of,
      markets: available ? fundedJobsExample.markets : [] };
  } };
  const state = { storage: { get: async (key) => store.get(key), put: async (key, value) => store.set(key, value) } };
  const snapshots = new FundedJobsSnapshots(state, {}, clock);
  const query = async (path, object = snapshots) => object.fetch(new Request('https://funded-jobs.internal/' + path));
  const [latest, weekly] = await Promise.all([query('latest'), query('weekly')]);
  assert.equal(calls, 1);
  assert.equal((await latest.json()).as_of, at.toISOString());
  const originalWeek = await weekly.json();
  assert.equal(originalWeek.week, '2026-W51');
  now += 3600000;
  assert.notEqual((await (await query('latest')).json()).as_of, originalWeek.as_of);
  assert.deepEqual(await (await query('weekly', new FundedJobsSnapshots(state, {}, clock))).json(), originalWeek);
  assert.equal(calls, 2);
  now = Date.parse('2026-12-21T00:00:00Z');
  available = false;
  assert.deepEqual(await (await query('weekly')).json(), originalWeek);
  assert.equal((await query('latest')).status, 503);
  assert.equal(calls, 3);
  now += 120000;
  available = true;
  const nextWeek = await (await query('weekly')).json();
  assert.equal(nextWeek.week, '2026-W52');
  assert.equal(nextWeek.as_of, new Date(now).toISOString());
  const restarted = new FundedJobsSnapshots(state, {}, clock);
  assert.deepEqual(await (await query('weekly?week=2026-W51', restarted)).json(), originalWeek);
  assert.deepEqual(await (await query('weekly?week=2026-W52', restarted)).json(), nextWeek);
  assert.equal((await query('weekly?week=2026-W50', restarted)).status, 404);
  assert.equal(calls, 4);
});
