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
