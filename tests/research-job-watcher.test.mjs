import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyMoltJobs, pollResearchJobs } from '../workers/research-job-watcher.mjs';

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
      assert.equal(url.searchParams.get('type'), 'paid_task');
      return Response.json({ items: [{ id: 'colony', created_at: funded.createdAt, post_type: 'paid_task',
        status: 'open', title: 'Competitor research', body: 'Seeking quotes for competitor research. Budget 5 USDC on Base.' },
      { id: 'sats', created_at: funded.createdAt, post_type: 'paid_task', status: 'open',
        title: 'Research', price: { network: 'Lightning', symbol: 'sats' } }], has_more: false });
    },
  });
  assert.equal(results.length, 2);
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

test('live only attempts a job once and records the real response ID and elapsed time', async () => {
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
        { ...funded, funded: false, createdAt: new Date(timestamp).toISOString() },
      ], meta: { hasMore: false } });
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

test('source errors stay visible and polling stops at the deadline', async () => {
  const rows = await pollResearchJobs({ now, emit() {}, fetcher: async () => new Response(null, { status: 429 }) });
  assert.ok(rows.every((row) => row.event === 'poll_error' && row.reason === 'HTTP 429'));
  assert.deepEqual(await pollResearchJobs({ now: Date.parse('2027-01-02T14:30:00Z'), fetcher: assert.fail }), []);
});
