import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Challenge, Credential, Receipt } from 'mppx';
import { Attribution } from 'mppx/tempo';
import { createPublicClient, encodeAbiParameters, encodeEventTopics, encodeFunctionData, keccak256, parseAbi, parseTransaction, toFunctionSelector } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { base } from 'viem/chains';
import { Account, Addresses, Transaction } from 'viem/tempo';
import { tempoOusd } from '../lib/payments/mpp.mjs';
import { paymentState } from '../workers/payment-state.mjs';
import site, { UkCompanyResults } from '../workers/site.mjs';
import { tempoPaymentHash as companyPaymentHash, tempoPull as companyTempoPull } from '../workers/pay-per-call-tempo.mjs';
import { baseNetwork, basePayTo, baseRpcTransport, baseUsdc, broadcastBaseTransaction, createBaseSettlement } from '../workers/pay-per-call-x402.mjs';
import { companiesOutputSchema } from '../workers/uk-company-query.mjs';

function assertMatchesSchema(value, schema, at = '$') {
  const types = [schema.type ?? []].flat();
  const kind = value === null ? 'null' : Array.isArray(value) ? 'array' : Number.isInteger(value) ? 'integer' : typeof value;
  if (types.length) assert.ok(types.includes(kind), at + ' is ' + kind);
  if ('const' in schema) assert.deepEqual(value, schema.const, at);
  if (schema.pattern && typeof value === 'string') assert.match(value, new RegExp(schema.pattern), at);
  if (kind === 'array') {
    if (schema.maxItems !== undefined) assert.ok(value.length <= schema.maxItems, at);
    value.forEach((item, index) => assertMatchesSchema(item, schema.items ?? {}, at + '[' + index + ']'));
  }
  if (kind === 'object') {
    for (const key of schema.required ?? []) assert.ok(key in value, at + '.' + key + ' is required');
    for (const [key, child] of Object.entries(schema.properties ?? {})) {
      if (key in value) assertMatchesSchema(value[key], child, at + '.' + key);
    }
  }
}

const path = '/api/mpp/uk-new-companies';
const baseAmount = '1500';
const query = '?days=30&sic=62012,62020,63110&town=London,Manchester,Birmingham';
const source = 'Companies House public register';
const recipient = '0x0000000000000000000000000000000000000042';
const payer = '0x0000000000000000000000000000000000000043';
const tx = '0x' + 'a'.repeat(64);
const transfer = parseAbi(['event TransferWithMemo(address indexed from, address indexed to, uint256 amount, bytes32 indexed memo)']);

function transferReceipt(challenge, from = payer) {
  const memo = Attribution.encode({ challengeId: challenge.id, serverId: 'phantompipe.com' });
  return {
    from, to: tempoOusd, status: '0x1', transactionHash: tx, blockHash: tx, blockNumber: '0x1',
    logs: [{ address: tempoOusd, topics: encodeEventTopics({ abi: transfer, eventName: 'TransferWithMemo',
      args: { from, to: recipient, memo } }), data: encodeAbiParameters([{ type: 'uint256' }], [BigInt(challenge.request.amount)]) }],
  };
}

function storage() {
  const data = new Map();
  return { kv: { get: (key) => data.get(key), put: (key, value) => data.set(key, value), delete: (key) => data.delete(key) },
    setAlarm: async () => {}, transactionSync: (callback) => callback() };
}

function client({ limit = async () => ({ success: true }), failReceiptWrite = () => false, baseRail,
  baseEnabled = () => !!baseRail } = {}) {
  const results = new Map();
  const rawPayment = paymentState(storage());
  const payment = {
    read: async (key) => rawPayment.read(key),
    write: async (key, value) => rawPayment.write(key, value),
    remove: async (key) => rawPayment.remove(key),
    compareAndSet: async (key, expectedVersion, value, remove) => rawPayment.compareAndSet(key, expectedVersion, value, remove),
  };
  const env = {
    MPP_NETWORK: 'tempo',
    MPP_PAY_TO: recipient,
    MPP_SECRET_KEY: 'test only secret at least 32 bytes',
    PAYMENTS_STATE: { getByName: () => payment },
    COMPANIES_HOUSE_API_KEY: 'test-key',
    UK_COMPANY_LOOKUPS: { limit },
    PAY_PER_CALL_STATE: {
      getByName(id) {
        if (!results.has(id)) {
          const object = new UkCompanyResults({ storage: storage() }, env);
          if (baseRail) object.baseRail = () => baseRail;
          results.set(id, object);
        }
        return { fetch: (url, init) => init?.method === 'PUT' && failReceiptWrite()
          ? new Response(null, { status: 503 })
          : results.get(id).fetch(new Request(url, init)) };
      },
    },
  };
  return (search = query, init) => {
    env.BASE_SETTLER_PRIVATE_KEY = baseEnabled() ? 'test-configured' : undefined;
    return site.fetch(new Request('https://phantompipe.com' + path + search, init), env);
  };
}

test('invalid, empty and unavailable lookups do not offer a charge and report source metadata', async (t) => {
  const call = client();
  const upstream = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 404 }));
  for (const invalid of ['?sic=6201&town=London', '?sic=62012&days=91', '?sic=62012&sic=62020', '?sic=62012&town=,London',
    '?sic=62012&limit=0', '?sic=62012&limit=501', '?sic=62012&limit=10&limit=500', '?sic=62012&date=2026-02-30',
    '?sic=62012&date=2026-12-10&days=1']) {
    const response = await call(invalid);
    assert.equal(response.status, 400);
    assert.equal(response.headers.get('WWW-Authenticate'), null);
    const body = await response.json();
    assert.equal(body.data_source, source);
    assert.equal(body.source_retrieved_at, null);
  }
  const unknown = await call('?sic=62012,63111');
  assert.equal(unknown.status, 400);
  assert.equal(unknown.headers.get('WWW-Authenticate'), null);
  assert.equal(unknown.headers.get('Payment-Required'), null);
  assert.deepEqual(await unknown.json(), {
    error: 'Unknown UK SIC code: 63111. At most 10 SIC codes per call.',
    max_sic_codes: 10, invalid_sic_codes: ['63111'], data_source: source, source_retrieved_at: null,
  });
  assert.equal(upstream.mock.calls.length, 0);
  const empty = await call();
  assert.equal(empty.status, 200);
  assert.equal(empty.headers.get('WWW-Authenticate'), null);
  assert.equal(empty.headers.get('Payment-Receipt'), null);
  const body = await empty.json();
  assert.deepEqual(body.companies, []);
  assert.equal(body.data_source, source);
  assert.ok(Number.isFinite(Date.parse(body.source_retrieved_at)));
  assert.equal(upstream.mock.calls.length, 3);
  upstream.mock.mockImplementation(async () => new Response(null, { status: 429 }));
  const cached = await call('?town=Birmingham,london,Manchester&sic=63110,62020,62012');
  assert.deepEqual(await cached.json(), body);
  assert.equal(upstream.mock.calls.length, 3);
  const failed = await call('?sic=62012&town=London&days=20');
  assert.equal(failed.status, 503);
  assert.equal(failed.headers.get('WWW-Authenticate'), null);
  assert.equal(failed.headers.get('Retry-After'), '60');
  assert.ok(Number.isFinite(Date.parse((await failed.json()).source_retrieved_at)));
  const limited = await client({ limit: async ({ key }) => {
    assert.equal(key, '192.0.2.1');
    return { success: false };
  } })(query, { headers: { 'CF-Connecting-IP': '192.0.2.1' } });
  assert.equal(limited.status, 429);
  assert.equal((await limited.json()).data_source, source);
  assert.equal(upstream.mock.calls.length, 4);
});

test('since is scoped to the normalized filter and only new company numbers trigger payment', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-09T10:00:00Z') });
  const call = client({ baseRail: {} });
  const filter = '?sic=62012,62020&town=London';
  let items = [];
  const upstream = t.mock.method(globalThis, 'fetch', async () => Response.json({ hits: items.length, items }));
  const company = (number) => ({
    company_number: number, company_name: 'EXAMPLE LTD', date_of_creation: '2026-12-09',
    company_status: 'active', sic_codes: ['62012'], registered_office_address: { locality: 'London' },
  });
  const { next_since: baseline } = await (await call(filter)).json();
  assert.ok(baseline);
  for (const invalid of [
    filter + '&since=',
    filter + '&since=x' + baseline,
    filter + '&since=' + baseline + '&since=' + baseline,
    '?sic=62012&town=London&since=' + baseline,
  ]) {
    const response = await call(invalid);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error, 'invalid_since');
  }
  assert.equal(upstream.mock.calls.length, 1);

  const poll = '?town=london&days=30&sic=62020,62012&since=' + baseline;
  const unchanged = await call(poll);
  assert.equal(unchanged.status, 200);
  assert.equal(unchanged.headers.get('Cache-Control'), 'no-store');
  assert.equal(unchanged.headers.get('WWW-Authenticate'), null);
  assert.equal(unchanged.headers.get('Payment-Required'), null);
  const body = await unchanged.json();
  assert.equal(body.changed, false);
  assert.equal(body.next_since, baseline);
  assert.equal('companies' in body, false);

  t.mock.timers.tick(121_000);
  items = [company('01234567')];
  const changed = await call(poll);
  assert.equal(changed.status, 402);
  assert.ok(changed.headers.has('WWW-Authenticate'));
  assert.ok(changed.headers.has('Payment-Required'));
  const challenge = await changed.json();
  assert.equal(challenge.amount_usd, '0.0015');
  assert.equal(challenge.change_check.query_parameter, 'since');
  assert.equal('next_since' in challenge, false);
  assert.equal('companies' in challenge, false);
});

test('bare UK companies path returns a discovery-only 402 with Bazaar metadata and rejects credentials', async (t) => {
  const call = client({ baseEnabled: () => true });
  const upstream = t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('should not call Companies House on discovery-only probe');
  });
  const discovery = await call('');
  assert.equal(discovery.status, 402);
  const offer = JSON.parse(Buffer.from(discovery.headers.get('Payment-Required'), 'base64'));
  assert.equal(offer.resource.url, 'https://phantompipe.com' + path);
  assert.match(offer.resource.description, /^Poll UK incorporations for free daily:.*next_since.*since=<cursor>.*changed:false is free/);
  assert.match(offer.resource.description, /0\.0015 USDC per returned row/);
  assert.equal(offer.accepts[0].amount, '1500');
  const tempo = Challenge.fromResponse(discovery);
  assert.match(tempo.description, /0\.0015 OUSD per returned row/);
  assert.equal(tempo.request.amount, '1500');
  assert.deepEqual(offer.extensions.bazaar.info.input, { type: 'http', method: 'GET', queryParams: { sic: '62012', days: '30' } });
  const body = await discovery.json();
  assert.equal(body.x402_v1.accepts[0].description, offer.resource.description);
  assert.match(body.hint, /Discovery only/);
  const withCredential = await call('', { headers: { 'Payment-Signature': 'e30=' } });
  assert.equal(withCredential.status, 400);
  assert.equal((await withCredential.json()).error, 'sic_required');
  assert.equal(upstream.mock.calls.length, 0);
});

test('four or ten SIC codes can receive a Base offer while extra codes fail before any lookup', async (t) => {
  const four = ['62012', '62020', '63110', '63120'];
  const ten = [...four, '56101', '70229', '68209', '47910', '96090', '82990'];
  const call = client({ baseEnabled: () => true });
  const upstream = t.mock.method(globalThis, 'fetch', async (input) => {
    const url = new URL(input);
    const locality = url.searchParams.get('location');
    return Response.json({ hits: 1, items: [{
      company_number: '01234567', company_name: 'EXAMPLE LTD', company_status: 'active',
      date_of_creation: url.searchParams.get('incorporated_to'), sic_codes: ['63120'],
      registered_office_address: { locality },
    }] });
  });
  const tooMany = await call('?sic=' + [...ten, '01110'].join(','));
  assert.equal(tooMany.status, 400);
  assert.equal(tooMany.headers.get('WWW-Authenticate'), null);
  assert.equal(tooMany.headers.get('Payment-Required'), null);
  assert.deepEqual(await tooMany.json(), {
    error: 'At most 10 SIC codes per call; got 11. Extra codes: 01110.',
    max_sic_codes: 10, invalid_sic_codes: ['01110'], data_source: source, source_retrieved_at: null,
  });
  assert.equal(upstream.mock.calls.length, 0);

  for (const codes of [four, ten]) {
    const response = await call('?days=7&town=London,Manchester,Birmingham&sic=' + codes.join(','));
    assert.equal(response.status, 402);
    const offer = JSON.parse(Buffer.from(response.headers.get('Payment-Required'), 'base64'));
    assert.deepEqual(offer.accepts.map(({ network, amount, asset }) => ({ network, amount, asset })),
      [{ network: baseNetwork, amount: baseAmount, asset: baseUsdc }]);
    assert.deepEqual(offer.extensions.bazaar.info.input, { type: 'http', method: 'GET', queryParams: { sic: '62012', days: '30' } });
    assert.equal(offer.extensions.bazaar.info.output.type, 'json');
    assert.deepEqual(offer.extensions.bazaar.schema.properties.output.properties.example, companiesOutputSchema);
    assertMatchesSchema(offer.extensions.bazaar.info.output.example, companiesOutputSchema);
    const { outputSchema } = (await response.json()).x402_v1.accepts[0];
    assert.deepEqual(outputSchema.input.queryParams.sic.required, true);
    assert.deepEqual(outputSchema.output.example, offer.extensions.bazaar.info.output.example);
    const calls = upstream.mock.calls.slice(-3);
    assert.equal(calls.length, 3);
    for (const { arguments: [input] } of calls) {
      assert.equal(new URL(input).searchParams.get('sic_codes'), [...codes].sort().join(','));
    }
  }
});

test('UK lookup negotiates a Base paywall after validation and only for unpaid browser requests', async (t) => {
  const call = client({ baseEnabled: () => true });
  const upstream = t.mock.method(globalThis, 'fetch', async (input) => {
    const url = new URL(input);
    if (url.searchParams.get('location') === 'emptytown') return new Response(null, { status: 404 });
    return Response.json({ hits: 1, items: [{
      company_number: '01234567', company_name: 'EXAMPLE LTD', company_status: 'active',
      date_of_creation: url.searchParams.get('incorporated_to'), sic_codes: ['62012'],
    }] });
  });
  const html = { headers: { Accept: 'text/html,application/xhtml+xml,*/*;q=0.8' } };
  const invalid = await call('?sic=12345', html);
  assert.equal(invalid.status, 400);
  assert.equal(invalid.headers.get('Payment-Required'), null);
  assert.deepEqual((await invalid.json()).invalid_sic_codes, ['12345']);
  assert.equal(upstream.mock.calls.length, 0);
  const empty = await call('?sic=62012&town=emptytown', html);
  assert.equal(empty.status, 200);
  assert.equal(empty.headers.get('Payment-Required'), null);
  assert.deepEqual((await empty.json()).companies, []);

  const query = '?sic=62012';
  const api = await call(query, { headers: { Accept: 'application/json,text/html;q=0' } });
  const browser = await call(query, html);
  assert.equal(browser.status, 402);
  assert.equal(browser.headers.get('Vary'), 'Accept');
  assert.equal(browser.headers.get('Content-Type'), 'text/html; charset=utf-8');
  assert.equal(browser.headers.get('Payment-Required'), api.headers.get('Payment-Required'));
  const page = await browser.text();
  assert.match(page, /appName: "Phantom Pipe"/);
  assert.match(page, /amount: 0\.0015/);
  assert.match(page, /<body>\s*<p[^>]*>Payment network: <strong>Base<\/strong><\/p>/);
  assert.match(page, /connectors:\[.*?appName:window\.x402\.appName\|\|"x402 Paywall",preference:"eoaOnly"\}\)\]/);
  assert.doesNotMatch(page, /appName:window\.x402\.appName\|\|"x402 Paywall"\}\)/);
  assert.match(page, /headers\.set\('Accept', 'text\/html'\)/);
  const body = await api.json();
  assert.equal(body.pay_in_browser, 'https://phantompipe.com' + path + query);
  assert.equal(body.amount_usd, '0.0015');
  assert.equal(body.docs_url, 'https://phantompipe.com/docs/#uk-new-companies');
  assert.deepEqual(body.payment_options.prepaid.sample.once_per, ['buyer_id', 'funding_wallet']);
  const withCredential = await call(query, { headers: { ...html.headers, 'Payment-Signature': 'invalid' } });
  assert.equal(withCredential.status, 400);
  assert.equal((await withCredential.json()).error, 'invalid_x402_credential');
});

test('an upstream redirect is not followed and logs only the status and error class', async (t) => {
  const upstream = t.mock.method(globalThis, 'fetch', async (_input, options) => {
    assert.equal(options.redirect, 'manual');
    return new Response('private upstream body', { status: 302, headers: { Location: 'https://example.com/' } });
  });
  const warn = t.mock.method(console, 'warn', () => {});
  const failed = await client()('?sic=62012');
  assert.equal(failed.status, 502);
  assert.equal(failed.headers.get('WWW-Authenticate'), null);
  const body = await failed.json();
  assert.equal(body.error, 'companies_house_unavailable');
  assert.equal(body.data_source, source);
  assert.ok(Number.isFinite(Date.parse(body.source_retrieved_at)));
  assert.equal(upstream.mock.calls.length, 1);
  assert.deepEqual(warn.mock.calls.map(({ arguments: args }) => args), [
    ['Companies House lookup failed', { status: 302, errorClass: 'Error' }],
  ]);
});

test('exact multi-town query prices the capped result per company and paid retries return the same sanitized snapshot', async (t) => {
  let receiptWrites = 0;
  let lookupAllowed = true;
  const call = client({ failReceiptWrite: () => ++receiptWrites === 1, limit: async () => ({ success: lookupAllowed }) });
  const queried = [];
  let challenge;
  let rpcCalls = 0;
  const now = new Date().toISOString().slice(0, 10);
  const prior = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const result = (number, locality, extras = {}) => ({
    company_number: String(number).padStart(8, '0'), company_name: 'EXAMPLE LTD',
    date_of_creation: now, company_status: 'active', sic_codes: ['62020'],
    registered_office_address: { locality, address_line_1: 'PRIVATE STREET', postal_code: 'DO NOT RETURN' },
    ...extras,
  });
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const request = new Request(input, options);
    const url = new URL(request.url);
    if (url.hostname === 'api.company-information.service.gov.uk') {
      assert.equal(url.pathname, '/advanced-search/companies');
      assert.equal(request.headers.get('Authorization'), 'Basic ' + btoa('test-key:'));
      assert.equal(url.searchParams.get('sic_codes'), '62012,62020,63110');
      assert.equal(url.searchParams.get('company_status'), 'active');
      assert.equal(url.searchParams.get('incorporated_to'), now);
      assert.equal(Date.parse(now) - Date.parse(url.searchParams.get('incorporated_from')), 29 * 86_400_000);
      const town = url.searchParams.get('location');
      queried.push(town);
      assert.equal(challenge, undefined, 'the payment retry must not query the upstream again');
      const fixtures = {
        london: [result(1, 'London', { date_of_creation: prior }), result(13, 'London', { sic_codes: ['99999'] }), result(0, 'Different Town')],
        manchester: [result(2, 'Manchester'), result(12, 'Manchester', { company_status: 'dissolved' })],
        birmingham: [result(2, 'Birmingham'), ...Array.from({ length: 9 }, (_, i) => result(i + 3, 'Birmingham'))],
      };
      return Response.json({ hits: String(fixtures[town].length), items: fixtures[town].reverse() });
    }
    rpcCalls++;
    const { id, method } = await request.json();
    const value = method === 'eth_getTransactionReceipt' ? transferReceipt(challenge)
      : method === 'eth_getBlockByHash' ? { hash: tx, timestampMillis: '0x' + (Date.parse(challenge.expires) - 1).toString(16) }
      : null;
    return Response.json({ jsonrpc: '2.0', id, result: value });
  });

  const offered = await call();
  assert.equal(offered.status, 402);
  assert.deepEqual(queried.sort(), ['birmingham', 'london', 'manchester']);
  lookupAllowed = false;
  const limited = await call();
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('Retry-After'), '60');
  assert.equal(limited.headers.get('WWW-Authenticate'), null);
  assert.equal(queried.length, 3);
  challenge = Challenge.fromResponse(offered);
  assert.equal(challenge.request.amount, '15000');
  assert.equal(challenge.request.currency.toLowerCase(), tempoOusd);
  assert.equal(challenge.request.methodDetails.chainId, 4217);
  assert.equal(challenge.request.recipient, recipient);
  const offeredBody = await offered.json();
  assert.equal(offeredBody.data_source, source);
  assert.ok(Number.isFinite(Date.parse(offeredBody.source_retrieved_at)));
  const authorization = Credential.serialize({ challenge, payload: { type: 'hash', hash: tx } });
  const init = { headers: { Authorization: authorization } };
  const changed = await call(query.replace('days=30', 'days=7'), init);
  assert.equal(changed.status, 400);
  assert.equal((await changed.json()).source_retrieved_at, offeredBody.source_retrieved_at);
  assert.equal(rpcCalls, 0);

  const unsaved = await call(query, init);
  assert.equal(unsaved.status, 503);
  assert.equal(unsaved.headers.get('Retry-After'), '5');
  const { next_step, filter, snapshot_date, ...error } = await unsaved.json();
  assert.match(next_step, /original credential/);
  assert.equal(snapshot_date, now);
  assert.deepEqual(filter, offeredBody.filter);
  assert.deepEqual(error, {
    error: 'company_receipt_pending', data_source: source, source_retrieved_at: offeredBody.source_retrieved_at,
  });
  const paid = await call(query, init);
  const paidBody = await paid.json();
  assert.equal(paid.status, 200, JSON.stringify(paidBody));
  assert.equal(Receipt.fromResponse(paid).reference, tx);
  assert.equal(paidBody.source_retrieved_at, offeredBody.source_retrieved_at);
  assert.equal(paidBody.data_source, source);
  assert.match(paidBody.attribution, /Open Government Licence v3.0/);
  assert.equal(paidBody.companies.length, 10);
  assert.equal(typeof paidBody.next_since, 'string');
  assert.deepEqual(paidBody.companies.map(({ company_number }) => Number(company_number)), [2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  assert.deepEqual(Object.keys(paidBody.companies[0]), ['company_number', 'name', 'incorporated_on', 'sic_codes', 'locality', 'register_url']);

  const settledCalls = rpcCalls;
  const retry = await call(query, init);
  assert.equal(retry.status, 200);
  assert.equal(retry.headers.get('Payment-Receipt'), paid.headers.get('Payment-Receipt'));
  assert.deepEqual(await retry.json(), paidBody);
  lookupAllowed = true;
  const freePoll = await call(query + '&since=' + paidBody.next_since);
  assert.equal(freePoll.status, 200);
  assert.equal(freePoll.headers.get('Payment-Receipt'), null);
  assert.equal((await freePoll.json()).changed, false);
  const other = Credential.serialize({ challenge, payload: { type: 'hash', hash: '0x' + 'b'.repeat(64) } });
  assert.equal((await call(query, { headers: { Authorization: other } })).status, 409);
  assert.equal(rpcCalls, settledCalls);
});

test('a late push proof is redeemed only if the matching transfer settled before the deadline', async (t) => {
  const call = client();
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const date = new Date(now).toISOString().slice(0, 10);
  let challenge;
  let minedAt;
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    if (new URL(input).hostname === 'api.company-information.service.gov.uk') {
      return Response.json({ hits: 1, items: [{
        company_number: '00000001', company_name: 'EXAMPLE LTD', date_of_creation: date,
        company_status: 'active', sic_codes: ['62012'],
      }] });
    }
    const { id, method } = await new Request(input, options).json();
    const result = method === 'eth_getTransactionReceipt' ? transferReceipt(challenge) : {
      hash: tx, timestamp: '0x' + Math.floor(minedAt / 1000).toString(16),
      timestampMillis: '0x' + minedAt.toString(16),
    };
    return Response.json({ jsonrpc: '2.0', id, result });
  });
  const search = '?sic=62012';
  challenge = Challenge.fromResponse(await call(search));
  const deadline = Date.parse(challenge.expires);
  now = deadline + 1000;
  const init = { headers: { Authorization: Credential.serialize({ challenge, payload: { type: 'hash', hash: tx } }) } };
  minedAt = deadline + 1;
  assert.equal((await call(search, init)).status, 410);
  minedAt = deadline - 1;
  const recovered = await call(search, init);
  assert.equal(recovered.status, 200);
  assert.equal(Receipt.fromResponse(recovered).reference, tx);
  assert.equal((await recovered.json()).companies.length, 1);
});

test('a signed pull can be recovered by its canonical transaction hash only when bound to the purchase', async () => {
  const account = privateKeyToAccount(`0x${'1'.repeat(64)}`);
  const challenge = { id: 'lookup-purchase', realm: 'phantompipe.com', request: { amount: '1000' } };
  const transferWithMemo = parseAbi(['function transferWithMemo(address to, uint256 amount, bytes32 memo)']);
  const memo = Attribution.encode({ challengeId: challenge.id, serverId: challenge.realm });
  const signature = await account.signTransaction({
    type: 'tempo', chainId: 4217, nonce: 0, validBefore: 1796259000, gas: 60_000n, maxFeePerGas: 1n, maxPriorityFeePerGas: 0n,
    calls: [{ to: tempoOusd, data: encodeFunctionData({ abi: transferWithMemo, args: [recipient, 1000n, memo] }) }],
  }, { serializer: Transaction.serialize });
  const payload = { type: 'transaction', signature };
  assert.equal(await companyPaymentHash({ challenge, payload }, { recipient }), keccak256(signature));
  assert.deepEqual(await companyTempoPull({ challenge, payload }, { recipient }), {
    payer: account.address.toLowerCase(), hash: keccak256(signature), validBefore: 1796259000,
  });
  assert.equal(await companyPaymentHash({ challenge: { ...challenge, id: 'another-lookup' }, payload }, { recipient }), null);
});

test('a Tempo access key must be verified on chain before it can prove payer identity', async (t) => {
  const wallet = privateKeyToAccount(`0x${'1'.repeat(64)}`);
  const accessKey = Account.fromSecp256k1(`0x${'2'.repeat(64)}`, { access: wallet.address });
  const challenge = { id: 'lookup-purchase', realm: 'phantompipe.com', request: { amount: '1000' } };
  const memo = Attribution.encode({ challengeId: challenge.id, serverId: challenge.realm });
  const signature = await accessKey.signTransaction({
    type: 'tempo', chainId: 4217, nonce: 0, validBefore: 1796259000, gas: 60_000n, maxFeePerGas: 1n, maxPriorityFeePerGas: 0n,
    calls: [{ to: tempoOusd, data: encodeFunctionData({
      abi: parseAbi(['function transferWithMemo(address to, uint256 amount, bytes32 memo)']),
      args: [recipient, 1000n, memo],
    }) }],
  }, { serializer: Transaction.serialize });
  let accepted = false;
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const { id, method, params } = await new Request(input, options).json();
    assert.equal(method, 'eth_call');
    assert.equal(params[0].to.toLowerCase(), Addresses.signatureVerifier);
    return Response.json({ jsonrpc: '2.0', id, result: '0x' + (accepted ? '1' : '0').padStart(64, '0') });
  });
  const credential = { challenge, payload: { type: 'transaction', signature } };
  assert.equal(await companyTempoPull(credential, { recipient }), null);
  accepted = true;
  assert.equal((await companyTempoPull(credential, { recipient }))?.payer, wallet.address.toLowerCase());
});

test('Base RPC tries the configured URL first and falls back on rate limits', async (t) => {
  const preferred = 'https://preferred.example';
  const urls = [];
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url).origin;
    urls.push(url);
    if (url === preferred) return new Response('Too many requests', { status: 429 });
    const { id } = await request.json();
    return Response.json({ jsonrpc: '2.0', id, result: '0x2105' });
  });
  const rpc = createPublicClient({ chain: base, transport: baseRpcTransport(preferred) });
  assert.equal(await rpc.getChainId(), base.id);
  assert.deepEqual(urls, [preferred, 'https://base.drpc.org']);
});

test('Base RPC caps oversized retry delays and retries with the same signed transaction', { timeout: 3500 }, async (t) => {
  const attempts = [];
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const request = new Request(input, init);
    const { id, method, params } = await request.json();
    assert.equal(method, 'eth_sendRawTransaction');
    assert.deepEqual(params, ['0xdeadbeef']);
    const url = request.url;
    attempts.push({ url, time: performance.now() });
    if (attempts.filter((attempt) => attempt.url === url).length === 1) {
      return new Response('Too many requests', { status: 429, headers: { 'Retry-After': '600' } });
    }
    return Response.json({ jsonrpc: '2.0', id, result: tx });
  });
  assert.equal(await broadcastBaseTransaction('https://pinned.example', '0xdeadbeef', Math.floor(Date.now() / 1000) + 60), true);
  assert.equal(attempts.length, 2);
  assert.equal(attempts[0].url, attempts.at(-1).url);
  assert.ok(attempts.at(-1).time - attempts.at(-2).time >= 100);
});

test('Base RPC stops broadcasting when the authorization deadline is too close, including after backoff', async (t) => {
  let now = Date.now();
  const validBefore = Math.floor(now / 1000) + 60;
  t.mock.method(Date, 'now', () => now);
  const urls = [];
  t.mock.method(globalThis, 'fetch', async (input) => {
    const url = new URL(input).origin;
    urls.push(url);
    now = validBefore * 1000 - 4000;
    return new Response('Too many requests', { status: 429 });
  });
  assert.equal(await broadcastBaseTransaction('https://pinned.example', '0xdeadbeef', validBefore), false);
  assert.deepEqual(urls, ['https://pinned.example']);
  assert.equal(await broadcastBaseTransaction('https://pinned.example', '0xdeadbeef', validBefore), false);
  assert.deepEqual(urls, ['https://pinned.example']);
});

test('Base settlement picks one RPC for its nonce, signing, broadcast and receipt reads', async (t) => {
  const preferred = 'https://preferred.example';
  const pinned = 'https://base.drpc.org';
  const calls = [];
  const account = privateKeyToAccount(`0x${'2'.repeat(64)}`);
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const request = new Request(input, init);
    const { id, method, params } = await request.json();
    const url = new URL(request.url).origin;
    calls.push([url, method]);
    if (url === preferred) return new Response('Too many requests', { status: 429 });
    assert.equal(url, pinned);
    if (method === 'eth_getTransactionCount') {
      assert.equal(params[0], account.address);
      assert.ok(['latest', 'pending'].includes(params[1]));
    }
    const result = {
      eth_blockNumber: '0x42', eth_call: '0x' + '0'.repeat(64), eth_chainId: '0x2105', eth_getTransactionCount: '0x5',
      eth_getTransactionReceipt: null,
      eth_fillTransaction: { tx: { chainId: '0x2105', gas: '0x10000', maxFeePerGas: '0x4', maxPriorityFeePerGas: '0x1', type: '0x2' } },
    };
    if (method === 'eth_sendRawTransaction') {
      return Response.json({ jsonrpc: '2.0', id, error: { code: -32602, message: 'nonce too low' } });
    }
    assert.ok(method in result, method);
    return Response.json({ jsonrpc: '2.0', id, result: result[method] });
  });
  const rail = createBaseSettlement(account, preferred);
  const proof = { payer, nonce: tx, data: '0xdeadbeef', validBefore: Math.floor(Date.now() / 1000) + 60 };
  assert.equal(await rail.authorizationUsed(proof), false);
  const signed = await rail.prepare(proof);
  assert.deepEqual(await rail.confirm({ ...proof, ...signed }), { status: 'pending' });
  assert.deepEqual(calls[0], [preferred, 'eth_call']);
  assert.ok(calls.slice(1).every(([url]) => url === pinned));
  for (const method of ['eth_getTransactionCount', 'eth_sendRawTransaction', 'eth_getTransactionReceipt']) {
    assert.ok(calls.some(([, called]) => called === method), method);
  }
});

test('Base settlement only re-pins after every broadcast attempt was explicitly refused', async (t) => {
  const preferred = 'https://read-only.example';
  const alternate = 'https://base.drpc.org';
  const account = privateKeyToAccount(`0x${'2'.repeat(64)}`);
  const proof = { payer, nonce: tx, data: '0xdeadbeef', validBefore: Math.floor(Date.now() / 1000) + 60 };
  const db = storage();
  const object = new UkCompanyResults({ storage: db }, {});
  let ambiguous = false;
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const sends = [];
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const request = new Request(input, init);
    const { id, method, params } = await request.json();
    const url = new URL(request.url).origin;
    if (method === 'eth_sendRawTransaction') {
      assert.equal(db.kv.get('purchase').serializedTransaction, params[0]);
      sends.push({ url, raw: params[0] });
      if (url === preferred) {
        if (ambiguous && sends.length === 1) throw new Error('Connection lost after sending');
        return new Response('Too many requests', { status: 429 });
      }
      return Response.json({ jsonrpc: '2.0', id, error: { code: -32602, message: 'invalid sender' } });
    }
    if (ambiguous && sends.length > 0 && method === 'eth_getTransactionReceipt') now += 20_000;
    const result = {
      eth_blockNumber: '0x42', eth_call: '0x' + '0'.repeat(64), eth_chainId: '0x2105',
      eth_getTransactionCount: url === preferred ? '0x5' : '0x6', eth_getTransactionReceipt: null,
      eth_fillTransaction: { tx: { chainId: '0x2105', gas: '0x10000', maxFeePerGas: '0x4', maxPriorityFeePerGas: '0x1', type: '0x2' } },
    };
    assert.ok(method in result, method);
    return Response.json({ jsonrpc: '2.0', id, result: result[method] });
  });
  async function attempt() {
    const rail = createBaseSettlement(account, preferred);
    assert.equal(await rail.authorizationUsed(proof), false);
    const saved = { ...await rail.prepare(proof), proof };
    db.kv.put('purchase', saved);
    assert.deepEqual(await object.confirmBaseAttempt(rail, 'purchase', saved), { status: 'pending' });
  }
  await attempt();
  assert.deepEqual(sends.map(({ url }) => url), [preferred, preferred, preferred, alternate]);
  assert.notEqual(sends[0].raw, sends.at(-1).raw);
  ambiguous = true;
  sends.length = 0;
  await attempt();
  assert.deepEqual(sends.map(({ url }) => url), [preferred, preferred, preferred]);
});

test('Base settlement re-signs after a stale nonce or mined revert only when the authorization is unused', async (t) => {
  const pinned = 'https://pinned.example';
  const account = privateKeyToAccount(`0x${'2'.repeat(64)}`);
  const proof = { payer, nonce: tx, data: '0xdeadbeef', validBefore: Math.floor(Date.now() / 1000) + 60 };
  const db = storage();
  const object = new UkCompanyResults({ storage: db }, {});
  let scenario;
  let signedNonces;
  let originalHash;
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const request = new Request(input, init);
    const { id, method, params } = await request.json();
    assert.equal(new URL(request.url).origin, pinned);
    if (method === 'eth_sendRawTransaction') {
      assert.equal(db.kv.get('purchase').serializedTransaction, params[0]);
      signedNonces.push(parseTransaction(params[0]).nonce);
      if (signedNonces.length === 1 && scenario === 'reverted') {
        originalHash = keccak256(params[0]);
        return Response.json({ jsonrpc: '2.0', id, result: originalHash });
      }
      if (signedNonces.length === 1 && scenario === 'http-400') {
        return Response.json({ jsonrpc: '2.0', id, error: { code: -32000, message: 'nonce too low' } }, { status: 400 });
      }
      if (signedNonces.length === 1 && scenario === 'prefixed') {
        return Response.json({ jsonrpc: '2.0', id, error: { code: -32000, message: 'Upstream rejected transaction: Nonce Too Low' } });
      }
      const message = signedNonces.length === 1 ? 'nonce too low' : 'already known';
      return Response.json({ jsonrpc: '2.0', id, error: { code: -32602, message } });
    }
    const used = scenario === 'used' && signedNonces.length > 0;
    const result = {
      eth_blockNumber: '0x42', eth_call: '0x' + String(Number(used)).padStart(64, '0'), eth_chainId: '0x2105',
      eth_getTransactionCount: signedNonces.length === 0 ? '0x5' : params?.[1] === 'latest' ? '0x6' : '0x7',
      eth_getTransactionReceipt: originalHash && params?.[0] === originalHash
        ? { status: '0x0', blockNumber: '0x42', transactionHash: originalHash, logs: [] }
        : signedNonces.length === 2 ? { status: '0x1', logs: [] } : null,
      eth_getLogs: [],
      eth_fillTransaction: { tx: { chainId: '0x2105', nonce: '0x5', gas: '0x10000',
        maxFeePerGas: '0x4', maxPriorityFeePerGas: '0x1', type: '0x2' } },
    };
    assert.ok(method in result, method);
    return Response.json({ jsonrpc: '2.0', id, result: result[method] });
  });
  for (scenario of ['stale', 'reverted', 'used', 'http-400', 'prefixed']) {
    signedNonces = [];
    originalHash = null;
    const rail = createBaseSettlement(account, pinned);
    assert.equal(await rail.authorizationUsed(proof), false);
    const saved = { ...await rail.prepare(proof), proof };
    db.kv.put('purchase', saved);
    const outcome = await object.confirmBaseAttempt(rail, 'purchase', saved);
    assert.equal(outcome.status, 'pending');
    assert.deepEqual(signedNonces, scenario === 'used' ? [5] : [5, 7], scenario);
    if (scenario === 'used') assert.equal(db.kv.get('purchase').authorizationUsed, true);
  }
});

test('Base settlement waits for a delayed receipt on the first request after acceptance, already known, or an ambiguous response', async (t) => {
  const pinned = 'https://pinned.example';
  const authorizationState = toFunctionSelector('authorizationState(address,bytes32)');
  const events = parseAbi([
    'event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)',
    'event Transfer(address indexed from, address indexed to, uint256 value)',
  ]);
  const logs = [
    { address: baseUsdc, topics: encodeEventTopics({ abi: events, eventName: 'AuthorizationUsed',
      args: { authorizer: payer, nonce: tx } }), data: '0x' },
    { address: baseUsdc, topics: encodeEventTopics({ abi: events, eventName: 'Transfer',
      args: { from: payer, to: basePayTo } }), data: encodeAbiParameters([{ type: 'uint256' }], [1000n]) },
  ];
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  let scenario;
  let sends;
  let polls;
  let hash;
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const request = new Request(input, init);
    assert.equal(new URL(request.url).origin, pinned);
    const { id, method, params } = await request.json();
    if (method === 'eth_sendRawTransaction') {
      sends++;
      hash = keccak256(params[0]);
      if (scenario === 'known') {
        return Response.json({ jsonrpc: '2.0', id, error: { code: -32602, message: 'already known' } });
      }
      if (scenario === 'rpc-timeout') {
        return Response.json({ jsonrpc: '2.0', id, error: { code: -32002, message: 'request timed out' } });
      }
      if (scenario === 'uncertain') throw new Error('Connection lost after sending');
      return Response.json({ jsonrpc: '2.0', id, result: hash });
    }
    let receipt = null;
    if (method === 'eth_getTransactionReceipt' && sends) {
      assert.equal(params[0], hash);
      polls++;
      if (scenario === 'timeout') now += 20_000;
      else if (polls === 1) return new Response('Too many requests', { status: 429 });
      else if (polls === 2) now += 9_000;
      else receipt = { status: '0x1', logs };
    }
    const result = {
      eth_blockNumber: '0x42', eth_call: '0x' + '0'.repeat(60) + '1000', eth_chainId: '0x2105',
      eth_getTransactionCount: '0x5', eth_getTransactionReceipt: receipt,
      eth_fillTransaction: { tx: { chainId: '0x2105', gas: '0x10000', maxFeePerGas: '0x4', maxPriorityFeePerGas: '0x1', type: '0x2' } },
    };
    if (method === 'eth_call' && params[0].data.startsWith(authorizationState)) result.eth_call = '0x' + '0'.repeat(64);
    assert.ok(method in result, method);
    return Response.json({ jsonrpc: '2.0', id, result: result[method] });
  });
  for (scenario of ['accepted', 'known', 'uncertain', 'rpc-timeout', 'timeout']) {
    sends = polls = 0;
    const db = storage();
    const object = new UkCompanyResults({ storage: db }, {});
    const account = privateKeyToAccount(`0x${'2'.repeat(64)}`);
    object.baseRail = () => createBaseSettlement(account, pinned);
    const proof = { payer, nonce: tx, data: '0xdeadbeef', validAfter: 0, validBefore: Math.floor(now / 1000) + 60 };
    const result = { companies: [{}], source_retrieved_at: new Date(now).toISOString() };
    const response = await object.settlePayment({ amount: '0.001', scope: 'scope', result, proof, version: 2 });
    assert.equal(sends, scenario === 'uncertain' ? 3 : 1, scenario);
    if (scenario === 'timeout') {
      assert.equal(response.status, 503);
      assert.equal((await response.json()).error, 'company_receipt_pending');
      assert.ok(db.kv.get('base-pending'));
      assert.equal(polls, 1);
    } else {
      assert.equal(response.status, 200, scenario);
      assert.deepEqual(await response.json(), result);
      assert.equal(JSON.parse(Buffer.from(response.headers.get('Payment-Response'), 'base64')).transaction, hash);
      assert.equal(db.kv.get('base-pending'), undefined);
      assert.equal(polls, 3);
    }
  }
});

test('Base receipt recovery keeps a used authorization despite disagreeing RPCs and finds its transfer', async (t) => {
  const preferred = 'https://lagging.example';
  const indexed = 'https://base.drpc.org';
  const blockHash = '0x' + 'b'.repeat(64);
  const recoveredHash = '0x' + 'c'.repeat(64);
  const validBefore = Math.floor(Date.now() / 1000) - 1;
  const payment = { payer, nonce: tx, hash: tx, fromBlock: '66', validBefore, units: baseAmount, serializedTransaction: '0xdeadbeef' };
  const events = parseAbi([
    'event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)',
    'event Transfer(address indexed from, address indexed to, uint256 value)',
  ]);
  const log = {
    address: baseUsdc, blockHash, blockNumber: '0x43', transactionHash: recoveredHash,
    logIndex: '0x0', transactionIndex: '0x0', data: '0x',
    topics: encodeEventTopics({ abi: events, eventName: 'AuthorizationUsed', args: { authorizer: payer, nonce: tx } }),
  };
  const logs = [log, { ...log, logIndex: '0x1',
    topics: encodeEventTopics({ abi: events, eventName: 'Transfer', args: { from: payer, to: basePayTo } }),
    data: encodeAbiParameters([{ type: 'uint256' }], [BigInt(baseAmount)]) }];
  let used = true;
  let indexedReceipt = false;
  let finalizedTimestamp = validBefore - 1;
  let finalizedRead = false;
  const methods = [];
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url).origin;
    const { id, method, params } = await request.json();
    methods.push(method);
    if (method === 'eth_call' && typeof params[1] === 'object') {
      assert.deepEqual(params[1], { blockHash, requireCanonical: true });
      finalizedRead = true;
    }
    const result = {
      eth_call: '0x' + String(Number(url === indexed && used)).padStart(64, '0'),
      eth_blockNumber: '0x44',
      eth_getBlockByNumber: { hash: blockHash, number: '0x44', timestamp: '0x' + finalizedTimestamp.toString(16) },
      eth_getLogs: url === indexed && indexedReceipt ? [log] : [],
      eth_getTransactionReceipt: url === indexed && indexedReceipt && params?.[0] === recoveredHash
        ? { status: '0x1', logs } : null,
    };
    assert.ok(method in result, method);
    return Response.json({ jsonrpc: '2.0', id, result: result[method] });
  });
  const rail = createBaseSettlement(null, preferred);
  assert.equal(await rail.authorizationUsed(payment), false);
  assert.deepEqual(await rail.confirm(payment, true), { status: 'pending', authorizationUsed: true });
  assert.equal(finalizedRead, false);
  used = false;
  const observed = { ...payment, authorizationUsed: true };
  assert.deepEqual(await rail.confirm(observed, true), { status: 'pending', authorizationUsed: true });
  indexedReceipt = true;
  assert.deepEqual(await rail.confirm(observed, true), { status: 'paid', hash: recoveredHash });
  indexedReceipt = false;
  finalizedTimestamp = validBefore;
  assert.deepEqual(await rail.confirm(observed, true), { status: 'expired' });
  assert.ok(finalizedRead);
  assert.deepEqual(await rail.confirm(payment, true), { status: 'expired' });
  assert.ok(!methods.includes('eth_sendRawTransaction'));
});

test('Base x402 verifies signatures and settles the same normalized filter and snapshot date only once', async (t) => {
  const account = privateKeyToAccount(`0x${'2'.repeat(64)}`);
  const blockTime = Math.floor(Date.now() / 1000);
  const day = new Date().toISOString().slice(0, 10);
  const authHeader = async (nonce, version, value = 1500n, offer) => {
    const signedAt = Math.floor(Date.now() / 1000);
    const authorization = { from: account.address, to: basePayTo, value, validAfter: BigInt(signedAt - 15),
      validBefore: BigInt(signedAt + 240), nonce: '0x' + nonce.repeat(64 / nonce.length) };
    const signature = await account.signTypedData({
      domain: { name: 'USD Coin', version: '2', chainId: 8453, verifyingContract: baseUsdc },
      primaryType: 'TransferWithAuthorization',
      types: { TransferWithAuthorization: [
        { name: 'from', type: 'address' }, { name: 'to', type: 'address' }, { name: 'value', type: 'uint256' },
        { name: 'validAfter', type: 'uint256' }, { name: 'validBefore', type: 'uint256' }, { name: 'nonce', type: 'bytes32' },
      ] },
      message: authorization,
    });
    const terms = version === 1 ? { scheme: 'exact', network: 'base' } : {
      accepted: { scheme: 'exact', network: baseNetwork, asset: baseUsdc, payTo: basePayTo, amount: String(value) },
    };
    const encoded = Buffer.from(JSON.stringify({ x402Version: version, ...terms,
      ...(offer && { resource: offer.resource, extensions: offer.extensions }), payload: { signature, authorization } },
      (_key, item) => typeof item === 'bigint' ? String(item) : item)).toString('base64');
    return { headers: { [version === 1 ? 'X-Payment' : 'Payment-Signature']: encoded } };
  };
  let settles = 0;
  let funded = false;
  let delayedNonce;
  let baseRpcUnavailable = false;
  const preparedNonces = [];
  const recoveringNonce = '0x' + '6'.repeat(64);
  let receiptAvailable = false;
  let newCompanies = 0;
  let firstNumber = '01234567';
  const dailySearches = [];
  let removeCompanies = false;
  const startedAt = Date.now();
  const usedNonces = new Set();
  const call = client({ baseRail: {
    authorizationUsed: async ({ nonce }) => {
      if (baseRpcUnavailable) throw new Error('RPC rate limited');
      return usedNonces.has(nonce);
    },
    canPay: async () => funded,
    prepare: async ({ nonce }) => {
      preparedNonces.push(nonce);
      return { hash: tx, serializedTransaction: '0xdeadbeef' };
    },
    confirm: async ({ nonce, authorizationUsed }) => {
      if (nonce === recoveringNonce) {
        if (usedNonces.has(nonce)) assert.equal(authorizationUsed, true);
        usedNonces.add(nonce);
        return receiptAvailable ? { status: 'paid', hash: tx } : { status: 'pending', authorizationUsed: true };
      }
      if (nonce === delayedNonce) return { status: 'pending' };
      settles++;
      usedNonces.add(nonce);
      return { status: 'paid', hash: tx };
    },
  } });
  t.mock.method(globalThis, 'fetch', async (input) => {
    const params = new URL(input).searchParams;
    const town = params.get('location');
    if (town === 'emptytown') return new Response(null, { status: 404 });
    if (removeCompanies) return new Response(null, { status: 404 });
    const row = { company_number: firstNumber, company_name: 'EXAMPLE',
      date_of_creation: day, company_status: 'active', sic_codes: ['62012'], registered_office_address: { locality: town },
    };
    const items = [row, ...Array.from({ length: newCompanies }, (_, i) => ({ ...row, company_number: String(1234568 + i).padStart(8, '0') }))];
    if (params.get('incorporated_from') === day && params.get('incorporated_to') === day) {
      dailySearches.push(town);
      if (town === 'london') items.push(...Array(3500).fill({ ...row, registered_office_address: { locality: 'Other' } }));
    }
    const index = Number(params.get('start_index'));
    return Response.json({ hits: items.length, items: items.slice(index, index + Number(params.get('size'))) });
  });
  const filter = '?sic=62012&town=London';
  const quote = await call(filter);
  assert.equal(quote.status, 402);
  assert.deepEqual(Challenge.fromResponse(quote).request.methodDetails.supportedModes, ['pull']);
  assert.equal((await quote.json()).x402_v1.accepts[0].maxAmountRequired, baseAmount);
  assert.equal(JSON.parse(Buffer.from(quote.headers.get('Payment-Required'), 'base64')).accepts[0].network, baseNetwork);
  const empty = await call('?sic=62012&town=emptytown', await authHeader('0', 1));
  assert.equal(empty.status, 200);
  assert.equal(empty.headers.get('Payment-Required'), null);
  assert.equal(empty.headers.get('X-Payment-Response'), null);
  assert.deepEqual((await empty.json()).companies, []);
  assert.equal((await call(filter, await authHeader('1', 1, 2000n))).status, 400);
  const firstProof = await authHeader('2', 1);
  const secondProof = await authHeader('3', 2);
  const unfunded = await call(filter, firstProof);
  assert.equal(unfunded.status, 402);
  assert.equal((await unfunded.json()).error, 'insufficient_base_usdc');
  assert.equal(settles, 0);
  funded = true;
  baseRpcUnavailable = true;
  const unavailable = await call(filter, firstProof);
  assert.equal(unavailable.status, 503);
  assert.equal(unavailable.headers.get('X-Payment-Response'), null);
  assert.equal(usedNonces.size, 0);
  assert.equal(settles, 0);
  baseRpcUnavailable = false;
  const [first, second] = await Promise.all([call(filter, firstProof), call('?town=london&sic=62012&days=30', secondProof)]);
  const bodies = await Promise.all([first.json(), second.json()]);
  assert.deepEqual([first.status, second.status], [200, 200], JSON.stringify(bodies));
  assert.deepEqual(bodies[0], bodies[1]);
  const since = filter + '&since=' + bodies[0].next_since;
  const afterPayment = await call(since, await authHeader('9', 2));
  assert.equal(afterPayment.status, 200);
  assert.equal(afterPayment.headers.get('Payment-Response'), null);
  assert.equal((await afterPayment.json()).changed, false);
  assert.equal(JSON.parse(Buffer.from(first.headers.get('X-Payment-Response'), 'base64')).transaction, tx);
  assert.equal(JSON.parse(Buffer.from(second.headers.get('Payment-Response'), 'base64')).transaction, tx);
  assert.equal(settles, 1);
  const browserProof = await authHeader('8', 2);
  const browser = await call(filter, { headers: { ...browserProof.headers, Accept: 'text/html' } });
  assert.equal(browser.status, 200);
  assert.equal(browser.headers.get('Content-Type'), 'text/html; charset=utf-8');
  const browserResult = await browser.text();
  assert.match(browserResult, /EXAMPLE/);
  assert.match(browserResult, /Base USDC payment receipt/);
  assert.ok(browserResult.includes(tx));
  assert.equal(settles, 1);
  const observed = await call(filter, firstProof);
  assert.equal(observed.status, 400);
  const recovery = await observed.json();
  assert.equal(recovery.error, 'fresh_x402_authorization_required');
  assert.match(recovery.next_step, /only if the same snapshot is still current.*new charge.*original Base transaction hash/);
  const challenge = Challenge.fromResponse(await call(filter));
  const signature = await account.signTransaction({
    type: 'tempo', chainId: 4217, nonce: 0, validBefore: blockTime + 20, gas: 60_000n, maxFeePerGas: 1n, maxPriorityFeePerGas: 0n,
    calls: [{ to: tempoOusd, data: encodeFunctionData({
      abi: parseAbi(['function transferWithMemo(address to, uint256 amount, bytes32 memo)']),
      args: [recipient, 1500n, Attribution.encode({ challengeId: challenge.id, serverId: challenge.realm })],
    }) }],
  }, { serializer: Transaction.serialize });
  const acrossRails = await call(filter, { headers: { Authorization: Credential.serialize({
    challenge, payload: { type: 'transaction', signature },
  }) } });
  assert.equal(acrossRails.status, 200);
  assert.deepEqual(await acrossRails.json(), bodies[0]);
  assert.ok(acrossRails.headers.has('X-Payment-Response') || acrossRails.headers.has('Payment-Response'));
  assert.equal((await call('?sic=62012&town=Manchester', firstProof)).status, 400);
  assert.equal(settles, 1);

  const recoveringFilter = '?sic=62012&town=Leeds';
  const waiting = await call(recoveringFilter, await authHeader('6', 2));
  assert.equal(waiting.status, 503);
  const fresh = await authHeader('7', 2);
  assert.equal((await call(recoveringFilter, fresh)).status, 503);
  assert.equal(preparedNonces.filter((nonce) => nonce === recoveringNonce).length, 1);
  assert.ok(!preparedNonces.includes('0x' + '7'.repeat(64)));
  receiptAvailable = true;
  const recovered = await call(recoveringFilter, fresh);
  assert.equal(recovered.status, 200);
  assert.equal(JSON.parse(Buffer.from(recovered.headers.get('Payment-Response'), 'base64')).transaction, tx);
  assert.ok(!usedNonces.has('0x' + '7'.repeat(64)));

  t.mock.timers.enable({ apis: ['Date'], now: new Date(startedAt + 121_000) });
  newCompanies = 1;
  const incrementalQuote = await call(since);
  assert.equal(incrementalQuote.status, 402);
  assert.equal(JSON.parse(Buffer.from(incrementalQuote.headers.get('Payment-Required'), 'base64')).accepts[0].amount, '1500');
  assert.equal(Challenge.fromResponse(incrementalQuote).request.amount, '1500');
  const incrementalChallenge = await incrementalQuote.json();
  assert.equal(incrementalChallenge.amount_usd, '0.0015');
  assert.equal(incrementalChallenge.change_check.delta_only, true);
  assert.equal((await call(since, await authHeader('9', 2, 3000n))).status, 400);
  const incremental = await call(since, await authHeader('a', 2, 1500n));
  assert.equal(incremental.status, 200);
  assert.ok(incremental.headers.has('Payment-Response'));
  const incrementalBody = await incremental.json();
  assert.equal(incrementalBody.snapshot_date, bodies[0].snapshot_date);
  assert.deepEqual(incrementalBody.companies.map((row) => row.company_number), ['01234568']);
  assert.notEqual(incrementalBody.next_since, bodies[0].next_since);
  const incrementalRetry = await call(since, await authHeader('b', 2, 1500n));
  assert.deepEqual(await incrementalRetry.json(), incrementalBody);
  assert.equal(settles, 2);
  const pendingCursor = filter + '&since=' + incrementalBody.next_since;
  const afterIncremental = await call(pendingCursor);
  assert.equal(afterIncremental.status, 200);
  assert.equal((await afterIncremental.json()).changed, false);
  t.mock.timers.tick(121_000);
  newCompanies = 2;
  delayedNonce = '0x' + 'c'.repeat(64);
  const pendingProof = await authHeader('c', 2, 1500n);
  const pendingRefresh = await call(pendingCursor, pendingProof);
  assert.equal(pendingRefresh.status, 503);
  assert.equal((await pendingRefresh.json()).error, 'company_receipt_pending');
  t.mock.timers.tick(121_000);
  removeCompanies = true;
  delayedNonce = undefined;
  const recoveredRefresh = await call(pendingCursor, pendingProof);
  assert.equal(recoveredRefresh.status, 200);
  assert.ok(recoveredRefresh.headers.has('Payment-Response'));
  const recoveredBody = await recoveredRefresh.json();
  assert.deepEqual(recoveredBody.companies.map((row) => row.company_number), ['01234569']);
  const alreadyPaid = await call(since, await authHeader('a', 2, 1500n));
  assert.equal(alreadyPaid.status, 200);
  assert.equal(alreadyPaid.headers.get('Payment-Response'), incremental.headers.get('Payment-Response'));
  assert.deepEqual(await alreadyPaid.json(), incrementalBody);
  const unchangedProof = await call(filter + '&since=' + recoveredBody.next_since, await authHeader('d', 2, 1500n));
  assert.equal(unchangedProof.status, 200);
  assert.equal(unchangedProof.headers.get('Payment-Response'), null);
  assert.equal((await unchangedProof.json()).changed, false);
  assert.ok(!preparedNonces.includes('0x' + 'd'.repeat(64)));
  removeCompanies = false;
  delayedNonce = '0x' + '4'.repeat(64);
  const pending = await call('?sic=62012&town=Manchester', await authHeader('4', 2, 4500n));
  assert.equal(pending.status, 503);
  assert.equal((await pending.json()).error, 'company_receipt_pending');
  funded = false;
  const rejected = await call('?sic=62012&town=Birmingham', await authHeader('5', 2, 4500n));
  assert.equal(rejected.status, 402);
  assert.equal((await rejected.json()).error, 'insufficient_base_usdc');
  assert.equal(settles, 3);
  removeCompanies = true;
  t.mock.timers.tick(121_000);
  const removed = await call(since);
  assert.equal(removed.status, 200);
  const removedBody = await removed.json();
  assert.equal(removedBody.changed, false);
  assert.equal(removedBody.next_since, bodies[0].next_since);

  removeCompanies = false;
  funded = true;
  delayedNonce = undefined;
  newCompanies = 109;
  const daily = '?sic=62012,62020&town=London,Manchester,Birmingham&date=' + day + '&limit=500';
  const dailyQuote = await call(daily);
  const x402 = JSON.parse(Buffer.from(dailyQuote.headers.get('Payment-Required'), 'base64'));
  assert.equal(x402.accepts[0].amount, '165000');
  assert.equal(Challenge.fromResponse(dailyQuote).request.amount, '165000');
  assert.equal((await dailyQuote.json()).amount_usd, '0.165');
  assert.deepEqual(dailySearches.sort(), ['birmingham', 'london', 'manchester']);
  t.mock.timers.tick(121_000);
  newCompanies = 110;
  assert.equal((await call(daily, await authHeader('e', 2))).status, 400);
  const dailyPaid = await call(daily, await authHeader('f', 2, 165000n));
  assert.equal(dailyPaid.status, 200);
  assert.ok(dailyPaid.headers.has('Payment-Response'));
  const dailyBody = await dailyPaid.json();
  assert.equal(dailyBody.companies.length, 110);
  assert.equal(new Set(dailyBody.companies.map(({ company_number }) => company_number)).size, 110);
  newCompanies = 109;
  const dailyPoll = await call(daily + '&since=' + dailyBody.next_since);
  assert.equal(dailyPoll.status, 200);
  assert.equal((await dailyPoll.json()).changed, false);

  newCompanies = 499;
  const maxDaily = daily.replace('62012,62020', '62012');
  const full = await call(maxDaily, await authHeader('ab', 2, 750000n));
  assert.equal(full.status, 200);
  const fullBody = await full.json();
  assert.equal(fullBody.companies.length, 500);
  assert.equal(fullBody.next_since.length, 5043);
  t.mock.timers.tick(301_000);
  firstNumber = '01234566';
  const maxPoll = maxDaily + '&since=' + fullBody.next_since;
  const maxQuote = await call(maxPoll);
  assert.equal(maxQuote.status, 402);
  const maxOffer = JSON.parse(Buffer.from(maxQuote.headers.get('Payment-Required'), 'base64'));
  assert.equal(maxOffer.accepts[0].amount, '1500');
  assert.equal(Challenge.fromResponse(maxQuote).request.amount, '1500');
  const maxPayment = await authHeader('bc', 2, 1500n, maxOffer);
  assert.ok(maxPayment.headers['Payment-Signature'].length < 16 * 1024);
  const refreshed = await call(maxPoll, maxPayment);
  assert.equal(refreshed.status, 200);
  assert.ok(refreshed.headers.has('Payment-Response'));
  const refreshedBody = await refreshed.json();
  assert.deepEqual(refreshedBody.companies.map((row) => row.company_number), ['01234566']);
  assert.equal(refreshedBody.next_since.length, 5043);
  const afterMaxPoll = await call(maxDaily + '&since=' + refreshedBody.next_since);
  assert.equal(afterMaxPoll.status, 200);
  assert.equal((await afterMaxPoll.json()).changed, false);
});

test('a payment for a pre-x402 Tempo challenge seeds dedupe after x402 is enabled', async (t) => {
  const account = privateKeyToAccount(`0x${'2'.repeat(64)}`);
  const now = Date.now();
  let enabled = false;
  const call = client({ baseEnabled: () => enabled });
  let legacy;
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    if (new URL(input).hostname === 'api.company-information.service.gov.uk') {
      return Response.json({ hits: 1, items: [{ company_number: '01234567', company_name: 'EXAMPLE',
        date_of_creation: new Date(now).toISOString().slice(0, 10), company_status: 'active', sic_codes: ['62012'],
      }] });
    }
    const { id, method } = await new Request(input, options).json();
    assert.ok(['eth_getTransactionReceipt', 'eth_getBlockByHash'].includes(method), method);
    const result = method === 'eth_getTransactionReceipt' ? transferReceipt(legacy, account.address)
      : { hash: tx, timestampMillis: '0x' + now.toString(16) };
    return Response.json({ jsonrpc: '2.0', id, result });
  });
  const search = '?sic=62012';
  legacy = Challenge.fromResponse(await call(search));
  enabled = true;
  const paid = await call(search, { headers: { Authorization: Credential.serialize({
    challenge: legacy, payload: { type: 'hash', hash: tx },
  }) } });
  assert.equal(paid.status, 200);
  assert.equal(Receipt.fromResponse(paid).reference, tx);

  const challenge = Challenge.fromResponse(await call(search));
  assert.deepEqual(challenge.request.methodDetails.supportedModes, ['pull']);
  const signature = await account.signTransaction({
    type: 'tempo', chainId: 4217, nonce: 0, validBefore: Math.floor(now / 1000) + 20, gas: 60_000n,
    maxFeePerGas: 1n, maxPriorityFeePerGas: 0n,
    calls: [{ to: tempoOusd, data: encodeFunctionData({
      abi: parseAbi(['function transferWithMemo(address to, uint256 amount, bytes32 memo)']),
      args: [recipient, 1500n, Attribution.encode({ challengeId: challenge.id, serverId: challenge.realm })],
    }) }],
  }, { serializer: Transaction.serialize });
  const repeat = await call(search, { headers: { Authorization: Credential.serialize({
    challenge, payload: { type: 'transaction', signature },
  }) } });
  assert.equal(repeat.status, 200);
  assert.equal(repeat.headers.get('Payment-Receipt'), paid.headers.get('Payment-Receipt'));
  assert.deepEqual(await repeat.json(), await paid.json());
});

test('Tempo MPP repeat pulls with since charge and return only newly added companies', async (t) => {
  const account = privateKeyToAccount(`0x${'3'.repeat(64)}`);
  const startedAt = Date.parse('2026-12-16T10:00:00Z');
  t.mock.timers.enable({ apis: ['Date'], now: startedAt });
  const day = new Date(startedAt).toISOString().slice(0, 10);
  const call = client({ baseEnabled: () => true });
  let companyNumbers = ['01234567', '01234568'];
  let nonce = 0;
  let settledAmount;
  let lastChallenge;
  let lastTxHash = tx;
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const request = new Request(input, options);
    if (new URL(request.url).hostname === 'api.company-information.service.gov.uk') {
      return Response.json({
        hits: companyNumbers.length,
        items: companyNumbers.map((company_number) => ({
          company_number, company_name: 'COMPANY ' + company_number,
          date_of_creation: day, company_status: 'active', sic_codes: ['62012'],
          registered_office_address: { locality: 'London' },
        })),
      });
    }
    const { id, method } = await request.json();
    const receipt = {
      from: account.address, to: tempoOusd, status: '0x1', transactionHash: lastTxHash, blockHash: lastTxHash, blockNumber: '0x1',
      logs: [{
        address: tempoOusd,
        topics: encodeEventTopics({
          abi: transfer, eventName: 'TransferWithMemo',
          args: { from: account.address, to: recipient, memo: Attribution.encode({ challengeId: lastChallenge.id, serverId: lastChallenge.realm }) },
        }),
        data: encodeAbiParameters([{ type: 'uint256' }], [settledAmount]),
      }],
    };
    const result = method === 'eth_sendRawTransactionSync' || method === 'eth_getTransactionReceipt' ? receipt
      : method === 'eth_sendRawTransaction' ? lastTxHash
      : method === 'eth_getBlockByHash' ? { hash: lastTxHash, timestampMillis: '0x' + Date.now().toString(16) } : null;
    return Response.json({ jsonrpc: '2.0', id, result });
  });

  const payTempo = async (url, challenge) => {
    lastChallenge = challenge;
    settledAmount = BigInt(challenge.request.amount);
    const signature = await account.signTransaction({
      type: 'tempo', chainId: 4217, nonce: nonce++, validBefore: Math.floor(Date.now() / 1000) + 60, gas: 60_000n,
      maxFeePerGas: 1n, maxPriorityFeePerGas: 0n,
      calls: [{ to: tempoOusd, data: encodeFunctionData({
        abi: parseAbi(['function transferWithMemo(address to, uint256 amount, bytes32 memo)']),
        args: [recipient, settledAmount, Attribution.encode({ challengeId: challenge.id, serverId: challenge.realm })],
      }) }],
    }, { serializer: Transaction.serialize });
    lastTxHash = keccak256(signature);
    return call(url, { headers: { Authorization: Credential.serialize({ challenge, payload: { type: 'transaction', signature } }) } });
  };

  const filter = '?sic=62012&town=London';
  const initialQuote = await call(filter);
  assert.equal(initialQuote.status, 402);
  const initialChallenge = Challenge.fromResponse(initialQuote);
  assert.equal(initialChallenge.request.amount, '3000');
  const initialPaid = await payTempo(filter, initialChallenge);
  assert.equal(initialPaid.status, 200);
  assert.ok(initialPaid.headers.has('Payment-Receipt'));
  const initialBody = await initialPaid.json();
  assert.deepEqual(initialBody.companies.map((row) => row.company_number), ['01234567', '01234568']);
  assert.ok(initialBody.next_since);

  const unchanged = await call(filter + '&since=' + initialBody.next_since);
  assert.equal(unchanged.status, 200);
  assert.equal((await unchanged.json()).changed, false);

  t.mock.timers.tick(121_000);
  companyNumbers = ['01234567', '01234568', '01234569', '01234570'];
  const repeatUrl = filter + '&since=' + initialBody.next_since;
  const repeatQuote = await call(repeatUrl);
  assert.equal(repeatQuote.status, 402);
  const repeatChallenge = Challenge.fromResponse(repeatQuote);
  assert.equal(repeatChallenge.request.amount, '3000');
  assert.equal(JSON.parse(Buffer.from(repeatQuote.headers.get('Payment-Required'), 'base64')).accepts[0].amount, '3000');
  const repeatBody402 = await repeatQuote.json();
  assert.equal(repeatBody402.amount_usd, '0.003');
  assert.equal(repeatBody402.change_check.delta_only, true);
  assert.match(repeatBody402.change_check.instructions, /only the newly added companies/);

  const repeatPaid = await payTempo(repeatUrl, repeatChallenge);
  assert.equal(repeatPaid.status, 200);
  assert.ok(repeatPaid.headers.has('Payment-Receipt'));
  const repeatBody = await repeatPaid.json();
  assert.deepEqual(repeatBody.companies.map((row) => row.company_number), ['01234569', '01234570']);
  assert.notEqual(repeatBody.next_since, initialBody.next_since);

  const afterRepeat = await call(filter + '&since=' + repeatBody.next_since);
  assert.equal(afterRepeat.status, 200);
  assert.equal((await afterRepeat.json()).changed, false);
});
