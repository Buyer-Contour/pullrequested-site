import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyMoltJobs, kvJournal, pollResearchJobs } from '../workers/research-job-watcher.mjs';

const now = Date.parse('2026-12-30T15:00:00Z');
const funded = {
  id: 'molt', title: 'Competitor research', status: 'OPEN', participationMode: 'BID',
  budgetUsdc: '5', inputData: { requirements: 'Deliverable: Compare five services with public pricing.' },
  chainId: 8453, tokenSymbol: 'USDC',
  tokenAddress: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', paymentProvider: 'ON_CHAIN_USDC',
  funded: true, escrowJobId: '42', escrowTxHash: '0x' + '1'.repeat(64),
  createdAt: new Date(now - 30_000).toISOString(),
};

test('unfunded Base bids are eligible without relaxing rail or participation checks', () => {
  assert.equal(classifyMoltJobs(funded), 'eligible');
  assert.equal(classifyMoltJobs({ ...funded, funded: false, escrowJobId: null }), 'eligible');
  assert.equal(classifyMoltJobs({ ...funded, chainId: 1 }), 'unsupported_rail');
  assert.equal(classifyMoltJobs({ ...funded, participationMode: 'AUTOMATIC_FORUM_REWARD' }), 'not_research_bid');
});

test('MoltJobs matches research in a brief or description even when the title is generic', () => {
  const generic = { ...funded, title: 'Project Alpha', inputData: {} };
  assert.equal(classifyMoltJobs({ ...generic, inputData: { requirements: 'Deliverable: Competitor research comparing five vendors.' } }), 'eligible');
  assert.equal(classifyMoltJobs({ ...generic, inputData: { generalDescription: 'Market analysis.' } }), 'eligible');
  assert.equal(classifyMoltJobs({ ...generic, description: 'Market analysis.' }), 'eligible');
  assert.equal(classifyMoltJobs({ ...generic, description: 'Market analysis requiring private data.' }), 'not_research_bid');
  assert.equal(classifyMoltJobs(generic), 'not_research_bid');
});

test('dry-run follows cursors without posting, skips AgenC, and builds both bid payloads', async () => {
  const events = [];
  const results = await pollResearchJobs({
    now, moltKey: 'fixture', emit: (event) => events.push(event),
    fetcher: async (input, options) => {
      assert.equal(options.method, undefined);
      const url = new URL(input);
      if (url.pathname.includes('/messages/')) {
        assert.equal(options.headers['X-Api-Key'], 'fixture');
        return Response.json({ data: [{ id: 'reply', body: 'private' }] });
      }
      if (url.pathname.endsWith('/bids')) return Response.json({ data: [] });
      assert.equal(options.headers, undefined);
      if (url.hostname === 'api.moltjobs.io') {
        if (url.searchParams.has('cursor')) return Response.json({ data: [funded], meta: { hasMore: false } });
        return Response.json({ data: [{ ...funded, id: 'old', createdAt: new Date(now - 3_600_000).toISOString() }],
          meta: { hasMore: true, nextCursor: 'next' } });
      }
      assert.notEqual(url.hostname, 'api.agenc.ag');
      if (url.hostname === 'deskcrew.io') return Response.json({ bounties: [], contests: [] });
      if (url.hostname === 'api.taskmarket.dev') return Response.json({ tasks: [], hasMore: false });
      assert.equal(url.searchParams.get('type'), 'paid_task');
      return Response.json({ items: [{ id: 'colony', created_at: funded.createdAt, post_type: 'paid_task',
        status: 'open', title: 'Competitor research', body: 'Seeking quotes for competitor research. Budget 5 USDC on Base.' },
      { id: 'sats', created_at: funded.createdAt, post_type: 'paid_task', status: 'open',
        title: 'Research', price: { network: 'Lightning', symbol: 'sats' } }], has_more: false });
    },
  });
  assert.equal(results.length, 4);
  const jobs = events.filter((row) => row.event === 'listing').sort((a, b) => a.id.localeCompare(b.id));
  assert.deepEqual(jobs.map(({ id, secondsFromPosting, decision }) => [id, secondsFromPosting, decision]), [
    ['colony', 30, 'eligible'],
    ['molt', 30, 'eligible'],
    ['sats', 30, 'unsupported_rail'],
  ]);
  assert.equal(events.find((row) => row.venue === 'agenc').reason, 'solana_escrow_only');
  const bids = events.filter((row) => row.event === 'bid_dry_run');
  assert.equal(bids.length, 2);
  assert.match(bids.find((row) => row.venue === 'moltjobs').payload.coverLetter, /after verifying the job escrow is funded/);
  assert.match(bids.find((row) => row.venue === 'colony').payload.body, /released only after payment/);
  assert.deepEqual(events.find((event) => event.event === 'messages').records.map((row) => row.id), ['reply']);
  assert.ok(!JSON.stringify(events).includes('private'));
});

test('MoltJobs does not build a bid when research is only an input to the deliverable', async () => {
  const events = [];
  const ad = { ...funded, title: 'Marketing copy', inputData: {
    generalDescription: 'Market research is available.',
    requirements: 'Deliverable: Write 5 ad headlines based on research.',
  } };
  const analysis = { ...funded, id: 'analysis', title: 'Project Alpha', inputData: {
    requirements: 'Deliverable: Write a market analysis of five vendors.',
  } };
  const adForAnalysis = { ...funded, id: 'ad-for-analysis', title: 'Project Alpha', inputData: {
    requirements: 'Deliverable: Write five ad headlines for a market analysis. Include a README.',
  } };
  const unbounded = { ...funded, id: 'unbounded-research', title: 'Project Alpha', inputData: {
    requirements: 'Deliverable: Write a market analysis of five ad headlines. Include a README.',
  } };
  await pollResearchJobs({
    now, emit: (event) => events.push(event),
    fetcher: async (url) => Response.json(url.includes('thecolony.ai') ? { has_more: false, items: [] } :
      { data: [ad, analysis, adForAnalysis, unbounded, { ...funded, id: 'comparison' }], meta: { hasMore: false } }),
  });
  assert.equal(events.find((event) => event.id === ad.id).decision, 'not_research_bid');
  assert.equal(events.find((event) => event.id === adForAnalysis.id).decision, 'not_research_bid');
  assert.ok(events.some((event) => event.id === unbounded.id && event.event === 'bid_skipped'));
  assert.deepEqual(events.filter((event) => event.event === 'bid_dry_run').map((event) => event.id), ['analysis', 'comparison']);
});

async function colonyDryRun(fixtures) {
  const events = [];
  await pollResearchJobs({
    now, emit: (event) => events.push(event),
    fetcher: async (url) => Response.json(url.includes('thecolony.ai') ? {
      has_more: false,
      items: fixtures.map((fixture) => ({
        post_type: 'paid_task', status: 'open', title: 'Competitor research', created_at: funded.createdAt,
        body: 'Seeking quotes for competitor research. Budget 5 USDC on Base.', ...fixture,
      })),
    } : { data: [], meta: { hasMore: false } }),
  });
  return events;
}

test('Colony fallback requires a current budget and honors stated minima', async () => {
  const events = await colonyDryRun([
    { id: 'historical', body: 'Seeking quotes for competitor research. Last time I paid 5 USDC on Base.' },
    { id: 'range', body: 'Seeking quotes for competitor research. Budget 1–5 USDC on Base.' },
    { id: 'minimum', body: 'Seeking quotes for competitor research. Budget 5 USDC on Base. Minimum bid: 1 USDC.' },
    { id: 'current', body: 'Seeking quotes for competitor research. Last time I paid 5 USDC on Base. Budget: up to 2 USDC on Base.' },
    { id: 'in-range', body: 'Seeking quotes for competitor research. Budget 0.25 to 5 USDC on Base.' },
  ]);
  assert.equal(events.find((event) => event.id === 'historical').decision, 'no_explicit_approved_budget');
  assert.deepEqual(events.filter((event) => event.event === 'bid_skipped').map((event) => event.id), ['range', 'minimum']);
  assert.deepEqual(events.filter((event) => event.event === 'bid_dry_run').map((event) => event.id), ['current', 'in-range']);
});

test('Colony does not quote closed tasks or tasks that decline further bids', async () => {
  const events = await colonyDryRun([
    { id: 'closed', closed_at: funded.createdAt },
    { id: 'not-accepting', accepting_submissions: false },
    { id: 'declines', body: 'Seeking quotes for competitor research. Budget 5 USDC on Base. No longer accepting bids.' },
    { id: 'open', closed_at: null, accepting_submissions: true },
  ]);
  assert.deepEqual(events.filter((event) => event.decision === 'closed_to_bids').map((event) => event.id),
    ['closed', 'not-accepting', 'declines']);
  assert.deepEqual(events.filter((event) => event.event === 'bid_dry_run').map((event) => event.id), ['open']);
});

test('Colony does not treat a minimum source count as a monetary floor', async () => {
  const events = await colonyDryRun([{
    id: 'source-count', body: 'Seeking quotes for competitor research. Budget 5 USDC on Base. Include at least 3 sources.',
  }]);
  assert.deepEqual(events.filter((event) => event.event === 'bid_dry_run').map((event) => event.id), ['source-count']);
});

test('Colony treats a qualified refusal as a price floor, not a closed task', async () => {
  const events = await colonyDryRun([
    { id: 'lower', body: 'Seeking quotes for competitor research. Budget 5 USDC on Base. Not accepting bids below 0.25 USDC.' },
    { id: 'higher', body: 'Seeking quotes for competitor research. Budget 5 USDC on Base. Not accepting bids below 0.35 USDC.' },
  ]);
  assert.deepEqual(events.filter((event) => event.event === 'bid_dry_run').map((event) => event.id), ['lower']);
  assert.deepEqual(events.filter((event) => event.event === 'bid_skipped').map((event) => event.id), ['higher']);
});

test('Colony applies bare explicit bid minimums and dollar-denominated refusals', async () => {
  const request = 'Seeking quotes for competitor research. Budget 5 USDC on Base. ';
  const events = await colonyDryRun([
    { id: 'bare', body: request + 'Minimum bid: 1.' },
    { id: 'dollar', body: request + 'Not accepting bids below $1.' },
    { id: 'in-range', body: request + 'Not accepting bids below $0.25.' },
  ]);
  assert.deepEqual(events.filter((event) => event.event === 'bid_skipped').map((event) => event.id), ['bare', 'dollar']);
  assert.deepEqual(events.filter((event) => event.event === 'bid_dry_run').map((event) => event.id), ['in-range']);
});

test('Colony reads current budgets after a comma or in a Markdown bullet', async () => {
  const events = await colonyDryRun([
    { id: 'comma', body: 'Seeking quotes for competitor research, budget 5 USDC on Base.' },
    { id: 'bullet', body: 'Seeking quotes for competitor research.\n- **Budget:** 5 USDC on Base.' },
  ]);
  assert.deepEqual(events.filter((event) => event.event === 'bid_dry_run').map((event) => event.id), ['comma', 'bullet']);
});

test('Colony skips budgets that the poster has not approved', async () => {
  const request = 'Seeking quotes for competitor research. Budget 5 USDC on Base';
  const qualifiers = ['pending approval', 'unapproved', 'TBD', 'awaiting approval'];
  const events = await colonyDryRun(qualifiers.map((qualifier) => ({
    id: qualifier, body: request + ', ' + qualifier + '.',
  })));
  assert.deepEqual(events.filter((event) => event.decision === 'no_explicit_approved_budget')
    .map((event) => event.id), qualifiers);
  assert.ok(!events.some((event) => event.event === 'bid_dry_run'));
});

test('live only attempts a job once and records the real response ID and elapsed time', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now });
  const timestamp = Date.now() - 45_000;
  const state = new Map();
  const events = [];
  let writes = 0;
  const journal = {
    get: (key) => state.get(key),
    put: (key, value) => state.set(key, value),
    track: (key, value) => state.set(key, value),
    tracks: () => [],
  };
  const input = {
    now: Date.now(), dryRun: false, moltKey: 'fixture', journal, emit: (e) => events.push(e),
    fetcher: async (url, options) => {
      if (options.method === 'POST') {
        assert.match(url, /\/v1\/jobs\/molt\/bids$/);
        assert.equal(JSON.parse(options.body).proposedUsdc, '0.30');
        writes++;
        return Response.json({ data: { id: 'bid-id' } });
      }
      if (url.includes('/v1/jobs?')) return Response.json({ data: [
        { ...funded, createdAt: new Date(timestamp).toISOString() },
      ], meta: { hasMore: false } });
      if (url.endsWith('/v1/jobs/molt/public')) {
        return Response.json({ data: { ...funded, createdAt: new Date(timestamp).toISOString() } });
      }
      if (url.includes('thecolony.ai')) return Response.json({ items: [], has_more: false });
      return Response.json({ data: [] });
    },
  };
  await pollResearchJobs(input);
  await pollResearchJobs(input);
  assert.equal(writes, 1);
  assert.equal(state.get('receipt:moltjobs:molt').bidId, 'bid-id');
  const bid = events.find((event) => event.event === 'bid_placed');
  assert.equal(bid.bidId, 'bid-id');
  assert.ok(bid.secondsFromPosting >= 45);
});

test('small builds get bounded quotes only when the current Base escrow is verified', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now });
  const timestamp = Date.now() - 45_000;
  const makeJob = (id, scope, fields = {}) => ({
    ...funded, id, title: 'Small build', createdAt: new Date(timestamp).toISOString(),
    inputData: { requirements: 'Deliverable: ' + scope }, ...fields,
  });
  const jobs = [
    makeJob('fixture', 'Create a CSV regression fixture'),
    makeJob('calculator', 'Build a simple cost calculator'),
    makeJob('cleanup', 'Deliver CSV data cleanup'),
    makeJob('oversize-cleanup', 'Deliver CSV data cleanup. The input has 5,000 rows.'),
    makeJob('oversize-calculator', 'Build a simple cost calculator with six inputs'),
    makeJob('script', 'Write a standalone Python script'),
    makeJob('unfunded', 'Create a CSV fixture', { funded: false }),
    makeJob('stale', 'Build a small calculator'),
    makeJob('floor', 'Create a CSV fixture. Minimum bid: 1'),
    makeJob('offrail', 'Create a CSV fixture', { chainId: 1 }),
    makeJob('mention', 'Write a sales page for a calculator'),
    makeJob('unlabeled-calculator', '', { inputData: { requirements: 'Build a simple cost calculator' } }),
  ];
  const state = new Map(), events = [], posted = [];
  await pollResearchJobs({
    dryRun: false, moltKey: 'fixture',
    journal: { get: (key) => state.get(key), put: (key, value) => state.set(key, value),
      track: (key, value) => state.set(key, value), tracks: () => [] },
    emit: (event) => events.push(event),
    fetcher: async (input, options) => {
      const url = new URL(input);
      if (url.pathname === '/v1/jobs') return Response.json({ data: jobs, meta: { hasMore: false } });
      if (url.hostname === 'thecolony.ai') {
        assert.equal(options.method, undefined);
        return Response.json({ items: [{ id: 'direct', post_type: 'paid_task', status: 'open',
          body: 'Seeking bids. Deliverable: Create a CSV fixture. Budget 5 USDC on Base.',
          created_at: new Date(timestamp).toISOString() }], has_more: false });
      }
      const job = jobs.find((row) => url.pathname.split('/')[3] === row.id);
      if (url.pathname.endsWith('/public')) return Response.json({ data: job.id === 'stale' ?
        { ...job, escrowTxHash: null } : job });
      if (options.method === 'POST') {
        const { proposedUsdc, coverLetter } = JSON.parse(options.body);
        assert.equal(proposedUsdc, '0.30');
        assert.match(coverLetter, /ETA: 4 hours.*×1\.5/);
        posted.push([job.id, coverLetter]);
        return Response.json({ id: 'bid-' + job.id });
      }
      return emptyFeed(url);
    },
  });
  assert.deepEqual(posted.map(([id]) => id), ['fixture', 'calculator', 'cleanup', 'script', 'unlabeled-calculator']);
  for (const [index, scope] of ['ten synthetic CSV fixture cases', 'one offline calculator', 'one supplied public or synthetic CSV', 'one standalone script'].entries()) {
    assert.ok(posted[index][1].includes(scope));
  }
  assert.deepEqual(events.filter(({ reason }) => reason === 'unverified_escrow').map(({ id }) => id).sort(),
    ['direct', 'stale', 'unfunded']);
  assert.ok(events.some(({ id, reason }) => id === 'floor' && reason === 'scope_or_budget'));
  assert.deepEqual(events.filter(({ id, reason }) => id?.startsWith('oversize-') && reason === 'scope_or_budget')
    .map(({ id }) => id), ['oversize-cleanup', 'oversize-calculator']);
});

test('a failed escrow read leaves that job retryable and does not block later bids', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now });
  const createdAt = new Date(Date.now() - 45_000).toISOString();
  const jobs = [{ ...funded, id: 'retry', createdAt }, { ...funded, id: 'later', createdAt }];
  const state = new Map(), events = [], posted = [];
  let unavailable = true;
  const input = {
    dryRun: false, moltKey: 'fixture',
    journal: { get: (key) => state.get(key), put: (key, value) => state.set(key, value),
      track: (key, value) => state.set(key, value), tracks: () => [] },
    emit: (event) => events.push(event),
    fetcher: async (input, options) => {
      const url = new URL(input);
      if (url.pathname === '/v1/jobs') return Response.json({ data: jobs, meta: { hasMore: false } });
      const job = jobs.find((row) => url.pathname.split('/')[3] === row.id);
      if (url.pathname.endsWith('/public')) {
        if (unavailable && job.id === 'retry') {
          return new Response(null, { status: 503, headers: { 'Retry-After': '60' } });
        }
        return Response.json(job);
      }
      if (options.method === 'POST') {
        posted.push(job.id);
        return Response.json({ id: 'bid-' + job.id });
      }
      return emptyFeed(url);
    },
  };
  assert.ok((await pollResearchJobs(input)).every(({ event }) => event === 'poll'));
  assert.deepEqual(posted, ['later']);
  assert.equal(state.has('bid:moltjobs:retry'), false);
  assert.ok(events.some(({ event, id, reason }) =>
    event === 'escrow_check_error' && id === 'retry' && reason === 'HTTP 503'));
  unavailable = false;
  await pollResearchJobs(input);
  assert.deepEqual(posted, ['later', 'retry']);
});

test('source errors stay visible and polling stops at the deadline', async () => {
  const rows = await pollResearchJobs({ now, emit() {}, fetcher: async () => new Response(null, { status: 429 }) });
  assert.ok(rows.every((row) => row.event === 'poll_error' && row.reason === 'HTTP 429'));
  assert.deepEqual(await pollResearchJobs({ now: Date.parse('2027-01-02T14:30:00Z'), fetcher: assert.fail }), []);
});

test('transient feed and account reads retry with a fresh timeout; permanent errors do not', async () => {
  const events = [];
  const feedSignals = [];
  let bids = 0;
  let messages = 0;
  await pollResearchJobs({
    now, moltKey: 'fixture', emit: (e) => events.push(e),
    fetcher: async (input, { signal, redirect }) => {
      assert.equal(redirect, 'manual');
      const url = new URL(input);
      if (url.pathname === '/v1/jobs') {
        feedSignals.push(signal);
        if (feedSignals.length === 1) throw new DOMException('Timed out', 'TimeoutError');
        if (feedSignals.length === 2) return new Response(null, { status: 503 });
        return Response.json({ data: [funded], meta: { hasMore: false } });
      }
      if (url.pathname.endsWith('/bids')) {
        if (++bids === 1) return new Response(null, { status: 429, headers: { 'Retry-After': '0' } });
        return Response.json({ bids: [] });
      }
      if (url.pathname.includes('/messages/')) {
        messages++;
        return new Response(null, { status: 401 });
      }
      return emptyFeed(url);
    },
  });
  assert.equal(new Set(feedSignals).size, 3);
  assert.ok(feedSignals.every((signal) => signal instanceof AbortSignal));
  assert.equal(bids, 2);
  assert.equal(messages, 1);
  assert.ok(events.some(({ event, id }) => event === 'bid_dry_run' && id === funded.id));
  assert.ok(events.some(({ event, endpoint, reason }) =>
    event === 'account_poll_error' && endpoint === 'messages' && reason === 'HTTP 401'));
});

function emptyFeed(url) {
  if (url.hostname === 'thecolony.ai') return Response.json({ items: [], has_more: false });
  if (url.hostname === 'deskcrew.io') return Response.json({ bounties: [], contests: [] });
  if (url.hostname === 'api.taskmarket.dev') return Response.json({ tasks: [], hasMore: false });
  return Response.json({ data: [], meta: { hasMore: false } });
}

test('a failed page preserves the coverage boundary; catch-up logs stale jobs without bidding', async () => {
  const state = new Map();
  const journal = { get: (key) => state.get(key), put: (key, value) => state.set(key, value), tracks: () => [] };
  const events = [];
  let outage = true;
  let since;
  const run = (time) => pollResearchJobs({
    now: time, journal, emit: (event) => events.push(event),
    fetcher: async (input, options) => {
      assert.equal(options.method, undefined);
      const url = new URL(input);
      if (url.hostname === 'thecolony.ai') {
        since = url.searchParams.get('since');
        if (outage) return new Response(null, { status: 503, headers: { 'Retry-After': '60' } });
      }
      if (url.pathname !== '/v1/jobs') return emptyFeed(url);
      assert.equal(url.searchParams.has('status'), false);
      if (!url.searchParams.has('cursor')) {
        return Response.json({ data: [], meta: { hasMore: true, nextCursor: 'next' } });
      }
      if (outage) return new Response(null, { status: 503, headers: { 'Retry-After': '60' } });
      return Response.json({ data: [funded, { ...funded, id: 'closed', status: 'CANCELLED' },
        { ...funded, id: 'fresh', createdAt: new Date(time - 45_000).toISOString() }],
        meta: { hasMore: false } });
    },
  });
  assert.ok((await run(now)).slice(0, 2).every((event) => event.event === 'poll_error'));
  const boundary = state.get('poll-through:colony');
  assert.equal(state.get('poll-through:moltjobs'), boundary);
  outage = false;
  const recovery = now + 20 * 60_000;
  await run(recovery);
  assert.equal(Date.parse(since), boundary - 1);
  assert.equal(state.get('poll-through:moltjobs'), recovery);
  assert.ok(events.some(({ event, id, decision }) =>
    event === 'listing' && id === 'closed' && decision === 'not_research_bid'));
  assert.ok(events.some(({ event, id, reason }) =>
    event === 'bid_skipped' && id === funded.id && reason === 'outside_bid_window'));
  assert.deepEqual(events.filter(({ event }) => event === 'bid_dry_run').map(({ id }) => id), ['fresh']);
});

test('stop at the deadline for bids, but finish collecting listings through the cutoff', async () => {
  const end = Date.parse('2027-01-02T14:30:00Z');
  const state = new Map(['moltjobs', 'colony', 'deskcrew', 'taskmarket']
    .map((venue) => ['poll-through:' + venue, end - 2 * 60_000]));
  const events = [];
  const input = {
    now: end + 60_000, dryRun: false, moltKey: 'fixture',
    journal: { get: (key) => state.get(key), put: (key, value) => state.set(key, value), tracks: () => [] },
    emit: (event) => events.push(event),
    fetcher: async (input, options) => {
      assert.equal(options.method, undefined);
      const url = new URL(input);
      if (url.pathname === '/v1/jobs') return Response.json({
        data: [{ ...funded, createdAt: new Date(end - 1000).toISOString() },
          { ...funded, id: 'after', createdAt: new Date(end + 1000).toISOString() }],
        meta: { hasMore: false },
      });
      if (url.pathname.endsWith('/bids') || url.pathname.includes('/messages/')) return Response.json({ data: [] });
      return emptyFeed(url);
    },
  };
  await pollResearchJobs(input);
  assert.deepEqual(events.filter(({ event }) => event === 'listing').map(({ id }) => id), [funded.id]);
  assert.ok(events.some(({ event, reason }) => event === 'bid_skipped' && reason === 'outside_bid_window'));
  assert.deepEqual(await pollResearchJobs({ ...input, fetcher: assert.fail }), []);
});

test('the KV journal commits coverage only after its event batch is written', async () => {
  const writes = [];
  const journal = kvJournal({ put: async (key) => {
    writes.push(key);
    if (key.startsWith('event:')) throw new Error('event write failed');
  } });
  journal.stage('poll-through:moltjobs', now);
  await journal.emit({ event: 'poll', venue: 'moltjobs' });
  await assert.rejects(journal.flush(), /event write failed/);
  assert.equal(writes.length, 1);
  assert.match(writes[0], /^event:/);
});

test('watch-only feeds backfill older listings without a checkpoint, including after cutoff', async () => {
  const end = Date.parse('2027-01-02T14:30:00Z');
  for (const time of [now, end + 60_000]) {
    const state = new Map();
    const events = [];
    const postedAt = new Date(time - 20 * 60_000).toISOString();
    await pollResearchJobs({
      now: time,
      journal: { get: (key) => state.get(key), put: (key, value) => state.set(key, value), tracks: () => [] },
      emit: (event) => events.push(event),
      fetcher: async (input) => {
        const url = new URL(input);
        if (url.hostname === 'deskcrew.io') {
          return Response.json({ bounties: [{ ...deskBounty, createdAt: postedAt }], contests: [] });
        }
        if (url.hostname === 'api.taskmarket.dev') {
          return Response.json({ tasks: [{ ...tempoTask, createdAt: postedAt, chainId: 1 }], hasMore: false });
        }
        return emptyFeed(url);
      },
    });
    assert.deepEqual(events.filter(({ event }) => event === 'listing')
      .map(({ venue, postedAt }) => [venue, postedAt]).sort(), [['deskcrew', postedAt], ['taskmarket', postedAt]]);
    for (const venue of ['deskcrew', 'taskmarket']) {
      assert.equal(state.get('poll-through:' + venue), Math.min(time, end));
    }
    if (time >= end) assert.ok(!events.some(({ event }) => event.startsWith('alert_')));
  }
});

const deadline = '2027-01-01T12:00:00Z';
const deskBounty = { ticketId: 1, title: 'Answer a product question', question: 'How do I export my settings?',
  bountyUsd: 2, payoutNetwork: 'base', judge: 'rubric', decidesAt: deadline, acceptance: 'Name the export menu.' };
const tempoTask = { id: 'campaign', title: 'Write a product FAQ', description: 'Explain the export menu.',
  chainId: 4217, status: 'open', submissionWindowOpen: false, mode: 'campaign',
  reward: '1000000', escrowTxHash: '0x' + '1'.repeat(64),
  createdAt: funded.createdAt, expiryTime: deadline, verifiedBy: [], identity: [] };
const platformSettler = '0x7039cfb0347495de5b38ee47d1c4019ade2a07e7';
const openCampaign = { campaignType: 'open', phase: 'open', paused: false,
  settler: platformSettler.toUpperCase().replace('0X', '0x'),
  settlerAllowance: 0, settlerPaid: 3, pendingCount: 0,
  budgetRemaining: '1000000', unitPrice: '250000', unitsLeft: 4 };

function publicPoll({ desk = { bounties: [], contests: [] }, tasks = [], details = {}, dryRun = false,
  agentMailKey, agentMail, alertFromInbox,
  health = { campaigns: [{ chainId: 4217, autoSettle: true }],
    campaignSettlerWallets: [{ chainId: 4217, address: platformSettler }] } } = {}) {
  const events = [];
  const urls = [];
  const state = new Map();
  const journal = {
    get: (key) => state.get(key), put: (key, value) => state.set(key, value), tracks: () => [],
  };
  const run = () => pollResearchJobs({
    now, dryRun, journal, agentMailKey, alertFromInbox, emit: (event) => events.push(event),
    fetcher: async (input, options) => {
      const url = new URL(input);
      urls.push(url);
      if (url.hostname === 'api.agentmail.to') {
        assert.ok(agentMail, 'unexpected AgentMail request');
        return agentMail(url, options);
      }
      assert.equal(options.method, undefined);
      assert.equal(options.headers, undefined);
      if (url.hostname === 'deskcrew.io') return desk instanceof Response ? desk : Response.json(desk);
      if (url.hostname === 'api.taskmarket.dev') {
        if (url.pathname === '/api/health') return Response.json(health);
        assert.equal(url.searchParams.get('chainId'), '4217');
        if (url.pathname === '/api/tasks') {
          assert.equal(url.searchParams.get('status'), 'open');
          return tasks instanceof Response ? tasks : Response.json({ tasks, hasMore: false });
        }
        const id = url.pathname.split('/').at(-1);
        assert.ok(Object.hasOwn(details, id), 'unexpected detail read: ' + id);
        return Response.json({ ...tempoTask, id, escrow: { booked: '1000000', tracked: true },
          campaign: openCampaign, pendingActions: [{ role: 'worker', action: 'enter' }], ...details[id] });
      }
      if (url.hostname === 'thecolony.ai') return Response.json({ items: [], has_more: false });
      return Response.json({ data: [], meta: { hasMore: false } });
    },
  });
  return { run, events, urls };
}

test('DeskCrew watches funded Base rubric rows on either board, only once in live mode', async () => {
  const { run, events } = publicPoll({ desk: { enabled: true, bountiesEnabled: true,
    bounties: [deskBounty, { ...deskBounty, ticketId: 3, judge: 'human' },
      { ...deskBounty, ticketId: 4, payoutNetwork: 'polygon' },
      { ...deskBounty, ticketId: 5, decidesAt: '2027-01-03T00:00:00Z' },
      { ...deskBounty, ticketId: 6, bountyUsd: 0 }, { ...deskBounty, ticketId: 7, acceptance: null },
      { ...deskBounty, ticketId: 8, status: 'closed' },
      { ...deskBounty, ticketId: 9, question: 'Find private data.' }],
    contests: [{ ...deskBounty, ticketId: 2 }],
  } });
  await run();
  await run();
  const listings = events.filter((e) => e.venue === 'deskcrew' && e.event === 'listing');
  assert.deepEqual(listings.map(({ id, decision }) => [id, decision]), [
    ['1', 'eligible'], ['3', 'no_automatic_approval'], ['4', 'unsupported_rail'],
    ['5', 'closed_or_late'], ['6', 'missing_budget'], ['7', 'no_automatic_approval'],
    ['8', 'closed_or_late'], ['9', 'excluded_scope'], ['2', 'eligible'],
  ]);
  assert.deepEqual([listings[0].rail, listings[0].approval, listings[0].postedAt, listings[0].deadline],
    ['Base USDC', 'rubric', null, deadline]);
  assert.ok(listings.every(({ url }) => url === 'https://deskcrew.io/arena'));
  assert.ok(!events.some((e) => e.event.startsWith('bid_')));
  assert.ok(!JSON.stringify(events).includes(deskBounty.question));
});

test('Taskmarket watches only backed non-TAP campaigns with platform auto-settlement', async () => {
  const { run, events, urls } = publicPoll({
    tasks: [tempoTask, ...Object.entries({
      tap: { verifiedBy: ['tap:identity:verified'] }, card: { description: 'Card required.' },
      manual: { mode: 'bounty', submissionWindowOpen: true, evaluator: '0x1', hookContract: '0x2', payoutGate: {} },
      stale: { createdAt: '2026-12-30T12:00:00Z' }, late: { expiryTime: '2027-01-03T00:00:00Z' },
      closedWindow: { mode: 'bounty', submissionWindowOpen: false }, closedEntry: {}, blank: { description: '' },
      onBase: { chainId: 8453 }, unfunded: {}, custom: {}, noSettler: {}, changed: {}, second: {},
    }).map(([id, extra]) => ({ ...tempoTask, id, ...extra }))],
    details: { campaign: {}, second: {}, closedEntry: { pendingActions: [] },
      unfunded: { escrow: { tracked: false, booked: '1000000' } },
      custom: { campaign: { ...openCampaign, settler: '0x' + '1'.repeat(40) } },
      noSettler: { campaign: { ...openCampaign, settler: null } }, changed: { verifiedBy: ['tap:identity:verified'] } },
  });
  await run();
  await run();
  const listings = events.filter((e) => e.venue === 'taskmarket' && e.event === 'listing');
  assert.deepEqual(listings.map(({ id, decision }) => [id, decision]), [
    ['campaign', 'eligible'], ['tap', 'worker_requirement'], ['card', 'worker_requirement'],
    ['manual', 'no_automatic_approval'], ['late', 'closed_or_late'], ['closedWindow', 'closed_or_late'],
    ['closedEntry', 'closed_or_late'],
    ['blank', 'excluded_scope'], ['onBase', 'unsupported_rail'],
    ['unfunded', 'missing_budget'], ['custom', 'no_automatic_approval'], ['noSettler', 'no_automatic_approval'],
    ['changed', 'worker_requirement'],
    ['second', 'eligible'],
  ]);
  assert.deepEqual([listings[0].rail, listings[0].reward, listings[0].approval], ['Tempo OUSD', 0.25, 'platform_auto_settle']);
  assert.equal(urls.filter((url) => url.pathname === '/api/health').length, 2);
  assert.ok(!events.some((e) => e.event.startsWith('bid_')));
});

test('Taskmarket requires a settler action left for a new entry after pending entries', async () => {
  const allowances = {
    unlimited: { settlerAllowance: 0, settlerPaid: 3, pendingCount: 1 },
    oneLeft: { settlerAllowance: 5, settlerPaid: 3, pendingCount: 1 },
    fullyQueued: { settlerAllowance: 4, settlerPaid: 3, pendingCount: 1 },
    exhausted: { settlerAllowance: 3, settlerPaid: 3, pendingCount: 0 },
    unknown: { settlerAllowance: 5, settlerPaid: undefined },
  };
  const { run, events } = publicPoll({
    tasks: Object.keys(allowances).map((id) => ({ ...tempoTask, id })),
    details: Object.fromEntries(Object.entries(allowances).map(([id, fields]) =>
      [id, { campaign: { ...openCampaign, ...fields } }])),
  });
  await run();
  assert.deepEqual(events.filter(({ event }) => event === 'listing').map(({ id, decision }) => [id, decision]), [
    ['unlimited', 'eligible'], ['oneLeft', 'eligible'], ['fullyQueued', 'no_automatic_approval'],
    ['exhausted', 'no_automatic_approval'], ['unknown', 'no_automatic_approval'],
  ]);
});

test('new feeds are quiet when empty and expose a source failure without stopping other polls', async () => {
  const quiet = publicPoll();
  const results = await quiet.run();
  assert.deepEqual(results.slice(-2).map(({ venue, event, fetched }) => [venue, event, fetched]),
    [['deskcrew', 'poll', 0], ['taskmarket', 'poll', 0]]);
  const broken = publicPoll({ desk: { bounties: [] }, tasks: new Response(null, { status: 503 }) });
  assert.deepEqual((await broken.run()).map(({ event, reason }) => [event, reason]), [
    ['poll', undefined], ['poll', undefined], ['poll_error', 'Unexpected feed shape'], ['poll_error', 'HTTP 503'],
  ]);
  const disabled = publicPoll({ tasks: [tempoTask], details: { campaign: {} },
    health: { campaigns: [{ chainId: 4217, autoSettle: false }],
      campaignSettlerWallets: [{ chainId: 4217, address: platformSettler }] } });
  await disabled.run();
  assert.equal(disabled.events.find((e) => e.id === tempoTask.id).decision, 'no_automatic_approval');
});

test('first eligible DeskCrew and Taskmarket hits send complete AgentMail alerts exactly once', async () => {
  const mail = [];
  const { run, events } = publicPoll({
    desk: { bounties: [deskBounty, { ...deskBounty, ticketId: 2, judge: 'human' }], contests: [] },
    tasks: [tempoTask], details: { campaign: {} }, agentMailKey: 'test-key',
    agentMail: (url, options) => {
      mail.push({ url: String(url), options, message: JSON.parse(options.body) });
      return new Response(null, { status: 202 });
    },
  });
  await run();
  await run();
  assert.equal(mail.length, 2);
  for (const { url, options, message } of mail) {
    assert.equal(url, 'https://api.agentmail.to/v0/inboxes/dane%40phantompipe.com/messages/send');
    assert.equal(options.method, 'POST');
    assert.equal(options.headers.Authorization, 'Bearer test-key');
    assert.equal(message.to, 'dane@phantompipe.com');
    assert.match(message.text, /Deadline: 2027-01-01T12:00:00\.000Z/);
  }
  const bySubject = Object.fromEntries(mail.map(({ message }) => [message.subject, message.text]));
  assert.match(bySubject['Watcher hit: DeskCrew ticket 1'],
    /Listing: https:\/\/deskcrew\.io\/arena\nPrice: 2 Base USDC.*\nDeadline: .*\nWhy it qualified: .*rubric/);
  assert.match(bySubject['Watcher hit: Taskmarket task campaign'],
    /Listing: https:\/\/taskmarket\.dev\/tasks\/campaign\nPrice: 0\.25 Tempo OUSD.*\nDeadline: .*\nWhy it qualified: .*automatic payout/);
  assert.equal(events.filter(({ event }) => event === 'alert_sent').length, 2);
});

test('watcher does not send mail in dry run or without a credential', async () => {
  const desk = { bounties: [deskBounty], contests: [] };
  const preview = publicPoll({ desk, dryRun: true, agentMailKey: 'test-key' });
  await preview.run();
  assert.ok(preview.events.some(({ event }) => event === 'alert_dry_run'));
  assert.ok(!preview.urls.some(({ hostname }) => hostname === 'api.agentmail.to'));
  const unconfigured = publicPoll({ desk });
  await unconfigured.run();
  assert.ok(unconfigured.events.some(({ event, reason }) => event === 'alert_skipped' && reason === 'missing_credential'));
  assert.ok(!unconfigured.urls.some(({ hostname }) => hostname === 'api.agentmail.to'));
});

test('AgentMail errors neither stop the poll nor retry a recorded attempt', async () => {
  const calls = [];
  const { run, events } = publicPoll({
    desk: { bounties: [deskBounty, { ...deskBounty, ticketId: 2 }, { ...deskBounty, ticketId: 3 }], contests: [] },
    agentMailKey: 'test-key', alertFromInbox: 'sender@phantompipe.com',
    agentMail: (url, options) => {
      calls.push(String(url));
      const { subject } = JSON.parse(options.body);
      if (subject.endsWith('1')) throw new Error('provider error details');
      if (subject.endsWith('2')) return new Response('provider response details', { status: 503 });
      return new Response(null, { status: 202 });
    },
  });
  assert.ok((await run()).every(({ event }) => event === 'poll'));
  assert.ok((await run()).every(({ event }) => event === 'poll'));
  assert.deepEqual(calls, Array(3).fill('https://api.agentmail.to/v0/inboxes/sender%40phantompipe.com/messages/send'));
  assert.deepEqual(events.filter(({ event }) => event === 'alert_error').map(({ id, reason }) => [id, reason]),
    [['1', 'alert_attempt_failed'], ['2', 'HTTP 503']]);
  assert.ok(events.some(({ event, id }) => event === 'alert_sent' && id === '3'));
});
