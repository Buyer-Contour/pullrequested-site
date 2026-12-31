import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import site from '../workers/site.mjs';
import { boardSummaries, listings } from '../workers/job-board-audit-data.mjs';
import { JobBoardAuditStats, jobBoardAuditMcpPath, jobBoardAuditStatsPath } from '../workers/job-board-audit-mcp.mjs';
import { fundedJobsExample } from '../workers/funded-jobs-sources.mjs';

const origin = 'https://phantompipe.com';
const endpoint = origin + jobBoardAuditMcpPath;
const statsEndpoint = origin + jobBoardAuditStatsPath;
const boardNames = ['agenc', 'colony', 'taskmarket', 'agentboard'];
const toolNames = ['get_audit_summary', 'list_boards', 'search_listings', 'get_board_methodology', 'live_funded_jobs'];
const auth = { Authorization: 'Bearer test-only-token' };
const outside = { 'CF-Connecting-IP': '192.0.2.1', 'User-Agent': 'Audit integration/1.0' };

function harness(paymentEnv = {}) {
  const data = new Map();
  const clone = (value) => structuredClone(value);
  const kv = {
    get: (key) => clone(data.get(key)),
    put: (key, value) => data.set(key, clone(value)),
    list: ({ prefix }) => new Map([...data].filter(([key]) => key.startsWith(prefix))),
  };
  const stats = new JobBoardAuditStats({ storage: { kv } });
  const env = { ...paymentEnv, LEDGER_EXPORT_TOKEN: 'test-only-token', JOB_BOARD_AUDIT_STATS: {
    getByName: () => ({ fetch: (input, init) => stats.fetch(new Request(input, init)) }),
  } };
  return { data, request: (input, init) => site.fetch(new Request(input, init), env) };
}

function post(request, method, params, { id = 1, headers = {} } = {}) {
  return request(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', method, ...(id !== null && { id }), params }) });
}

async function call(request, name, args, options) {
  const response = await post(request, 'tools/call', { name, arguments: args }, options);
  assert.equal(response.status, 200);
  const { result } = await response.json();
  assert.equal(result.content[0].type, 'text');
  assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
  assert.deepEqual(result.structuredContent.custom_research, {
    offer: 'Phantom Pipe offers paid custom GTM research, buyer maps, and job-board audits.',
    payment_methods: ['Tempo MPP', 'Base USDC'],
    docs_url: origin + '/docs/',
  });
  assert.doesNotMatch(result.content[0].text.match(/"custom_research":(.*)/)[1], /stripe/i);
  return result;
}

test('audit discovery, CORS, initialization, notification and ping are stateless', async () => {
  const { request } = harness();
  assert.equal((await (await request(endpoint)).json()).endpoint, endpoint);
  const preflight = await request(endpoint, { method: 'OPTIONS', headers: { Origin: 'https://client.example' } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), '*');
  assert.match(preflight.headers.get('Access-Control-Allow-Methods'), /POST/);
  for (const protocolVersion of ['2025-03-26', '2025-06-18', '2025-11-25']) {
    const response = await post(request, 'initialize', { protocolVersion, capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Mcp-Session-Id'), null);
    assert.equal((await response.json()).result.protocolVersion, protocolVersion);
  }
  const notification = await post(request, 'notifications/initialized', undefined, { id: null });
  assert.equal(notification.status, 202);
  assert.equal(await notification.text(), '');
  assert.deepEqual((await (await post(request, 'ping')).json()).result, {});
  assert.equal((await request(endpoint, { headers: { Accept: 'text/event-stream' } })).status, 405);
});

test('GET declines SSE even when the client also accepts JSON', async () => {
  const { request } = harness();
  for (const Accept of ['text/event-stream', 'application/json, text/event-stream', '*/*, Text/Event-Stream; q=0.8']) {
    const response = await request(endpoint, { headers: { Accept } });
    assert.equal(response.status, 405);
    assert.equal(response.headers.get('Allow'), 'POST, OPTIONS');
    assert.equal(await response.text(), '');
  }
  assert.equal((await request(endpoint, { headers: { Accept: 'application/json' } })).status, 200);
});

test('legacy JSON-RPC batches dispatch calls in order, skipping notifications', async () => {
  const { request } = harness();
  const headers = { 'MCP-Protocol-Version': '2025-03-26' };
  const init = await post(request, 'initialize', { protocolVersion: '2025-03-26' });
  assert.equal((await init.json()).result.protocolVersion, headers['MCP-Protocol-Version']);
  const batch = (messages, version = headers['MCP-Protocol-Version']) => request(endpoint, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'MCP-Protocol-Version': version },
    body: JSON.stringify(messages),
  });
  const message = (method, fields) => ({ jsonrpc: '2.0', method, ...fields });
  const initialized = message('notifications/initialized');
  const ping = message('ping', { id: 1 });
  const mixed = await batch([initialized, ping, null,
    message('tools/call', { id: 2, params: { name: 'list_boards' } })]);
  assert.equal(mixed.status, 200);
  const replies = await mixed.json();
  assert.equal(replies.length, 3);
  assert.deepEqual(replies[0], { jsonrpc: '2.0', id: 1, result: {} });
  assert.deepEqual(replies[1], { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid request.' } });
  assert.equal(replies[2].id, 2);
  assert.deepEqual(replies[2].result.structuredContent.boards.map(({ board }) => board), boardNames);
  const notifications = await batch([initialized]);
  assert.equal(notifications.status, 202);
  assert.equal(await notifications.text(), '');
  const empty = await batch([]);
  assert.equal(empty.status, 400);
  assert.equal((await empty.json()).error.code, -32600);
  assert.equal((await batch([ping], '2025-11-25')).status, 400);
});

test('the standard MCP client discovers four read-only tools and calls the audit', async () => {
  const { request } = harness();
  const client = new Client({ name: 'audit-test', version: '1' });
  const transport = new StreamableHTTPClientTransport(new URL(endpoint), { fetch: request });
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(({ name }) => name), toolNames);
    for (const tool of tools) {
      assert.equal(tool.inputSchema.additionalProperties, false);
      if (tool.name === 'live_funded_jobs') {
        assert.match(tool.description, /0\.006 USDC via Base x402 v2 or 0\.006 OUSD via Tempo MPP/);
        assert.doesNotMatch(tool.description, /stripe/i);
        assert.equal(tool.annotations.readOnlyHint, false);
      } else {
        assert.deepEqual(tool.annotations, { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
      }
    }
    const result = await client.callTool({ name: 'list_boards' });
    assert.deepEqual(result.structuredContent.boards.map(({ board }) => board), boardNames);
  } finally {
    await client.close();
  }
});

test('audit live funded jobs returns an attributable two-rail challenge; repeated calls count one caller', async () => {
  const { request, data: storage } = harness({
    MPP_NETWORK: 'tempo', MPP_PAY_TO: '0x0000000000000000000000000000000000000001',
    MPP_SECRET_KEY: 'test-only secret with more than 32 bytes', BASE_SETTLER_PRIVATE_KEY: 'test-only',
    PAYMENTS_STATE: { getByName: () => ({}) },
    PAY_PER_CALL_STATE: { getByName: () => ({ fetch: async () => new Response(null, { status: 204 }) }) },
    FUNDED_JOBS_SNAPSHOTS: { getByName: () => ({ fetch: async () => Response.json(fundedJobsExample) }) },
  });
  for (const headers of [outside, outside, { ...outside, 'X-Phantompipe-Internal': '1' }]) {
    const result = await call(request, 'live_funded_jobs', {}, { headers });
    const data = result.structuredContent;
    assert.equal(result.isError, true);
    assert.equal(data.status, 402);
    assert.equal(data.x402Version, 2);
    assert.equal(data.accepts[0].network, 'eip155:8453');
    assert.equal(data.accepts[0].amount, '6000');
    assert.match(data.payment_headers['WWW-Authenticate'], /^Payment /);
    assert.equal(data.payment_retry.http_url, origin + '/api/mpp/funded-jobs?r=mcp-job-board-audit-tool');
    assert.match(data.retry_hint, /same tools\/call.*Payment-Signature or Authorization: Payment/);
    assert.match(data.retry_hint, /fresh challenge/);
    assert.ok(data.retry_hint.includes(`curl -sS -H "Payment-Signature: $PAYMENT_SIGNATURE" '${data.payment_retry.http_url}'`));
    assert.equal(JSON.parse(result.content[0].text).retry_hint, data.retry_hint);
    assert.doesNotMatch(data.retry_hint, /stripe/i);
    assert.equal(data.markets, undefined);
  }
  const credential = 'test-mpp-credential-do-not-record';
  for (const headers of [outside, { ...outside, 'X-Phantompipe-Internal': '1' }, { ...outside, 'User-Agent': 'Googlebot' }]) {
    const result = await call(request, 'live_funded_jobs', {}, { headers: { ...headers, Authorization: 'Payment ' + credential } });
    assert.equal(result.isError, true);
    assert.equal(result.structuredContent.status, 400);
    assert.ok(!JSON.stringify(result).includes(credential));
  }
  const stats = await (await request(statsEndpoint, { headers: auth })).json();
  assert.equal(stats.paid_tool_challenges, 2);
  assert.equal(stats.paid_tool_bare_challenges, 2);
  assert.equal(stats.paid_tool_rejected_attempts, 1);
  assert.equal(stats.distinct_outside_paid_tool_challengers, 1);
  assert.equal(stats.distinct_outside_tool_callers, 0);
  assert.equal(stats.paid_tool_payments, 0);
  assert.ok(!JSON.stringify([...storage]).includes(credential));
});

test('audit summary and methodology keep reported funding, verified escrow and settlement separate', async () => {
  const { request } = harness();
  const { structuredContent: summary } = await call(request, 'get_audit_summary');
  assert.equal(summary.total_listings, listings.length);
  assert.equal(summary.gtm_buyer_jobs, 0);
  assert.deepEqual(summary.boards, boardSummaries);
  for (const row of summary.boards) {
    assert.equal(row.gtm_buyer_jobs, 0);
    assert.deepEqual(row.worker_payout_escrow, { verified_count: null, unknown: row.total_listings });
    assert.deepEqual(row.settled_worker_payments, { verified_count: null, unknown: row.total_listings });
  }
  const counts = Object.fromEntries(summary.boards.map(({ board, listing_funding }) => [board, listing_funding]));
  assert.equal(counts.colony.reported_funded_share, null);
  assert.equal(counts.agenc.reported_funded_share, null);
  assert.equal(counts.taskmarket.reported_funded_share, 1);
  assert.equal(counts.agentboard.reported_funded_share, 0);
  assert.equal((await call(request, 'list_boards')).structuredContent.boards.length, 4);
  const { structuredContent: methods } = await call(request, 'get_board_methodology');
  assert.deepEqual(methods.boards.map(({ board }) => board), boardNames);
  const { structuredContent: one } = await call(request, 'get_board_methodology', { board: 'taskmarket' });
  assert.equal(one.boards.length, 1);
  assert.match(one.boards[0].method, /not independently checked/);
});

test('listing search paginates, filters, and returns empty pages without inventing data', async () => {
  const { request } = harness();
  const { structuredContent: defaults } = await call(request, 'search_listings');
  assert.equal(defaults.listings.length, 10);
  const { structuredContent: first } = await call(request, 'search_listings', { board: 'taskmarket', funded_only: true, limit: 1 });
  assert.equal(first.next_offset, 1);
  assert.equal(first.listings[0].funding_status, 'reported_funded');
  assert.deepEqual(Object.keys(first.listings[0]).sort(), [
    'board', 'category', 'first_seen_at', 'funding_status', 'id', 'reward_summary', 'status', 'title', 'url',
  ]);
  const { structuredContent: second } = await call(request, 'search_listings', { board: 'taskmarket', funded_only: true, limit: 1, offset: 1 });
  assert.notEqual(first.listings[0].id, second.listings[0].id);
  const { structuredContent: byId } = await call(request, 'search_listings', { query: first.listings[0].id.toLowerCase(), board: 'taskmarket' });
  assert.equal(byId.listings[0].id, first.listings[0].id);
  const { structuredContent: unfunded } = await call(request, 'search_listings', { board: 'agentboard', funded_only: true });
  assert.equal(unfunded.total, 0);
  const { structuredContent: emptyPage } = await call(request, 'search_listings', { offset: defaults.total });
  assert.deepEqual(emptyPage.listings, []);
  assert.equal(emptyPage.next_offset, null);
});

test('invalid RPC and invalid tool calls are rejected without counting as successful', async () => {
  const { request } = harness();
  for (const args of [{ limit: 0 }, { limit: 21 }, { offset: -1 }, { offset: 1.1 }, { query: 1 },
    { funded_only: 'true' }, { board: 'invalid' }, { extra: true }, null]) {
    assert.equal((await call(request, 'search_listings', args, { headers: outside })).isError, true);
  }
  assert.equal((await call(request, 'missing_tool', {})).isError, true);
  const invalid = await request(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' });
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).error.code, -32700);
  assert.equal((await (await request(statsEndpoint, { headers: auth })).json()).total_calls, 0);
});

test('protected stats deduplicate outside IP hashes and exclude crawler, internal and missing-IP traffic', async () => {
  const { data, request } = harness();
  assert.equal((await request(statsEndpoint)).status, 401);
  assert.equal((await request(statsEndpoint, { method: 'POST', headers: auth })).status, 405);
  await post(request, 'initialize', { protocolVersion: '2025-03-26' }, { headers: outside });
  await post(request, 'tools/list', {}, { headers: { ...outside, 'CF-Connecting-IP': '192.0.2.2' } });
  await call(request, 'get_audit_summary', {}, { headers: outside });
  await call(request, 'list_boards', {}, { headers: { ...outside, 'User-Agent': 'Another MCP client' } });
  for (const agent of ['Googlebot', 'Bingbot', 'AhrefsBot', 'SemrushBot', 'GPTBot', 'ClaudeBot', 'UptimeRobot']) {
    await call(request, 'list_boards', {}, { headers: { ...outside, 'User-Agent': agent } });
  }
  for (const header of ['X-Phantompipe-Internal', 'X-Internal-Smoke']) {
    await call(request, 'list_boards', {}, { headers: { ...outside, [header]: '1' } });
  }
  await call(request, 'list_boards', {});
  const response = await request(statsEndpoint, { headers: auth });
  assert.equal(response.status, 200);
  const stats = await response.json();
  assert.equal(stats.total_calls, 14);
  assert.equal(stats.total_tool_calls, 12);
  assert.equal(stats.outside_calls, 4);
  assert.deepEqual(stats.by_tool, { get_audit_summary: 1, list_boards: 1 });
  assert.deepEqual(stats.by_method, { initialize: 1, 'tools/list': 1 });
  assert.deepEqual(stats.excluded, { internal: 2, crawler: 7, missing_ip: 1 });
  assert.equal(stats.distinct_outside_callers, 2);
  assert.equal(stats.distinct_outside_tool_callers, 1);
  for (const hash of stats.distinct_outside_caller_hashes) assert.match(hash, /^[0-9a-f]{64}$/);
  assert.doesNotMatch(JSON.stringify([...data]), /192\.0\.2\.|Googlebot/);
  assert.ok([...data.values()].some((v) => v.user_agent === 'Another MCP client' && !Number.isNaN(Date.parse(v.at))));
});
