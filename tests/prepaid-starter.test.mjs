import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Challenge } from 'mppx';
import { operatorQuote } from '../workers/operator-quotes.mjs';
import { chargeForResult } from '../workers/pay-per-call.mjs';
import { handlePrepaid, handlePrepaidLedger, payPerCallLedgerName, prepaidMppTopUpOffer, standingOrderOffer, weeklyCapOffer } from '../workers/prepaid.mjs';
import { basePayTo } from '../workers/pay-per-call-x402.mjs';
import site from '../workers/site.mjs';

const origin = 'https://phantompipe.com';
const from = '0x' + 'a'.repeat(40);
const hash = '0x' + '1'.repeat(64);
const starterQuote = /After your first paid call, try the 0\.05 USDC starter credit pack: pass \?amount=0\.05/;

test('a standing-order key shares one UTC cap across purchases and privately logs every refusal', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-16T23:59:59Z') });
  const values = new Map();
  const storage = {
    kv: {
      get: (key) => structuredClone(values.get(key)),
      put: (key, value) => values.set(key, structuredClone(value)),
      delete: (key) => values.delete(key),
      list: ({ prefix, end, reverse, limit }) => {
        const keys = [...values.keys()].filter((key) => key.startsWith(prefix) && (!end || key < end)).sort();
        return new Map((reverse ? keys.reverse() : keys).slice(0, limit).map((key) => [key, values.get(key)]));
      },
    },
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
  const request = (path, init) => site.fetch(new Request(origin + path, init), env);
  const post = (path, body, headers) => request(path, { method: 'POST', headers, body: JSON.stringify(body) });
  const { set_cap: cap, cap_hits: hits, balance } = standingOrderOffer;
  const { key } = await (await post('/api/prepaid/keys?amount=0.05')).json();
  const headers = { Authorization: 'Bearer ' + key };
  assert.equal((await post(cap, { cap_units: 2500 })).status, 401);
  assert.equal((await post(cap, { cap_units: 2.5 }, headers)).status, 400);
  assert.equal((await post('/api/prepaid/top-up', { tx_hash: hash }, headers)).status, 200);

  const call = (scope, amount = '0.0015', result = {}, free, authorization = headers) => chargeForResult(
    new Request(origin + scope.split(':', 1)[0], { headers: authorization }), env,
    { scope, amount, description: 'Test call', result, free },
  );
  assert.equal((await call('/api/mpp/base-gas:block-yesterday', '0.001')).status, 200);
  t.mock.timers.setTime(Date.parse('2026-12-17T23:59:59Z'));
  const company = () => call('/api/mpp/uk-company:company-a', '0.0015', { snapshot_date: '2026-12-16' });
  const first = await company();
  assert.equal(first.status, 200, await first.clone().text());
  const receipt = first.headers.get('Prepaid-Receipt');
  assert.ok(receipt);
  assert.equal((await company()).headers.get('Prepaid-Receipt'), receipt);
  const approved = await post(cap, { cap_units: 2500 }, headers);
  assert.equal(approved.status, 200, await approved.clone().text());
  const midnight = '2026-12-18T00:00:00.000Z';
  assert.deepEqual((await approved.json()).standing_order, { cap_units: 2500, spent_today_units: 1500, resets_at: midnight });
  assert.equal((await post(cap, { cap_units: 2500 }, headers)).status, 200);
  assert.equal((await post(cap, { cap_units: 3000 }, headers)).status, 409);
  assert.equal((await call('/api/mpp/base-gas:block-a', '0.001')).status, 200);
  assert.equal((await company()).headers.get('Prepaid-Receipt'), receipt);
  assert.equal((await call('/api/mpp/web-read:empty', '0.0015', {}, true)).status, 200);
  assert.equal((await call('/api/mpp/web-read:failed', '0.0015', new Response(null, { status: 503 }))).status, 503);
  const firstHit = await call('/api/mpp/email-check:private-query', '0.002');
  const blocked = [firstHit, ...await Promise.all(Array.from({ length: 100 }, () => call('/api/mpp/email-check:private-query')))];
  for (const response of blocked) {
    assert.equal(response.status, 402);
    for (const header of ['Prepaid-Receipt', 'Payment-Required', 'WWW-Authenticate']) assert.equal(response.headers.has(header), false);
    const detail = await response.json();
    assert.equal(detail.error, 'daily_cap_reached');
    assert.equal(detail.spent_today_units, 2500);
    assert.equal(detail.resets_at, midnight);
    assert.equal(detail.cap_hits, hits);
  }
  const spent = await (await request(balance, { headers })).json();
  assert.equal(spent.balance, '0.046500');
  assert.equal(spent.standing_order.spent_today_units, 2500);
  assert.equal((await request(hits)).status, 401);
  const { key: otherKey } = await (await post('/api/prepaid/keys')).json();
  const other = { Authorization: 'Bearer ' + otherKey };
  assert.equal((await post(cap, { cap_units: 1500 }, other)).status, 200);
  assert.deepEqual(await (await request(hits, { headers: other })).json(), { hits: [], next_cursor: null });

  const page = await (await request(hits, { headers })).json();
  assert.equal(page.hits.length, 50);
  assert.match(page.next_cursor, /^\d{16}$/);
  const older = await (await request(hits + '?cursor=' + page.next_cursor, { headers })).json();
  assert.equal(older.hits.length, 50);
  assert.equal(older.next_cursor, null);
  for (const hit of [...page.hits, ...older.hits]) assert.deepEqual(hit, {
    timestamp: '2026-12-17T23:59:59.000Z', route: '/api/mpp/email-check', price_units: 1500,
    cap_units: 2500, spent_today_units: 2500, resets_at: midnight,
  });
  const deniedUnfunded = await call('/api/mpp/email-check:private-query', '0.002', {}, false, other);
  assert.equal(deniedUnfunded.status, 402);
  assert.equal((await deniedUnfunded.json()).error, 'daily_cap_reached');
  assert.equal((await (await request(hits, { headers: other })).json()).hits.length, 1);

  t.mock.timers.setTime(Date.parse(midnight));
  const reset = await (await request(balance, { headers })).json();
  assert.equal(reset.balance, spent.balance);
  assert.deepEqual(reset.standing_order, { cap_units: 2500, spent_today_units: 0, resets_at: '2026-12-19T00:00:00.000Z' });
  assert.equal((await call('/api/mpp/email-check:private-query')).status, 200);
  assert.deepEqual(await (await request(hits + '?cursor=' + page.next_cursor, { headers })).json(), older);
});

test('a legacy prepaid key waits for a fully tracked UTC day before cap approval', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-17T23:59:59Z') });
  const values = new Map([
    ['prepaid:key:legacy-key', 'legacy'],
    ['prepaid:account:legacy', { id: 'legacy', balanceUnits: '25000' }],
  ]);
  const storage = {
    kv: { get: (key) => values.get(key), put: (key, value) => values.set(key, value) },
    transactionSync: (callback) => callback(),
  };
  const approve = () => handlePrepaidLedger(storage, '/prepaid/cap', { keyHash: 'legacy-key', capUnits: 1500 });
  const pending = await approve();
  assert.equal(pending.status, 409);
  const midnight = '2026-12-18T00:00:00.000Z';
  const { error, resets_at } = await pending.json();
  assert.equal(error, 'daily_cap_spend_tracking_pending');
  assert.equal(resets_at, midnight);
  t.mock.timers.setTime(Date.parse(midnight));
  const approved = await approve();
  assert.equal(approved.status, 200);
  assert.deepEqual((await approved.json()).standing_order, {
    cap_units: 1500, spent_today_units: 0, resets_at: '2026-12-19T00:00:00.000Z',
  });
});

test('standing-order discovery links the ledger paths and buyer guide', () => {
  const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
  const offer = JSON.parse(read('public/offer.json')).standing_order;
  const openapi = JSON.parse(read('public/openapi.json'));
  const doc = read('public/docs/standing-order/index.html');
  for (const [key, value] of Object.entries(standingOrderOffer)) assert.equal(offer[key], value);
  assert.deepEqual(offer.mpp_top_up, prepaidMppTopUpOffer);
  const mppPath = new URL(offer.mpp_top_up.url).pathname;
  assert.deepEqual(openapi.paths[mppPath].post.security, [{ PrepaidKey: [] }]);
  assert.ok(doc.includes(mppPath));
  for (const [path, method] of [[offer.set_cap, 'post'], [offer.cap_hits, 'get'], [offer.balance, 'get']]) {
    assert.deepEqual(openapi.paths[path][method].security, [{ PrepaidKey: [] }]);
    assert.ok(doc.includes(path));
  }
  for (const path of ['public/llms.txt', 'public/llms-full.txt', 'public/.well-known/mcp.json', 'server.json']) {
    assert.ok(read(path).includes(offer.docs_url), path);
  }
  assert.ok(read('public/docs/index.html').includes(new URL(offer.docs_url).pathname));
});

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
  assert.deepEqual(body.operator_quote, operatorQuote(scope));
  assert.equal(Challenge.fromResponse(response).request.amount, '1500');
  assert.equal(JSON.parse(Buffer.from(response.headers.get('Payment-Required'), 'base64')).accepts[0].amount, '1500');
  assert.deepEqual(Object.keys(body.payment_options), ['prepaid', 'x402', 'mpp']);
  assert.match(body.prepaid.deposit_quote, starterQuote);
  for (const file of ['offer.json', 'openapi.json']) {
    const json = readFileSync(new URL('../public/' + file, import.meta.url), 'utf8');
    const quotes = [...json.matchAll(/"deposit_quote"\s*:\s*"([^"]+)"/g)];
    assert.ok(quotes.length, file);
    for (const [, quote] of quotes) assert.match(quote, starterQuote, file);
  }
});

test('operator funding activates a UK-only key with atomic daily and weekly spend limits', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-11T23:59:00Z') });
  const values = new Map();
  const storage = {
    kv: { get: (key) => structuredClone(values.get(key)), put: (key, value) => values.set(key, structuredClone(value)) },
    transactionSync: (callback) => callback(),
  };
  let finalized = false;
  const env = {
    MPP_SECRET_KEY: 'test-only secret with more than 32 bytes',
    UK_COMPANY_LOOKUPS: { limit: async () => ({ success: true }) },
    PAY_PER_CALL_STATE: { getByName: (name) => ({
      fetch: (url, init) => {
        if (name === payPerCallLedgerName) {
          const verify = async (_, reservation) => finalized
            ? { logs: [{ from, index: 0, units: 5_001, start: reservation(5_001).start }] }
            : { pending: true };
          return handlePrepaidLedger(storage, new URL(url).pathname, JSON.parse(init.body), verify);
        }
        assert.ok(name.startsWith('quote:'));
        const query = JSON.parse(name.slice(name.indexOf('{')));
        return Response.json({ result: {
          companies: Array.from({ length: query.sic.includes('62020') ? 0 : query.limit }, (_, index) => ({
            company_number: String(index).padStart(8, '0'),
          })),
          source_retrieved_at: new Date().toISOString(),
        } });
      },
    }) },
  };
  const request = (path, init) => site.fetch(new Request(origin + path, init), env);
  const post = (path, body, headers) => request(path, { method: 'POST', body: JSON.stringify(body), headers });
  const terms = { weekly_cap_usdc: '0.003', daily_cap_usdc: '0.0015' };
  for (const caps of [{ ...terms, daily_cap_usdc: '0.001499' }, { ...terms, weekly_cap_usdc: '0.001499' }]) {
    const unusable = await post(weeklyCapOffer.create, caps);
    assert.equal(unusable.status, 400);
    assert.equal((await unusable.json()).error, 'prepaid_cap_below_row_price');
  }
  assert.equal(values.size, 0);
  assert.equal((await post(weeklyCapOffer.create, { ...terms, daily_cap_usdc: '0.004' })).status, 400);
  const created = await post(weeklyCapOffer.create, terms);
  assert.equal(created.status, 201);
  const { key, approval_url, weekly_cap } = await created.json();
  const { hash: fragment, pathname } = new URL(approval_url);
  assert.equal(pathname, '/weekly-cap/');
  assert.match(fragment, /^#pa_[a-f0-9]{64}$/);
  assert.equal(weekly_cap.approved, false);
  const headers = { Authorization: 'Bearer ' + key };
  const approvalHeaders = { Authorization: 'Bearer ' + fragment.slice(1) };
  const approve = (tx_hash) => post(weeklyCapOffer.approval, { tx_hash }, approvalHeaders);
  const call = (query = 'sic=62012&limit=1') => request(weeklyCapOffer.route + '?' + query, { headers });
  const balance = async () => (await request('/api/prepaid/balance', { headers })).json();
  const termsResponse = await request(weeklyCapOffer.approval, { headers: approvalHeaders });
  const quoted = await termsResponse.json();
  assert.equal(quoted.deposit.amount_usdc, '0.005001');
  assert.equal(quoted.deposit.pay_to, basePayTo);
  assert.equal(quoted.weekly_cap_usdc, '0.003000');
  assert.equal(quoted.key, undefined);
  assert.equal((await request('/api/prepaid/balance', { headers: approvalHeaders })).status, 401);
  assert.equal((await request(weeklyCapOffer.approval, { headers })).status, 401);
  assert.equal((await post('/api/prepaid/top-up', { tx_hash: hash }, headers)).status, 403);
  const pending = await call();
  assert.equal(pending.status, 403);
  assert.equal((await pending.json()).error, 'prepaid_weekly_cap_pending');
  assert.equal((await approve(hash)).status, 409);
  finalized = true;
  assert.equal((await (await approve(hash)).json()).approved, true);
  assert.equal((await approve(hash)).status, 200);
  assert.equal((await approve('0x' + '2'.repeat(64))).status, 409);
  assert.equal((await balance()).balance, '0.005001');

  const outside = await chargeForResult(new Request(origin + '/outside', { headers }), env, {
    scope: '/outside', amount: '0.0015', description: 'Another route', result: {},
  });
  assert.equal(outside.status, 403);
  assert.equal((await outside.json()).error, 'prepaid_weekly_cap_route_mismatch');
  const daily = await call('sic=62012&limit=2');
  assert.equal(daily.status, 403);
  assert.equal(daily.headers.has('Payment-Required'), false);
  assert.equal(daily.headers.has('Prepaid-Receipt'), false);
  const dailyBody = await daily.json();
  assert.equal(dailyBody.error, 'prepaid_daily_cap_exceeded');
  assert.equal(dailyBody.quoted_usdc, '0.003000');
  assert.equal((await balance()).balance, '0.005001');

  const sameDay = await Promise.all([call(), call('sic=62012&limit=1&town=London')]);
  assert.deepEqual(sameDay.map(({ status }) => status).sort(), [200, 403]);
  const winner = sameDay[0].ok ? 0 : 1;
  const receipt = sameDay[winner].headers.get('Prepaid-Receipt');
  assert.ok(receipt);
  assert.equal((await (winner === 0 ? call() : call('sic=62012&limit=1&town=London'))).headers.get('Prepaid-Receipt'), receipt);
  assert.equal((await call('sic=62020&limit=1')).headers.has('Prepaid-Receipt'), false);
  assert.equal((await balance()).balance, '0.003501');
  assert.equal((await balance()).weekly_cap.daily_remaining_usdc, '0.000000');

  t.mock.timers.setTime(Date.parse('2026-12-12T00:00:00Z'));
  assert.ok((await call()).headers.has('Prepaid-Receipt'));
  t.mock.timers.setTime(Date.parse('2026-12-13T00:00:00Z'));
  const weekly = await call();
  assert.equal(weekly.status, 403);
  assert.equal((await weekly.json()).error, 'prepaid_weekly_cap_exceeded');
  assert.equal((await balance()).balance, '0.002001');
  t.mock.timers.setTime(Date.parse('2026-12-14T00:00:00Z'));
  assert.ok((await call()).headers.has('Prepaid-Receipt'));
  assert.equal((await balance()).balance, '0.000501');
});

test('weekly cap discovery agrees with the approval and data routes', () => {
  const read = (file) => readFileSync(new URL('../public/' + file, import.meta.url), 'utf8');
  const offer = JSON.parse(read('offer.json')).pay_per_call.find(({ id }) => id === 'uk-new-companies');
  for (const [field, value] of Object.entries(weeklyCapOffer)) assert.equal(offer.weekly_cap[field], value, field);
  const spec = JSON.parse(read('openapi.json'));
  const limit = new RegExp(spec.components.schemas.PrepaidLimit.pattern);
  for (const amount of [offer.weekly_cap.minimum_cap_usdc, '0.001500', '0.002', '0.010001', '0.30', '2.00', '5.000000']) {
    assert.match(amount, limit);
  }
  for (const amount of ['0.001', '0.001499']) assert.match(amount, limit);
  for (const amount of ['0', '0.000999', '0.0015000', '5.000001']) {
    assert.doesNotMatch(amount, limit);
  }
  assert.ok(spec.paths[weeklyCapOffer.create].post.responses[201]);
  assert.ok(spec.paths[weeklyCapOffer.approval].get.responses[200]);
  assert.ok(spec.paths[weeklyCapOffer.approval].post.responses[200]);
  assert.equal(spec.paths[weeklyCapOffer.route].get['x-weekly-cap'], weeklyCapOffer.docs_url);
  assert.match(read('docs/index.html'), /id="weekly-cap"/);
  assert.match(read('llms.txt'), /\/api\/prepaid\/weekly-cap/);
  assert.match(read('llms-full.txt'), /\/api\/prepaid\/weekly-cap/);
});

test('all paid site routes publish the same operator quote and a preset cap request', async () => {
  const read = (file) => readFileSync(new URL('../public/' + file, import.meta.url), 'utf8');
  const offer = JSON.parse(read('offer.json'));
  const listing = offer.fixed_price_services.services.find(({ id }) => id === 'x402-listing');
  const spec = JSON.parse(read('openapi.json'));
  const docs = read('docs/index.html');
  const llms = read('llms.txt');
  const full = read('llms-full.txt');
  assert.match(operatorQuote('/api/mpp/fx-rate').dedup_key, /base \+ quote \+ amount \+ requested date \+ rate_date/);
  assert.match(operatorQuote('/api/mpp/payer-check').dedup_key, /address \+ .*user-agent \(ua\)/);
  assert.match(operatorQuote('/api/mpp/capybara-tip').dedup_key, /amount \+ note/);
  for (const entry of [...offer.pay_per_call, { ...listing, url: listing.pay_url }]) {
    const route = new URL(entry.url).pathname;
    const quote = operatorQuote(route);
    if (entry.weekly_cap === null) {
      assert.equal(quote, undefined, route);
      assert.equal(entry.operator_quote, undefined, route);
      assert.equal((await site.fetch(new Request(origin + '/cap/' + entry.id), {})).status, 404);
      continue;
    }
    assert.ok(quote, route);
    assert.deepEqual(entry.operator_quote, quote, route);
    for (const method of entry.methods ?? [entry.method ?? 'GET']) {
      assert.deepEqual(spec.paths[route][method.toLowerCase()]['x-operator-quote'], quote, route);
    }
    assert.ok(docs.includes('href="' + quote.weekly_cap_url + '"'), route);
    assert.ok(llms.includes([new URL(quote.weekly_cap_url).pathname, quote.expected_rows_per_day,
      quote.dedup_key, quote.weekly_hard_cap_usdc].join(' | ')) && full.includes(quote.line), route);
    const response = await site.fetch(new Request(quote.weekly_cap_url), {});
    assert.equal(response.status, 200, route);
    const preset = await response.json();
    assert.deepEqual(preset.operator_quote, quote);
    assert.deepEqual(preset.refund, {
      trigger: 'on_request_or_expiry',
      refunded_to: 'original_funding_wallet',
      processing: 'manual',
      arrives_within_hours: 48,
      expiry_decision_window_hours: 24,
      expiry_choices: ['renew', 'refund'],
      expiry_default: 'auto_refund',
      request: 'POST /api/prepaid/refund',
      status: 'GET /api/prepaid/refund?request_id=<request_id>',
      timing: 'At spend-cap expiry, the operator has 24 hours on the approval link to renew or refund unused credit; otherwise leftover credit is automatically queued for refund to the original funding wallet and arrives within 48 hours. Cap resets do not trigger refunds.',
    });
    assert.deepEqual(preset.create.body, {
      route, weekly_cap_usdc: quote.weekly_hard_cap_usdc, daily_cap_usdc: quote.daily_cap_usdc,
    });
  }
  assert.equal((await site.fetch(new Request(origin + '/cap/no-route'), {})).status, 404);
});

test('custom preset limits match the created cap and operator deposit instructions', async () => {
  const values = new Map();
  const storage = {
    kv: { get: (key) => structuredClone(values.get(key)), put: (key, value) => values.set(key, structuredClone(value)) },
    transactionSync: (callback) => callback(),
  };
  const env = {
    UK_COMPANY_LOOKUPS: { limit: async () => ({ success: true }) },
    PAY_PER_CALL_STATE: { getByName: () => ({
      fetch: (url, init) => handlePrepaidLedger(storage, new URL(url).pathname, JSON.parse(init.body)),
    }) },
  };
  const cap = origin + '/cap/uk-new-companies';
  const url = cap + '?weekly=2.00&daily=0.30';
  const request = (url, init) => site.fetch(new Request(url, init), env);
  const response = await request(url + '&r=mb-2b1aa694');
  assert.equal(response.status, 200);
  const { operator_quote: quote, create, refund } = await response.json();
  assert.deepEqual(create.body, { route: weeklyCapOffer.route, weekly_cap_usdc: '2.00', daily_cap_usdc: '0.30' });
  assert.equal(quote.weekly_hard_cap_usdc, '2.00');
  assert.equal(quote.daily_cap_usdc, '0.30');
  assert.equal(quote.weekly_cap_url, url);
  assert.match(quote.line, /weekly hard cap: 2\.00 USDC/);
  const pending = await request(create.url, { method: create.method, body: JSON.stringify(create.body) });
  assert.equal(pending.status, 201);
  const { approval_url } = await pending.json();
  const approval = await request(origin + weeklyCapOffer.approval, {
    headers: { Authorization: 'Bearer ' + new URL(approval_url).hash.slice(1) },
  });
  assert.equal(approval.status, 200);
  const terms = await approval.json();
  assert.deepEqual(terms.refund, refund);
  assert.equal(terms.route, weeklyCapOffer.route);
  assert.equal(terms.weekly_cap_usdc, '2.000000');
  assert.equal(terms.daily_cap_usdc, '0.300000');
  assert.equal(terms.deposit.amount_usdc, '2.000000');
  assert.equal(terms.approved, false);
  for (const [query, error] of [
    ['weekly=2.00', 'invalid_prepaid_cap'],
    ['weekly=2.00&daily=0.30&daily=0.31', 'invalid_prepaid_cap'],
    ['weekly=5.000001&daily=0.30', 'invalid_prepaid_cap'],
    ['weekly=0.20&daily=0.30', 'invalid_prepaid_cap'],
    ['weekly=2.00&daily=0.001499', 'prepaid_cap_below_row_price'],
    ['expires_at=invalid', 'invalid_prepaid_cap_expiry'],
    ['max_price_per_call_usdc=0.000001', 'invalid_prepaid_max_call_price'],
  ]) {
    const invalid = await request(cap + '?' + query);
    assert.equal(invalid.status, 400, query);
    assert.equal((await invalid.json()).error, error);
  }
  for (const response of [
    await request(origin + '/cap/rival-changes?weekly=0.10&daily=0.0015'),
    await request(create.url, {
      method: create.method, body: JSON.stringify({
        route: '/api/mpp/rival-changes', weekly_cap_usdc: '0.10', daily_cap_usdc: '0.0015',
      }),
    }),
  ]) {
    assert.equal(response.status, 400);
    const { error, next_step } = await response.json();
    assert.equal(error, 'prepaid_cap_below_row_price');
    assert.match(next_step, /at least 0\.01 USDC/);
  }
});

test('a non-UK preset can be funded and can spend only within its route and cap', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-29T14:00:00Z') });
  const expiresAt = '2026-12-29T15:00:00.000Z';
  const values = new Map();
  const storage = {
    kv: { get: (key) => structuredClone(values.get(key)), put: (key, value) => values.set(key, structuredClone(value)) },
    transactionSync: (callback) => callback(),
  };
  const env = {
    UK_COMPANY_LOOKUPS: { limit: async () => ({ success: true }) },
    PAY_PER_CALL_STATE: { getByName: () => ({
      fetch: (url, init) => handlePrepaidLedger(storage, new URL(url).pathname, JSON.parse(init.body), async (_, reservation) => ({
        logs: [{ from, index: 0, units: 7_000, start: reservation(7_000).start }],
      })),
    }) },
  };
  const post = (path, body, headers) => site.fetch(new Request(origin + path, { method: 'POST', body: JSON.stringify(body), headers }), env);
  const query = new URLSearchParams({ daily: '0.0015', weekly: '0.007',
    expires_at: expiresAt, max_price_per_call_usdc: '0.001' });
  const preset = await (await site.fetch(new Request(origin + '/cap/base-gas?' + query), env)).json();
  assert.equal(preset.create.body.expires_at, expiresAt);
  assert.equal(preset.create.body.max_price_per_call_usdc, '0.001');
  const created = await post(weeklyCapOffer.create, preset.create.body);
  assert.equal(created.status, 201);
  const { key, approval_url, weekly_cap } = await created.json();
  assert.equal(weekly_cap.route, '/api/mpp/base-gas');
  assert.equal(weekly_cap.weekly_cap_usdc, '0.007000');
  const call = (scope, amount = '0.001') => chargeForResult(new Request(origin + weekly_cap.route, {
    headers: { Authorization: 'Bearer ' + key },
  }), env, { scope, amount, description: 'Test data', result: {} });
  const route = weekly_cap.route;
  assert.equal((await (await call(route + ':one')).json()).error, 'prepaid_weekly_cap_pending');
  const headers = { Authorization: 'Bearer ' + new URL(approval_url).hash.slice(1) };
  const terms = await (await site.fetch(new Request(origin + weeklyCapOffer.approval, { headers }), env)).json();
  assert.equal(terms.dedup_key, 'block_number');
  assert.equal(terms.expires_at, expiresAt);
  assert.equal(terms.deposit.expires_at, expiresAt);
  assert.ok(Date.parse(terms.deposit.claim_by) > Date.parse(expiresAt));
  assert.equal(terms.max_price_per_call_usdc, '0.001000');
  assert.equal((await post(weeklyCapOffer.approval, { tx_hash: hash }, headers)).status, 200);
  assert.equal([...values.entries()].find(([id]) => id.startsWith('prepaid:top-up:'))[1].weekly_cap_approval.route, route);
  assert.equal((await (await call('/api/mpp/uk-new-companies')).json()).error, 'prepaid_weekly_cap_route_mismatch');
  const overPrice = await call(route + ':expensive', '0.001001');
  assert.equal(overPrice.status, 403);
  assert.equal((await overPrice.json()).error, 'prepaid_call_price_exceeded');
  assert.ok((await call(route + ':one')).headers.has('Prepaid-Receipt'));
  assert.equal((await (await call(route + ':two')).json()).error, 'prepaid_daily_cap_exceeded');
  t.mock.timers.setTime(Date.parse(expiresAt));
  const expired = await call(route + ':four');
  assert.equal(expired.status, 403);
  assert.equal((await expired.json()).error, 'prepaid_cap_expired');
  assert.ok((await call(route + ':one')).headers.has('Prepaid-Receipt'));
  const account = [...values.entries()].find(([id]) => id.startsWith('prepaid:account:'))[1];
  assert.equal(account.balanceUnits, '6000');
});

test('expiring spend cap offers renew-or-refund during the 24h window and prevents double refunds', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-30T10:00:00Z') });
  const expiresAt = '2026-12-30T11:00:00.000Z';
  const values = new Map();
  const events = [];
  const storage = {
    kv: {
      get: (key) => structuredClone(values.get(key)),
      put: (key, value) => values.set(key, structuredClone(value)),
      delete: (key) => values.delete(key),
      list: ({ prefix }) => new Map([...values.entries()].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k, structuredClone(v)])),
    },
    transactionSync: (callback) => callback(),
  };
  const env = {
    UK_COMPANY_LOOKUPS: { limit: async () => ({ success: true }) },
    PAY_PER_CALL_STATE: { getByName: () => ({
      fetch: (url, init) => handlePrepaidLedger(storage, new URL(url).pathname, JSON.parse(init.body), async (_, reservation) => ({
        logs: [{ from, index: 0, units: 10_500, start: reservation(10_500).start }],
      }), (event) => events.push(event)),
    }) },
  };
  const post = (path, body, headers) => site.fetch(new Request(origin + path, { method: 'POST', body: JSON.stringify(body), headers }), env);
  const created = await post(weeklyCapOffer.create, {
    route: '/api/mpp/csv-clean', weekly_cap_usdc: '0.0105', daily_cap_usdc: '0.003', expires_at: expiresAt,
  });
  assert.equal(created.status, 201);
  const { key, approval_url } = await created.json();
  const approvalHeaders = { Authorization: 'Bearer ' + new URL(approval_url).hash.slice(1) };
  assert.equal((await post(weeklyCapOffer.approval, { tx_hash: hash }, approvalHeaders)).status, 200);

  const call = (scope) => chargeForResult(new Request(origin + '/api/mpp/csv-clean', {
    headers: { Authorization: 'Bearer ' + key },
  }), env, { scope, amount: '0.0015', description: 'CSV clean', result: { cleaned_csv: 'a\n1\n' } });
  assert.ok((await call('/api/mpp/csv-clean:one')).headers.has('Prepaid-Receipt'));

  // At expiry, within 24h decision window: spend is refused and approval link shows awaiting_decision
  t.mock.timers.setTime(Date.parse(expiresAt));
  const refused = await call('/api/mpp/csv-clean:two');
  assert.equal(refused.status, 403);
  const refusedBody = await refused.json();
  assert.equal(refusedBody.error, 'prepaid_cap_expired');
  assert.equal(refusedBody.weekly_cap.expiry_state, 'awaiting_decision');
  assert.equal(refusedBody.weekly_cap.decision_deadline, '2026-12-31T11:00:00.000Z');

  const terms = await (await site.fetch(new Request(origin + weeklyCapOffer.approval, { headers: approvalHeaders }), env)).json();
  assert.equal(terms.expiry_state, 'awaiting_decision');
  assert.equal(terms.balance_usdc, '0.009000');
  assert.equal(terms.expiry_choices.renew.body.action, 'renew');
  assert.equal(terms.expiry_choices.refund.body.action, 'refund');
  assert.equal(terms.expiry_choices.default_outcome, 'auto_refund');

  // Operator chooses renew -> extends expiry and spending resumes
  const renewed = await post(weeklyCapOffer.approval, { action: 'renew' }, approvalHeaders);
  assert.equal(renewed.status, 200);
  const renewedBody = await renewed.json();
  assert.equal(renewedBody.expiry_state, 'active');
  assert.equal(renewedBody.expires_at, '2026-12-30T12:00:00.000Z');
  assert.ok((await call('/api/mpp/csv-clean:two')).headers.has('Prepaid-Receipt'));

  // At the new expiry, operator chooses refund -> queues refund for remaining 0.007500 USDC
  t.mock.timers.setTime(Date.parse('2026-12-30T12:00:00.000Z'));
  const refunded = await post(weeklyCapOffer.approval, { action: 'refund' }, approvalHeaders);
  assert.equal(refunded.status, 202);
  const refundedBody = await refunded.json();
  assert.equal(refundedBody.expiry_state, 'refunded');
  assert.equal(refundedBody.balance_usdc, '0.000000');
  assert.equal(refundedBody.expiry_refunds.length, 1);
  assert.equal(refundedBody.expiry_refunds[0].amount_usdc, '0.007500');
  assert.equal(refundedBody.expiry_refunds[0].refund_address, from.toLowerCase());
  assert.equal(refundedBody.expiry_refunds[0].status, 'queued');
  assert.equal(refundedBody.expiry_refunds[0].trigger, 'operator_refund');

  // Refund status is readable via GET /api/prepaid/refund and cannot be double-refunded
  const statusRes = await site.fetch(new Request(origin + '/api/prepaid/refund?request_id=' + refundedBody.expiry_refunds[0].request_id, {
    headers: { Authorization: 'Bearer ' + key },
  }), env);
  assert.equal(statusRes.status, 200);
  assert.equal((await statusRes.json()).amount_usdc, '0.007500');
  assert.equal((await post(weeklyCapOffer.approval, { action: 'refund' }, approvalHeaders)).status, 202);
  assert.equal((await post(weeklyCapOffer.approval, { action: 'renew' }, approvalHeaders)).status, 409);
  assert.equal(events.filter((e) => e.rail === 'prepaid_refund').length, 1);
});

test('expiring spend cap auto-refunds after the 24h decision window via scheduled sweep or lazy read', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-30T10:00:00Z') });
  const expiresAt = '2026-12-30T11:00:00.000Z';
  const values = new Map();
  const events = [];
  const storage = {
    kv: {
      get: (key) => structuredClone(values.get(key)),
      put: (key, value) => values.set(key, structuredClone(value)),
      delete: (key) => values.delete(key),
      list: ({ prefix }) => new Map([...values.entries()].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k, structuredClone(v)])),
    },
    transactionSync: (callback) => callback(),
  };
  const env = {
    UK_COMPANY_LOOKUPS: { limit: async () => ({ success: true }) },
    PAY_PER_CALL_STATE: { getByName: () => ({
      fetch: (url, init) => handlePrepaidLedger(storage, new URL(url).pathname, JSON.parse(init.body), async (_, reservation) => ({
        logs: [{ from, index: 0, units: 10_500, start: reservation(10_500).start }],
      }), (event) => events.push(event)),
    }) },
  };
  const post = (path, body, headers) => site.fetch(new Request(origin + path, { method: 'POST', body: JSON.stringify(body), headers }), env);
  const created = await post(weeklyCapOffer.create, {
    route: '/api/mpp/csv-clean', weekly_cap_usdc: '0.0105', daily_cap_usdc: '0.0015', expires_at: expiresAt,
  });
  const { key, approval_url } = await created.json();
  const approvalHeaders = { Authorization: 'Bearer ' + new URL(approval_url).hash.slice(1) };
  assert.equal((await post(weeklyCapOffer.approval, { tx_hash: hash }, approvalHeaders)).status, 200);

  // Advance past expiry + 24h decision window
  t.mock.timers.setTime(Date.parse('2026-12-31T11:00:01.000Z'));
  const swept = await handlePrepaidLedger(storage, '/prepaid/sweep-expired-caps', {}, undefined, (e) => events.push(e));
  assert.equal(swept.status, 200);
  const sweptBody = await swept.json();
  assert.equal(sweptBody.refunded, 1);
  assert.equal(events.filter((e) => e.rail === 'prepaid_refund').length, 1);

  // Second sweep is a no-op
  const sweptAgain = await (await handlePrepaidLedger(storage, '/prepaid/sweep-expired-caps', {}, undefined, (e) => events.push(e))).json();
  assert.equal(sweptAgain.refunded, 0);
  assert.equal(events.filter((e) => e.rail === 'prepaid_refund').length, 1);

  // Approval link and balance reflect auto_refunded and zero balance
  const terms = await (await site.fetch(new Request(origin + weeklyCapOffer.approval, { headers: approvalHeaders }), env)).json();
  assert.equal(terms.expiry_state, 'auto_refunded');
  assert.equal(terms.balance_usdc, '0.000000');
  assert.equal(terms.expiry_refunds[0].trigger, 'auto_expiry_refund');
  assert.equal(terms.expiry_refunds[0].amount_usdc, '0.010500');

  const bal = await (await site.fetch(new Request(origin + '/api/prepaid/balance', {
    headers: { Authorization: 'Bearer ' + key },
  }), env)).json();
  assert.equal(bal.balance, '0.000000');
  assert.equal(bal.weekly_cap.expiry_state, 'auto_refunded');
});

test('Tempo MPP weekly-cap approval funds the cap and auto-refunds to the Tempo payer wallet on expiry', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-30T10:00:00Z') });
  const expiresAt = '2026-12-30T11:00:00.000Z';
  const tempoPayer = '0x2222222222222222222222222222222222222222';
  const values = new Map();
  const storage = {
    kv: {
      get: (key) => structuredClone(values.get(key)),
      put: (key, value) => values.set(key, structuredClone(value)),
      delete: (key) => values.delete(key),
      list: ({ prefix }) => new Map([...values.entries()].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k, structuredClone(v)])),
    },
    transactionSync: (callback) => callback(),
  };
  const env = {
    UK_COMPANY_LOOKUPS: { limit: async () => ({ success: true }) },
    PAY_PER_CALL_STATE: { getByName: () => ({
      fetch: (url, init) => handlePrepaidLedger(storage, new URL(url).pathname, JSON.parse(init.body)),
    }) },
  };
  const post = (path, body, headers) => site.fetch(new Request(origin + path, { method: 'POST', body: JSON.stringify(body), headers }), env);
  const created = await post(weeklyCapOffer.create, {
    route: '/api/mpp/csv-clean', weekly_cap_usdc: '0.0105', daily_cap_usdc: '0.0015', expires_at: expiresAt,
  });
  const { approval_url } = await created.json();
  const approvalToken = new URL(approval_url).hash.slice(1);
  const { approvalTokenHash, creditWeeklyCapMppApproval } = await import('../workers/prepaid.mjs');
  const approvalHash = await approvalTokenHash('Bearer ' + approvalToken);
  const outcome = creditWeeklyCapMppApproval(storage.kv, approvalHash, hash, 'eip155:4217', 'chal-1', {
    payer: tempoPayer, units: 10_500, timestamp: '2026-12-30T10:01:00.000Z',
  });
  assert.equal(outcome.result.approved, true);
  assert.equal(outcome.result.balance_usdc, '0.010500');
  assert.equal(outcome.result.expiry_state, 'active');

  // After expiry + 24h, lazy read on GET /approval auto-queues refund on Tempo (eip155:4217)
  t.mock.timers.setTime(Date.parse('2026-12-31T11:00:01.000Z'));
  const terms = await (await site.fetch(new Request(origin + weeklyCapOffer.approval, {
    headers: { Authorization: 'Bearer ' + approvalToken },
  }), env)).json();
  assert.equal(terms.expiry_state, 'auto_refunded');
  assert.equal(terms.balance_usdc, '0.000000');
  assert.equal(terms.expiry_refunds.length, 1);
  assert.equal(terms.expiry_refunds[0].network, 'eip155:4217');
  assert.equal(terms.expiry_refunds[0].refund_address, tempoPayer);
  assert.equal(terms.expiry_refunds[0].amount_usdc, '0.010500');
});
