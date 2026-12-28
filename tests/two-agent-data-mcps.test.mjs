import assert from 'node:assert/strict';
import { test } from 'node:test';
import site from '../workers/site.mjs';
import { JobBoardAuditStats } from '../workers/job-board-audit-mcp.mjs';

const origin = 'https://phantompipe.com';
const funded = 'funded-jobs-weekly';
const usdc = 'usdc-routes';
const expected = {
  [funded]: ['get_weekly_summary', 'list_boards', 'get_board_details', 'compare_weeks'],
  [usdc]: ['get_route_summary', 'list_chains', 'check_chain'],
};
const paidRoutes = { [funded]: ['funded-jobs'], [usdc]: ['base-gas', 'wallet-check'] };
const tags = { [funded]: 'mcp-funded-jobs-footer', [usdc]: 'mcp-usdc-routes-footer' };
const auth = { Authorization: 'Bearer test-only-token' };
const rpc = (method, params) => ({ jsonrpc: '2.0', id: 1, method, params });
const initialized = { jsonrpc: '2.0', method: 'notifications/initialized' };

function harness() {
  const stores = new Map();
  const env = {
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
    for (const { name, inputSchema, annotations } of listing.result.tools) {
      assert.equal(inputSchema.additionalProperties, false);
      assert.deepEqual(annotations, { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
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
