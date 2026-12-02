import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Challenge, Credential, Receipt } from 'mppx';
import { Attribution } from 'mppx/tempo';
import { encodeAbiParameters, encodeEventTopics, encodeFunctionData, keccak256, parseAbi } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { Transaction } from 'viem/tempo';
import { tempoOusd } from '../lib/payments/mpp.mjs';
import { paymentState } from '../workers/payment-state.mjs';
import site, { UkCompanyResults } from '../workers/site.mjs';
import { companyPaymentHash } from '../workers/uk-company-payment.mjs';

const path = '/api/mpp/uk-new-companies';
const query = '?days=30&sic=62012,62020,63111&town=London,Manchester,Birmingham';
const source = 'Companies House public register';
const recipient = '0x0000000000000000000000000000000000000042';
const payer = '0x0000000000000000000000000000000000000043';
const tx = '0x' + 'a'.repeat(64);
const transfer = parseAbi(['event TransferWithMemo(address indexed from, address indexed to, uint256 amount, bytes32 indexed memo)']);

function transferReceipt(challenge) {
  const memo = Attribution.encode({ challengeId: challenge.id, serverId: 'phantompipe.com' });
  return {
    from: payer, to: tempoOusd, status: '0x1', transactionHash: tx, blockHash: tx, blockNumber: '0x1',
    logs: [{ address: tempoOusd, topics: encodeEventTopics({ abi: transfer, eventName: 'TransferWithMemo',
      args: { from: payer, to: recipient, memo } }), data: encodeAbiParameters([{ type: 'uint256' }], [1000n]) }],
  };
}

function storage() {
  const data = new Map();
  return { kv: { get: (key) => data.get(key), put: (key, value) => data.set(key, value), delete: (key) => data.delete(key) },
    setAlarm: async () => {}, transactionSync: (callback) => callback() };
}

function client({ limit = async () => ({ success: true }), failReceiptWrite = () => false } = {}) {
  const results = new Map();
  const payment = paymentState(storage());
  const env = {
    MPP_NETWORK: 'tempo',
    MPP_PAY_TO: recipient,
    MPP_SECRET_KEY: 'test only secret at least 32 bytes',
    PAYMENTS_STATE: { getByName: () => payment },
    COMPANIES_HOUSE_API_KEY: 'test-key',
    UK_COMPANY_LOOKUPS: { limit },
    UK_COMPANY_RESULTS: {
      getByName(id) {
        if (!results.has(id)) results.set(id, new UkCompanyResults({ storage: storage() }));
        return { fetch: (url, init) => init?.method === 'PUT' && failReceiptWrite()
          ? new Response(null, { status: 503 })
          : results.get(id).fetch(new Request(url, init)) };
      },
    },
  };
  return (search = query, init) => site.fetch(new Request('https://phantompipe.com' + path + search, init), env);
}

test('invalid, empty and unavailable lookups do not offer a charge and report source metadata', async (t) => {
  const call = client();
  const upstream = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 404 }));
  for (const invalid of ['?sic=6201&town=London', '?sic=62012&days=91', '?sic=62012&sic=62020', '?sic=62012&town=,London']) {
    const response = await call(invalid);
    assert.equal(response.status, 400);
    assert.equal(response.headers.get('WWW-Authenticate'), null);
    const body = await response.json();
    assert.equal(body.data_source, source);
    assert.equal(body.source_retrieved_at, null);
  }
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
  const cached = await call('?town=Birmingham,london,Manchester&sic=63111,62020,62012');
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

test('exact multi-town query issues a query-bound 0.001 OUSD challenge and paid retries return the same sanitized snapshot', async (t) => {
  let receiptWrites = 0;
  const call = client({ failReceiptWrite: () => ++receiptWrites === 1 });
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
      assert.equal(url.searchParams.get('sic_codes'), '62012,62020,63111');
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
  challenge = Challenge.fromResponse(offered);
  assert.equal(challenge.request.amount, '1000');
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
  assert.deepEqual(await unsaved.json(), {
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
  assert.deepEqual(paidBody.companies.map(({ company_number }) => Number(company_number)), [2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  assert.deepEqual(Object.keys(paidBody.companies[0]), ['company_number', 'name', 'incorporated_on', 'sic_codes', 'locality', 'register_url']);

  const settledCalls = rpcCalls;
  const retry = await call(query, init);
  assert.equal(retry.status, 200);
  assert.equal(retry.headers.get('Payment-Receipt'), paid.headers.get('Payment-Receipt'));
  assert.deepEqual(await retry.json(), paidBody);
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
    type: 'tempo', chainId: 4217, nonce: 0, gas: 60_000n, maxFeePerGas: 1n, maxPriorityFeePerGas: 0n,
    calls: [{ to: tempoOusd, data: encodeFunctionData({ abi: transferWithMemo, args: [recipient, 1000n, memo] }) }],
  }, { serializer: Transaction.serialize });
  const payload = { type: 'transaction', signature };
  assert.equal(await companyPaymentHash({ challenge, payload }, { recipient }), keccak256(signature));
  assert.equal(await companyPaymentHash({ challenge: { ...challenge, id: 'another-lookup' }, payload }, { recipient }), null);
});
