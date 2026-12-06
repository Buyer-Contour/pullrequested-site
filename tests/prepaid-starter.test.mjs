import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { chargeForResult } from '../workers/pay-per-call.mjs';
import { handlePrepaid, handlePrepaidLedger } from '../workers/prepaid.mjs';
import { basePayTo } from '../workers/pay-per-call-x402.mjs';
import site from '../workers/site.mjs';

const origin = 'https://phantompipe.com';
const from = '0x' + 'a'.repeat(40);
const hash = '0x' + '1'.repeat(64);
const starterQuote = /After your first paid call, try the 0\.05 USDC starter credit pack: pass \?amount=0\.05/;

test('starter quotes fund only the exact paid amount, and unused credit can be reserved for refund', async () => {
  const values = new Map();
  const storage = {
    kv: { get: (key) => values.get(key), put: (key, value) => values.set(key, value) },
    transactionSync: (callback) => callback(),
  };
  const env = {
    UK_COMPANY_LOOKUPS: { limit: async () => ({ success: true }) },
    PAY_PER_CALL_STATE: { getByName: () => ({
      fetch: (url, init) => handlePrepaidLedger(storage, new URL(url).pathname, JSON.parse(init.body), async (_, reservation) => ({
        logs: [{ from, index: 0, units: 50_000, start: reservation(50_000).start }],
      })),
    }) },
  };
  const request = (path, init) => handlePrepaid(new Request(origin + '/api/prepaid/' + path, init), env);
  const post = (path, headers, body) => request(path, { method: 'POST', headers, body: body && JSON.stringify(body) });
  const quote = await post('keys?amount=0.05');
  assert.equal(quote.status, 201, await quote.clone().text());
  const { key, deposit } = await quote.json();
  assert.equal(deposit.amount_usdc, '0.050000');
  assert.equal(deposit.pay_to, basePayTo);
  const headers = { Authorization: 'Bearer ' + key };
  const existing = await post('top-up?amount=0.05', headers);
  assert.equal(existing.status, 200);
  assert.deepEqual((await existing.json()).deposit, deposit);
  const credited = await post('top-up', headers, { tx_hash: hash });
  assert.equal(credited.status, 200);
  assert.equal((await credited.json()).credited_usdc, '0.050000');

  const call = (scope, result, free) => chargeForResult(new Request(origin + scope, { headers }), env, {
    scope, amount: '0.0015', description: 'Test call', result, free,
  });
  assert.equal((await call('/failed', new Response(null, { status: 503 }))).status, 503);
  assert.equal((await call('/empty', {}, true)).status, 200);
  assert.equal((await (await request('balance', { headers })).json()).balance, '0.050000');
  assert.ok((await call('/paid', {})).headers.has('Prepaid-Receipt'));
  const refund = await post('refund', headers, { refund_address: from });
  assert.equal(refund.status, 202);
  assert.equal((await refund.json()).amount_usdc, '0.048500');
});

test('the starter pack is presented in the 402 body and static discovery', async () => {
  const scope = '/api/mpp/uk-new-companies';
  const response = await site.fetch(new Request(origin + scope), {
    MPP_NETWORK: 'tempo',
    MPP_PAY_TO: basePayTo,
    MPP_SECRET_KEY: 'test-only secret with more than 32 bytes',
    BASE_SETTLER_PRIVATE_KEY: 'test-only',
    PAYMENTS_STATE: { getByName: () => ({}) },
  });
  assert.equal(response.status, 402, await response.clone().text());
  const body = await response.json();
  assert.deepEqual(Object.keys(body.payment_options), ['prepaid', 'x402', 'mpp']);
  assert.match(body.prepaid.deposit_quote, starterQuote);
  for (const file of ['offer.json', 'openapi.json']) {
    const json = readFileSync(new URL('../public/' + file, import.meta.url), 'utf8');
    const quotes = [...json.matchAll(/"deposit_quote"\s*:\s*"([^"]+)"/g)];
    assert.ok(quotes.length, file);
    for (const [, quote] of quotes) assert.match(quote, starterQuote, file);
  }
});
