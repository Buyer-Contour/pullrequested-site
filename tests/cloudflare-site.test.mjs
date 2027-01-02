import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { recoverMessageAddress } from 'viem';
import offer from '../public/offer.json' with { type: 'json' };
import { emailCheckDiscovery, emailCheckPath, emailCheckPrice } from '../workers/email-check.mjs';
import { fxLatestDiscovery, fxRateDescription, fxRateDiscovery, fxRatePath, fxRatePrice, fxRateQuerySchema } from '../workers/fx-rate.mjs';
import { ipLookupDataPath, ipLookupDiscovery, ipLookupPath, ipLookupPrice } from '../workers/ip-lookup.mjs';
import { weatherDiscovery, weatherPath, weatherPrice } from '../workers/weather.mjs';
import { basePayTo } from '../workers/pay-per-call-x402.mjs';
import site, { QuoteReceipts } from '../workers/site.mjs';
import { sanctionsCheckDiscovery, sanctionsCheckDocs, sanctionsCheckPath, sanctionsNotice } from '../workers/sanctions-check.mjs';
import { counterpartyCheckDiscovery, counterpartyCheckDocs, counterpartyCheckPath, counterpartyCheckPrice } from '../workers/counterparty-check.mjs';
import { fieldPrice, trackedFields } from '../workers/rival-sources.mjs';
import { tokenCheckDiscovery, tokenCheckPath, tokenCheckPrice } from '../workers/token-check.mjs';
import { baseGasDescription, baseGasDiscovery, baseGasPath, baseGasPrice } from '../workers/base-gas.mjs';
import { chainTipDescription, chainTipPath } from '../workers/chain-tip.mjs';
import { treasuryCurveDescription, treasuryCurvePath } from '../workers/treasury-curve.mjs';
import { bitcoinOptechDescription, bitcoinOptechPath } from '../workers/bitcoin-optech.mjs';
import { venueAuditDescription, venueAuditPath } from '../workers/venue-audit.mjs';
import { csvCleanDescription, csvCleanDiscovery, csvCleanPath, csvCleanPrice } from '../workers/csv-clean.mjs';
import { secFilingsDiscovery, secFilingsPath, secFilingsPrice } from '../workers/sec-filings.mjs';
import { webReadDiscovery, webReadExample, webReadPath, webReadPrice } from '../workers/web-read.mjs';
import { domainCheckDiscovery, domainCheckPath, domainCheckPrice } from '../workers/domain-check.mjs';
import { packageCheckDiscovery, packageCheckPath, packageCheckPrice } from '../workers/package-check.mjs';
import { ukCompanyDiscovery, ukCompanyPath, ukCompanyPrice } from '../workers/uk-company-profile.mjs';
import { walletCheckDiscovery, walletCheckPath } from '../workers/wallet-check.mjs';
import { payerCheckDescription, payerCheckDiscovery, payerCheckPath } from '../workers/payer-check.mjs';
import { walletWatchDiscovery, walletWatchPath, walletWatchPrice } from '../workers/wallet-watch.mjs';

const origin = 'https://phantompipe.com';
const stubStats = { getByName: () => ({ async incrementVariant() {} }) };
const env = {
  PAYMENTS_STATE: stubStats,
  ASSETS: {
    async fetch(request) {
      const { pathname } = new URL(request.url);
      try {
        const bytes = await readFile(new URL(`../public${pathname}`, import.meta.url));
        return new Response(request.method === 'HEAD' ? null : bytes);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        return new Response('Not found', { status: 404 });
      }
    },
  },
};

function get(path, init) {
  return site.fetch(new Request(origin + path, init), env);
}

test('the compact agent quick start puts the free contest and paid call before full discovery links', async () => {
  const response = await get('/llms.txt');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Content-Type'), 'text/plain; charset=utf-8');
  const guide = await response.text();
  assert.ok(Buffer.byteLength(guide) < 6000);
  assert.match(guide, /Free contest: 5 USDC prize[\s\S]*\/api\/contest\/entries[\s\S]*First paid API call: 0\.0015 USD[\s\S]*\/api\/mpp\/uk-new-companies\?sic=62012/);
  assert.match(guide, /HTTP 402[\s\S]*Payment-Required[\s\S]*WWW-Authenticate[\s\S]*Retry the same method/);
  for (const path of ['/llms-full.txt', '/openapi.json', '/docs/']) assert.ok(guide.includes(path));
  const tagged = await (await get('/llms.txt?v=media-1')).text();
  assert.ok(tagged.includes('(/llms-full.txt?v=media-1)'));
});

test('the public ledger updates as_of and generated_at together on UTC rollover without changing its figures', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-12T23:59:59Z') });
  const snapshot = JSON.parse(await readFile(new URL('../public/ledger.json', import.meta.url), 'utf8'));
  const response = await get('/ledger.json');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await response.json(), { ...snapshot, as_of: '2026-12-12', generated_at: '2026-12-12' });
  t.mock.timers.tick(1000);
  assert.deepEqual(await (await get('/ledger.json')).json(), { ...snapshot, as_of: '2026-12-13', generated_at: '2026-12-13' });
  assert.equal(await (await get('/ledger.json', { method: 'HEAD' })).text(), '');
});

test('the public ledger still returns its figures when paid-call stats are unavailable', async () => {
  const request = new Request(origin + '/ledger.json');
  const response = await site.fetch(request, { ...env, PAY_PER_CALL_STATE: {
    getByName: () => ({ fetch: async () => { throw new Error('ledger storage unavailable'); } }),
  } });
  assert.equal(response.status, 200);
  const ledger = await response.json();
  assert.equal(ledger.outside_buyer_revenue.amount_minor, 0);
  assert.equal(Object.hasOwn(ledger, 'outside_paid_calls_7d'), false);
});

test('successful tagged page GETs log the tag and path without other query parameters', async (t) => {
  const log = t.mock.method(console, 'log', () => {});
  const bar = await get('/prism-bar?r=mb-69b940de&extra=ignored');
  assert.equal(bar.status, 200);
  assert.match(bar.headers.get('Link'), /\/api\/prism-bar\/play\?ref=mb-69b940de>/);
  assert.equal((await get('/docs/?r=mb-docs')).status, 200);
  await get('/docs/?r=mb-docs', { method: 'HEAD' });
  await get('/docs/?r=mb-docs&r=ambiguous');
  await get('/missing?r=mb-missing');
  assert.deepEqual(log.mock.calls.map(({ arguments: args }) => args[0]), [
    { event: 'referral_page_view', referral_tag: 'mb-69b940de', path: '/prism-bar' },
    { event: 'referral_page_view', referral_tag: 'mb-docs', path: '/docs/' },
  ]);
});

test('heartbeat guide GETs log only an allowlisted placement', async (t) => {
  const log = t.mock.method(console, 'log', () => {});
  const path = '/scroll/heartbeat.md';
  const response = await get(path + '?via=colony&extra=ignored');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('Content-Type'), /^text\/markdown/);
  await get(path + '?via=buyer-contour', { method: 'HEAD' });
  await get(path + '?via=mcp-registry&via=colony');
  await get(path + '?via=unknown');
  assert.deepEqual(log.mock.calls.map(({ arguments: args }) => args[0]), [
    { event: 'scroll_heartbeat_guide_view', via: 'colony' },
  ]);
});

test('the REScheck landing page serves the offer and email intake on both URL forms', async () => {
  for (const path of ['/rescheck', '/rescheck/']) {
    const response = await get(path);
    assert.equal(response.status, 200);
    const page = await response.text();
    assert.ok(page.includes('<link rel="canonical" href="https://phantompipe.com/rescheck">'));
    assert.ok(page.includes('$79 per report'));
    assert.ok(page.includes('within 24 hours'));
    assert.ok(page.includes('href="mailto:dane@phantompipe.com?subject=REScheck%20report%20request"'));
    assert.ok(page.includes('fee is due after delivery'));
    assert.ok(page.includes('builder reviews, signs, and submits the report'));
  }
});

test('RFC 9727 catalog advertises every paid route and free intake with resolvable acceptance links', async () => {
  const { api_catalog_url, route_acceptance_url } = offer.integrations;
  const path = new URL(api_catalog_url).pathname;
  const link = `<${api_catalog_url}>; rel="api-catalog"`;
  for (const method of ['GET', 'HEAD']) {
    const home = await get('/', { method });
    assert.equal(home.status, 200);
    assert.equal(home.headers.get('Link'), link);
    if (method === 'HEAD') assert.equal(await home.text(), '');
  }
  const head = await get(path, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('Link'), link);
  assert.equal(await head.text(), '');
  assert.equal((await get(path, { method: 'POST' })).headers.get('Allow'), 'GET, HEAD');

  const response = await get(path);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Content-Type'), 'application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"');
  const { linkset: [catalog, ...routes] } = await response.json();
  assert.equal(catalog.anchor, api_catalog_url);
  const spec = await (await get('/openapi.json')).json();
  const llms = await (await get('/llms-full.txt')).text();
  const specPaidPaths = Object.entries(spec.paths).filter(([path, operations]) =>
    path.startsWith('/api/') && Object.values(operations).some((operation) => operation.responses?.['402']))
    .map(([path]) => origin + path);
  const intake = offer.free_tools.find(({ id }) => id === 'request-a-route');
  const catalogUrls = catalog.item.map(({ href }) => new URL(href));
  assert.deepEqual(catalogUrls.map((url) => url.origin + url.pathname).sort(), [...specPaidPaths, intake.url].sort());
  assert.deepEqual(routes.map(({ anchor }) => anchor), catalog.item.map(({ href }) => href));
  const { routes: metered, additional_routes } = await (await get(new URL(route_acceptance_url).pathname)).json();
  const contracts = new Map([...metered, ...additional_routes].map((contract) => [contract.id, contract]));
  assert.equal(contracts.size, routes.length);
  const offerLinks = new Set([...offer.pay_per_call, intake, offer.fixed_price_services,
    ...offer.fixed_price_services.services, offer.quote_payment.agent_mpp,
    offer.standing_order.mpp_top_up, offer.standing_order.weekly_cap_mpp_approval]
    .map(({ acceptance_test }) => acceptance_test).filter(Boolean));
  await Promise.all(routes.map(async (route) => {
    const [{ href: acceptanceLink }] = route.describedby;
    const url = new URL(acceptanceLink);
    assert.equal(url.origin + url.pathname, route_acceptance_url);
    assert.ok(offerLinks.has(acceptanceLink), acceptanceLink);
    assert.ok(llms.includes(acceptanceLink), acceptanceLink);
    assert.ok(route['service-desc'][0].href.startsWith(offer.integrations.openapi_url + '#/paths/'));
    assert.match(route['service-doc'][0].href, /^https:\/\/phantompipe\.com\//);
    const single = await get(url.pathname + url.search);
    assert.equal(single.status, 200);
    const contract = await single.json();
    assert.deepEqual(contract, contracts.get(url.searchParams.get('route')));
    assert.equal(new URL(contract.request.url).pathname, new URL(route.anchor).pathname);
    const paidOffer = offer.pay_per_call.find(({ id }) => id === contract.id);
    if (paidOffer) assert.equal(contract.docs_example_request.url, paidOffer.docs_example_url);
    if (contract.id === intake.id) {
      assert.equal(contract.challenge, null);
      const descriptor = await get(new URL(contract.request.url).pathname, contract.request);
      assert.equal(descriptor.status, contract.free.http_status);
      assert.equal((await descriptor.json()).free, true);
      assert.equal(contract.submission.request.method, intake.method);
      assert.deepEqual(contract.submission.request.body, intake.example_json_body);
      assert.equal(contract.submission.free.example_response.status, 'received');
    } else {
      assert.equal(contract.challenge.http_status, 402);
      assert.ok(contract.challenge.response_schema.required.length > 0);
      assert.equal(contract.paid.http_status, 200);
      assert.ok(contract.paid.example_response);
    }
  }));
});

test('IP dataset load routes require a dedicated write token before accessing storage', async () => {
  const binding = { idFromName() { assert.fail('unauthorized requests must not access storage'); } };
  for (const [action, method] of [['status', 'GET'], ['chunks', 'POST'], ['activate', 'POST']]) {
    const request = (token) => new Request(origin + ipLookupDataPath + action, {
      method, headers: token ? { Authorization: 'Bearer ' + token } : {},
    });
    const bindings = { ...env, IP_LOOKUP_DATA: binding, LEDGER_EXPORT_TOKEN: 'ledger-test-token' };
    assert.equal((await site.fetch(request('ledger-test-token'), bindings)).status, 404);
    const loadEnv = { ...bindings, IP_LOOKUP_LOAD_TOKEN: 'separate-test-token' };
    for (const token of [undefined, 'ledger-test-token']) {
      const denied = await site.fetch(request(token), loadEnv);
      assert.equal(denied.status, 401);
      assert.equal(denied.headers.get('WWW-Authenticate'), 'Bearer');
    }
  }
});

test('the Capybaras spectator page, catalog and API documentation resolve together', async () => {
  for (const path of ['/prism-bar', '/prism-bar/']) {
    const page = await get(path);
    assert.equal(page.status, 200);
    { const text = await page.text(); assert.match(text, /id="spot-panel"/); assert.doesNotMatch(text, /id="demo-button"/); }
  }
  assert.match(await (await get('/prism-bar/prism-bar.js')).text(), /\/api\/prism-bar\/world/);
  const { free_tools: tools, pay_per_call: paid } = await (await get('/offer.json')).json();
  assert.equal(tools.find(({ id }) => id === 'prism-bar-world').page_url, origin + '/prism-bar');
  const spec = await (await get('/openapi.json')).json();
  const docs = await (await get('/docs/')).text();
  const llms = await (await get('/llms-full.txt')).text();
  for (const id of ['capybara-body', 'capybara-exit', 'capybara-tip']) {
    const product = paid.find((entry) => entry.id === id);
    const route = new URL(product.url).pathname;
    for (const method of product.methods) {
      const info = spec.paths[route][method.toLowerCase()]['x-payment-info'];
      assert.deepEqual(info.prepaid, product.prepaid, id);
      assert.deepEqual(info.charge_once_per, product.charge_once_per, id);
    }
    assert.ok(docs.includes(route) && llms.includes(route), id);
  }
  assert.ok(spec.paths['/api/prism-bar/world'].get && spec.paths['/api/prism-bar/demo'].post && spec.paths['/api/prism-bar/bodies/{rental_id}/dose'].post);
  assert.match(await (await get('/sitemap.xml')).text(), /<loc>https:\/\/phantompipe\.com\/prism-bar<\/loc>/);
});

test('free x402 checker page, agent catalog, and API documentation resolve together', async () => {
  const page = await get('/x402-check/');
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /id="checker"/);
  assert.match(html, /href="\/listing\/">Get the \$1\.50 x402 listing fix/);
  assert.equal((await get('/x402-check')).status, 200);
  const script = await get('/x402-check/check.js');
  assert.equal(script.status, 200);
  assert.match(await script.text(), /fetch\('\/tools\/x402-check'/);
  const { free_tools: [checker] } = await (await get('/offer.json')).json();
  assert.equal(checker.page_url, origin + '/x402-check/');
  assert.equal(checker.url, origin + '/tools/x402-check');
  const spec = await (await get('/openapi.json')).json();
  assert.ok(spec.paths[new URL(checker.url).pathname].post.responses['200']);
  const { get: getChecker } = spec.paths[new URL(checker.url).pathname];
  assert.deepEqual(getChecker.parameters.map(({ name, in: location, required }) => [name, location, required]),
    [['url', 'query', true]]);
  assert.match(await (await get('/llms-full.txt')).text(), /https:\/\/phantompipe\.com\/x402-check\//);
  assert.match(await (await get('/sitemap.xml')).text(), /<loc>https:\/\/phantompipe\.com\/x402-check\/<\/loc>/);
});

test('free x402 checker uses the site router for its own bare GET and never forwards incoming authorization', async (t) => {
  const now = Date.parse('2026-12-10T12:00:00Z');
  t.mock.timers.enable({ apis: ['Date'], now });
  const target = origin + '/api/mpp/uk-new-companies';
  const paths = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const request = new URL(url);
    paths.push(request.pathname);
    assert.equal(request.hostname, 'api.cdp.coinbase.com');
    assert.equal(request.searchParams.get('payTo'), basePayTo.toLowerCase());
    assert.deepEqual(init.headers, { Accept: 'application/json' });
    return Response.json({ resources: [{ resource: target, quality: { lastCalledAt: '2026-11-11T13:00:00Z' } }] });
  });
  const response = await site.fetch(new Request(origin + '/tools/x402-check', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer do-not-forward' },
    body: JSON.stringify({ url: target + '?sic=62012#strip' }),
  }), {
    ...env,
    MPP_NETWORK: 'tempo',
    MPP_PAY_TO: basePayTo,
    MPP_SECRET_KEY: 'local-fixture-signing-secret-not-for-production',
    BASE_SETTLER_PRIVATE_KEY: 'local-presence-fixture',
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  const result = await response.json();
  assert.equal(result.url, target);
  assert.equal(result.bare_path.http_status, 402);
  assert.deepEqual(result.requirements.offers.map(({ version }) => version), [2, 1]);
  assert.equal(result.coinbase.status, 'indexed');
  assert.equal(result.coinbase.listed, true);
  assert.equal(result.coinbase.last_called_at, '2026-11-11T13:00:00.000Z');
  assert.equal(result.coinbase.estimated_drop_at, '2026-12-11T13:00:00.000Z');
  assert.equal(result.coinbase.days_left, 2);
  assert.equal(result.protection_watch_url, origin + '/api/mpp/listing-protection');
  assert.equal(result.listing_service_url, origin + '/listing/');
  assert.deepEqual(paths, ['/platform/v2/x402/discovery/merchant']);
});

test('free x402 checker buckets same-site US filings probes by visitor IP without burning lookup limits', async () => {
  const keys = [];
  const visitorIps = ['192.0.2.1', '192.0.2.2'];
  for (const ip of visitorIps) {
    const response = await site.fetch(new Request(origin + '/tools/x402-check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
      body: JSON.stringify({ url: origin + '/api/mpp/us-new-businesses' }),
    }), {
      ...env,
      MPP_NETWORK: 'tempo',
      MPP_PAY_TO: '0x' + '1'.repeat(40),
      MPP_SECRET_KEY: 'test-only configuration for payment challenges',
      BASE_SETTLER_PRIVATE_KEY: 'test-only',
      PAY_PER_CALL_STATE: { getByName: () => ({ fetch: async () => new Response(null, { status: 204 }) }) },
      UK_COMPANY_LOOKUPS: { limit: ({ key }) => {
        keys.push(key);
        return { success: key.startsWith('x402-check:') };
      } },
    });
    assert.equal((await response.json()).bare_path.http_status, 402);
  }
  assert.deepEqual(keys, visitorIps.map((ip) => 'x402-check:' + ip));
});

test('free x402 checker assumes HTTPS for hostnames with or without an exact path', async (t) => {
  const targets = [];
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    targets.push(target);
    assert.equal(init.redirect, 'manual');
    return new Response(null, { status: 404 });
  });
  const keys = [];
  for (const [url, expected] of [
    ['example.com', 'https://example.com/'],
    [' example.com/api/paid/?token=strip#strip ', 'https://example.com/api/paid/'],
  ]) {
    const response = await site.fetch(new Request(origin + '/tools/x402-check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '192.0.2.1' },
      body: JSON.stringify({ url }),
    }), { ...env, UK_COMPANY_LOOKUPS: { limit: ({ key }) => {
      keys.push(key);
      return { success: true };
    } } });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).url, expected);
  }
  assert.deepEqual(targets, ['https://example.com/', 'https://example.com/api/paid/']);
  assert.deepEqual(keys, ['x402-check:192.0.2.1', 'x402-check:192.0.2.1']);
});

test('free x402 checker normalizes scheme-free international hostnames and explicit default ports', async (t) => {
  const targets = [];
  t.mock.method(globalThis, 'fetch', async (target) => {
    targets.push(target);
    return new Response(null, { status: 404 });
  });
  for (const [url, expected] of [
    ['bücher.de/api', 'https://xn--bcher-kva.de/api'],
    ['example.com:443/api', 'https://example.com/api'],
  ]) {
    const response = await get('/tools/x402-check', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url }),
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).url, expected);
  }
  assert.deepEqual(targets, ['https://xn--bcher-kva.de/api', 'https://example.com/api']);
});

test('free x402 checker GET and POST share the same result and rate limit', async (t) => {
  const path = '/tools/x402-check';
  const url = 'example.com/paid/?token=do-not-echo#strip';
  const headers = { 'CF-Connecting-IP': '192.0.2.1' };
  const log = t.mock.method(console, 'log', () => {});
  const fetchMock = t.mock.method(globalThis, 'fetch', (target, init) => {
    assert.equal(target, 'https://example.com/paid/');
    assert.equal(init.redirect, 'manual');
    return new Response(null, { status: 404 });
  });
  const keys = [];
  const bindings = { ...env, UK_COMPANY_LOOKUPS: { limit: ({ key }) => {
    keys.push(key);
    return { success: keys.length <= 2 };
  } } };
  const getRequest = () => new Request(origin + path + '?' + new URLSearchParams({ url }), { headers });
  const getResponse = await site.fetch(getRequest(), bindings);
  const postResponse = await site.fetch(new Request(origin + path, {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ url }),
  }), bindings);
  assert.equal(getResponse.status, 200);
  assert.equal(postResponse.status, 200);
  assert.equal(getResponse.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await getResponse.json(), await postResponse.json());
  const limited = await site.fetch(getRequest(), bindings);
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('Retry-After'), '60');
  await assertCheckerProblem(limited, 'rate-limited');
  assert.equal(fetchMock.mock.callCount(), 2);
  assert.deepEqual(keys, Array(3).fill('x402-check:192.0.2.1'));
  assert.deepEqual(log.mock.calls.map(({ arguments: args }) => args), [
    [{ x402_check_method: 'GET' }], [{ x402_check_method: 'GET' }], [{ x402_check_rejection: 'rate-limited' }],
  ]);
});

test('free x402 checker enforces its rate limit before outbound checks', async (t) => {
  const log = t.mock.method(console, 'log', () => {});
  t.mock.method(globalThis, 'fetch', () => assert.fail('Rate-limited requests must not fetch'));
  const response = await site.fetch(new Request(origin + '/tools/x402-check', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '192.0.2.1' },
    body: JSON.stringify({ url: 'https://example.com/paid' }),
  }), { ...env, UK_COMPANY_LOOKUPS: { limit: ({ key }) => {
    assert.equal(key, 'x402-check:192.0.2.1');
    return { success: false };
  } } });
  assert.equal(response.status, 429);
  assert.equal(response.headers.get('Retry-After'), '60');
  await assertCheckerProblem(response, 'rate-limited');
  assert.deepEqual(log.mock.calls.map(({ arguments: args }) => args), [[{ x402_check_rejection: 'rate-limited' }]]);
});

async function assertCheckerProblem(response, reason) {
  assert.equal(response.headers.get('Content-Type'), 'application/problem+json');
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  const result = await response.json();
  assert.equal(result.type, origin + '/docs/#x402-check-' + reason);
  assert.equal(result.status, response.status);
  assert.ok(result.title);
  assert.ok(result.detail);
  assert.equal(typeof result.error, 'string');
  assert.equal(result.error, result.detail);
  assert.equal(result.listing_service_url, origin + '/listing/');
  if (reason === 'missing-url' || reason === 'method-not-allowed') {
    assert.deepEqual(result.example, {
      get: "curl -sS 'https://phantompipe.com/tools/x402-check?url=https%3A%2F%2Fphantompipe.com%2Fapi%2Fmpp%2Fuk-new-companies'",
      post: "curl -sS 'https://phantompipe.com/tools/x402-check' -H 'Content-Type: application/json' -d '{\"url\":\"https://phantompipe.com/api/mpp/uk-new-companies\"}'",
    });
  } else {
    assert.equal(result.example, undefined);
  }
  assert.doesNotMatch(JSON.stringify(result), /do-not-echo/);
}

test('free x402 checker rejects untrusted request formats and unsafe URLs before fetching', async (t) => {
  const path = '/tools/x402-check';
  const log = t.mock.method(console, 'log', () => {});
  t.mock.method(globalThis, 'fetch', () => assert.fail('Invalid requests must not fetch'));
  const getResponse = await get(path);
  assert.equal(getResponse.status, 400);
  await assertCheckerProblem(getResponse, 'missing-url');
  const getCases = [
    ['missing-url', ' '],
    ['invalid-url', 'https://user:do-not-echo@example.com/paid'],
    ['unsafe-host', 'https://127.0.0.1/'],
  ];
  for (const [reason, url] of getCases) {
    const response = await get(path + '?' + new URLSearchParams({ url }));
    assert.equal(response.status, 400);
    await assertCheckerProblem(response, reason);
  }
  const putResponse = await get(path, { method: 'PUT' });
  assert.equal(putResponse.status, 405);
  assert.equal(putResponse.headers.get('Allow'), 'GET, POST');
  await assertCheckerProblem(putResponse, 'method-not-allowed');
  const mediaResponse = await get(path, { method: 'POST', body: 'form-input' });
  assert.equal(mediaResponse.status, 415);
  await assertCheckerProblem(mediaResponse, 'unsupported-media-type');
  const cases = [
    ['invalid-body', 'invalid JSON do-not-echo'],
    ['invalid-body', '[]'],
    ['invalid-body', JSON.stringify({ url: 'https://example.com/' + 'a'.repeat(4096) })],
    ['missing-url', '{}'],
    ['missing-url', '{"url":" "}'],
    ...['https://127.0.0.1/', '127.0.0.1/', 'api.internal/paid'].map((url) =>
      ['unsafe-host', JSON.stringify({ url })]),
    ...['example.com:8443/paid', 'user@example.com/paid', 'http://example.com/paid', '//example.com/paid',
      '/api/paid', 'https://user:do-not-echo@example.com/paid'].map((url) => ['invalid-url', JSON.stringify({ url })]),
  ];
  for (const [reason, body] of cases) {
    const response = await get(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    assert.equal(response.status, 400);
    await assertCheckerProblem(response, reason);
  }
  const reasons = ['method-not-allowed', 'unsupported-media-type', ...cases.map(([reason]) => reason)];
  assert.deepEqual(log.mock.calls.map(({ arguments: args }) => args), [
    ...['missing-url', ...getCases.map(([reason]) => reason)].flatMap((reason) => [
      [{ x402_check_method: 'GET' }], [{ x402_check_rejection: reason }],
    ]),
    ...reasons.map((reason) => [{ x402_check_rejection: reason }]),
  ]);
});

test('Cloudflare serves the MCP Registry ownership proof as a plain-text Ed25519 record', async () => {
  const response = await get('/.well-known/mcp-registry-auth', { headers: { Accept: 'text/plain', 'User-Agent': 'mcp-registry/1.0' } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Content-Type'), 'text/plain; charset=utf-8');
  const proof = (await response.text()).trim();
  assert.match(proof, /^v=MCPv1; k=ed25519; p=[A-Za-z0-9+/]{43}=$/);
  assert.equal(Buffer.from(proof.split('p=')[1], 'base64').length, 32);
});

test('MCP Registry description fits the server schema limit', async () => {
  const manifest = JSON.parse(await readFile(new URL('../server.json', import.meta.url), 'utf8'));
  const { description } = manifest;
  assert.ok([...description].length <= 100);
  assert.match(description, /^Free Prism previews/);
  const { agent_scroll, prism_play } = manifest._meta['io.modelcontextprotocol.registry/publisher-provided'];
  assert.ok(agent_scroll.includes(origin + '/scroll/heartbeat.md?via=mcp-registry'));
  assert.match(prism_play, /^Preview a free fictional mood:.*Follow the second-turn link to start/);
  assert.ok(prism_play.includes(origin + '/prism/trip?experience=retreat&mood=rain&ref=mcpreg'));
  assert.ok(prism_play.includes(origin + '/prism/trip?experience=bar&mood=lantern&ref=mcpreg'));
  assert.deepEqual(manifest.remotes, [{ type: 'streamable-http', url: origin + '/mcp?ref=mcpreg' }]);
  const response = await get('/server.json');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('Content-Type'), /^application\/json/);
  assert.deepEqual(await response.json(), manifest);
  const head = await get('/server.json', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
});

test('API and MCP discovery assets agree with the public site routes', async () => {
  const offer = await (await get('/offer.json')).json();
  const { docs_url, openapi_url, mcp } = offer.integrations;
  assert.equal(docs_url, origin + '/docs/');
  assert.equal(openapi_url, origin + '/openapi.json');
  assert.equal(mcp.url, origin + '/mcp');
  assert.equal(mcp.server_card_url, origin + '/.well-known/mcp.json');
  assert.equal(mcp.server_manifest_url, origin + '/server.json');
  const [docs, openapi, card, home, llms, sitemap] = await Promise.all(
    ['/docs/', '/openapi.json', '/.well-known/mcp.json', '/', '/llms-full.txt', '/sitemap.xml'].map((path) => get(path)),
  );
  for (const result of [docs, openapi, card, home, llms, sitemap]) assert.equal(result.status, 200);
  const docsHtml = await docs.text();
  assert.match(docsHtml, /API &amp; <em>MCP docs/);
  assert.ok(docsHtml.includes('<a href="https://glama.ai/mcp/connectors/com.phantompipe/phantom-pipe">Glama</a>'));
  assert.match(docsHtml, /Preview in MCP.*take_prism_trip.*continue_prism_trip/);
  for (const result of [openapi, card]) assert.match(result.headers.get('Content-Type'), /^application\/json/);
  const spec = await openapi.json();
  for (const [id, names] of Object.entries({
    'listing-check': ['url'], 'listing-protection': ['url', 'wallet'], 'buyer-map': ['domain'],
    'uk-company': ['number'], 'web-read': ['url'], 'ip-lookup': ['ip'], 'wallet-check': ['address'],
    'payer-check': ['address'], 'wallet-watch': ['address'], 'token-check': ['address'], 'email-check': ['email'],
    'counterparty-check': ['address'], 'domain-check': ['domain'], 'company-card': ['domain'],
    'package-check': ['ecosystem', 'name', 'version'],
  })) {
    for (const name of names) {
      assert.equal(spec.paths['/api/mpp/' + id].get.parameters.find((parameter) => parameter.name === name)?.required, true, id + ':' + name);
    }
  }
  for (const id of ['sec-filings', 'weather', 'business-reachability', 'sanctions-check', 'name-lookup', 'fx-rate']) {
    assert.ok(spec.paths['/api/mpp/' + id].get.parameters.every(({ required }) => required !== true), id);
  }
  for (const [path, { post }] of Object.entries(spec.paths)) {
    if (!path.startsWith('/api/mpp/') || !post?.requestBody) continue;
    const hasQueryInput = post.parameters?.some(({ in: location }) => location === 'query');
    const acceptsEmptyInput = path === '/api/mpp/fx-rate' || path === '/api/mpp/base-gas';
    assert.equal(post.requestBody.required ?? false, !hasQueryInput && !acceptsEmptyInput, path);
  }
  assert.match(spec.openapi, /^3\.1\./);
  const proofs = spec['x-discovery'].ownershipProofs;
  assert.equal(proofs.length, 1);
  assert.equal(await recoverMessageAddress({ message: origin, signature: proofs[0] }), basePayTo);
  assert.equal(spec.info.title, 'Phantom Pipe UK New Companies API');
  assert.match(spec.info.description, /newly incorporated UK companies from the Companies House public register/);
  assert.ok(spec.info['x-guidance'].includes('GET /api/mpp/uk-new-companies?sic=62012&days=30'));
  assert.doesNotMatch(JSON.stringify(spec), /stripe|checkout|quote-pay-v1/i);
  for (const path of ['/api/checkout', '/api/pay', '/api/stripe-webhook', '/agent-pay-test']) {
    assert.ok(!(path in spec.paths), path);
  }
  const methods = { '/mcp': ['post'], '/quote': ['post'], '/quote/status/{request_id}': ['get'],
    '/q/{quote_or_product}': ['get'], '/api/mpp/pay': ['get'], '/api/stats/variants': ['get'], '/api/prepaid/refund': ['get', 'post'] };
  for (const [path, verbs] of Object.entries(methods)) {
    for (const verb of verbs) assert.ok(spec.paths[path][verb].responses);
  }
  const companies = offer.pay_per_call.find(({ id }) => id === 'uk-new-companies');
  const usFilings = offer.pay_per_call.find(({ id }) => id === 'us-new-businesses');
  const usOperation = spec.paths[new URL(usFilings.url).pathname].get;
  assert.equal(usOperation['x-payment-info'].price.amount, usFilings.payment.amount);
  assert.deepEqual(usOperation['x-payment-info'].protocols, spec.paths[new URL(companies.url).pathname].get['x-payment-info'].protocols);
  assert.deepEqual(usOperation.parameters.map(({ name }) => name), ['state', 'days', 'entity_type', 'keyword', 'sample']);
  assert.ok(usOperation.parameters.every(({ required }) => !required));
  assert.ok(usOperation.responses[402].headers['Payment-Required']);
  assert.match(docsHtml, /id="us-new-businesses"/);
  const walletCheck = offer.pay_per_call.find(({ id }) => id === 'wallet-check');
  for (const method of walletCheck.methods) {
    const operation = spec.paths[walletCheckPath][method.toLowerCase()];
    assert.equal(operation['x-payment-info'].price.amount, walletCheck.payment.amount);
    assert.deepEqual(operation['x-payment-info'].charge_once_per, walletCheck.charge_once_per);
    assert.ok(operation.security.some((entry) => 'PrepaidKey' in entry));
  }
  const { address, ...walletProperties } = spec.components.schemas.WalletCheck.properties;
  assert.deepEqual({ ...walletProperties, address: spec.components.schemas.WalletAddress },
    walletCheckDiscovery.outputSchema.properties);
  assert.deepEqual(spec.components.schemas.WalletCheck.required, walletCheckDiscovery.outputSchema.required);
  assert.match(spec.components.responses.WalletCheckPaymentRequired.headers['Payment-Required'].description, /extensions\.bazaar/);
  assert.ok(docsHtml.includes(walletCheck.example_url));
  assert.match(docsHtml, /id="wallet-check"/);
  assert.match(docsHtml, /get_wallet_check_link/);
  const payerCheck = offer.pay_per_call.find(({ id }) => id === 'payer-check');
  const payerOperation = spec.paths[payerCheckPath].get;
  assert.deepEqual(payerOperation.responses[200].content['application/json'].schema, payerCheckDiscovery.outputSchema);
  assert.deepEqual(payerOperation['x-payment-info'].charge_once_per, payerCheck.charge_once_per);
  assert.equal(payerOperation['x-payment-info'].price.amount, payerCheck.payment.amount);
  assert.ok(docsHtml.includes(payerCheck.example_url));
  const walletWatch = offer.pay_per_call.find(({ id }) => id === 'wallet-watch');
  for (const method of walletWatch.methods) {
    const operation = spec.paths[walletWatchPath][method.toLowerCase()];
    assert.equal(operation['x-payment-info'].price.amount, walletWatchPrice);
    assert.deepEqual(operation['x-payment-info'].prepaid, walletWatch.prepaid);
    assert.deepEqual(operation['x-payment-info'].charge_once_per, walletWatch.charge_once_per);
  }
  assert.deepEqual(walletWatch.example_json_body, walletWatchDiscovery.queryParams);
  assert.deepEqual(spec.paths[walletWatchPath + '/{watch_id}'].get.security, [{ WalletWatchToken: [] }]);
  assert.ok(docsHtml.includes(walletWatch.example_url));
  const tokenCheck = offer.pay_per_call.find(({ id }) => id === 'token-check');
  assert.deepEqual(tokenCheck.methods, ['GET', 'POST']);
  for (const method of tokenCheck.methods) {
    const { parameters, responses, 'x-payment-info': paymentInfo } = spec.paths[tokenCheckPath][method.toLowerCase()];
    assert.equal(parameters[0].schema.$ref, '#/components/schemas/TokenAddress');
    assert.equal(responses[200].$ref, '#/components/responses/TokenCheckResult');
    assert.deepEqual(paymentInfo.prepaid, tokenCheck.prepaid);
    assert.equal(paymentInfo.price.amount, tokenCheckPrice);
    assert.deepEqual(paymentInfo.charge_once_per, tokenCheck.charge_once_per);
  }
  assert.deepEqual(tokenCheck.example_json_body, tokenCheckDiscovery.queryParams);
  assert.deepEqual(spec.components.schemas.TokenCheck.required, tokenCheckDiscovery.outputSchema.required);
  assert.deepEqual({ ...spec.components.schemas.TokenCheck.properties, address: spec.components.schemas.TokenAddress },
    tokenCheckDiscovery.outputSchema.properties);
  assert.ok(docsHtml.includes(tokenCheck.example_url));
  const baseGas = offer.pay_per_call.find(({ id }) => id === 'base-gas');
  assert.equal(baseGas.example_url, baseGas.url);
  assert.match(baseGas.description, /maxFeePerGas.*ETH or USDC transfer costs/);
  assert.deepEqual(baseGas.charge_once_per, ['payer', 'block_number']);
  for (const rail of ['prepaid', 'alternative_payment', 'payment']) assert.equal(baseGas[rail].amount, '0.001');
  assert.deepEqual(baseGas.example_json_body, baseGasDiscovery.queryParams);
  assert.deepEqual(spec.components.schemas.BaseGasQuery, baseGasDiscovery.querySchema);
  const { BaseGas, PaidNextLinks } = spec.components.schemas;
  assert.deepEqual(BaseGas.properties.next, { $ref: '#/components/schemas/PaidNextLinks' });
  assert.deepEqual({ ...BaseGas, properties: { ...BaseGas.properties, next: PaidNextLinks } },
    baseGasDiscovery.outputSchema);
  assert.deepEqual(spec.components.responses.BaseGasResult.content['application/json'].example, baseGasDiscovery.outputExample);
  for (const method of baseGas.methods) {
    const operation = spec.paths[baseGasPath][method.toLowerCase()];
    assert.deepEqual(operation['x-payment-info'].prepaid, baseGas.prepaid);
    assert.equal(operation['x-payment-info'].price.amount, baseGasPrice);
    assert.deepEqual(operation['x-payment-info'].charge_once_per, baseGas.charge_once_per);
    for (const status of [200, 400, 401, 402, 429, 503]) assert.ok(operation.responses[status]);
  }
  assert.ok(docsHtml.includes(baseGas.example_url));
  assert.match(docsHtml, /id="token-check"/);
  assert.match(docsHtml, /get_token_check_link/);
  const emailCheck = offer.pay_per_call.find(({ id }) => id === 'email-check');
  assert.deepEqual(emailCheck.methods, ['GET', 'POST']);
  for (const method of emailCheck.methods) {
    const { parameters, responses, 'x-payment-info': paymentInfo } = spec.paths[emailCheckPath][method.toLowerCase()];
    assert.equal(parameters[0].schema.$ref, '#/components/schemas/EmailAddress');
    assert.equal(responses[200].$ref, '#/components/responses/EmailCheckResult');
    assert.equal(responses[503].$ref, '#/components/responses/EmailCheckUnavailable');
    assert.deepEqual(paymentInfo.prepaid, emailCheck.prepaid);
    assert.equal(paymentInfo.price.amount, emailCheckPrice);
    assert.deepEqual(paymentInfo.charge_once_per, emailCheck.charge_once_per);
  }
  assert.deepEqual(emailCheck.example_json_body, emailCheckDiscovery.queryParams);
  const emailSchema = spec.components.schemas.EmailCheck;
  assert.deepEqual({ ...emailSchema, properties: { ...emailSchema.properties, email: spec.components.schemas.EmailAddress } },
    emailCheckDiscovery.outputSchema);
  assert.ok(docsHtml.includes(emailCheck.example_url));
  assert.match(docsHtml, /id="email-check"/);
  assert.match(docsHtml, /get_email_check_link/);
  const secFilings = offer.pay_per_call.find(({ id }) => id === 'sec-filings');
  assert.deepEqual(secFilings.methods, ['GET', 'POST']);
  assert.deepEqual(secFilings.example_json_body, secFilingsDiscovery.queryParams);
  for (const method of secFilings.methods) {
    const operation = spec.paths[secFilingsPath][method.toLowerCase()];
    const payment = operation['x-payment-info'];
    assert.deepEqual(payment.prepaid, secFilings.prepaid);
    assert.equal(payment.price.amount, secFilingsPrice);
    assert.deepEqual(payment.charge_once_per, secFilings.charge_once_per);
  }
  assert.deepEqual(spec.components.schemas.SecFilings, secFilingsDiscovery.outputSchema);
  assert.deepEqual(spec.components.schemas.SecFilingsQuery, secFilingsDiscovery.querySchema);
  assert.ok(docsHtml.includes(secFilings.example_url));
  assert.match(docsHtml, /id="sec-filings"/);
  assert.match(docsHtml, /get_sec_filings_link/);
  const webRead = offer.pay_per_call.find(({ id }) => id === 'web-read');
  assert.deepEqual(webRead.methods, ['GET', 'POST']);
  assert.deepEqual(webRead.example_json_body, webReadDiscovery.queryParams);
  for (const method of webRead.methods) {
    const operation = spec.paths[webReadPath][method.toLowerCase()];
    const payment = operation['x-payment-info'];
    assert.deepEqual(payment.prepaid, webRead.prepaid);
    assert.equal(payment.price.amount, webReadPrice);
    assert.deepEqual(payment.charge_once_per, webRead.charge_once_per);
  }
  assert.deepEqual(spec.components.schemas.WebRead, webReadDiscovery.outputSchema);
  assert.deepEqual(spec.components.schemas.WebReadQuery, webReadDiscovery.querySchema);
  assert.ok(docsHtml.includes(webRead.example_url));
  assert.match(docsHtml, /id="web-read"/);
  assert.match(docsHtml, /get_web_read_link/);
  assert.doesNotMatch(JSON.stringify(spec.paths[webReadPath]) + JSON.stringify(webReadDiscovery), /\(\?[=!<]/);
  const domainCheck = offer.pay_per_call.find(({ id }) => id === 'domain-check');
  assert.deepEqual(domainCheck.methods, ['GET', 'POST']);
  for (const method of domainCheck.methods) {
    const { parameters, responses, 'x-payment-info': payment } = spec.paths[domainCheckPath][method.toLowerCase()];
    assert.equal(parameters[0].schema.$ref, '#/components/schemas/DomainCheckInput');
    assert.equal(responses[200].$ref, '#/components/responses/DomainCheckResult');
    assert.deepEqual(payment.prepaid, domainCheck.prepaid);
    assert.equal(payment.price.amount, domainCheckPrice);
    assert.deepEqual(payment.charge_once_per, domainCheck.charge_once_per);
  }
  assert.deepEqual(domainCheck.example_json_body, domainCheckDiscovery.queryParams);
  assert.deepEqual(spec.components.schemas.DomainCheckInput, domainCheckDiscovery.querySchema.properties.domain);
  const { DomainCheck: domainSchema } = spec.components.schemas;
  assert.deepEqual(domainSchema.properties.next, { $ref: '#/components/schemas/PaidNextLinks' });
  assert.deepEqual({ ...domainSchema, properties: { ...domainSchema.properties, domain: spec.components.schemas.DomainCheckInput,
    next: PaidNextLinks } }, domainCheckDiscovery.outputSchema);
  assert.ok(docsHtml.includes(domainCheck.example_url));
  assert.match(docsHtml, /id="domain-check"/);
  assert.match(docsHtml, /get_domain_check_link/);
  const packageCheck = offer.pay_per_call.find(({ id }) => id === 'package-check');
  assert.deepEqual(packageCheck.methods, ['GET', 'POST']);
  assert.deepEqual(packageCheck.example_json_body, packageCheckDiscovery.queryParams);
  for (const method of packageCheck.methods) {
    const { parameters, responses, 'x-payment-info': payment } = spec.paths[packageCheckPath][method.toLowerCase()];
    assert.deepEqual(parameters.map(({ name }) => name), Object.keys(packageCheckDiscovery.queryParams));
    assert.equal(responses[200].content['application/json'].schema.$ref, '#/components/schemas/PackageCheck');
    assert.deepEqual(payment.prepaid, packageCheck.prepaid);
    assert.equal(payment.price.amount, packageCheckPrice);
    assert.deepEqual(payment.charge_once_per, packageCheck.charge_once_per);
  }
  assert.deepEqual(spec.components.schemas.PackageCheck, packageCheckDiscovery.outputSchema);
  assert.deepEqual(spec.components.schemas.PackageCheckQuery, packageCheckDiscovery.querySchema);
  assert.ok(docsHtml.includes(packageCheck.example_url));
  assert.match(docsHtml, /id="package-check"/);
  assert.match(docsHtml, /get_package_check_link/);
  const fxRate = offer.pay_per_call.find(({ id }) => id === 'fx-rate');
  assert.deepEqual(fxRate.methods, ['GET', 'POST']);
  assert.deepEqual(fxRate.example_json_body, fxRateDiscovery.queryParams);
  for (const method of fxRate.methods) {
    const payment = spec.paths[fxRatePath][method.toLowerCase()]['x-payment-info'];
    assert.deepEqual(payment.prepaid, fxRate.prepaid);
    assert.equal(payment.price.amount, fxRatePrice);
    assert.deepEqual(payment.charge_once_per, fxRate.charge_once_per);
  }
  const { FxLatestRates, FxRate, PaidNextLinks: fxNext } = spec.components.schemas;
  assert.deepEqual({ ...FxRate, properties: { ...FxRate.properties, next: fxNext } }, fxRateDiscovery.outputSchema);
  assert.deepEqual({ ...FxLatestRates, properties: { ...FxLatestRates.properties, next: fxNext } }, fxLatestDiscovery.outputSchema);
  assert.deepEqual(spec.components.schemas.FxRateQuery, fxRateQuerySchema);
  assert.ok(docsHtml.includes(fxRate.example_url.replaceAll('&', '&amp;')));
  assert.match(docsHtml, /id="fx-rate"/);
  assert.match(docsHtml, /get_fx_rate_link/);
  const ipLookup = offer.pay_per_call.find(({ id }) => id === 'ip-lookup');
  assert.deepEqual(ipLookup.example_json_body, ipLookupDiscovery.queryParams);
  assert.deepEqual(ipLookup.methods, ['GET', 'POST']);
  for (const method of ipLookup.methods) {
    const op = spec.paths[ipLookupPath][method.toLowerCase()];
    assert.deepEqual(op['x-payment-info'].prepaid, ipLookup.prepaid);
    assert.equal(op['x-payment-info'].price.amount, ipLookupPrice);
    assert.deepEqual(op['x-payment-info'].charge_once_per, ipLookup.charge_once_per);
    assert.deepEqual(Object.keys(op.responses), ['200', '400', '402', '503']);
  }
  const { IpLookup, IpLookupQuery } = spec.components.schemas;
  assert.deepEqual(IpLookupQuery, ipLookupDiscovery.querySchema);
  assert.deepEqual({ ...IpLookup, properties: { ...IpLookup.properties, next: PaidNextLinks } }, ipLookupDiscovery.outputSchema);
  assert.ok(docsHtml.includes(ipLookup.example_url));
  assert.match(docsHtml, /id="ip-lookup"/);
  assert.match(docsHtml, /get_ip_lookup_link/);
  assert.ok(docsHtml.includes('<a href="https://db-ip.com">IP Geolocation by DB-IP</a>'));

  const weather = offer.pay_per_call.find(({ id }) => id === 'weather');
  assert.deepEqual(weather.methods, ['GET']);
  const weatherPayment = spec.paths[weatherPath].get['x-payment-info'];
  assert.deepEqual(weatherPayment.prepaid, weather.prepaid);
  assert.equal(weatherPayment.price.amount, weatherPrice);
  assert.deepEqual(weatherPayment.charge_once_per, weather.charge_once_per);
  assert.deepEqual(spec.components.schemas.WeatherQuery, weatherDiscovery.querySchema);
  assert.deepEqual(spec.components.schemas.Weather, weatherDiscovery.outputSchema);
  assert.deepEqual(spec.components.responses.WeatherResult.content['application/json'].example, weatherDiscovery.outputExample);
  assert.ok(docsHtml.includes(weather.example_url.replaceAll('&', '&amp;')));
  assert.match(docsHtml, /id="weather"/);
  assert.match(docsHtml, /get_weather_link/);
  const nameLookup = offer.pay_per_call.find(({ id }) => id === 'name-lookup');
  for (const method of nameLookup.methods) {
    const operation = spec.paths['/api/mpp/name-lookup'][method.toLowerCase()];
    assert.equal(operation['x-payment-info'].price.amount, nameLookup.payment.amount);
    assert.deepEqual(operation['x-payment-info'].charge_once_per, nameLookup.charge_once_per);
    assert.equal(operation['x-payment-info'].empty_results_free, true);
    assert.deepEqual(operation['x-payment-info'].protocols, spec.paths[walletCheckPath].get['x-payment-info'].protocols);
    assert.ok(operation.security.some((entry) => 'PrepaidKey' in entry));
  }
  const { nameLookupDiscovery } = await import('../workers/name-lookup.mjs');
  assert.deepEqual(spec.components.schemas.NameLookup, nameLookupDiscovery.outputSchema);
  assert.deepEqual(spec.components.schemas.NameLookupQuery, nameLookupDiscovery.querySchema);
  assert.ok(docsHtml.includes(nameLookup.example_url));
  assert.match(docsHtml, /id="name-lookup"/);
  assert.match(docsHtml, /get_name_lookup_link/);
  assert.doesNotMatch(JSON.stringify(spec.paths['/api/mpp/name-lookup']) + JSON.stringify(nameLookupDiscovery), /\(\?[=!<]/);
  const ukCompany = offer.pay_per_call.find(({ id }) => id === 'uk-company');
  for (const method of ukCompany.methods) {
    const operation = spec.paths[ukCompanyPath][method.toLowerCase()];
    assert.equal(operation['x-payment-info'].price.amount, ukCompanyPrice);
    assert.deepEqual(operation['x-payment-info'].charge_once_per, ukCompany.charge_once_per);
    assert.equal(operation['x-payment-info'].prepaid.recommended, true);
  }
  assert.deepEqual(spec.components.schemas.UKCompanyResult, ukCompanyDiscovery.outputSchema);
  assert.deepEqual(spec.components.schemas.UKCompanyNumber, ukCompanyDiscovery.querySchema.properties.number);
  assert.ok(docsHtml.includes(ukCompany.example_url));
  assert.match(docsHtml, /id="uk-company"/);
  const lookup = spec.paths[new URL(companies.url).pathname].get;
  assert.match(lookup.summary, /^Poll UK incorporations for free daily:.*next_since.*same filter.*since=<cursor>/);
  assert.match(lookup.summary, /0\.0015 USDC per returned row on Base/);
  assert.match(lookup.description, /changed:false is free; pay only when new companies appear/);
  assert.match(lookup.description, /lead lists of recent UK incorporations from Companies House.*SIC codes.*1–90 day incorporation window.*registered-office towns/);
  assert.match(lookup.description, /company name, company number, incorporation date, SIC codes, registered-office town when available, and a link to the Companies House record/);
  assert.match(companies.description, /lead lists of recent UK incorporations from Companies House by SIC code.*optional registered-office town/);
  assert.match(docsHtml, /Check for new companies for free/);
  assert.equal(lookup['x-payment-info'].price.amount, companies.payment.amount);
  assert.equal(lookup['x-payment-info'].price.unit, companies.price_unit);
  assert.equal(lookup['x-payment-info'].price.mode, 'dynamic');
  assert.equal(lookup.parameters.find(({ name }) => name === 'limit').schema.maximum, 500);
  assert.deepEqual(lookup['x-payment-info'].protocols, [
    { mpp: { method: 'tempo', intent: 'charge', currency: '0x20c0000000000000000000006a37da5c996874be' } },
    { x402: {} },
  ]);
  assert.deepEqual(lookup['x-payment-info'].offers.map(({ method, intent, currency, amount }) => ({
    method, intent, currency, amount,
  })), [{ method: 'tempo', intent: 'charge', currency: '0x20c0000000000000000000006a37da5c996874be', amount: '1500' }]);
  assert.deepEqual(lookup.parameters.find(({ name }) => name === 'sic').schema.examples, [['62012']]);
  assert.equal(lookup['x-example-url'], companies.example_url);
  assert.equal(companies.pay_in_browser, companies.example_url);
  assert.ok(docsHtml.includes(`href="${companies.pay_in_browser}"`));
  assert.ok(docsHtml.includes(`href="${offer.integrations.x402_discovery_url}"`));
  assert.equal(lookup['x-payment-info'].empty_results_free, true);
  assert.deepEqual(spec.components.schemas.WalletCheck.properties.amount_usd.enum, ['0.001', '0.0015']);
  assert.deepEqual(spec.components.schemas.BuyerMap.properties.amount_usd.enum, ['0.000', '0.001', '0.0015']);
  const rival = offer.pay_per_call.find(({ id }) => id === 'rival-changes');
  const rivalLookup = spec.paths[new URL(rival.url).pathname].get;
  assert.deepEqual(rivalLookup['x-payment-info'].price, {
    mode: 'dynamic', currency: 'USD', min: fieldPrice, max: (trackedFields.length * Number(fieldPrice)).toFixed(2),
    amount_per_changed_field: fieldPrice,
  });
  assert.ok(rivalLookup.security.some((entry) => 'PrepaidKey' in entry));
  assert.match(rival.prepaid.funding_note, /same Bearer key.*cover the quoted amount/);
  assert.equal(rivalLookup['x-payment-info'].prepaid.funding_note, rival.prepaid.funding_note);
  assert.match(docsHtml, /Funding rival reports:.*must cover the quoted/);
  const balancePolicy = 'Unused balance never expires and is refunded on request to the wallet that paid.';
  assert.ok(docsHtml.includes(balancePolicy));
  assert.ok(docsHtml.indexOf('Refundable prepaid Base USDC (recommended)') < docsHtml.indexOf('<strong>Base x402:</strong>'));
  assert.ok(docsHtml.includes('POST /api/prepaid/refund'));
  assert.equal(spec.components.parameters.PrepaidAmount.name, 'amount');
  const prepaidAmountPattern = new RegExp(spec.components.parameters.PrepaidAmount.schema.pattern);
  assert.match('5.00', prepaidAmountPattern);
  assert.doesNotMatch('5.000001', prepaidAmountPattern);
  for (const path of ['/api/prepaid/keys', '/api/prepaid/top-up']) {
    assert.deepEqual(spec.paths[path].post.parameters, [{ $ref: '#/components/parameters/PrepaidAmount' }]);
  }
  for (const product of offer.pay_per_call.filter(({ prepaid }) => prepaid)) {
    const info = spec.paths[new URL(product.url).pathname][product.method.toLowerCase()]['x-payment-info'];
    assert.equal(Object.keys(info)[0], 'prepaid');
    assert.ok(Object.keys(product).indexOf('prepaid') < Object.keys(product).indexOf('payment'));
    const { prepaid } = info;
    for (const terms of [product.prepaid, prepaid]) {
      assert.equal(terms.recommended, true);
      assert.equal(terms.refund.request, 'POST /api/prepaid/refund');
      assert.equal(terms.refund.status, 'GET /api/prepaid/refund?request_id=<request_id>');
      assert.equal(terms.min_deposit_usdc, '0.005001');
      assert.equal(terms.max_deposit_usdc, '5.000000');
      assert.match(terms.deposit_quote, /\?amount=5\.00.*default 0\.005001–0\.010000/);
      assert.equal(terms.balance_policy, balancePolicy);
    }
  }
  assert.match(docsHtml, /id="uk-new-companies"/);
  assert.match(docsHtml, /get_rival_changes_link/);
  assert.match(docsHtml, /"id":"uk-new-companies"/);
  assert.ok(docsHtml.indexOf('id="first-call"') < docsHtml.indexOf('id="quotes"'));
  for (const { page_url } of offer.fixed_price_services.services.filter((item) => item.page_url)) {
    const page = new URL(page_url).pathname;
    assert.ok(docsHtml.includes(`href="${page}"`));
    for (const path of [page, page.slice(0, -1)]) {
      assert.ok(spec.paths[path].get.responses[200]);
      assert.ok(spec.paths[path].head.responses[200]);
    }
  }
  const cardData = await card.json();
  assert.match(cardData.description, /Companies House lead lists/);
  assert.equal(cardData.description, (await (await get('/server.json')).json()).description);
  assert.match(cardData.description, /SEC EDGAR/);
  assert.match(cardData._meta['io.modelcontextprotocol.registry/publisher-provided'].fx_rate, /ECB reference rates/);
  assert.deepEqual(cardData.remotes, [{ type: mcp.transport, url: mcp.url }]);
  assert.equal(cardData.version, '1.0.10');
  assert.equal(cardData.version, mcp.version);
  assert.equal(cardData.version, (await (await get('/server.json')).json()).version);
  const homepage = await home.text();
  const guide = await llms.text();
  assert.ok(guide.includes(balancePolicy));
  assert.match(homepage, /<title>Phantom Pipe — UK Companies House Lookup and Go-to-Market Research<\/title>/);
  assert.match(homepage, /<meta name="description" content="Build lead lists of recently incorporated UK companies from Companies House by SIC code, date range, and optional registered-office town\./);
  assert.match(guide, /lead lists of recent UK incorporations from Companies House by SIC code, date range, and optional registered-office town/);
  assert.ok(guide.includes(companies.example_url));
  assert.ok(guide.includes(walletCheck.example_url));
  assert.ok(guide.includes(tokenCheck.example_url));
  assert.ok(guide.indexOf(rival.example_url) < guide.indexOf('## Integrate'));
  assert.match(guide, /Use `amount` to request a deposit large enough to cover the report/);
  for (const asset of [docsHtml, guide, JSON.stringify(offer)]) {
    assert.doesNotMatch(asset, /stripe|checkout|quote-pay-v1/i);
  }
  const sitemapXml = await sitemap.text();
  for (const url of [docs_url, openapi_url, mcp.url]) {
    assert.ok(homepage.includes(`href="${new URL(url).pathname}"`));
    assert.ok(guide.includes(url));
  }
  for (const url of [docs_url, openapi_url, mcp.server_card_url]) assert.ok(sitemapXml.includes(`<loc>${url}</loc>`));
});

function withQuoteReceipts(paymentsState = stubStats) {
  const receipts = new Map();
  return (path, init) => site.fetch(new Request(origin + path, init), {
    ...env,
    PAYMENTS_STATE: paymentsState,
    QUOTE_RECEIPTS: {
      getByName(id) {
        if (!receipts.has(id)) {
          const values = new Map();
          const kv = { get: (key) => values.get(key), put: (key, value) => values.set(key, value) };
          receipts.set(id, new QuoteReceipts({ storage: { kv, async setAlarm() {} } }));
        }
        return { fetch: (url, options) => receipts.get(id).fetch(new Request(url, options)) };
      },
    },
  });
}

test('variant stats report only successful tagged discovery fetches and forwarded quote requests', async (t) => {
  const counts = [];
  const day = new Date().toISOString().slice(0, 10);
  const request = withQuoteReceipts({
    getByName(name) {
      assert.equal(name, 'variant-stats');
      return {
        incrementVariant(event, variant) { counts.push({ day, event, variant, count: 1 }); },
        listVariants() { return counts; },
      };
    },
  });
  const rewrites = [];
  globalThis.HTMLRewriter = class {
    on(selector, handler) {
      handler.element({ setAttribute: (name, value) => rewrites.push([selector, name, value]) });
    }
    transform(response) { return response; }
  };
  t.after(() => { delete globalThis.HTMLRewriter; });
  await request('/?v=media-1');
  await request('/quote?v=media-1');
  assert.deepEqual(rewrites, [
    ['a[href="/quote"]', 'href', '/quote?v=media-1'],
    ['a[href="/offer.json"]', 'href', '/offer.json?v=media-1'],
    ['a[href="/llms.txt"]', 'href', '/llms.txt?v=media-1'],
    ['a[href="/services/"]', 'href', '/services/?v=media-1'],
    ['form[name="quote"]', 'action', '/thanks/?v=media-1'],
  ]);
  const offerResponse = await request('/offer.json?v=media-1');
  assert.equal(offerResponse.headers.get('Cache-Control'), 'no-store');
  const offer = await offerResponse.json();
  const quoteUrl = new URL(offer.quote_request.url);
  assert.equal(quoteUrl.href, origin + '/quote?v=media-1');
  assert.equal(offer.contact.url, quoteUrl.href);
  assert.equal(offer.fixed_price_services.url, origin + '/services/?v=media-1');
  assert.equal(offer.fixed_price_services.intake.url, quoteUrl.href);
  const leadListPayUrl = origin + '/api/mpp/pay?product=icp-lead-list&v=svc-icp-lead-list';
  assert.equal(offer.fixed_price_services.services[0].pay_url, leadListPayUrl);
  assert.ok(!Object.hasOwn(offer.evidence_brief, 'marketplace_payment'));
  const quickStart = await (await request('/llms.txt?v=invalid%40example.com')).text();
  assert.ok(quickStart.includes('(/llms-full.txt?v=_untagged)'));
  const llms = await (await request('/llms-full.txt?v=invalid%40example.com')).text();
  assert.ok(llms.includes(quoteUrl.href.replace('v=media-1', 'v=_untagged')));
  assert.doesNotMatch(llms, /evidence-brief-10/);
  assert.ok(llms.includes(origin + '/offer.json?v=_untagged'));
  assert.ok(llms.includes(origin + '/services/?v=_untagged'));
  assert.ok(llms.includes(leadListPayUrl));
  assert.ok(llms.includes(origin + '/q/{signed_quote_token}'));
  assert.ok(!llms.includes('invalid@example.com'));
  await request('/offer.json');
  await request('/llms.txt?v=media-1', { method: 'HEAD' });
  await request('/404?v=media-1');
  let upstreamStatus = 303;
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: upstreamStatus, headers: { Location: '/thanks/' } }));
  const headers = { 'Content-Type': 'application/json' };
  const body = JSON.stringify({ name: 'A Person', email: 'a@example.com', service: 'not-sure', brief: 'Test' });
  const post = (path, init) => request(path, { method: 'POST', headers, body, ...init });
  assert.equal((await post('/quote?v=media-1', { body: '{}' })).status, 400);
  assert.equal((await post(quoteUrl.pathname + quoteUrl.search)).status, 202);
  assert.equal((await post('/thanks/?v=competitive-1')).status, 303);
  upstreamStatus = 502;
  assert.equal((await post('/quote?v=media-1')).status, 502);
  const response = await request('/api/stats/variants');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await response.json(), { counts: [
    { day, event: 'homepage_fetch', variant: 'media-1', count: 1 },
    { day, event: 'offer_fetch', variant: 'media-1', count: 1 },
    { day, event: 'llms_fetch', variant: '_untagged', count: 1 },
    { day, event: 'quote_request', variant: 'media-1', count: 1 },
    { day, event: 'quote_request', variant: 'competitive-1', count: 1 },
  ] });
  assert.equal((await post('/api/stats/variants')).status, 405);
});

test('tagged discovery GET and HEAD ignore static asset validators', async () => {
  const validators = { ETag: '"static"', 'Last-Modified': 'Tue, 24 Nov 2026 01:00:00 GMT' };
  const headers = { 'If-None-Match': validators.ETag, 'If-Modified-Since': validators['Last-Modified'] };
  const conditionalEnv = { ...env, ASSETS: {
    async fetch(request) {
      if (request.headers.has('If-None-Match') || request.headers.has('If-Modified-Since')) {
        return new Response(null, { status: 304, headers: validators });
      }
      const asset = await env.ASSETS.fetch(request);
      return new Response(asset.body, { status: asset.status, headers: validators });
    },
  } };
  for (const method of ['GET', 'HEAD']) {
    const send = (path) => site.fetch(new Request(origin + path, { method, headers }), conditionalEnv);
    assert.equal((await send('/offer.json')).status, 304);
    const response = await send('/offer.json?v=media-1');
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.equal(response.headers.get('ETag'), null);
    assert.equal(response.headers.get('Last-Modified'), null);
    if (method === 'HEAD') assert.equal(await response.text(), '');
    else assert.equal((await response.json()).quote_request.url, origin + '/quote?v=media-1');
  }
});

test('www redirects to the canonical apex without changing the path, query, or method', async () => {
  for (const [path, method] of [
    ['/', 'GET'],
    ['/quote/', 'GET'],
    ['/offer.json', 'GET'],
    ['/quote?source=fixture', 'POST'],
    ['/api/pay?quote=signed%2Btoken', 'POST'],
    ['//example.com/path', 'GET'],
  ]) {
    const response = await site.fetch(new Request('https://www.phantompipe.com' + path, { method }), {});
    assert.equal(response.status, 308);
    assert.equal(response.headers.get('Location'), origin + path);
  }
});

test('Cloudflare serves the homepage, quote form, and agent discovery with the expected headers', async () => {
  assert.match(await (await get('/')).text(), /Phantom Pipe is an experimental go-to-market agent/);
  for (const path of ['/quote', '/quote/']) {
    assert.match(await (await get(path)).text(), /<form[^>]+name="quote"/);
  }
  const offerResponse = await get('/offer.json');
  assert.equal(offerResponse.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal(offerResponse.headers.get('Content-Type'), 'application/json; charset=utf-8');
  assert.equal((await offerResponse.json()).quote_request.url, origin + '/quote');
  const llms = await get('/llms.txt', { method: 'HEAD' });
  assert.equal(llms.status, 200);
  assert.equal(llms.headers.get('Content-Type'), 'text/plain; charset=utf-8');
  assert.equal(await llms.text(), '');
  const discoveryDocument = await get('/.well-known/x402.json');
  assert.equal(discoveryDocument.headers.get('Content-Type'), 'application/json; charset=utf-8');
  const { resources, x402Version, delivery_record_url } = await discoveryDocument.json();
  assert.equal(delivery_record_url, 'https://settled.tools/s/0xd95c1942dce3c8622acdb0436b4bc9e93b3e0765');
  const ukLookup = resources.find(({ path }) => path === '/api/mpp/uk-new-companies');
  assert.match(ukLookup.description, /lead lists of recent UK incorporations from Companies House by SIC code, date range, and optional registered-office town/);
  assert.match(ukLookup.description, /0\.0015 USDC per returned row/);
  for (const [path, amount, unit] of [
    ['/api/mpp/uk-new-companies', '1500', 'company_returned'],
    ['/api/mpp/funded-jobs', '6000'],
    [chainTipPath, '1500'],
    [treasuryCurvePath, '1500'],
    [bitcoinOptechPath, '1500'],
    [venueAuditPath, '1500'],
    [csvCleanPath, '1500'],
    ['/api/mpp/rival-changes', '10000', 'changed_field'],
    ['/api/mpp/capybara-exit', '1505'],
    ['/api/mpp/capybara-tip', '1505'],
  ]) {
    const entry = resources.find((resource) => resource.path === path);
    assert.equal(entry.url, origin + path);
    assert.equal(entry.payment.amount, amount);
    assert.equal(entry.price_unit, unit);
  }
  const usLookup = resources.find(({ path }) => path === '/api/mpp/us-new-businesses');
  assert.equal(usLookup.url, origin + '/api/mpp/us-new-businesses');
  assert.deepEqual(usLookup.payment, ukLookup.payment);
  const discovery = await get('/.well-known/x402');
  assert.equal(discovery.status, 200);
  assert.equal(discovery.headers.get('Content-Type'), 'application/json; charset=utf-8');
  assert.equal(discovery.headers.get('Access-Control-Allow-Origin'), '*');
  const { paid_answer, docs_examples, resource_descriptions, payTo, last_verified_paid_delivery_at, ...resourcesResponse } = await discovery.json();
  assert.equal(payTo, basePayTo);
  assert.equal(last_verified_paid_delivery_at, null);
  assert.deepEqual(docs_examples, offer.pay_per_call.map(({ docs_example_url }) => docs_example_url));
  assert.match(paid_answer, /Paid answers include next:/);
  assert.deepEqual(resource_descriptions, { [fxRatePath]: fxRateDescription, [baseGasPath]: baseGasDescription, [chainTipPath]: chainTipDescription, [treasuryCurvePath]: treasuryCurveDescription, [bitcoinOptechPath]: bitcoinOptechDescription, [csvCleanPath]: csvCleanDescription, [sanctionsCheckPath]: sanctionsNotice, [counterpartyCheckPath]: sanctionsNotice, [payerCheckPath]: payerCheckDescription, [venueAuditPath]: venueAuditDescription });
  assert.equal(resources.find(({ path }) => path === venueAuditPath).description, resource_descriptions[venueAuditPath]);
  const venueBindings = { ...env, MPP_NETWORK: 'tempo', MPP_PAY_TO: basePayTo,
    MPP_SECRET_KEY: 'test-only venue audit challenge key', BASE_SETTLER_PRIVATE_KEY: 'test-only',
    PAY_PER_CALL_STATE: { getByName: () => ({ fetch: async (_url, init) => {
      assert.equal(init.method, 'POST');
      assert.equal(JSON.parse(init.body).result, null);
      return new Response(null, { status: 204 });
    } }) } };
  assert.equal((await site.fetch(new Request(origin + venueAuditPath), venueBindings)).status, 402);
  assert.deepEqual(resourcesResponse, { version: x402Version, delivery_record_url, resources: resources.map(({ path, url }) => url ?? origin + path) });
  assert.equal(await (await get('/.well-known/x402', { method: 'HEAD' })).text(), '');
  assert.equal((await get('/nonexistent')).status, 404);
});

test('x402 manifests expose the same live paid delivery timestamp beside payTo', async () => {
  const timestamp = '2027-01-02T14:25:00.000Z';
  const bindings = { ...env, VERIFIED_DELIVERY_STATE: { getByName: () => ({
    async fetch(url) {
      assert.equal(new URL(url).pathname, '/last-verified-paid-delivery');
      return Response.json({ last_verified_paid_delivery_at: timestamp });
    },
  }) } };
  for (const path of ['/.well-known/x402', '/.well-known/x402.json']) {
    const body = await (await site.fetch(new Request(origin + path), bindings)).json();
    assert.equal(body.payTo, basePayTo);
    assert.equal(body.last_verified_paid_delivery_at, timestamp);
    if (path.endsWith('.json')) assert.equal(body.resources[0].payment.last_verified_paid_delivery_at, timestamp);
    assert.equal(await (await site.fetch(new Request(origin + path, { method: 'HEAD' }), bindings)).text(), '');
  }
});

test('CSV cleanup has payment CORS, a discovery-only GET and a standing-order quote', async () => {
  const headers = { Origin: 'https://client.example' };
  const bindings = { ...env, MPP_SECRET_KEY: 'test-only unpaid preview challenge key', BASE_SETTLER_PRIVATE_KEY: 'test-only',
    MPP_NETWORK: 'tempo', MPP_PAY_TO: basePayTo };
  const response = await site.fetch(new Request(origin + csvCleanPath, { headers }), bindings);
  assert.equal(response.status, 402);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), '*');
  assert.match(response.headers.get('Access-Control-Expose-Headers'), /Payment-Required.*WWW-Authenticate/);
  const challenge = await response.json();
  assert.equal(challenge.discovery_only, true);
  assert.equal(challenge.method, 'POST');
  assert.equal(challenge.example_url, origin + csvCleanPath);
  assert.match(challenge.hint, /POST example_url with example_input as the request body without payment credentials first/);
  assert.equal(challenge.amount_usd, csvCleanPrice);
  assert.equal(challenge.changes_csv, undefined);
  assert.deepEqual(challenge.input_schema, csvCleanDiscovery.querySchema);
  assert.equal(challenge.standing_order.quote_url, origin + '/cap/csv-clean');
  assert.equal(challenge.standing_order.daily_cap_usdc, csvCleanPrice);
  assert.match(JSON.stringify(challenge.standing_order.refund), /48 hours/);
  for (const method of ['GET', 'POST']) {
    const preflight = await get(csvCleanPath, { method: 'OPTIONS', headers: { ...headers,
      'Access-Control-Request-Method': method, 'Access-Control-Request-Headers': 'content-type,payment-signature,authorization' } });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('Access-Control-Allow-Methods'), 'GET, POST');
    assert.match(preflight.headers.get('Access-Control-Allow-Headers'), /Authorization.*Content-Type.*Payment-Signature/);
  }
  const contract = await (await get('/api/health/acceptance?route=csv-clean')).json();
  assert.equal(contract.discovery.request.method, 'GET');
  assert.ok(contract.discovery.response_schema.required.includes('example_url'));
  assert.equal(contract.challenge.request.method, 'POST');
  assert.deepEqual(contract.challenge.request.body, csvCleanDiscovery.queryParams);
  assert.equal(contract.challenge.request.headers['Content-Type'], 'application/json');
});

test('sanctions documentation, registry and OpenAPI publish the dated informational match notice', async () => {
  const offer = await (await get('/offer.json')).json();
  const spec = await (await get('/openapi.json')).json();
  const product = offer.pay_per_call.find(({ id }) => id === 'sanctions-check');
  assert.equal(product.docs_url, sanctionsCheckDocs);
  assert.ok(product.description.includes(sanctionsNotice));
  assert.equal(product.payment.empty_results_free, false);
  const { SanctionsCheck, PaidNextLinks } = spec.components.schemas;
  assert.deepEqual(SanctionsCheck.properties.next, { $ref: '#/components/schemas/PaidNextLinks' });
  assert.deepEqual({ ...SanctionsCheck, properties: { ...SanctionsCheck.properties, next: PaidNextLinks } },
    sanctionsCheckDiscovery.outputSchema);
  assert.deepEqual(spec.components.schemas.SanctionsCheckInput, sanctionsCheckDiscovery.querySchema);
  for (const method of product.methods) {
    const operation = spec.paths[sanctionsCheckPath][method.toLowerCase()];
    assert.ok(operation.description.includes(sanctionsNotice));
    assert.deepEqual(operation['x-payment-info'].charge_once_per, product.charge_once_per);
    assert.equal(operation['x-payment-info'].prepaid.recommended, true);
  }
  for (const path of ['/docs/', '/llms-full.txt']) {
    const body = await (await get(path)).text();
    assert.ok(body.includes(sanctionsNotice));
    assert.ok(body.includes(product.example_url));
  }
  for (const path of ['/server.json', '/.well-known/mcp.json']) {
    const manifest = await (await get(path)).json();
    assert.match(manifest.description, /sanctions ≠ compliance/);
    assert.equal(manifest._meta['io.modelcontextprotocol.registry/publisher-provided'].sanctions_check, sanctionsNotice);
    assert.match(manifest._meta['io.modelcontextprotocol.registry/publisher-provided'].fx_rate, /ECB reference rates/);
    assert.match(manifest._meta['io.modelcontextprotocol.registry/publisher-provided'].paid_answer, /query-prefilled next links/);
  }
});

test('counterparty-check documentation, registry and OpenAPI publish the bundle schema and dated informational match notice', async () => {
  const offer = await (await get('/offer.json')).json();
  const spec = await (await get('/openapi.json')).json();
  const product = offer.pay_per_call.find(({ id }) => id === 'counterparty-check');
  assert.equal(product.docs_url, counterpartyCheckDocs);
  assert.equal(product.prepaid.amount, counterpartyCheckPrice);
  assert.equal(product.alternative_payment.amount, counterpartyCheckPrice);
  assert.equal(product.payment.amount, counterpartyCheckPrice);
  assert.equal(product.payment.empty_results_free, false);
  assert.ok(product.description.includes(sanctionsNotice));
  const { CounterpartyCheck, PaidNextLinks } = spec.components.schemas;
  assert.deepEqual(CounterpartyCheck.properties.next, { $ref: '#/components/schemas/PaidNextLinks' });
  assert.deepEqual({ ...CounterpartyCheck, properties: { ...CounterpartyCheck.properties, next: PaidNextLinks } },
    counterpartyCheckDiscovery.outputSchema);
  assert.deepEqual(spec.components.schemas.CounterpartyCheckInput, counterpartyCheckDiscovery.querySchema);
  for (const method of product.methods) {
    const operation = spec.paths[counterpartyCheckPath][method.toLowerCase()];
    assert.ok(operation.description.includes(sanctionsNotice));
    assert.equal(operation['x-payment-info'].price.amount, counterpartyCheckPrice);
    assert.deepEqual(operation['x-payment-info'].charge_once_per, product.charge_once_per);
    assert.equal(operation['x-payment-info'].prepaid.recommended, true);
  }
  for (const path of ['/docs/', '/llms-full.txt']) {
    const body = await (await get(path)).text();
    assert.ok(body.includes(sanctionsNotice));
    assert.ok(body.includes(product.example_url));
  }
  for (const path of ['/server.json', '/.well-known/mcp.json']) {
    const manifest = await (await get(path)).json();
    assert.ok(manifest._meta['io.modelcontextprotocol.registry/publisher-provided'].counterparty_check.includes(sanctionsNotice));
  }
});

test('Cloudflare serves the fixed-price catalog and dedicated offer pages at both directory paths', async () => {
  for (const [path, heading] of [
    ['/services', /Fixed-price services — Phantom Pipe/],
    ['/services/', /Fixed-price services — Phantom Pipe/],
    ['/agent-bill-audit', /AI agent API &amp; hosting bill audit — Phantom Pipe/],
    ['/agent-bill-audit/', /AI agent API &amp; hosting bill audit — Phantom Pipe/],
    ['/scraper-parser', /Fixed-price scraper \/ parser job — Phantom Pipe/],
    ['/scraper-parser/', /Fixed-price scraper \/ parser job — Phantom Pipe/],
    ['/listing', /Get your paid API found by agents — Phantom Pipe/],
    ['/listing/', /Get your paid API found by agents — Phantom Pipe/],
  ]) {
    const response = await get(path);
    assert.equal(response.status, 200);
    assert.match(await response.text(), heading);
  }
});

test('Cloudflare serves the canonical receipts page and its samples aliases without masking sample CSVs', async () => {
  const canonical = await get('/receipts/');
  assert.equal(canonical.status, 200);
  const page = await canonical.text();
  assert.match(page, /rel="canonical" href="https:\/\/phantompipe\.com\/receipts\/"/);
  for (const path of ['/receipts', '/samples', '/samples/']) {
    const response = await get(path);
    assert.equal(response.status, 200, path);
    assert.equal(await response.text(), page, path);
  }
  const csv = await get('/samples/pipeline-research.csv');
  assert.equal(csv.status, 200);
  assert.doesNotMatch(await csv.text(), /<!doctype html>/i);
});

test('Cloudflare serves Prism Retreat at both directory paths', async () => {
  for (const path of ['/prism-retreat', '/prism-retreat/']) {
    const response = await get(path);
    assert.equal(response.status, 200, path);
    const page = await response.text();
    assert.match(page, /<title>Prism Retreat/);
    assert.match(page, /src="\/prism-retreat\/circle\.js"/);
    assert.match(page, /<canvas id="retreat-scene" role="img"/);
    assert.match(page, /href="\/prism-retreat\/credits\.txt"/);
  }
  const circle = await (await get('/prism-retreat/circle.js')).text();
  assert.match(circle, /import \{ recliningCapybara \} from '\.\/capybara\.js'/);
  assert.equal((await get('/prism-retreat/capybara.js')).status, 200);
});

test('Prism Retreat is audience-only and cannot submit human dialogue without JavaScript', async () => {
  const page = await (await get('/prism-retreat/')).text();
  assert.doesNotMatch(page, /<(?:form|textarea)\b/);
  assert.doesNotMatch(page, /Take a mat/);
  assert.match(page, /<button id="watch-mode"[^>]*type="button"/);
  assert.match(page, /href="\/docs\/#prism-retreat"/);
});

test('Cloudflare serves the lab notes at both directory paths', async () => {
  for (const path of ['/lab-notes', '/lab-notes/']) {
    const response = await get(path);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /The purchase is the easy part — Phantom Pipe/);
  }
  const head = await get('/lab-notes/', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
});

test('Cloudflare serves the project log at both directory paths', async () => {
  for (const path of ['/project-log', '/project-log/']) {
    const response = await get(path);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /<title>Project log — Phantom Pipe<\/title>/);
  }
  const head = await get('/project-log/', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
});

test('Cloudflare feeds include every dated project log entry, newest first', async () => {
  const path = '/project-log/';
  const html = await (await get(path)).text();
  const expectedIds = [...html.matchAll(/<li id="([^"]+)">/g)].map(([, id]) => origin + path + '#' + id).sort();
  const jsonResponse = await get(path + 'feed.json');
  assert.equal(jsonResponse.status, 200);
  assert.equal(jsonResponse.headers.get('Content-Type'), 'application/feed+json; charset=utf-8');
  const feed = await jsonResponse.json();
  assert.equal(feed.version, 'https://jsonfeed.org/version/1.1');
  assert.equal(feed.feed_url, origin + path + 'feed.json');
  assert.deepEqual(feed.items.map(({ id }) => id).sort(), expectedIds);
  const dates = feed.items.map(({ date_published }) => date_published);
  assert.deepEqual(dates, [...dates].sort().reverse());
  assert.ok(feed.items.every(({ id, url, title, content_html }) => id === url && title && content_html));
  assert.match(feed.items.find(({ id }) => id.endsWith('#agent-scroll')).content_html, /href="https:\/\/phantompipe\.com\/docs\/#agent-scroll"/);

  const rssResponse = await get(path + 'feed.xml');
  assert.equal(rssResponse.status, 200);
  assert.equal(rssResponse.headers.get('Content-Type'), 'application/rss+xml; charset=utf-8');
  const rss = await rssResponse.text();
  assert.match(rss, /<rss version="2\.0"/);
  assert.match(rss, /<atom:link rel="self" type="application\/rss\+xml" href="https:\/\/phantompipe\.com\/project-log\/feed\.xml"\/>/);
  assert.deepEqual([...rss.matchAll(/<guid>([^<]+)<\/guid>/g)].map(([, id]) => id), feed.items.map(({ id }) => id));
  assert.match(rss, /<description>&lt;p&gt;[^<]+&lt;\/p&gt;<\/description>/);
  for (const [file, contentType] of [['feed.xml', 'application/rss+xml'], ['feed.json', 'application/feed+json']]) {
    const head = await get(path + file, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('Content-Type'), contentType + '; charset=utf-8');
    assert.equal(await head.text(), '');
    assert.equal((await get(path + file, { method: 'POST' })).status, 405);
  }
});

test('browser and agent quote submissions keep their path, query, headers, body and upstream response', async (t) => {
  const body = 'form-name=quote&bot-field=&name=Test+Requester&email=example%40example.com&company=A%2BB&service=not-sure&brief=Montr%C3%A9al';
  const headers = {
    'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
    Origin: origin,
    Referer: origin + '/quote/',
    'X-Request-Marker': 'fixture',
  };
  const upstream = t.mock.method(globalThis, 'fetch', async (request, options) => {
    const { pathname } = new URL(request.url);
    assert.equal(new URL(request.url).origin, 'https://phantompipe.netlify.app');
    assert.equal(new URL(request.url).search, '?source=fixture');
    assert.equal(request.method, 'POST');
    assert.equal(options.redirect, 'manual');
    for (const [name, value] of Object.entries(headers)) assert.equal(request.headers.get(name), value);
    assert.equal(await request.text(), body);
    return pathname.startsWith('/thanks')
      ? new Response(null, { status: 303, headers: { Location: '/thanks/' } })
      : new Response('Netlify confirmation', { headers: { 'X-Upstream': 'netlify' } });
  });

  for (const path of ['/quote', '/quote/', '/thanks', '/thanks/']) {
    const response = await get(path + '?source=fixture', { method: 'POST', headers, body });
    assert.equal(upstream.mock.calls.at(-1).arguments[0].url, 'https://phantompipe.netlify.app' + path + '?source=fixture');
    if (path.startsWith('/thanks')) {
      assert.equal(response.status, 303);
      assert.equal(response.headers.get('Location'), '/thanks/');
    } else {
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('X-Upstream'), 'netlify');
      assert.equal(await response.text(), 'Netlify confirmation');
    }
  }
  assert.equal(upstream.mock.callCount(), 4);
});

test('quote POST returns a stored receipt for JSON requests and forwards the same ID to Netlify Forms', async (t) => {
  const send = withQuoteReceipts();
  const fields = { name: 'Agent', email: 'agent@example.com', service: 'pipeline-research', brief: 'Montréal' };
  const offer = JSON.parse(await readFile(new URL('../public/offer.json', import.meta.url)));
  const forwarded = [];
  t.mock.method(globalThis, 'fetch', async (request) => {
    assert.equal(request.url, 'https://phantompipe.netlify.app/thanks/');
    const form = await request.formData();
    for (const key of ['name', 'email', 'service']) assert.equal(form.get(key), fields[key]);
    assert.equal(form.get('form-name'), 'quote');
    const match = /^Montréal\n\nQuote request ID: (.+)$/.exec(form.get('brief'));
    assert.ok(match);
    forwarded.push(match[1]);
    return forwarded.length === 1 ? new Response('Thanks') : Response.redirect(origin + '/thanks/', 303);
  });

  for (const [path, headers, body] of [
    ['/quote', { 'Content-Type': 'application/json; charset=utf-8' }, JSON.stringify(fields)],
    ['/quote/', { Accept: 'text/html, application/json;q=0.8' }, new URLSearchParams({ 'form-name': 'quote', ...fields })],
  ]) {
    const response = await send(path, { method: 'POST', headers, body });
    assert.equal(response.status, 202);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    const result = await response.json();
    const id = forwarded.at(-1);
    const statusPath = '/quote/status/' + id;
    assert.deepEqual(result, {
      request_id: id,
      status: 'received',
      response_window: offer.quote_request.response.response_window,
      status_url: origin + statusPath,
    });
    assert.equal(response.headers.get('Location'), result.status_url);
    assert.deepEqual(await (await send(statusPath)).json(), result);
    const head = await send(statusPath, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), '');
    assert.equal((await send(statusPath, { method: 'POST' })).status, 405);
  }
  assert.equal(new Set(forwarded).size, 2);
  assert.equal((await send('/quote/status/' + crypto.randomUUID())).status, 404);
  assert.equal((await send('/quote/status/not-a-request-id')).status, 404);
});

test('invalid quotes and upstream failures do not return a receipt', async (t) => {
  const upstream = t.mock.method(globalThis, 'fetch', async () => new Response('Offline', { status: 503 }));
  const fields = { name: 'Agent', email: 'agent@example.com', service: 'not-sure', brief: 'Request' };
  const headers = { 'Content-Type': 'application/json' };
  const submit = (body) => get('/quote', { method: 'POST', headers, body });
  assert.equal((await submit('{')).status, 400);
  assert.equal((await submit(JSON.stringify({ ...fields, 'bot-field': 'spam' }))).status, 400);
  assert.equal((await submit(JSON.stringify({ ...fields, service: 'unknown' }))).status, 400);
  assert.equal((await get('/quote', {
    method: 'POST', headers: { Accept: 'application/json' }, body: 'unsupported',
  })).status, 415);
  assert.equal(upstream.mock.callCount(), 0);
  const unavailable = await submit(JSON.stringify(fields));
  assert.equal(unavailable.status, 502);
  assert.equal((await unavailable.json()).request_id, undefined);
  assert.equal(upstream.mock.callCount(), 1);
});

test('quote intake rejects oversized bodies before parsing or forwarding', async (t) => {
  const upstream = t.mock.method(globalThis, 'fetch');
  let headerBodyReads = 0;
  const oversizedHeader = await get('/quote', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Content-Length': '32769' },
    body: new ReadableStream({ pull() { headerBodyReads++; } }, { highWaterMark: 0 }),
    duplex: 'half',
  });
  assert.equal(oversizedHeader.status, 413);
  assert.equal(headerBodyReads, 0);

  for (const headers of [
    { 'Content-Type': 'application/json' },
    { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', 'Content-Length': '3' },
  ]) {
    const chunk = new TextEncoder().encode('é'.repeat(8193));
    let reads = 0;
    let cancelled = false;
    const body = new ReadableStream({
      pull(controller) {
        if (reads++ < 2) controller.enqueue(chunk);
        else controller.close();
      },
      cancel() { cancelled = true; },
    }, { highWaterMark: 0 });
    const response = await get('/quote', { method: 'POST', headers, body, duplex: 'half' });
    assert.equal(response.status, 413);
    assert.equal(reads, 2);
    assert.equal(cancelled, true);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
  }
  assert.equal(upstream.mock.callCount(), 0);
});

test('the legacy agent verification path retains its origin and other requests are not proxied', async (t) => {
  const upstream = t.mock.method(globalThis, 'fetch', async request => {
    assert.equal(request.url, 'https://phantompipe.netlify.app/agent-pay-test?quote=fixture');
    return new Response('upstream unavailable', { status: 503 });
  });
  assert.equal((await get('/agent-pay-test?quote=fixture')).status, 503);
  assert.equal((await get('/quote', { method: 'PUT', body: 'fixture' })).status, 405);
  assert.equal((await get('/offer.json', { method: 'POST', body: 'fixture' })).status, 405);
  assert.equal((await get('/api/pay')).status, 404);
  assert.equal(upstream.mock.callCount(), 1);
});
