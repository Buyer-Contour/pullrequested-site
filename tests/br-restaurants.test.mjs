import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { validateDiscoveryExtension, validateDiscoveryExtensionSpec } from '@x402/extensions/bazaar';
import site from '../workers/site.mjs';
import { brRestaurantsPath, parseBrRestaurantQuery } from '../workers/br-restaurant-query.mjs';
import { isDocsExample, matchesDocsExample } from '../workers/docs-example-queries.mjs';
import { handleRouteHealthProbe, routeHealthProbePath } from '../workers/route-health.mjs';

const origin = 'https://phantompipe.com';
const url = origin + brRestaurantsPath;
const docs = origin + '/docs/#br-new-restaurants';
const cotia = '?city=Cotia&state=SP';
const noStorage = () => assert.fail('Request should not access payment storage');
const env = {
  MPP_NETWORK: 'tempo',
  MPP_PAY_TO: /^MPP_PAY_TO = "([^"]+)"/m.exec(readFileSync(new URL('../wrangler.site.toml', import.meta.url), 'utf8'))[1],
  MPP_SECRET_KEY: 'test-only secret with more than 32 bytes',
  BASE_SETTLER_PRIVATE_KEY: 'test-only',
  PAY_PER_CALL_STATE: { getByName: noStorage },
  PAYMENTS_STATE: { getByName: noStorage },
};
const request = (query = '', init, bindings = env) => site.fetch(new Request(url + query, init), bindings);

test('bare GET offers both rails for discovery without storing a payable challenge', async () => {
  const response = await request();
  assert.equal(response.status, 402);
  assert.match(response.headers.get('WWW-Authenticate'), /^Payment\s/);
  const base = JSON.parse(Buffer.from(response.headers.get('Payment-Required'), 'base64').toString());
  assert.equal(base.resource.url, url);
  assert.equal(base.accepts[0].amount, '750000');
  assert.deepEqual(validateDiscoveryExtensionSpec(base.extensions.bazaar), { valid: true });
  assert.deepEqual(validateDiscoveryExtension(base.extensions.bazaar), { valid: true });
  const body = await response.json();
  assert.equal(body.discovery_only, true);
  assert.equal(body.docs_url, docs);
  assert.equal(body.amount_usd, '0.75');
  assert.deepEqual(body.input_schema.required, ['city']);
  assert.deepEqual(body.example_input, { city: 'Cotia', state: 'SP' });
  assert.doesNotMatch(JSON.stringify(body.input_schema), /\(\?[=!]/);
  assert.equal(body.payment_options.prepaid.sample.requires_credited_top_up, false);
  assert.match(body.payment_options.prepaid.sample.next_step, /city=Cotia&state=SP&sample=true/);
  assert.equal((await request('', { headers: { Authorization: 'Payment invalid' } })).status, 400);
});

test('Cotia public sample is a one-row response with no payment state or receipt', async () => {
  const response = await request(cotia + '&sample=true');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Prepaid-Receipt'), null);
  assert.equal(response.headers.get('Payment-Receipt'), null);
  assert.equal(response.headers.get('Payment-Required'), null);
  const result = await response.json();
  assert.equal(result.city, 'COTIA');
  assert.equal(result.state, 'SP');
  assert.equal(result.municipality_code, '6361');
  assert.equal(result.snapshot_date, '2026-12-12');
  assert.equal(result.count, 1);
  assert.deepEqual(result.next, []);
  assert.deepEqual(result.restaurants.map(({ cnpj }) => cnpj), ['70584444000105']);
  const numeric = await request('?city=6361&state=sp&sample=true');
  assert.equal(numeric.status, 200);
  assert.deepEqual(await numeric.json(), result);
  assert.equal((await request(cotia + '&sample=true', { headers: { Authorization: 'Payment invalid' } })).status, 400);
});

test('public samples are rejected for every tested non-Cotia municipality', async () => {
  for (const query of ['?city=Sao+Paulo&state=SP', '?city=7107', '?city=Bom+Jesus&state=PI', '?city=Arco-Iris']) {
    const response = await request(query + '&sample=true');
    assert.equal(response.status, 400, query);
    const body = await response.json();
    assert.match(body.error, /Sample is only available for the public demo city Cotia, SP/);
    assert.equal(Object.hasOwn(body, 'restaurants'), false);
  }
});

test('Cotia full prepaid lookup submits the fixed price and 16 rows under the canonical snapshot scope', async () => {
  const events = [];
  const bindings = { ...env, PAY_PER_CALL_STATE: { getByName() {
    return { async fetch(target, { body }) {
      assert.equal(new URL(target).pathname, '/prepaid/purchase');
      const input = JSON.parse(body);
      events.push(input);
      return Response.json(input.result, { headers: { 'Prepaid-Receipt': 'test-only' } });
    } };
  } } };
  const init = { headers: { Authorization: 'Bearer pp_' + 'a'.repeat(64) } };
  const response = await request(cotia, init, bindings);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Prepaid-Receipt'), 'test-only');
  const result = await response.json();
  assert.equal(result.count, 16);
  assert.equal(result.restaurants.length, 16);
  assert.equal(result.source_url, 'https://dados-abertos-rf-cnpj.casadosdados.com.br/arquivos/2026-12-13/');
  assert.deepEqual(result.filters, { cnae: ['5611-2/01', '5611-2/03', '5620-1/04'], since: '2026-10-12' });
  assert.ok(result.next.some(({ route }) => route === 'sanctions-check'));
  assert.equal(events[0].units, '750000');
  assert.equal(events[0].free, false);
  const scope = brRestaurantsPath + ':' + JSON.stringify({ city: '6361', state: 'SP', ...result.filters }) + ':snapshot:2026-12-12';
  assert.equal(events[0].scope, scope);
  const replay = await request('?city=6361&state=sp&cnae=5620104,5611203,5611201', init, bindings);
  assert.equal(replay.status, 200);
  assert.equal(events[1].scope, scope);
});

test('municipality names ignore case and accents; ambiguous names list matching UFs', async () => {
  const lookup = (city) => parseBrRestaurantQuery(new URLSearchParams({ city }));
  const accented = lookup('SãO PaUlO');
  assert.equal(accented.city, '7107');
  assert.deepEqual(lookup('SAO PAULO'), accented);
  const ambiguous = await request('?city=Bom+Jesus');
  assert.equal(ambiguous.status, 400);
  assert.match(JSON.stringify(await ambiguous.json()), /Matching states: PB, PI, RN, RS, SC/);
  const selected = parseBrRestaurantQuery(new URLSearchParams('city=Bom+Jesus&state=pi'));
  assert.equal(selected.state, 'PI');
  assert.equal(lookup('6969').state, 'SP');
});

test('known city with no rows and a city with no rows after filtering both return free 200', async () => {
  const paid = { headers: { Authorization: 'Bearer pp_' + 'a'.repeat(64) } };
  const bindings = { ...env, PAY_PER_CALL_STATE: { getByName: () => ({ fetch: async (target, { body }) => {
    assert.equal(new URL(target).pathname, '/prepaid/purchase');
    const input = JSON.parse(body);
    assert.equal(input.free, true);
    return Response.json(input.result);
  } }) } };
  const emptyCity = await request('?city=Arco-Iris', paid, bindings);
  assert.equal(emptyCity.status, 200);
  const city = await emptyCity.json();
  assert.equal(city.municipality_code, '0790');
  assert.equal(city.count, 0);
  assert.deepEqual(city.restaurants, []);
  const emptyDate = await request(cotia + '&since=2026-12-12', paid, bindings);
  assert.equal(emptyDate.status, 200);
  assert.deepEqual((await emptyDate.json()).restaurants, []);
  const narrow = await request(cotia + '&since=2026-12-09&cnae=5620104&sample=true');
  assert.equal(narrow.status, 200);
  const sample = await narrow.json();
  assert.equal(sample.count, 1);
  assert.equal(sample.restaurants[0].primary_cnae, '5620-1/04');
});

test('invalid parameters and unsupported methods fail before accessing payment state', async () => {
  for (const query of ['?sample=true', '?city=', '?city=Not+A+City', '?city=Cotia&state=RJ',
    '?city=Cotia&state=ZZ', '?city=Cotia&city=6361', '?city=Cotia&cnae=5620-104',
    '?city=Cotia&cnae=', '?city=Cotia&since=2026-12-13', '?city=Cotia&since=2026-10-11',
    '?city=Cotia&since=2026-11-31', '?city=Cotia&sample=false', '?city=Cotia&bogus=1']) {
    assert.equal((await request(query)).status, 400, query);
  }
  for (const method of ['POST', 'HEAD']) {
    const response = await request(cotia, { method });
    assert.equal(response.status, 405);
    assert.equal(response.headers.get('Allow'), 'GET');
    if (method === 'HEAD') assert.equal(response.body, null);
  }
});

test('acceptance probe checks both rails and prepared content without saving payment state', async () => {
  const accepts = await (await site.fetch(new Request(origin + '/api/health/acceptance?route=br-new-restaurants'), env)).json();
  assert.equal(accepts.discovery.response_schema.properties.discovery_only.const, true);
  assert.equal(accepts.challenge.request.url, url + cotia);
  assert.equal(matchesDocsExample(new URL(accepts.docs_example_request.url)), true);
  assert.equal(matchesDocsExample(new URL(url + cotia)), false);
  assert.equal(isDocsExample({ route: 'br-new-restaurants', docs_example: true }), true);
  const query = { city: '6361', state: 'SP', cnae: ['5611-2/01', '5611-2/03', '5620-1/04'], since: '2026-10-12' };
  const query_hash = createHash('sha256').update(JSON.stringify(query) + ':snapshot:2026-12-12').digest('hex');
  assert.equal(isDocsExample({ route: 'br-new-restaurants', query_hash }), false);
  const internal = new Request('https://results.internal' + routeHealthProbePath + '?route=br-new-restaurants&bare=1&example=1', { method: 'POST' });
  const bindings = { ...env, PAYMENTS_STATE: { getByName: () => ({ fetch: noStorage }) } };
  const response = await handleRouteHealthProbe(internal, (probe) => site.fetch(probe, bindings));
  assert.deepEqual(await response.json(), {
    bare: { http_status: 402, mpp: true, x402: true },
    example: { http_status: 402, status: 'ok' },
  });
});
