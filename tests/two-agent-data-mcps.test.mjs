import assert from 'node:assert/strict';
import { test } from 'node:test';
import site from '../workers/site.mjs';
import { JobBoardAuditStats } from '../workers/job-board-audit-mcp.mjs';
import { fundedJobsExample } from '../workers/funded-jobs-sources.mjs';
import { callPaidDataTool, walletCheckPaidTool } from '../workers/paid-data-mcp.mjs';

const origin = 'https://phantompipe.com';
const funded = 'funded-jobs-weekly';
const usdc = 'usdc-routes';
const expected = {
  [funded]: ['get_weekly_summary', 'list_boards', 'get_board_details', 'compare_weeks', 'live_funded_jobs'],
  [usdc]: ['get_route_summary', 'list_chains', 'check_chain', 'live_wallet_check'],
};
const paidRoutes = { [funded]: ['funded-jobs'], [usdc]: ['base-gas', 'wallet-check'] };
const tags = { [funded]: 'mcp-funded-jobs-footer', [usdc]: 'mcp-usdc-routes-footer' };
const auth = { Authorization: 'Bearer test-only-token' };
const rpc = (method, params) => ({ jsonrpc: '2.0', id: 1, method, params });
const initialized = { jsonrpc: '2.0', method: 'notifications/initialized' };

function harness(paymentEnv = {}) {
  const stores = new Map();
  const env = {
    ...paymentEnv,
    LEDGER_EXPORT_TOKEN: 'test-only-token',
    JOB_BOARD_AUDIT_STATS: {
      getByName(name) {
        if (!stores.has(name)) stores.set(name, new Map());
        const data = stores.get(name);
        const storage = { kv: {
          get: (key) => structuredClone(data.get(key)),
          put: (key, value) => data.set(key, structuredClone(value)),
          list: ({ prefix }) => new Map([...data].filter(([key]) => key.startsWith(prefix))),
        } };
        const stats = new JobBoardAuditStats({ storage });
        return { fetch: (input, init) => stats.fetch(new Request(input, init)) };
      },
    },
  };
  const request = (path, init) => site.fetch(new Request(origin + path, init), env);
  const post = (slug, message, headers) => request('/mcp/' + slug, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(message),
  });
  const call = async (slug, name, args, headers) => {
    const response = await post(slug, rpc('tools/call', { name, arguments: args }), headers);
    assert.equal(response.status, 200);
    const { result } = await response.json();
    const data = result.structuredContent;
    assert.deepEqual(result.content, [{ type: 'text', text: JSON.stringify(data) }]);
    assert.deepEqual(data.paid_options, {
      payment_methods: ['Tempo MPP', 'Base USDC'],
      routes: Object.fromEntries(paidRoutes[slug].map((route) => [route, origin + '/api/mpp/' + route + '?r=' + tags[slug]])),
    });
    assert.equal(data.custom_research.quote_url, origin + '/quote/?v=' + tags[slug]);
    assert.deepEqual(data.custom_research.payment_methods, ['Tempo MPP', 'Base USDC']);
    assert.doesNotMatch(JSON.stringify([data.paid_options, data.custom_research]), /stripe/i);
    return { data, isError: result.isError };
  };
  return { request, post, call, stores };
}

for (const [slug, names] of Object.entries(expected)) {
  test(slug + ' discovery, tool schemas, initialization, ping and batch handling', async () => {
    const { request, post } = harness();
    const path = '/mcp/' + slug;
    const { endpoint, authentication } = await (await request(path)).json();
    assert.equal(endpoint, origin + path);
    assert.equal(authentication, 'none');
    assert.equal((await request(path, { method: 'OPTIONS' })).status, 204);
    for (const Accept of ['text/event-stream', 'application/json, text/event-stream']) {
      const response = await request(path, { headers: { Accept } });
      assert.equal(response.status, 405);
      assert.equal(response.headers.get('Allow'), 'POST, OPTIONS');
    }
    const response = await post(slug, rpc('initialize', { protocolVersion: '2025-11-25' }));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Mcp-Session-Id'), null);
    const { result } = await response.json();
    assert.equal(result.protocolVersion, '2025-11-25');
    assert.deepEqual(result.serverInfo, { name: 'phantom-pipe-' + slug, version: '1.0.0' });
    const notification = await post(slug, initialized);
    assert.equal(notification.status, 202);
    assert.equal(await notification.text(), '');
    const headers = { 'MCP-Protocol-Version': '2025-03-26' };
    const batch = await post(slug, [rpc('ping'), initialized, rpc('tools/list')], headers);
    assert.equal(batch.status, 200);
    const [pong, listing] = await batch.json();
    assert.deepEqual(pong.result, {});
    assert.deepEqual(listing.result.tools.map(({ name }) => name), names);
    for (const { name, inputSchema, annotations, description } of listing.result.tools) {
      assert.equal(inputSchema.additionalProperties, false);
      if (name.startsWith('live_')) {
        assert.match(description, /USDC via Base x402 v2 or .* OUSD via Tempo MPP/);
        assert.doesNotMatch(description, /stripe/i);
        assert.equal(annotations.idempotentHint, false);
      } else {
        assert.deepEqual(annotations, { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
      }
      if (name === 'get_board_details') assert.deepEqual(inputSchema.required, ['board']);
      if (name === 'check_chain') assert.deepEqual(inputSchema.required, ['chain']);
    }
    assert.equal((await post(slug, [], headers)).status, 400);
    assert.equal((await post(slug, [initialized], headers)).status, 202);
  });
}

test('funded jobs serves all tools with dated comparisons and preserves unknowns', async () => {
  const { call } = harness();
  const { data: summary } = await call(funded, 'get_weekly_summary');
  assert.equal(summary.week, '2026-W51');
  assert.equal(summary.total_boards, 9);
  assert.ok(summary.boards_with_unknown_funding > 0);
  const { data: list } = await call(funded, 'list_boards');
  assert.equal(list.boards.length, 9);
  const { data: details } = await call(funded, 'get_board_details', { board: ' the colony ' });
  assert.equal(details.board.funded_jobs, null);
  assert.equal(details.board.unfunded_jobs, null);
  assert.equal(details.weekly_diff.board.funded_jobs_delta, null);
  const { data: comparison } = await call(funded, 'compare_weeks');
  assert.equal(comparison.markets.length, 9);
  assert.deepEqual(summary.weekly_diff.to, comparison.to);
  assert.notEqual(comparison.from.week, summary.week);
  for (const args of [{}, { board: '' }, { board: 'missing' }, { board: 'WURK', extra: 1 }]) {
    assert.equal((await call(funded, 'get_board_details', args)).isError, true);
  }
});

test('both new MCPs publish the actual two-rail challenge and exclude non-outside challenge traffic', async (t) => {
  const { request, post, call, stores } = harness({
    MPP_NETWORK: 'tempo', MPP_PAY_TO: '0x0000000000000000000000000000000000000001',
    MPP_SECRET_KEY: 'test-only secret with more than 32 bytes', BASE_SETTLER_PRIVATE_KEY: 'test-only',
    PAYMENTS_STATE: { getByName: () => ({}) },
    PAY_PER_CALL_STATE: { getByName: () => ({ fetch: async () => new Response(null, { status: 204 }) }) },
    FUNDED_JOBS_SNAPSHOTS: { getByName: () => ({ fetch: async () => Response.json(fundedJobsExample) }) },
    BASE_RPC_URL: 'https://base.example',
    UK_COMPANY_LOOKUPS: { limit: async () => ({ success: true }) },
  });
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, 'https://base.example');
    const { id, method } = JSON.parse(init.body);
    const results = {
      eth_chainId: '0x2105', eth_getBlockByNumber: { number: '0x42', timestamp: '0x6955b900' },
      eth_getCode: '0x', eth_getTransactionCount: '0x1', eth_getBalance: '0x0', eth_call: '0x' + '0'.repeat(64),
    };
    return Response.json({ jsonrpc: '2.0', id, result: results[method] });
  });
  const outside = { 'CF-Connecting-IP': '192.0.2.1', 'User-Agent': 'MCP client' };
  for (const [slug, name, args, amount, route, tag] of [
    [funded, 'live_funded_jobs', {}, '6000', 'funded-jobs', 'mcp-funded-jobs-tool'],
    [usdc, 'live_wallet_check', { address: '0x0000000000000000000000000000000000000001' }, '1500', 'wallet-check', 'mcp-usdc-routes-tool'],
  ]) {
    for (const headers of [outside, { ...outside, 'User-Agent': 'Googlebot' }, { ...outside, 'X-Internal-Smoke': '1' }]) {
      const { data, isError } = await call(slug, name, args, headers);
      assert.equal(isError, true);
      assert.equal(data.status, 402);
      assert.equal(data.x402Version, 2);
      assert.equal(data.accepts[0].amount, amount);
      assert.equal(data.accepts[0].network, 'eip155:8453');
      assert.match(data.payment_headers['WWW-Authenticate'], /^Payment /);
      assert.ok(data.payment_headers['Payment-Required']);
      assert.deepEqual(data.payment_retry.arguments, args);
      const url = new URL(data.payment_retry.http_url);
      assert.equal(url.pathname, '/api/mpp/' + route);
      assert.equal(url.searchParams.get('r'), tag);
      assert.equal(url.searchParams.get('address'), args.address ?? null);
      assert.ok(data.retry_hint.includes(`curl -sS -H "Payment-Signature: $PAYMENT_SIGNATURE" '${url.href}'`));
      assert.ok(data.retry_hint.includes(`curl -sS -H "Authorization: Payment $MPP_CREDENTIAL" '${url.href}'`));
      assert.doesNotMatch(data.retry_hint, /stripe/i);
      assert.equal(data.payment_options.prepaid, undefined);
    }
    const batch = [rpc('tools/call', { name, arguments: args })];
    const challenge = await post(slug, batch, { 'MCP-Protocol-Version': '2025-03-26', 'X-Internal-Smoke': '1' });
    assert.equal(challenge.status, 200);
    const [{ result }] = await challenge.json();
    const { status, retry_hint, payment_retry } = result.structuredContent;
    assert.equal(status, 402);
    assert.match(retry_hint, /^Retry as a single \(unbatched\) tools\/call with one HTTP header:/);
    assert.equal(JSON.parse(result.content[0].text).retry_hint, retry_hint);
    assert.match(payment_retry.instruction, /^Retry as a single \(unbatched\) tools\/call/);
    const credential = 'test-batch-signature-do-not-record';
    const blocked = await post(slug, batch, {
      ...outside, 'Payment-Signature': credential, 'MCP-Protocol-Version': '2025-03-26',
    });
    const body = await blocked.json();
    assert.match(body[0].result.structuredContent.error, /single tool call/);
    assert.ok(!JSON.stringify(body).includes(credential));
    const legacy = 'test-legacy-payment-do-not-record';
    const rejected = await call(slug, name, args, { ...outside, 'X-Payment': legacy });
    assert.equal(rejected.isError, true);
    assert.ok(!JSON.stringify(rejected).includes(legacy));
    const stats = await (await request('/api/internal/' + slug + '-mcp-stats', { headers: auth })).json();
    assert.equal(stats.paid_tool_challenges, 1);
    assert.equal(stats.paid_tool_bare_challenges, 1);
    assert.equal(stats.paid_tool_rejected_attempts, 2);
    assert.equal(stats.distinct_outside_paid_tool_challengers, 1);
    assert.equal(stats.paid_tool_payments, 0);
    assert.equal(stats.distinct_outside_paid_tool_payers, 0);
    assert.deepEqual(stats.excluded, { internal: 2, crawler: 1, missing_ip: 0 });
    const stored = JSON.stringify([...stores.get(slug)]);
    assert.ok(!stored.includes(credential));
    assert.ok(!stored.includes(legacy));
  }
  assert.equal((await call(usdc, 'live_wallet_check', {})).isError, true);
  assert.equal((await call(usdc, 'live_wallet_check', { address: 'invalid' })).data.status, 400);
});

test('paid MCP retry hints only suggest rails with a challenge', async () => {
  const request = new Request(origin + '/mcp/' + usdc);
  for (const [headers, included, excluded] of [
    [{ 'Payment-Required': 'test' }, 'Payment-Signature', 'Authorization'],
    [{ 'WWW-Authenticate': 'Payment test' }, 'Authorization', 'Payment-Signature'],
  ]) {
    const spec = { ...walletCheckPaidTool, handle: async () => Response.json({}, { status: 402, headers }) };
    const { data } = await callPaidDataTool(spec, {}, request, {});
    assert.ok(data.retry_hint.includes(included));
    assert.ok(!data.retry_hint.includes(excluded));
  }
  const unavailable = { ...walletCheckPaidTool, handle: async () => Response.json({}, { status: 402 }) };
  const { data, event } = await callPaidDataTool(unavailable, {}, request, {});
  assert.equal(data.retry_hint, undefined);
  assert.equal(event, undefined);
});

test('paid wallet check MCP accepts and forwards client request ID headers', async () => {
  const { request } = harness();
  const headers = { 'X-Request-Id': 'wallet-request', 'Idempotency-Key': 'wallet-idempotency' };
  const preflight = await request('/mcp/' + usdc, { method: 'OPTIONS', headers: {
    Origin: 'https://buyer.example', 'Access-Control-Request-Method': 'POST',
    'Access-Control-Request-Headers': 'content-type,payment-signature,x-request-id,idempotency-key',
  } });
  assert.equal(preflight.status, 204);
  const allowed = preflight.headers.get('Access-Control-Allow-Headers').toLowerCase().split(', ');
  for (const name of Object.keys(headers)) assert.ok(allowed.includes(name.toLowerCase()), name);
  const incoming = new Request(origin + '/mcp/' + usdc, { method: 'POST', headers: {
    ...headers, 'Payment-Signature': 'test-only-proof',
  } });
  const spec = { ...walletCheckPaidTool, handle: async (paidRequest) => {
    for (const [name, value] of Object.entries(headers)) assert.equal(paidRequest.headers.get(name), value);
    assert.equal(paidRequest.headers.get('Payment-Signature'), 'test-only-proof');
    return Response.json({ block_number: 66 }, { headers: { 'Payment-Response': 'test-only-receipt' } });
  } };
  const args = { address: '0x0000000000000000000000000000000000000001' };
  const result = await callPaidDataTool(spec, args, incoming, {}, false);
  assert.equal(result.event, 'paid_tool_payments');
  assert.equal(result.data.block_number, 66);
});

test('USDC routes serves documented coverage, filters, bounds, sources and errors', async () => {
  const { call } = harness();
  const { data: summary } = await call(usdc, 'get_route_summary');
  assert.equal(summary.verified_on, '2026-11-26');
  assert.deepEqual([summary.total_chains, summary.cdp_supported_count, summary.circle_supported_count, summary.overlap_count], [14, 6, 3, 2]);
  assert.equal((await call(usdc, 'list_chains')).data.chains.length, 14);
  for (const [facilitator, count] of [['both', 2], ['cdp', 6], ['circle', 3]]) {
    const { data } = await call(usdc, 'list_chains', { facilitator, limit: 1 });
    assert.equal(data.total, count);
    assert.equal(data.chains.length, 1);
  }
  const { data: { chain } } = await call(usdc, 'check_chain', { chain: ' bAsE ' });
  assert.equal(chain.caip2_mainnet, 'eip155:8453');
  assert.ok(chain.sources.cdp_route.startsWith('https://'));
  assert.ok(chain.sources.circle_route.startsWith('https://'));
  assert.deepEqual((await call(usdc, 'check_chain', { chain: chain.caip2_mainnet })).data.chain, chain);
  for (const args of [{}, { chain: '' }, { chain: 'missing' }]) {
    assert.equal((await call(usdc, 'check_chain', args)).isError, true);
  }
  for (const args of [{ facilitator: 'unknown' }, { limit: 0 }, { limit: 21 }]) {
    assert.equal((await call(usdc, 'list_chains', args)).isError, true);
  }
});

test('new MCP stats are protected, isolate their counters, and filter crawlers/internal traffic', async () => {
  const { request, post, call, stores } = harness();
  const outside = { 'CF-Connecting-IP': '192.0.2.1', 'User-Agent': 'MCP client' };
  for (const [slug, names] of Object.entries(expected)) {
    const path = '/api/internal/' + slug + '-mcp-stats';
    assert.equal((await request(path)).status, 401);
    assert.equal((await request(path, { method: 'POST', headers: auth })).status, 405);
    assert.equal((await (await request(path, { headers: auth })).json()).total_calls, 0);
    await post(slug, rpc('tools/list'), outside);
    await call(slug, names[0], {}, outside);
    await call(slug, names[0], {}, { ...outside, 'User-Agent': 'ClaudeBot' });
    await call(slug, names[0], {}, { ...outside, 'X-Phantompipe-Internal': '1' });
    await call(slug, names[0], {}, { ...outside, 'X-Internal-Smoke': '1' });
    await call(slug, 'invalid', {}, outside);
    const stats = await (await request(path, { headers: auth })).json();
    assert.equal(stats.total_calls, 5);
    assert.equal(stats.total_tool_calls, 4);
    assert.equal(stats.distinct_outside_tool_callers, 1);
    assert.match(stats.distinct_outside_caller_hashes[0], /^[0-9a-f]{64}$/);
    assert.deepEqual(stats.by_tool, { [names[0]]: 1 });
    assert.deepEqual(stats.by_method, { 'tools/list': 1 });
    assert.deepEqual(stats.excluded, { internal: 2, crawler: 1, missing_ip: 0 });
    assert.doesNotMatch(JSON.stringify([...stores.get(slug)]), /192\.0\.2\.1/);
  }
  const audit = await request('/api/internal/job-board-audit-mcp-stats', { headers: auth });
  assert.equal((await audit.json()).total_calls, 0);
});
