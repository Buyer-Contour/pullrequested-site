import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isRouteHealthProbe, probePaidRoute } from '../workers/pay-per-call.mjs';
import { carryForward, createRivalChanges, isoWeek, rivalsDiscovery, RivalSnapshots, seedWeek } from '../workers/rival-changes.mjs';
import { checkRivals, pageText, trackedFields } from '../workers/rival-sources.mjs';

function memoryKv() {
  const data = new Map();
  return {
    get: (key) => structuredClone(data.get(key)),
    put: (key, value) => { data.set(key, structuredClone(value)); },
    *list({ prefix = '', end, reverse, limit = Infinity }) {
      let keys = [...data.keys()].filter((key) => key.startsWith(prefix) && (end === undefined || key < end)).sort();
      if (reverse) keys.reverse();
      for (const key of keys.slice(0, limit)) yield [key, structuredClone(data.get(key))];
    },
  };
}

function environment(kv = memoryKv()) {
  const snapshots = new RivalSnapshots({ storage: { kv } });
  return { RIVAL_SNAPSHOTS: { getByName: () => ({ fetch: (url, init) => snapshots.fetch(new Request(url, init)) }) } };
}

const charges = [];
const charge = async (request, env, terms) => {
  charges.push(terms);
  return terms.free ? Response.json(terms.result) : Response.json({ amount: terms.amount }, { status: 402 });
};

function rows(overrides = {}, checkedAt = '2026-12-03T17:00:00.000Z') {
  const seeded = new Map(seedWeek.rows.map((row) => [row.rival + ':' + row.field, row.value]));
  return trackedFields.map(({ rival, field, source }) => {
    const name = rival.id + ':' + field;
    return { rival: rival.id, field, source_url: source, checked_at: checkedAt,
      value: name in overrides ? overrides[name] : seeded.get(name) ?? 'value ' + name };
  });
}

const thursday = Date.parse('2026-12-03T17:00:00Z');
const url = 'https://phantompipe.com/api/mpp/rival-changes';
const all = url + '?rivals=milo,botto,infinite-objects';

test('bare GET and POST only ask for discovery; a POST body runs the same report as GET', async () => {
  charges.length = 0;
  const env = environment();
  let checks = 0;
  const handler = createRivalChanges({ charge, now: () => thursday, check: async () => { checks += 1; return rows(); } });
  for (const init of [{}, { method: 'POST' }, { method: 'POST', body: '{}' }]) {
    assert.equal((await handler(new Request(url, init), env)).status, 402);
  }
  assert.equal(checks, 0);
  assert.deepEqual(charges.map(({ scope, amount, discoveryOnly }) => [scope, amount, discoveryOnly.error]),
    Array(3).fill([url.replace('https://phantompipe.com', '') + ':discovery', '0.01', 'rivals_required']));
  assert.ok(charges.every(({ discovery }) => discovery === rivalsDiscovery));
  charges.length = 0;
  const viaGet = await (await handler(new Request(url + '?rivals=botto'), env)).json();
  const viaPost = await handler(new Request(url, { method: 'POST', body: JSON.stringify({ rivals: 'botto' }) }), env);
  assert.equal(viaPost.status, 200);
  assert.deepEqual(await viaPost.json(), viaGet);
  const queryPost = await handler(new Request(url + '?rivals=botto', { method: 'POST' }), env);
  assert.deepEqual(await queryPost.json(), viaGet);
  const split = await handler(new Request(url + '?week=2026-W49', { method: 'POST', body: '{"rivals":"botto"}' }), env);
  assert.deepEqual([split.status, (await split.json()).error], [400, 'invalid_body']);
  assert.equal(charges.length, 0);
});

test('the discovery example is a real two-field report on the served 2026-W49 rows', () => {
  const example = rivalsDiscovery.outputExample;
  assert.deepEqual([example.week, example.compared_with, example.changed_fields, example.amount_usd], ['2026-W50', '2026-W49', 2, '0.02']);
  assert.deepEqual(example.rows.filter(({ status }) => status === 'changed').map(({ field }) => field), ['shop_offer', 'home']);
  assert.ok(example.rows.every(({ source_url, last_checked }) => source_url.startsWith('https://') && last_checked));
  assert.deepEqual(Object.keys(example).sort(), Object.keys(rivalsDiscovery.outputSchema.properties).sort());
});

test('ISO weeks follow the Monday-start UTC calendar', () => {
  assert.equal(isoWeek(Date.parse('2026-11-26T00:00:00Z')), '2026-W48');
  assert.equal(isoWeek(Date.parse('2026-11-30T00:00:00Z')), '2026-W49');
  assert.equal(isoWeek(Date.parse('2027-01-03T23:59:59Z')), '2026-W53');
  assert.equal(isoWeek(Date.parse('2027-01-04T00:00:00Z')), '2027-W01');
});

test('a changed field is charged 0.01 and every row carries a source URL and last-checked date', async () => {
  charges.length = 0;
  const env = environment();
  let checks = 0;
  const handler = createRivalChanges({
    charge, now: () => thursday,
    check: async () => { checks += 1; return rows({ 'infinite-objects:xxl_wood_price': 'US$1,499' }); },
  });
  const response = await handler(new Request(all), env);
  assert.equal(response.status, 402);
  const [terms] = charges;
  assert.equal(terms.amount, '0.01');
  assert.equal(terms.free, false);
  assert.equal(terms.scope, '/api/mpp/rival-changes:2026-W49:milo,botto,infinite-objects');
  const { result } = terms;
  assert.equal(result.week, '2026-W49');
  assert.equal(result.compared_with, '2026-W48');
  assert.equal(result.changed_fields, 1);
  assert.deepEqual(result.filter, { week: '2026-W49', rivals: ['milo', 'botto', 'infinite-objects'] });
  assert.equal(result.snapshot_date, '2026-12-03');
  assert.equal(result.source_retrieved_at, '2026-12-03T17:00:00.000Z');
  for (const row of result.rows) {
    assert.match(row.source_url, /^https:\/\//);
    assert.equal(row.last_checked, '2026-12-03');
  }
  const price = result.rows.find((row) => row.field === 'xxl_wood_price');
  assert.deepEqual([price.status, price.previous_value, price.value, price.previous_checked, price.price_usd],
    ['changed', 'US$1,399', 'US$1,499', '2026-11-26', '0.01']);
  assert.equal(result.rows.find((row) => row.field === 'auction').status, 'unchanged');
  assert.equal(result.rows.find((row) => row.field === 'catalog').status, 'baseline');

  await handler(new Request(all), env);
  assert.equal(checks, 1, 'one snapshot per week');
  assert.deepEqual(charges[1].result, result, 'the same week always has the same result and price');
});

test('a week with no changed fields is free, and a rival filter prices only its rows', async () => {
  charges.length = 0;
  const env = environment();
  const handler = createRivalChanges({
    charge, now: () => thursday, check: async () => rows({ 'milo:shop_offer': 'new offer' }),
  });
  const free = await handler(new Request(url + '?rivals=botto,infinite-objects'), env);
  assert.equal(free.status, 200);
  const body = await free.json();
  assert.equal(body.changed_fields, 0);
  assert.equal(body.amount_usd, '0.00');
  assert.deepEqual(body.rivals, ['botto', 'infinite-objects']);
  assert.deepEqual(body.filter, { week: '2026-W49', rivals: ['botto', 'infinite-objects'] });
  assert.equal(body.snapshot_date, '2026-12-03');
  assert.equal(charges.length, 0, 'a no-change report never reaches the payment path');
});

test('a saved week keeps the comparison it was first priced against', async () => {
  const snapshots = new RivalSnapshots({ storage: { kv: memoryKv() } });
  const save = (week, rows) => snapshots.fetch(new Request('https://rivals.internal/week', {
    method: 'POST', body: JSON.stringify({ week, taken_at: '2026-12-07T00:00:00.000Z', rows }) }));
  const late = (await (await save('2026-W50', seedWeek.rows)).json()).previous.week;
  assert.equal(late, '2026-W48');
  await save('2026-W49', seedWeek.rows);
  const again = await (await snapshots.fetch(new Request('https://rivals.internal/week?week=2026-W50'))).json();
  assert.equal(again.previous.week, '2026-W48');
});

test('health probes do not seed or freeze rival snapshots before the first customer request', async (t) => {
  const kv = memoryKv();
  const writes = t.mock.method(kv, 'put');
  const env = environment(kv);
  let readings = rows();
  let checks = 0;
  const charge = t.mock.fn(() => new Response(null, { status: 402 }));
  const handler = createRivalChanges({
    charge, now: () => thursday, isReadOnly: isRouteHealthProbe,
    check: async () => { checks++; return readings; },
  });
  const probe = () => probePaidRoute((request) => handler(request, env), all, 'GET');
  const { response } = await probe();
  assert.equal(response.status, 200);
  const free = await response.json();
  assert.equal(free.changed_fields, 0);
  assert.equal(free.compared_with, '2026-W48');
  assert.equal(writes.mock.callCount(), 0);

  readings = rows({ 'infinite-objects:xxl_wood_price': 'US$1,499' });
  const customer = await handler(new Request(all, { headers: { 'X-Route-Health': 'true' } }), env);
  assert.equal(customer.status, 402);
  assert.equal(charge.mock.calls[0].arguments[2].result.changed_fields, 1);
  const saved = kv.get('week:2026-W49');
  assert.equal(saved.rows.find(({ field }) => field === 'xxl_wood_price').value, 'US$1,499');

  assert.equal((await probe()).response.status, 402);
  assert.equal(checks, 2);
  assert.equal(writes.mock.callCount(), 3);
  assert.deepEqual(kv.get('week:2026-W49'), saved);
});

test('the next week compares against the stored week and unavailable sources are free and carried forward', async () => {
  charges.length = 0;
  const env = environment();
  let now = thursday;
  let next = rows({ 'botto:auction': 'Live auction: 1.2 ETH' });
  const handler = createRivalChanges({ charge, now: () => now, check: async () => next });
  await handler(new Request(all), env);
  assert.equal(charges[0].amount, '0.01');

  now = Date.parse('2026-12-10T09:00:00Z');
  next = rows({ 'botto:auction': 'No live auction', 'infinite-objects:xxl_wood_price': null }, '2026-12-10T09:00:00.000Z');
  await handler(new Request(all), env);
  const { result } = charges[1];
  assert.equal(result.compared_with, '2026-W49');
  assert.equal(result.rows.find((row) => row.field === 'auction').status, 'changed');
  const price = result.rows.find((row) => row.field === 'xxl_wood_price');
  assert.deepEqual([price.status, price.value, price.last_checked, price.price_usd],
    ['unavailable', 'US$1,399', '2026-12-03', '0.00']);
  assert.deepEqual(result.rows.filter((row) => row.status === 'changed').map((row) => row.field),
    ['shop_offer', 'home', 'auction']);
  assert.equal(result.amount_usd, '0.03');

  const past = await handler(new Request(url + '?week=2026-W49'), env);
  assert.equal(past.status, 402);
  assert.equal(charges[2].result.week, '2026-W49');
});

test('bad parameters, untracked weeks and dead sources are rejected without a charge', async () => {
  charges.length = 0;
  const env = environment();
  const handler = createRivalChanges({ charge, now: () => thursday, check: async () => rows(
    Object.fromEntries(trackedFields.map(({ rival, field }) => [rival.id + ':' + field, null]))) });
  const status = async (path) => {
    const response = await handler(new Request(url + path), env);
    const body = await response.json();
    assert.ok('source_retrieved_at' in body);
    return [response.status, body.error];
  };
  assert.deepEqual(await status('?week=2026-49'), [400, 'invalid_week']);
  assert.deepEqual(await status('?week=2026-W00'), [400, 'invalid_week']);
  assert.deepEqual(await status('?week=2025-W53'), [400, 'invalid_week']);
  assert.deepEqual(await status('?rival=botto'), [400, 'invalid_query']);
  assert.deepEqual(await status('?rivals=botto&rivals=milo'), [400, 'invalid_query']);
  assert.deepEqual(await status('?week=2026-W50'), [400, 'week_not_started']);
  assert.deepEqual(await status('?week=2026-W40'), [404, 'week_not_tracked']);
  assert.deepEqual(await status('?rivals=acme'), [400, 'invalid_rivals']);
  assert.deepEqual(await status('?rivals=milo,botto,infinite-objects'), [502, 'rival_sources_unavailable']);
  assert.equal((await handler(new Request(url, { method: 'PUT' }), env)).status, 405);
  for (const body of ['not-json', '[]', '{"rivals":["milo"]}', ' '.repeat(1025)]) {
    const response = await handler(new Request(url, { method: 'POST', body }), env);
    assert.deepEqual([response.status, (await response.json()).error], [400, 'invalid_body']);
  }
  assert.equal(charges.length, 0);
});

test('carryForward keeps the last known value for an unavailable field', () => {
  const [row] = carryForward([{ rival: 'botto', field: 'auction', value: null, checked_at: 'now' }], seedWeek);
  assert.deepEqual(row, { rival: 'botto', field: 'auction', value: 'No live auction',
    checked_at: '2026-11-26T00:00:00.000Z', unavailable: true });
});

test('source extractors read the public pages', async () => {
  const pages = {
    'https://plazmi.gg/api/house/milo/made': { toys: { list: [{ title: 'Ledger bell' }] },
      designs: { list: [{ name: 'greenhouse' }] }, grown: { words: '6 rooms' } },
    'https://plazmi.gg/api/shop?slug=milo': { monthly_drop: { name: 'December 2026 Patron gift',
      title: 'Gingersnap house', min_cents: 450, ends_words: '31 December' } },
    'https://botto.com/auction': '<h2>Artwork auction</h2><p>No live auction.</p><h2>Past works</h2>',
    'https://docs.botto.com/collections/periods': '<p>Period 15 &#x27;Witness Marks&#x27; began on September 1st, 2026.</p>' +
      '<p>Period 16 &#x27;Borrowed Light&#x27; began on October 6th, 2026.</p>',
    'https://infiniteobjects.com/products/xxl-wood.js': { price: 139900, available: false },
    'https://infiniteobjects.com/': '<p>WE PRINT VIDEO</p><h3>Winter 2025 Notice</h3><p>Out of stock.</p><p>Sign up for news</p>',
  };
  const fetcher = async (source) => {
    const page = pages[source];
    return typeof page === 'string' ? new Response(page) : Response.json(page);
  };
  const values = Object.fromEntries((await checkRivals(fetcher, thursday)).map((row) => [row.field, row.value]));
  assert.deepEqual(values, {
    catalog: 'Toys: Ledger bell; designs: greenhouse',
    shop_offer: 'December 2026 Patron gift: Gingersnap house, from US$4.50 until 31 December',
    home: '6 rooms',
    auction: 'No live auction',
    current_period: "Period 16 'Borrowed Light', began 2026-10-06",
    xxl_wood_price: 'US$1,399',
    xxl_wood_availability: 'sold out',
    store_notice: 'Winter 2025 Notice: Out of stock.',
  });
  const failed = await checkRivals(async () => new Response('', { status: 429 }), thursday);
  assert.ok(failed.every((row) => row.value === null && row.source_url));
  assert.equal(pageText('<b>a&amp;b</b>&nbsp;c'), 'a&b c');
});

test('Infinite Objects price and availability come from the product page, with JSON and reader fallbacks', async () => {
  const page = '<meta property="og:price:amount" content="1,499.00">' +
    '<script type="application/ld+json">{"offers":[{"availability": "https:\\/\\/schema.org\\/OutOfStock"}]}</script>';
  const fromPage = await checkRivals(async (source) => source === 'https://infiniteobjects.com/products/xxl-wood'
    ? new Response(page) : new Response('', { status: 403 }), thursday);
  const io = (checked) => Object.fromEntries(checked.filter((row) => row.field.startsWith('xxl'))
    .map((row) => [row.field, [row.value, row.source_url]]));
  assert.deepEqual(io(fromPage), {
    xxl_wood_price: ['US$1,499', 'https://infiniteobjects.com/products/xxl-wood'],
    xxl_wood_availability: ['sold out', 'https://infiniteobjects.com/products/xxl-wood'],
  });
  const fromReader = await checkRivals(async (source, init) =>
    source === 'https://r.jina.ai/https://infiniteobjects.com/products/xxl-wood' && init.headers['X-Return-Format'] === 'html'
      ? new Response(page) : new Response('', { status: 403 }), thursday);
  assert.deepEqual(io(fromReader), io(fromPage));
});

test('2026-W49 keeps Milo as a baseline; the next report counts Milo changes since the 2026-11-26 sample', async () => {
  const env = environment();
  charges.length = 0;
  const w49 = rows({ 'milo:shop_offer': 'December 2026 Patron gift: Gingersnap house',
    'milo:home': '6 rooms · 2 storeys · nine kinds growing · 1 part built by hand · 8 aims finished' });
  const first = createRivalChanges({ charge, now: () => thursday, check: async () => w49 });
  const served = await (await first(new Request(url + '?rivals=milo'), env)).json();
  assert.equal(served.changed_fields, 0);
  assert.ok(served.rows.every((row) => row.status === 'baseline'));

  const nextWeek = Date.parse('2026-12-07T09:00:00Z');
  const second = createRivalChanges({ charge, now: () => nextWeek, check: async () => w49.map((row) => ({ ...row,
    checked_at: '2026-12-07T09:00:00.000Z' })) });
  const response = await second(new Request(url + '?rivals=milo'), env);
  assert.equal(response.status, 402);
  const { result } = charges.at(-1);
  assert.equal(result.compared_with, '2026-W49');
  assert.equal(result.changed_fields, 2);
  assert.equal(result.amount_usd, '0.02');
  for (const field of ['shop_offer', 'home']) {
    const row = result.rows.find((r) => r.field === field);
    assert.equal(row.status, 'changed');
    assert.equal(row.previous_checked, '2026-11-26');
  }
  assert.equal(result.rows.find((r) => r.field === 'catalog').status, 'unchanged');
  const again = await (await first(new Request(url + '?week=2026-W49&rivals=milo'), env)).json();
  assert.deepEqual(again, served);
});

test('Milo changes since 2026-11-26 survive a source outage in the next week', async () => {
  const env = environment();
  charges.length = 0;
  const offer = 'December 2026 Patron gift: Gingersnap house';
  const at = (time, overrides) => rows(overrides, new Date(time).toISOString());
  let now = thursday;
  let next = at(now, { 'milo:shop_offer': offer });
  const handler = createRivalChanges({ charge, now: () => now, check: async () => next });
  await handler(new Request(url + '?rivals=milo'), env);
  now = Date.parse('2026-12-08T09:00:00Z');
  next = at(now, { 'milo:shop_offer': null });
  await handler(new Request(url + '?rivals=milo'), env);
  assert.equal(charges.at(-1).result.rows.find((row) => row.field === 'shop_offer').status, 'unavailable');
  now = Date.parse('2026-12-15T09:00:00Z');
  next = at(now, { 'milo:shop_offer': offer });
  await handler(new Request(url + '?rivals=milo'), env);
  const { result } = charges.at(-1);
  assert.equal(result.compared_with, '2026-W50');
  const row = result.rows.find((r) => r.field === 'shop_offer');
  assert.deepEqual([row.status, row.previous_checked], ['changed', '2026-11-26']);
  assert.equal(result.rows.find((r) => r.field === 'home').status, 'unchanged');
});
