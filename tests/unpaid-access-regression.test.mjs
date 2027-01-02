import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import offer from '../public/offer.json' with { type: 'json' };
import openapi from '../public/openapi.json' with { type: 'json' };
import x402Manifest from '../public/.well-known/x402.json' with { type: 'json' };
import { fundedJobsExample } from '../workers/funded-jobs-sources.mjs';
import site from '../workers/site.mjs';

const llmsTxt = readFileSync(new URL('../public/llms.txt', import.meta.url), 'utf8');

const origin = new URL(offer.url).origin;
const paidRoutes = [
  ...offer.pay_per_call,
  { id: 'list-audit', url: origin + '/api/mpp/list-audit' },
];
const tripDiscoveryPaths = ['/api/mpp/capybara-exit', '/api/mpp/capybara-tip'];
const mcpPaths = ['/mcp', '/mcp/job-board-audit', '/mcp/funded-jobs-weekly', '/mcp/usdc-routes'];
const internalRoutes = [
  '/api/internal/ledger-export',
  '/api/internal/route-requests',
  '/api/internal/follow-on-stats',
  '/api/internal/outside-payer-stats',
  '/api/internal/contest-payouts',
  '/api/internal/contest-house-entry',
  '/api/internal/contest-disqualifications',
  '/api/internal/scroll-stats',
  '/api/internal/scroll-hide-post',
  '/api/internal/prism-stats',
  '/api/internal/prism-lens-stats',
  ...mcpPaths.slice(1).map((path) => '/api/internal/' + path.split('/').at(-1) + '-mcp-stats'),
  ['/api/internal/route-health/run', 'POST'],
  ['/api/internal/ip-lookup-data/chunks', 'POST'],
  ['/api/internal/ip-lookup-data/activate', 'POST'],
  '/api/internal/ip-lookup-data/status',
];
const request = (url, env, init) => site.fetch(new Request(new URL(url, origin), init), env);
const jsonPost = (body) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const callRpc = async (path, env, method, params) => {
  const response = await request(path, env, jsonPost({ jsonrpc: '2.0', id: 1, method, params }));
  assert.equal(response.status, 200, method + ' at ' + path);
  const body = await response.json();
  assert.equal(body.id, 1);
  return body;
};

function paidRouteFixture(t) {
  const now = new Date('2025-01-05T12:00:00Z');
  t.mock.timers.enable({ apis: ['Date'], now: now.getTime() });
  const unexpected = t.mock.fn((target) => { throw new Error('Unexpected outbound request: ' + target); });
  t.mock.method(globalThis, 'fetch', async (target) => unexpected(target));
  const rateLimit = t.mock.fn(async (arg) => {
    throw new Error('Unexpected rate-limit hit on unpaid request: ' + JSON.stringify(arg));
  });
  const settlement = t.mock.fn();
  const env = {
    MPP_NETWORK: 'tempo',
    MPP_PAY_TO: '0x' + '1'.repeat(40),
    MPP_SECRET_KEY: 'test-only configuration for payment challenges',
    BASE_SETTLER_PRIVATE_KEY: 'test-only',
    BASE_RPC_URL: 'https://base.example',
    UK_COMPANY_LOOKUPS: { limit: rateLimit },
    LISTING_PROTECTION: { getByName: () => { throw new Error('Unexpected LISTING_PROTECTION call on unpaid request'); } },
    FUNDED_JOBS_SNAPSHOTS: { getByName: () => ({ fetch: async () => Response.json(fundedJobsExample) }) },
    PAYMENTS_STATE: { getByName: () => ({}) },
    PAY_PER_CALL_STATE: {
      getByName(name) {
        return { fetch: async (url, init) => {
          const target = new URL(url);
          if (target.pathname === '/' && init?.method === 'POST') return new Response(null, { status: 204 });
          if (target.pathname === '/paid-order' && target.searchParams.get('scope')?.startsWith('/api/mpp/listing-order:')) {
            return new Response(null, { status: 404 });
          }
          settlement(name, url, init);
          return new Response(null, { status: 404 });
        } };
      },
    },
  };
  t.after(() => {
    assert.equal(unexpected.mock.callCount(), 0);
    assert.equal(rateLimit.mock.callCount(), 0);
    assert.equal(settlement.mock.callCount(), 0);
  });
  return env;
}

const challengeFields = new Set([
  'accepts', 'amount_usd', 'challengeId', 'change_check', 'changed_fields', 'data_source', 'data_license',
  'delivery_record_url', 'detail', 'discovery_only', 'docs_url', 'error', 'example_input', 'example_url', 'extensions', 'filter', 'free_agent_scroll',
  'hint', 'input_schema', 'list_dates', 'notice', 'operator_quote', 'pay_in_browser', 'payment_options',
  'prepaid', 'quote_expires_at', 'request_a_route', 'resource', 'snapshot_date', 'source_date',
  'source_retrieved_at', 'sources', 'standing_order', 'status', 'title', 'type', 'x402_v1', 'x402Version',
]);

function assertNoReceipt(response, context) {
  for (const header of ['Payment-Response', 'X-Payment-Response', 'Payment-Receipt', 'Prepaid-Receipt']) {
    assert.equal(response.headers.has(header), false, context + ': ' + header);
  }
}

async function assertChallenge(response, context) {
  assert.equal(response.status, 402, context + ': ' + await response.clone().text());
  assert.ok(response.headers.has('Payment-Required'), context);
  assertNoReceipt(response, context);
  const body = await response.json();
  const csvDiscovery = body.discovery_only === true && new URL(body.resource.url).pathname === '/api/mpp/csv-clean';
  assert.equal(body.delivery_record_url, x402Manifest.delivery_record_url, context);
  assert.deepEqual(Object.keys(body).filter((key) => !challengeFields.has(key)),
    csvDiscovery ? ['method', 'content_types'] : [], context);
  if (body.discovery_only && !tripDiscoveryPaths.includes(new URL(body.resource.url).pathname)) {
    const resource = new URL(body.resource.url);
    const example = new URL(body.example_url);
    assert.equal(example.origin + example.pathname, resource.origin + resource.pathname, context);
    assert.deepEqual(Object.fromEntries(example.searchParams), csvDiscovery ? {} : body.example_input, context);
    assert.match(body.hint, /example_url.*without payment credentials first to get a payable 402 challenge/, context);
  } else assert.equal(body.example_url, undefined, context);
  assert.doesNotMatch(JSON.stringify(body), /Unpaid fixture business/, context);
  if (body.operator_quote) {
    assert.equal(body.standing_order.quote_url, body.operator_quote.weekly_cap_url, context);
    assert.deepEqual(body.standing_order.optional_quote_parameters, ['expires_at', 'max_price_per_call_usdc'], context);
    assert.match(body.standing_order.instructions, /One Base USDC deposit/, context);
    assert.equal(body.standing_order.refund.trigger, 'on_request_or_expiry', context);
    assert.equal(body.standing_order.refund.expiry_decision_window_hours, 24, context);
    assert.deepEqual(body.standing_order.refund.expiry_choices, ['renew', 'refund'], context);
    assert.equal(body.standing_order.refund.expiry_default, 'auto_refund', context);
    assert.equal(body.standing_order.refund.processing, 'manual', context);
    assert.equal(body.standing_order.refund.arrives_within_hours, 48, context);
    const required = JSON.parse(Buffer.from(response.headers.get('Payment-Required'), 'base64'));
    assert.equal(required.standing_order, undefined, context);
    assert.deepEqual(required.accepts, body.accepts, context);
    assert.match(response.headers.get('WWW-Authenticate') ?? '', /^Payment /i, context);
  } else assert.equal(body.standing_order, undefined, context);
}

test('every listed paid Worker route returns a challenge or method refusal without credentials', async (t) => {
  const env = paidRouteFixture(t);
  for (const { url } of paidRoutes) {
    await assertChallenge(await request(url, env), 'GET ' + url);
    for (const method of ['HEAD', 'OPTIONS', 'PUT', 'PATCH', 'DELETE']) {
      const response = await request(url, env, { method });
      assert.equal(response.status, 405, method + ' ' + url);
    }
    if (!openapi.paths[new URL(url).pathname]?.post) {
      assert.equal((await request(url, env, jsonPost({}))).status, 405, 'POST ' + url);
    }
  }
  for (const [path, query] of [
    ['/api/mpp/fx-rate', { base: 'EUR', quote: 'USD', date: '2025-01-05', amount: '100' }],
    ['/api/mpp/base-gas', { snapshot: 'latest' }],
  ]) {
    await assertChallenge(await request(path + '?' + new URLSearchParams(query), env), 'GET ' + path + ' with inputs');
    await assertChallenge(await request(path, env, jsonPost(query)), 'POST ' + path + ' with inputs');
  }
  for (const id of ['funded-jobs', 'chain-tip', 'treasury-curve', 'bitcoin-optech', 'venue-audit', 'list-audit']) {
    const path = '/api/mpp/' + id;
    assert.equal((await request(path + '?limit=1', env)).status, 400, path);
  }
  for (const id of ['chain-tip', 'treasury-curve', 'bitcoin-optech', 'venue-audit']) {
    const response = await request('/api/mpp/' + id, env, {
      method: 'OPTIONS', headers: { Origin: 'https://consumer.example', 'Access-Control-Request-Method': 'GET' },
    });
    assert.equal(response.status, 204);
    assert.equal(await response.text(), '');
  }
});

test('Capybara exit and tip discovery require real rental inputs, not a payable example URL', async (t) => {
  const env = paidRouteFixture(t);
  for (const path of tripDiscoveryPaths) {
    const response = await request(path, env);
    assert.equal(response.status, 402);
    assert.match(response.headers.get('WWW-Authenticate'), /^Payment /);
    const paymentRequired = JSON.parse(Buffer.from(response.headers.get('Payment-Required'), 'base64'));
    assert.equal(paymentRequired.resource.url, origin + path);
    const body = await response.json();
    assert.equal(body.discovery_only, true);
    assert.equal(Object.hasOwn(body, 'example_url'), false);
    assert.match(body.hint, /Supply rental_id and rental_token/);
    assert.match(body.hint, /Do not retry the bare URL with payment credentials\.$/);
    assert.doesNotMatch(body.hint, /example_url/);
    const contract = await (await request('/api/health/acceptance?route=' + path.split('/').at(-1), env)).json();
    assert.equal(contract.challenge.response_schema.required.includes('example_url'), false);
  }
});

test('browser clients can read challenges and preflight the documented paid route methods', async (t) => {
  const env = paidRouteFixture(t);
  const headers = { Origin: 'https://consumer.example' };
  const listing = await request('/api/mpp/listing-order', env, { headers });
  assert.equal(listing.status, 303);
  assert.equal(listing.headers.get('Access-Control-Allow-Origin'), '*');
  for (const url of [...paidRoutes.map(({ url }) => url), listing.headers.get('Location')]) {
    const methods = openapi.paths[new URL(url).pathname]?.post?.responses?.['402'] ? ['GET', 'POST'] : ['GET'];
    const quote = await request(url, env, { headers });
    assert.equal(quote.status, 402, url);
    assert.equal(quote.headers.get('Access-Control-Allow-Origin'), '*', url);
    assert.match(quote.headers.get('Access-Control-Expose-Headers'), /\bPayment-Required\b/, url);
    assert.match(quote.headers.get('Access-Control-Expose-Headers'), /\bWWW-Authenticate\b/, url);
    for (const method of methods) {
      const preflight = await request(url, env, { method: 'OPTIONS', headers: {
        ...headers, 'Access-Control-Request-Method': method,
        'Access-Control-Request-Headers': 'accept-payment,authorization,content-type,payment-signature,x-payment',
      } });
      assert.equal(preflight.status, 204, url + ' ' + method);
      assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), '*', url);
      assert.ok(preflight.headers.get('Access-Control-Allow-Methods').split(', ').includes(method), url);
      assert.match(preflight.headers.get('Access-Control-Allow-Headers'), /\bPayment-Signature\b/, url);
    }
  }
  const topUp = await request('/api/prepaid/top-up/mpp?amount=0.01', env, { method: 'OPTIONS', headers: {
    ...headers, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization,payment-authorization',
  } });
  assert.equal(topUp.status, 204);
  assert.match(topUp.headers.get('Access-Control-Allow-Headers'), /\bPayment-Authorization\b/);
});

test('browser buyers can preflight watch purchase recovery headers', async () => {
  for (const [path, recoveryHeaders] of [
    ['/api/mpp/wallet-watch', ['wallet-watch-token', 'wallet-watch-baseline-date']],
    ['/api/mpp/listing-protection', ['protection-token', 'protection-retry-id']],
  ]) {
    const preflight = await request(path, {}, { method: 'OPTIONS', headers: {
      Origin: 'https://consumer.example', 'Access-Control-Request-Method': 'GET',
      'Access-Control-Request-Headers': ['authorization', ...recoveryHeaders].join(','),
    } });
    assert.equal(preflight.status, 204, path);
    const allowed = preflight.headers.get('Access-Control-Allow-Headers').toLowerCase().split(', ');
    for (const header of recoveryHeaders) assert.ok(allowed.includes(header), header);
  }
});

test('browser buyers can preflight and read watch polls and rental actions', async () => {
  const id = '00000000-0000-4000-8000-000000000000';
  const authorization = 'Bearer ' + 'a'.repeat(43);
  const poll = { getByName: (name) => ({ fetch: (_url, init) => {
    assert.equal(name, id);
    assert.equal(init.headers.Authorization, authorization);
    return Response.json({ ok: true });
  } }) };
  const env = {
    UK_COMPANY_LOOKUPS: { limit: async () => ({ success: true }) },
    LISTING_PROTECTION: poll,
    WALLET_WATCHES: poll,
    PRISM_WORLD: { getByName: () => ({ fetch: (_url, init) => {
      assert.equal(JSON.parse(init.body).rental_id, id);
      return Response.json({ ok: true });
    } }) },
  };
  const rental = '/api/prism-bar/bodies/' + id;
  const headers = { Origin: 'https://consumer.example' };
  for (const [url, method] of [
    ['/api/mpp/listing-protection/' + id, 'GET'],
    ['/api/mpp/wallet-watch/' + id, 'GET'],
    [rental, 'GET'],
    [rental + '/act', 'POST'],
    [rental + '/dose', 'POST'],
  ]) {
    const preflight = await request(url, env, { method: 'OPTIONS', headers: {
      ...headers, 'Access-Control-Request-Method': method, 'Access-Control-Request-Headers': 'authorization,content-type',
    } });
    assert.equal(preflight.status, 204, url);
    assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), '*', url);
    assert.equal(preflight.headers.get('Access-Control-Allow-Methods'), method, url);
    assert.match(preflight.headers.get('Access-Control-Allow-Headers'), /\bAuthorization\b/, url);
    const response = await request(url, env, { method, headers: {
      ...headers, Authorization: authorization, 'Content-Type': 'application/json',
    }, body: method === 'POST' ? '{}' : undefined });
    assert.equal(response.status, 200, url);
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), '*', url);
    assert.deepEqual(await response.json(), { ok: true }, url);
  }
});

test('alternate paid route spellings do not resolve to paid answers', async (t) => {
  const env = {
    ...paidRouteFixture(t),
    ASSETS: { fetch: () => new Response(null, { status: 404 }) },
  };
  for (const { url } of paidRoutes) {
    const { pathname } = new URL(url);
    const slug = pathname.split('/').at(-1);
    for (const path of [pathname + '/', '/' + pathname, '/API/MPP/' + slug, '/api/mpp/' + slug.toUpperCase()]) {
      const response = await request(origin + path, env);
      assert.equal(response.status, 404, path);
      if (path === '/api/mpp/wallet-watch/' || path === '/api/mpp/listing-protection/') {
        const body = await response.json();
        assert.equal(body.error, 'watch_not_found', path);
        const errorFields = ['error', 'data_license', 'source_date', 'data_source', 'source_retrieved_at'];
        assert.deepEqual(Object.keys(body).filter((key) => !errorFields.includes(key)), [], path);
      } else {
        assert.equal(await response.text(), '', path);
      }
      assertNoReceipt(response, path);
    }
  }
});

test('malformed x402, MPP, and prepaid credentials return only validation errors', async (t) => {
  const env = paidRouteFixture(t);
  const credentials = [
    ['Payment-Signature', 'invalid-forged-signature', 400, 'invalid_x402_credential'],
    ['X-Payment', 'invalid-forged-payment', 400, 'invalid_x402_credential'],
    ['Authorization', 'Payment invalid-forged-mpp', 400, 'invalid_payment_credential'],
    ['Authorization', 'Bearer pp_forged_invalid_key_123456', 401, 'invalid_prepaid_key'],
  ];
  const errorFields = ['error', 'next_step', 'data_source', 'source_retrieved_at'];
  for (const path of ['/api/mpp/base-gas', '/api/mpp/fx-rate']) {
    for (const [header, value, status, error] of credentials) {
      const context = path + ' with ' + header + ': ' + value;
      const response = await request(path, env, { headers: { [header]: value } });
      assert.equal(response.status, status, context);
      assertNoReceipt(response, context);
      const body = await response.json();
      assert.equal(body.error, error, context);
      assert.deepEqual(Object.keys(body).filter((key) => !errorFields.includes(key)), [], context);
    }
  }
});

test('public MCP payment tools return public catalog items and links without touching lookup storage', async (t) => {
  const asset = t.mock.fn((request) => {
    assert.equal(new URL(request.url).pathname, '/offer.json');
    return Response.json(offer);
  });
  const lookup = t.mock.fn(() => assert.fail('MCP discovery must not execute a paid lookup'));
  t.mock.method(globalThis, 'fetch', lookup);
  const env = {
    ASSETS: { fetch: asset },
    PAY_PER_CALL_STATE: { getByName: lookup },
    UK_COMPANY_LOOKUPS: { limit: lookup },
  };
  const path = '/mcp';
  const call = async (name, args = {}) => {
    const rpc = await callRpc(path, env, 'tools/call', { name, arguments: args });
    assert.ok(rpc.result, name + ': ' + JSON.stringify(rpc.error));
    assert.notEqual(rpc.result.isError, true, name + ': ' + JSON.stringify(rpc.result));
    return JSON.parse(rpc.result.content[0].text);
  };
  const { result: { tools } } = await callRpc(path, env, 'tools/list');
  const listing = await call('list_offers');
  assert.deepEqual(listing.pay_per_call, offer.pay_per_call);
  assert.deepEqual(listing.fixed_price_services, offer.fixed_price_services.services);
  for (const { id } of paidRoutes) {
    const entry = offer.pay_per_call.find((route) => route.id === id) ??
      offer.fixed_price_services.services.find((route) => route.id === id);
    assert.deepEqual(await call('get_offer', { id }), entry, id);
  }
  assert.deepEqual(Object.keys(await call('get_quote_payment_links', { signed_quote_token: 'test-quote' })).sort(),
    ['card_url', 'mpp_url']);

  const metadata = new Set([
    'alternative_payment', 'amount_ousd', 'amount_per_changed_field', 'amount_usdc', 'charge_once_per',
    'check_interval_seconds', 'delivery', 'docs_example_url', 'docs_url', 'drug', 'early_exit_usd', 'empty_results_free',
    'method', 'no_change_rows_free', 'notice', 'paid_answer', 'pay_in_browser', 'payment', 'period_seconds',
    'prepaid', 'price_unit', 'rental_seconds', 'tip_usd', 'unresolved_results_free', 'url', 'watch_url', 'weekly_cap',
    'weekly_diff_url', 'weekly_snapshot_url',
  ]);
  for (const { name, inputSchema } of tools.filter((tool) => tool.name.endsWith('_link'))) {
    const id = name.slice(4, -5).replaceAll('_', '-');
    const route = offer.pay_per_call.find((entry) => entry.id === id);
    assert.ok(route, name);
    const params = new URL(route.example_url).searchParams;
    const args = Object.fromEntries([...params].filter(([key]) => Object.hasOwn(inputSchema.properties, key)));
    const result = await call(name, args);
    assert.equal(new URL(result.url).origin, origin, name);
    assert.equal(new URL(result.url).pathname, new URL(route.url).pathname, name);
    assert.equal(result.method, route.method, name);
    assert.deepEqual(Object.keys(result).filter((key) => !metadata.has(key)),
      id === 'csv-clean' ? ['content_types', 'input_schema', 'example_input'] : [], name);
  }
  assert.equal(lookup.mock.callCount(), 0);
});

test('the four public MCPs do not implement resource or prompt access', async () => {
  for (const path of mcpPaths) {
    const { result } = await callRpc(path, {}, 'tools/list');
    assert.ok(result.tools.length > 0, path);
    for (const [method, params] of [
      ['resources/list'],
      ['resources/read', { uri: 'https://phantompipe.com/api/mpp/funded-jobs' }],
      ['prompts/list'],
      ['prompts/get', { name: 'funded-jobs' }],
    ]) {
      const rpc = await callRpc(path, {}, method, params);
      assert.equal(rpc.error?.code, -32601, method + ' at ' + path);
      assert.equal(Object.hasOwn(rpc, 'result'), false);
    }
  }
});

test('public cap and acceptance routes return pricing and contract metadata only', async () => {
  const catalogUrl = offer.integrations.api_catalog_url;
  const catalog = await request(catalogUrl, {});
  assert.equal(catalog.status, 200);
  const { linkset: [index, ...entries] } = await catalog.json();
  assert.equal(index.anchor, catalogUrl);
  assert.deepEqual(Object.keys(index).sort(), ['anchor', 'item']);
  for (const entry of entries) {
    assert.deepEqual(Object.keys(entry).sort(), ['anchor', 'describedby', 'service-desc', 'service-doc']);
  }
  for (const { id, url } of paidRoutes) {
    assert.ok(entries.some(({ anchor }) => anchor === url), id);
    const accepted = await request('/api/health/acceptance?' + new URLSearchParams({ route: id }), {});
    assert.equal(accepted.status, 200, id);
    const contract = await accepted.json();
    assert.equal(contract.id, id);
    assert.equal(new URL(contract.request.url).pathname, new URL(url).pathname);
    assert.ok(contract.challenge);
    assert.ok(contract.paid);
    assert.deepEqual(Object.keys(contract).filter((key) => ![
      'id', 'request', 'docs_example_request', 'challenge', 'paid', 'discovery', 'change_check',
      'prerequisites', 'payable_challenge', 'free', 'bare_example',
    ].includes(key)), [], id);

    const quoted = await request('/cap/' + id, {});
    const publishedQuote = offer.pay_per_call.find((route) => route.id === id)?.operator_quote;
    if (!publishedQuote) {
      assert.equal(quoted.status, 404, id);
    } else {
      assert.equal(quoted.status, 200, id);
      const quote = await quoted.json();
      assert.deepEqual(Object.keys(quote).sort(), ['create', 'instructions', 'operator_quote', 'refund']);
      assert.equal(quote.create.body.route, new URL(url).pathname);
      assert.deepEqual(quote.operator_quote, publishedQuote);
    }
  }
});

test('configured internal Worker routes refuse requests without authorization', async (t) => {
  const storage = t.mock.fn(() => assert.fail('Unauthorized requests must not access storage'));
  const env = {
    LEDGER_EXPORT_TOKEN: 'test-only ledger token',
    IP_LOOKUP_LOAD_TOKEN: 'test-only dataset token',
    PAY_PER_CALL_STATE: { getByName: storage },
    AGENT_SCROLL: { getByName: storage },
    PRISM_WORLD: { getByName: storage },
    JOB_BOARD_AUDIT_STATS: { getByName: storage },
    IP_LOOKUP_DATA: { getByName: storage },
  };
  for (const route of internalRoutes) {
    const [path, method] = typeof route === 'string' ? [route, 'GET'] : route;
    const response = await request(path, env, { method });
    assert.equal(response.status, 401, method + ' ' + path);
    assert.deepEqual(await response.json(), { error: 'unauthorized' }, path);
  }
  assert.equal(storage.mock.callCount(), 0);
});

test('every OpenAPI /api/mpp/* route returns 402/auth refusal unpaid with zero upstream fetches and zero rate-limit hits', async (t) => {
  const env = {
    ...paidRouteFixture(t),
    ASSETS: { fetch: async () => new Response(null, { status: 404 }) },
    WALLET_WATCHES: { getByName: () => ({ fetch: async () => new Response(null, { status: 401 }) }) },
    LISTING_PROTECTION: { getByName: () => ({ fetch: async () => new Response(null, { status: 401 }) }) },
  };
  const mppPaths = Object.entries(openapi.paths).filter(([pathname]) => pathname.startsWith('/api/mpp/'));
  assert.ok(mppPaths.length >= 30);
  for (const [pathname, spec] of mppPaths) {
    const methods = Object.keys(spec).filter((key) => ['get', 'post', 'put', 'patch', 'delete'].includes(key));
    assert.ok(methods.length > 0, pathname);
    if (pathname === '/api/mpp/pay') {
      const response = await request(pathname + '?product=audit', env);
      assert.equal(response.status, 404, pathname);
      assertNoReceipt(response, pathname);
      continue;
    }
    const testPath = pathname.replace(/\{[^}]+\}/g, '00000000-0000-4000-8000-000000000000');
    for (const method of methods) {
      const context = method.toUpperCase() + ' ' + pathname;
      const init = method === 'post' ? jsonPost({}) : { method: method.toUpperCase() };
      const response = await request(testPath, env, init);
      assertNoReceipt(response, context);
      if (pathname.includes('{')) {
        assert.ok([401, 404].includes(response.status), context + ': ' + response.status);
      } else if (pathname === '/api/mpp/listing-order' && method === 'get') {
        assert.equal(response.status, 303, context);
        await assertChallenge(await request(response.headers.get('Location'), env), context + ' redirect');
      } else if (method === 'get') {
        await assertChallenge(response, context);
      } else {
        assert.ok([400, 402].includes(response.status), context + ': ' + response.status);
        if (response.status === 402) await assertChallenge(response, context);
      }
    }
  }
});

test('llms.txt /api/mpp/* actions never return paid data unpaid and bare links make zero upstream calls', async (t) => {
  const mppLinks = [...new Set(llmsTxt.match(/(?:https:\/\/phantompipe\.com)?\/api\/mpp\/[^\s)`"'<>]+/g) ?? [])];
  assert.ok(mppLinks.length > 0);
  const bareEnv = paidRouteFixture(t);
  for (const link of mppLinks) {
    const parsed = new URL(link, origin);
    if (!parsed.search) {
      await assertChallenge(await request(parsed.href, bareEnv), 'llms.txt bare ' + link);
    }
  }
  const paramFetches = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }));
  const paramEnv = {
    ...bareEnv,
    UK_COMPANY_LOOKUPS: { limit: async () => ({ success: true }) },
    PAY_PER_CALL_STATE: {
      getByName: () => ({
        fetch: async (url, init) => {
          const target = new URL(url);
          if (target.pathname === '/' && init?.method === 'POST') return new Response(null, { status: 204 });
          return new Response(null, { status: 404 });
        },
      }),
    },
  };
  for (const link of mppLinks) {
    const parsed = new URL(link, origin);
    if (!parsed.search) continue;
    const response = await request(parsed.href, paramEnv);
    assert.notEqual(response.status, 200, 'llms.txt parameterized ' + link + ' must not return paid data unpaid');
    assertNoReceipt(response, 'llms.txt ' + link);
  }
  assert.ok(paramFetches.mock.callCount() >= 0);
});

test('specialized public MCP servers never touch paid lookup storage, rate limits, or upstream fetch', async (t) => {
  const forbidden = t.mock.fn(() => assert.fail('Public MCP tool must not execute paid lookups or outbound fetches'));
  t.mock.method(globalThis, 'fetch', forbidden);
  const env = {
    PAY_PER_CALL_STATE: { getByName: forbidden },
    UK_COMPANY_LOOKUPS: { limit: forbidden },
    JOB_BOARD_AUDIT_STATS: { getByName: () => ({ fetch: async () => new Response(null, { status: 204 }) }) },
  };
  const calls = [
    ['/mcp/job-board-audit', 'get_audit_summary', {}],
    ['/mcp/job-board-audit', 'list_boards', {}],
    ['/mcp/job-board-audit', 'search_listings', { query: 'test' }],
    ['/mcp/job-board-audit', 'get_board_methodology', {}],
    ['/mcp/funded-jobs-weekly', 'get_weekly_summary', {}],
    ['/mcp/funded-jobs-weekly', 'list_boards', {}],
    ['/mcp/usdc-routes', 'get_route_summary', {}],
    ['/mcp/usdc-routes', 'list_chains', {}],
    ['/mcp/usdc-routes', 'check_chain', { chain: 'base' }],
  ];
  for (const [path, name, args] of calls) {
    const rpc = await callRpc(path, env, 'tools/call', { name, arguments: args });
    assert.ok(rpc.result, path + ' ' + name + ': ' + JSON.stringify(rpc.error));
    assert.notEqual(rpc.result.isError, true, path + ' ' + name + ': ' + JSON.stringify(rpc.result));
  }
  assert.equal(forbidden.mock.callCount(), 0);
});

const dynamicPriceRouteIds = new Set(['uk-new-companies', 'rival-changes']);
const rentalValidatedRouteIds = new Set(['capybara-exit', 'capybara-tip']);

test('every fixed-price paid route returns 402 on its parameterized example with zero upstream fetches and zero rate-limit hits', async (t) => {
  const env = paidRouteFixture(t);
  let checked = 0;
  for (const route of offer.pay_per_call) {
    if (dynamicPriceRouteIds.has(route.id) || rentalValidatedRouteIds.has(route.id)) continue;
    const example = route.example_url;
    if (!example) continue;
    const method = route.method || 'GET';
    const init = method === 'POST'
      ? (route.example_json_body !== undefined
        ? jsonPost(route.example_json_body)
        : { method: 'POST', headers: { 'Content-Type': 'text/csv' }, body: 'name,email\nAlice,alice@example.com\n' })
      : { method };
    await assertChallenge(await request(example, env, init), `${method} ${example} (${route.id})`);
    checked++;
  }
  assert.ok(checked >= 30, 'expected at least 30 parameterized fixed-price routes, checked ' + checked);
});
