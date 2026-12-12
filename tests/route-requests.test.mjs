import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Challenge } from 'mppx';
import offer from '../public/offer.json' with { type: 'json' };
import openapi from '../public/openapi.json' with { type: 'json' };
import mcpCard from '../public/.well-known/mcp.json' with { type: 'json' };
import site, { UkCompanyResults } from '../workers/site.mjs';
import { paymentState } from '../workers/payment-state.mjs';
import {
  internalRouteRequestsPath,
  routeRequestDocsUrl,
  routeRequestLink,
  routeRequestPath,
  routeRequestUrl,
} from '../workers/route-requests.mjs';

const origin = 'https://phantompipe.com';
const tempoRecipient = /^MPP_PAY_TO = "([^"]+)"$/m.exec(
  readFileSync(new URL('../wrangler.site.toml', import.meta.url), 'utf8'),
)[1];
const docsHtml = readFileSync(new URL('../public/docs/index.html', import.meta.url), 'utf8');
const llmsTxt = readFileSync(new URL('../public/llms-full.txt', import.meta.url), 'utf8');

function storage() {
  const values = new Map();
  return {
    kv: {
      get: (key) => structuredClone(values.get(key)),
      put: (key, value) => values.set(key, structuredClone(value)),
      delete: (key) => values.delete(key),
      *list({ prefix, startAfter, limit }) {
        const keys = [...values.keys()].sort()
          .filter((key) => key.startsWith(prefix) && (!startAfter || key > startAfter)).slice(0, limit);
        for (const key of keys) yield [key, structuredClone(values.get(key))];
      },
    },
    async list(options) { return new Map(this.kv.list(options)); },
    alarmAt: null,
    async getAlarm() { return this.alarmAt; },
    async setAlarm(at) { this.alarmAt = at; },
    transactionSync: (fn) => fn(),
    values,
  };
}

function fixture(extraEnv = {}) {
  const objects = new Map();
  const payments = paymentState(storage());
  const env = {
    MPP_NETWORK: 'tempo',
    MPP_PAY_TO: tempoRecipient,
    MPP_SECRET_KEY: 'test-only secret with more than 32 bytes',
    BASE_SETTLER_PRIVATE_KEY: 'test-only',
    BASE_RPC_URL: 'https://base.example',
    PAYMENTS_STATE: { getByName: () => payments },
    ASSETS: {
      fetch: async (req) => (new URL(req.url).pathname === '/offer.json'
        ? Response.json(offer)
        : new Response('not found', { status: 404 })),
    },
    PAY_PER_CALL_STATE: {
      getByName(name) {
        if (!objects.has(name)) {
          objects.set(name, new UkCompanyResults({ storage: storage(), waitUntil: () => {} }, env));
        }
        return { fetch: (url, init) => objects.get(name).fetch(new Request(url, init)) };
      },
    },
    ...extraEnv,
  };
  return {
    env,
    request: (path, init) => site.fetch(new Request(origin + path, init), env),
  };
}

test('GET, HEAD, and OPTIONS on /api/route-requests return the free schema and CORS headers', async () => {
  const { request } = fixture();
  const get = await request(routeRequestPath);
  assert.equal(get.status, 200);
  assert.equal(get.headers.get('Access-Control-Allow-Origin'), '*');
  const body = await get.json();
  assert.equal(body.endpoint, routeRequestUrl);
  assert.equal(body.method, 'POST');
  assert.equal(body.free, true);
  assert.equal(body.docs_url, routeRequestDocsUrl);
  assert.ok(body.fields.want);
  assert.ok(body.fields.expected_price);
  const tool = offer.free_tools.find(({ id }) => id === 'request-a-route');
  assert.equal(body.existing_routes_url, tool.existing_routes_url);
  assert.equal(body.company_card_url, tool.company_card_url);

  const head = await request(routeRequestPath, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');

  const options = await request(routeRequestPath, { method: 'OPTIONS' });
  assert.equal(options.status, 204);
  assert.match(options.headers.get('Access-Control-Allow-Methods'), /POST/);
});

test('POST /api/route-requests stores requests and /api/internal/route-requests reads them with auth and paging', async () => {
  const { env, request } = fixture({ LEDGER_EXPORT_TOKEN: 'secret-token' });
  const auth = { Authorization: 'Bearer secret-token' };

  const created1 = await request(routeRequestPath, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'CF-Connecting-IP': '198.51.100.10',
      'User-Agent': 'test-agent/1.0',
    },
    body: JSON.stringify({
      want: 'Daily EU VAT number validation with company name and registered address',
      expected_price: '0.002 USD/call',
      contact: 'agent@example.com',
      wallet: '0x0000000000000000000000000000000000000042',
      source_route: '/api/mpp/uk-company',
      example_query: 'DE123456789',
    }),
  });
  assert.equal(created1.status, 201);
  const body1 = await created1.json();
  assert.equal(body1.status, 'received');
  assert.match(body1.request_id, /^[0-9a-f-]{36}$/i);
  assert.equal(body1.want, 'Daily EU VAT number validation with company name and registered address');
  assert.equal(body1.expected_price, '0.002 USD/call');
  assert.equal(body1.contact, 'agent@example.com');
  assert.equal(body1.wallet, '0x0000000000000000000000000000000000000042');
  assert.equal(body1.source_route, '/api/mpp/uk-company');
  assert.equal(body1.example_query, 'DE123456789');
  assert.equal(body1.docs_url, routeRequestDocsUrl);
  assert.equal('user_agent' in body1, false);

  const created2 = await request(routeRequestPath, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.11' },
    body: JSON.stringify({ want: 'Real-time GitHub repo star velocity', expected_price: 0.005 }),
  });
  assert.equal(created2.status, 201);
  const body2 = await created2.json();
  assert.equal(body2.expected_price, '0.005');
  assert.equal(body2.contact, null);
  assert.equal(body2.wallet, null);

  assert.equal((await request(internalRouteRequestsPath)).status, 401);
  assert.equal((await request(internalRouteRequestsPath, { headers: { Authorization: 'Bearer wrong' } })).status, 401);
  assert.equal((await request(internalRouteRequestsPath, { method: 'POST', headers: auth })).status, 405);

  const page1 = await request(internalRouteRequestsPath + '?limit=1', { headers: auth });
  assert.equal(page1.status, 200);
  const page1Body = await page1.json();
  assert.equal(page1Body.requests.length, 1);
  assert.ok(page1Body.next_cursor);

  const page2 = await request(
    internalRouteRequestsPath + '?limit=1&cursor=' + encodeURIComponent(page1Body.next_cursor),
    { headers: auth },
  );
  assert.equal(page2.status, 200);
  const page2Body = await page2.json();
  assert.equal(page2Body.requests.length, 1);
  assert.equal(page2Body.next_cursor, null);

  const ids = new Set([page1Body.requests[0].request_id, page2Body.requests[0].request_id]);
  assert.deepEqual(ids, new Set([body1.request_id, body2.request_id]));

  const byId = await request(internalRouteRequestsPath + '?id=' + body1.request_id, { headers: auth });
  assert.equal(byId.status, 200);
  const byIdBody = await byId.json();
  assert.equal(byIdBody.request.request_id, body1.request_id);
  assert.equal(byIdBody.request.user_agent, 'test-agent/1.0');

  assert.equal((await request(internalRouteRequestsPath + '?id=not-a-uuid', { headers: auth })).status, 404);
  assert.equal((await request(internalRouteRequestsPath + '?limit=0', { headers: auth })).status, 400);
  assert.equal((await request(internalRouteRequestsPath + '?cursor=bad', { headers: auth })).status, 400);

  delete env.LEDGER_EXPORT_TOKEN;
  assert.equal((await request(internalRouteRequestsPath, { headers: auth })).status, 404);
});

test('POST /api/route-requests validates input, rejects oversized payloads, and enforces per-IP rate limits', async () => {
  const { request } = fixture();

  assert.equal((await request(routeRequestPath, { method: 'DELETE' })).status, 405);
  assert.equal((await request(routeRequestPath, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: '{}',
  })).status, 415);
  assert.equal((await request(routeRequestPath, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{"want":"x","expected_price":"' + 'a'.repeat(9000) + '"}',
  })).status, 413);
  assert.equal((await request(routeRequestPath, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: 'not-json',
  })).status, 400);
  assert.equal((await request(routeRequestPath, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ want: 'Missing price' }),
  })).status, 400);
  assert.equal((await request(routeRequestPath, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ want: 'Negative price', expected_price: -1 }),
  })).status, 400);

  for (let i = 0; i < 20; i++) {
    const res = await request(routeRequestPath, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.5' },
      body: JSON.stringify({ want: `Route ${i}`, expected_price: '0.001' }),
    });
    assert.equal(res.status, 201);
  }
  const limited = await request(routeRequestPath, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.5' },
    body: JSON.stringify({ want: 'Route 21', expected_price: '0.001' }),
  });
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get('Retry-After')) > 0);
});

test('bare paid route 402 responses preserve dual-rail headers and carry the request_a_route link', async () => {
  const { request } = fixture();
  for (const path of ['/api/mpp/uk-new-companies', '/api/mpp/wallet-check', '/api/mpp/domain-check', '/api/mpp/company-card', '/api/mpp/listing-check']) {
    const response = await request(path);
    assert.equal(response.status, 402, path);
    assert.ok(Challenge.fromResponse(response), path);
    assert.ok(response.headers.get('Payment-Required'), path);
    assert.match(response.headers.get('Link'), /api\/scroll\?ref=402/);
    const body = await response.json();
    assert.equal(Object.keys(body)[0], 'prepaid', path);
    assert.deepEqual(body.request_a_route, routeRequestLink, path);
    assert.equal(body.free_agent_scroll, 'https://phantompipe.com/api/scroll?ref=402', path);
  }
});

test('offer.json, llms.txt, /docs, openapi.json, and MCP discovery link the free request-a-route endpoint', async () => {
  const tool = offer.free_tools.find(({ id }) => id === 'request-a-route');
  assert.ok(tool);
  assert.equal(tool.url, routeRequestUrl);
  assert.equal(tool.docs_url, routeRequestDocsUrl);
  assert.equal(tool.method, 'POST');
  assert.ok(tool.example_json_body.want);
  assert.ok(tool.example_json_body.expected_price);

  assert.ok(llmsTxt.includes(routeRequestUrl));
  assert.ok(llmsTxt.includes(routeRequestDocsUrl));
  assert.ok(docsHtml.includes('id="request-a-route"'));
  assert.ok(docsHtml.includes(routeRequestUrl));
  assert.ok(openapi.paths[routeRequestPath]?.get?.responses[200]);
  assert.ok(openapi.paths[routeRequestPath]?.post?.responses[201]);
  assert.ok(mcpCard._meta['io.modelcontextprotocol.registry/publisher-provided'].request_a_route.includes(routeRequestPath));

  const { request } = fixture();
  const mcp = await request('/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'get_offer', arguments: { id: 'request-a-route' } },
    }),
  });
  assert.equal(mcp.status, 200);
  const rpc = await mcp.json();
  assert.deepEqual(rpc.result.structuredContent, tool);
});
