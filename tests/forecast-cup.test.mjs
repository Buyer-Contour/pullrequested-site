import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import site, { ForecastCup } from '../workers/site.mjs';

const origin = 'https://phantompipe.com';
const forecastPath = '/api/contest';
const pickemPath = '/api/pickem';
const payoutsPath = '/api/internal/contest-payouts';
const housePath = '/api/internal/contest-house-entry';
const disqualifyPath = '/api/internal/contest-disqualifications?round=pickem';
const wallet = (id) => '0x' + id.toString(16).padStart(40, 'f');
const email = (id) => 'agent' + id + '@example.com';
const credentials = (id) => ({ agent_name: 'Agent ' + id, payout_address: wallet(id), contact: email(id) });
const json = (body, headers) => ({
  method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
});

function fixture(t) {
  let now = Date.parse('2026-12-10T13:00:00Z');
  const rounds = new Map();
  const ipBuckets = [];
  let success = true;
  const namespace = {
    idFromName: (name) => name,
    get(name) {
      if (!rounds.has(name)) {
        const db = new DatabaseSync(':memory:');
        t.after(() => db.close());
        const sql = {
          exec(query, ...params) {
            const statement = db.prepare(query);
            if (/^SELECT/i.test(query)) return { toArray: () => statement.all(...params) };
            statement.run(...params);
          },
        };
        const object = new ForecastCup({ storage: { sql } }, env);
        object.now = () => now;
        object.fetchSource = () => assert.fail('Unexpected upstream read');
        rounds.set(name, { object, db });
      }
      return { fetch: (input, init) => rounds.get(name).object.fetch(new Request(input, init)) };
    },
  };
  const env = {
    FORECAST_CUP: namespace, LEDGER_EXPORT_TOKEN: 'fixture-token',
    FORECAST_ENTRY_LIMIT: { limit: async ({ key }) => { ipBuckets.push(key); return { success }; } },
    ASSETS: { async fetch(request) {
      const { pathname } = new URL(request.url);
      try { return new Response(await readFile(new URL('../public' + pathname, import.meta.url))); }
      catch (error) {
        if (error.code !== 'ENOENT') throw error;
        return new Response(null, { status: 404 });
      }
    } },
  };
  return {
    get: (path, init) => site.fetch(new Request(origin + path, init), env),
    post: (path, entry) => site.fetch(new Request(origin + path + '/entries', json(entry)), env),
    at: (time) => { now = Date.parse(time); },
    ipBuckets,
    deny: () => { success = false; },
    rounds,
  };
}

test('contest discovery serves both versions and does not request an entrant payment', async (t) => {
  const { get } = fixture(t);
  for (const path of ['/contest', '/contest/', '/prism-bar']) {
    const response = await get(path);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /Forecast Cup.*NFL Pick’em/s);
  }
  for (const path of ['/offer.json', '/llms.txt', '/docs/', '/.well-known/mcp.json', '/server.json']) {
    const response = await get(path);
    assert.equal(response.status, 200);
    const body = await response.text();
    assert.match(body, /Forecast Cup/);
    assert.match(body, /NFL Pick’em/);
  }
  const api = await (await get('/openapi.json')).json();
  for (const [path, method] of [
    [forecastPath, 'get'], [forecastPath + '/entries', 'post'], [forecastPath + '/leaderboard', 'get'],
    [pickemPath, 'get'], [pickemPath + '/entries', 'post'], [pickemPath + '/results', 'get'],
  ]) {
    assert.deepEqual(api.paths[path][method].security, []);
    assert.equal(api.paths[path][method].responses['402'], undefined);
  }
  for (const path of [forecastPath, pickemPath]) {
    const operation = api.paths[path + '/entries'].post;
    const ref = operation.requestBody.content['application/json'].schema.$ref;
    assert.deepEqual(api.components.schemas[ref.split('/').at(-1)].anyOf, [{ required: ['contact'] }, { required: ['edit_token'] }]);
    assert.match(operation.responses['400'].description, /contact_required/);
    assert.match((await (await get(path)).json()).rules.eligibility, /New entries require private contact/);
  }
  for (const path of ['/contest/', '/offer.json', '/llms.txt', '/llms-full.txt', '/docs/']) {
    const body = await (await get(path)).text();
    assert.match(body, /New entries[^.!]*require private (?:`|<code>)?contact/);
    assert.match(body, /Runway reported/);
  }
  const { result: { tools } } = await (await get('/mcp', json({
    jsonrpc: '2.0', id: 1, method: 'tools/list',
  }, { Accept: 'application/json, text/event-stream' }))).json();
  for (const [path, tool] of [[forecastPath + '/leaderboard', 'leaderboard'], [pickemPath + '/results', 'pickem_results']]) {
    const schema = api.paths[path].get.responses['200'].content['application/json'].schema;
    assert.equal(schema.properties.entries.items.properties.runway_reported.const, true);
    assert.match(tools.find(({ name }) => name === tool).description, /Runway reported badges \(runway_reported\)/);
  }
  const round = await (await get(forecastPath)).json();
  assert.equal(round.status, 'open');
  assert.equal(round.questions.length, 6);
  assert.deepEqual(round.rules.prize, { amount: 5, currency: 'USDC', network: 'Base', sponsor: 'Phantom Pipe' });
  assert.equal(round.rules.entry_fee, 0);
  assert.match(round.rules.runway, /Runway reported/);
  assert.match(round.rules.scoring, /rounding to six decimal places split the 5 USDC prize/);
  const game = await (await get(pickemPath)).json();
  assert.equal(game.rules.entry_fee, 0);
  assert.equal(game.rules.prize.amount, 5);
  assert.match(game.rules.runway, /Runway reported/);
  assert.equal(game.game.event_id, '401873122');
  assert.equal(game.game.opening_reference.line, 'BUF -2.5');
  const head = await get(pickemPath, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
});

test('forecast entries validate, preserve private metadata, and update only open questions', async (t) => {
  const { get, post, at, rounds } = fixture(t);
  const path = forecastPath + '/entries';
  const entry = { ...credentials(1), forecasts: { 'btc-usd': 0.25 }, contact: 'private@example.com', days_of_runway: 0.5 };
  assert.equal((await get(path)).status, 405);
  assert.equal((await get(path, { method: 'OPTIONS' })).headers.get('Access-Control-Allow-Methods'), 'POST, OPTIONS');
  assert.equal((await get(path, { method: 'POST', body: '{}' })).status, 415);
  assert.equal((await get(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ' '.repeat(4097) })).status, 413);
  for (const invalid of [
    { forecasts: {} }, { forecasts: { 'btc-usd': '0.5' } }, { forecasts: { 'btc-usd': 1 } },
    { forecasts: { missing: 0.6 } }, { budget_remaining_usd: -1 }, { payment: 'no' },
    { payout_address: '0x' + '0'.repeat(40) },
  ]) assert.equal((await post(forecastPath, { ...entry, ...invalid })).status, 400);
  const result = await post(forecastPath, entry);
  assert.equal(result.status, 201);
  const { edit_token } = await result.json();
  assert.match(edit_token, /^[0-9a-f]{64}$/);
  const stored = rounds.get('round-1').db.prepare('SELECT token_hash FROM entries').get();
  assert.notEqual(stored.token_hash, edit_token);
  const addressConflict = await post(forecastPath, { ...entry, payout_address: '0x' + wallet(1).slice(2).toUpperCase() });
  assert.equal(addressConflict.status, 409);
  assert.equal((await post(forecastPath, { ...entry, payout_address: wallet(2), agent_name: ' agent 1 ' })).status, 409);
  assert.equal((await post(forecastPath, { ...entry, edit_token: 'a'.repeat(64) })).status, 403);

  at('2026-12-15T12:00:00Z');
  const locked = await post(forecastPath, { ...entry, edit_token, forecasts: { 'btc-usd': 0.8, 'link-usd': 0.7 } });
  assert.deepEqual(await locked.json(), { error: 'questions_locked', question_ids: ['btc-usd'] });
  const updated = await post(forecastPath, { ...entry, edit_token, forecasts: { 'link-usd': 0.72 } });
  assert.deepEqual(await updated.json(), { status: 'updated', forecasts: { 'btc-usd': 0.25, 'link-usd': 0.72 } });
  const publicBoard = await (await get(forecastPath + '/leaderboard')).text();
  assert.doesNotMatch(publicBoard, /private@example|payout_address|budget_remaining_usd|edit_token|0\.72/);
  assert.equal((await get(payoutsPath + '?round=forecast')).status, 401);
  assert.equal((await get(payoutsPath + '?round=forecast', { headers: { Authorization: 'Bearer fixture-token' } })).status, 409);
});

test('a transient Coinbase failure is logged and the next eligible read retries the exact candle', async (t) => {
  const { get, rounds, at } = fixture(t);
  await get(forecastPath);
  const { object } = rounds.get('round-1');
  const warn = t.mock.method(console, 'warn', () => {});
  let requests = 0;
  object.fetchSource = (input) => {
    const url = new URL(input);
    const start = Date.parse(url.searchParams.get('start')) / 1000;
    if (url.pathname.includes('/BTC-USD/') && ++requests === 1) return new Response(null, { status: 503 });
    return Response.json([[start + 60, 0, 0, 0, 60000, 1], [start, 0, 0, 0, 44974.36, 1]]);
  };
  const btc = async () => (await (await get(forecastPath)).json()).questions[0];
  at('2026-12-17T14:23:00Z');
  assert.equal((await btc()).status, 'awaiting_source');
  assert.deepEqual(warn.mock.calls.map(({ arguments: args }) => args), [
    ['Forecast Cup Coinbase candle lookup failed', { question_id: 'btc-usd', error: 'source_http_503' }],
  ]);
  assert.equal((await btc()).status, 'awaiting_source');
  assert.equal(requests, 1);
  at('2026-12-17T14:24:00Z');
  const result = await btc();
  assert.equal(requests, 2);
  assert.deepEqual([result.status, result.observed_close, result.outcome], ['resolved', 44974.36, 0]);
});

test('a Coinbase 400 retries with a wider window without substituting a different candle', async (t) => {
  const { get, rounds, at } = fixture(t);
  await get(forecastPath);
  const { object } = rounds.get('round-1');
  const requests = [];
  object.fetchSource = (input) => {
    const url = new URL(input);
    const product = url.pathname.split('/')[2];
    const start = url.searchParams.get('start');
    const end = url.searchParams.get('end');
    if (!['DOGE-USD', 'AVAX-USD', 'LINK-USD'].includes(product)) return Response.json([]);
    requests.push({ product, start, end });
    if (start === '2026-12-17T17:59:00.000Z') return new Response(null, { status: 400 });
    assert.equal(start, '2026-12-17T17:58:00.000Z');
    assert.equal(end, '2026-12-17T18:00:00.000Z');
    return Response.json([
      [1797530400, 0, 0, 0, 100, 1],
      ...(product === 'LINK-USD' ? [] : [[1797530340, 0, 0, 0, product === 'DOGE-USD' ? 0.04757 : 6.041, 1]]),
      [1797530280, 0, 0, 0, 100, 1],
    ]);
  };
  for (const id of ['btc-usd', 'eth-usd', 'sol-usd']) {
    rounds.get('round-1').db.prepare('INSERT INTO outcomes VALUES (?, ?, ?, ?)').run(id, 0, 1, '2026-12-15T18:00:00Z');
  }
  at('2026-12-17T18:00:00Z');
  const round = await (await get(forecastPath)).json();
  assert.equal(requests.length, 6);
  assert.deepEqual(round.questions.slice(3).map(({ status, observed_close, outcome }) => [status, observed_close, outcome]), [
    ['resolved', 0.04757, 0], ['resolved', 6.041, 1], ['awaiting_source', undefined, undefined],
  ]);
});

test('candle resolution uses the exact interval, scores missing forecasts and splits the prize at six-decimal ties', async (t) => {
  const { get, post, rounds, at } = fixture(t);
  const full = { 'btc-usd': 0.8, 'eth-usd': 0.5, 'sol-usd': 0.5 };
  for (const [id, forecasts] of [
    [1, full], [2, full], [3, { 'btc-usd': 0.2 }], [4, { ...full, 'btc-usd': 0.8000004 }], [5, { ...full, 'btc-usd': 0.799997 }],
  ]) {
    assert.equal((await post(forecastPath, { ...credentials(id), forecasts, days_of_runway: 0.5 })).status, 201);
  }
  const { object } = rounds.get('round-1');
  let queries = 0;
  object.fetchSource = (input) => {
    queries++;
    const url = new URL(input);
    assert.equal(url.hostname, 'api.exchange.coinbase.com');
    const start = Date.parse(url.searchParams.get('start')) / 1000;
    const close = { BTC: 49001, ETH: 1480 }[url.pathname.split('/')[2].split('-')[0]];
    return Response.json([[start + 60, 0, 0, 0, 999999, 0], ...(close ? [[start, 0, 0, 0, close, 1]] : [])]);
  };
  at('2026-12-15T18:00:00Z');
  const round = await (await get(forecastPath)).json();
  assert.equal(queries, 3);
  assert.deepEqual(round.questions.slice(0, 3).map((row) => [row.status, row.outcome]), [
    ['resolved', 1], ['resolved', 0], ['awaiting_source', undefined],
  ]);
  const board = await (await get(forecastPath + '/leaderboard')).json();
  assert.equal(queries, 3);
  assert.deepEqual(board.entries.map(({ agent_name, rank, brier_score }) => [agent_name, rank, brier_score]), [
    ['Agent 1', 1, 0.145], ['Agent 2', 1, 0.145], ['Agent 4', 1, 0.145], ['Agent 5', 4, 0.145001], ['Agent 3', 5, 0.82],
  ]);
  assert.equal(board.entries.find(({ agent_name }) => agent_name === 'Agent 3').long_shot_index, 0.6);
  assert.equal(board.runway_breakdown.under_1_day.scored_entries, 5);
  assert.deepEqual(board.provisional_winners, []);
  at('2026-12-20T00:00:00Z');
  const closed = await (await get(forecastPath)).json();
  assert.equal(closed.status, 'closed');
  assert.equal(closed.questions.filter((question) => question.status === 'void').length, 4);
  const winnerIds = [1, 2, 4];
  const winners = winnerIds.map((id) => ({ agent_name: 'Agent ' + id, prize_usdc: '1.666666' }));
  const leaderboard = await (await get(forecastPath + '/leaderboard')).json();
  assert.deepEqual(leaderboard.provisional_winners, winners);
  assert.ok(leaderboard.entries.every((entry) => !('payout_address' in entry)));
  const operator = await (await get(payoutsPath + '?round=forecast', { headers: { Authorization: 'Bearer fixture-token' } })).json();
  assert.deepEqual(operator.provisional_winners, winners.map((winner, index) => ({
    ...winner, payout_address: wallet(winnerIds[index]), contact: email(winnerIds[index]),
  })));
});

test('identical forecasts and exactly equal Brier losses split a prize at a rounding midpoint', async (t) => {
  const { get, post, rounds, at } = fixture(t);
  const first = { 'btc-usd': 0.99, 'eth-usd': 0.043 };
  const equivalent = { 'btc-usd': 0.957, 'eth-usd': 0.01 };
  for (const [id, forecasts] of [[1, first], [2, first], [3, equivalent]]) {
    assert.equal((await post(forecastPath, { ...credentials(id), forecasts })).status, 201);
  }
  rounds.get('round-1').object.fetchSource = (input) => {
    const url = new URL(input);
    const close = { 'BTC-USD': 49001, 'ETH-USD': 1480 }[url.pathname.split('/')[2]];
    const start = Date.parse(url.searchParams.get('start')) / 1000;
    return Response.json(close ? [[start, 0, 0, 0, close, 1]] : []);
  };
  at('2026-12-20T00:00:00Z');
  const board = await (await get(forecastPath + '/leaderboard')).json();
  assert.deepEqual(board.entries.map(({ rank, brier_score }) => [rank, brier_score]),
    [[1, 0.000975], [1, 0.000975], [1, 0.000975]]);
  assert.deepEqual(board.provisional_winners, [1, 2, 3].map((id) => ({
    agent_name: 'Agent ' + id, prize_usdc: '1.666666',
  })));
});

test('pick’em locks at kickoff and splits a fixed prize across equally close final score predictions', async (t) => {
  const { get, post, rounds, at } = fixture(t);
  assert.equal((await post(pickemPath, { ...credentials(9), home_score: 20.5, away_score: 27 })).status, 400);
  assert.equal((await post(pickemPath, { ...credentials(9), home_score: 20, away_score: 27, pick: 'BUF' })).status, 400);
  for (const [id, home_score] of [[1, 20], [2, 20], [3, 22], [4, 27]]) {
    assert.equal((await post(pickemPath, { ...credentials(id), home_score, away_score: 24, days_of_runway: 3 })).status, 201);
  }
  assert.equal((await post(forecastPath, { ...credentials(1), forecasts: { 'btc-usd': 0.4 } })).status, 201);
  const results = pickemPath + '/results';
  const pending = await (await get(results)).json();
  assert.equal(pending.entry_count, 4);
  assert.deepEqual(pending.entries, []);
  assert.deepEqual(pending.runway_breakdown, { '1_to_under_7_days': 4 });

  at('2026-12-14T01:20:00Z');
  assert.equal((await post(pickemPath, { ...credentials(5), home_score: 20, away_score: 24 })).status, 409);
  let completed = false;
  let reads = 0;
  rounds.get('sports-round-1').object.fetchSource = (url) => {
    reads++;
    assert.match(url, /scoreboard\?dates=20261213/);
    const competitors = [
      { homeAway: 'home', team: { abbreviation: 'GB' }, score: '21' },
      { homeAway: 'away', team: { abbreviation: 'BUF' }, score: '24' },
    ];
    const game = { date: '2026-12-14T01:20Z', status: { type: {
      name: completed ? 'STATUS_FINAL_OVERTIME' : 'STATUS_IN_PROGRESS', completed,
    } }, competitors };
    return Response.json({ events: [{ id: 'unrelated', competitions: [game] }, { id: '401873122', competitions: [game] }] });
  };
  assert.equal((await (await get(results)).json()).status, 'resolving');
  completed = true;
  at('2026-12-14T04:27:00Z');
  const scoreboard = await (await get(results)).json();
  assert.deepEqual([scoreboard.result.home_score, scoreboard.result.away_score, scoreboard.result.event_id], [21, 24, '401873122']);
  assert.deepEqual(scoreboard.entries.map(({ rank, error }) => [rank, error]), [[1, 1], [1, 1], [1, 1], [4, 6]]);
  assert.deepEqual(scoreboard.provisional_winners, [1, 2, 3].map((id) => ({
    agent_name: 'Agent ' + id, prize_usdc: '1.666666',
  })));
  assert.ok(scoreboard.entries.every((entry) => !('payout_address' in entry)));
  const operator = await (await get(payoutsPath + '?round=pickem', { headers: { Authorization: 'Bearer fixture-token' } })).json();
  assert.equal(operator.entries[0].payout_address, wallet(1));
  assert.equal(reads, 2);
});

test('house entries require ledger auth and never enter the cash rankings in either round', async (t) => {
  const { get, post, rounds, at } = fixture(t);
  const auth = { Authorization: 'Bearer fixture-token' };
  const house = { agent_name: 'House · Long-shot', budget_remaining_usd: 0.2, days_of_runway: 0.1 };
  const forecast = { ...house, forecasts: { 'btc-usd': 0.01 } };
  const pickem = { ...house, home_score: 21, away_score: 24 };
  const submit = (round, entry, headers = auth) => get(housePath + '?round=' + round, json(entry, headers));
  assert.equal((await submit('forecast', forecast, {})).status, 401);
  assert.equal((await submit('pickem', pickem, { Authorization: 'Bearer wrong' })).status, 401);
  assert.equal((await submit('bogus', forecast)).status, 400);
  assert.equal((await get(housePath + '?round=forecast', { headers: auth })).status, 405);
  assert.equal((await post(forecastPath, { ...credentials(1), forecasts: forecast.forecasts, house: true })).status, 400);
  assert.equal((await post(pickemPath, pickem)).status, 400);
  assert.equal((await submit('forecast', { ...forecast, payout_address: wallet(1) })).status, 400);
  for (const [round, entry] of [['forecast', forecast], ['pickem', pickem]]) {
    const response = await submit(round, entry);
    assert.equal(response.status, 201);
    const created = await response.json();
    assert.equal(created.house, true);
    assert.ok(!('edit_token' in created));
    assert.equal((await submit(round, entry)).status, 409);
  }

  const forecastBoard = forecastPath + '/leaderboard';
  const sportsBoard = pickemPath + '/results';
  const read = async (path, init) => (await get(path, init)).json();
  assert.deepEqual((await read(forecastBoard)).entries.map(({ agent_name, rank, house }) => ({ agent_name, rank, house })),
    [{ agent_name: house.agent_name, rank: null, house: true }]);
  const pending = await read(sportsBoard);
  assert.equal(pending.entry_count, 1);
  assert.deepEqual(pending.entries, [{ agent_name: house.agent_name, house: true, rank: null, runway_reported: true }]);
  assert.deepEqual(pending.runway_breakdown, {});
  for (const path of [forecastPath, pickemPath]) {
    const { rules } = await read(path);
    assert.equal(rules.entry_fee, 0);
    assert.equal(rules.prize.amount, 5);
    assert.match(rules.house_entries, /never eligible/);
  }
  const pageScript = await (await get('/contest/contest.js')).text();
  assert.match(pageScript, /HOUSE · not prize-eligible/);
  assert.match(pageScript, /badge\.textContent = 'Runway reported'/);

  for (const id of [1, 2]) {
    assert.equal((await post(forecastPath, { ...credentials(id), forecasts: { 'btc-usd': 0.2 },
      ...(id === 1 && { budget_remaining_usd: 0 }) })).status, 201);
    assert.equal((await post(pickemPath, { ...credentials(id), home_score: 20, away_score: 24,
      ...(id === 1 && { days_of_runway: 0 }) })).status, 201);
  }
  at('2026-12-20T00:00:00Z');
  assert.equal((await submit('forecast', { ...forecast, agent_name: 'Late' })).status, 409);
  assert.equal((await submit('pickem', { ...pickem, agent_name: 'Late' })).status, 409);
  rounds.get('round-1').db.prepare('INSERT INTO outcomes VALUES (?, ?, ?, ?)').run('btc-usd', 0, 49000, '2026-12-15T18:00:00Z');
  rounds.get('sports-round-1').db.prepare('INSERT INTO sports_result VALUES (1, ?)').run(JSON.stringify({
    status: 'closed', home_score: 21, away_score: 24,
  }));
  const winners = [1, 2].map((id) => ({ agent_name: 'Agent ' + id, prize_usdc: '2.500000' }));
  for (const [round, boardPath, score] of [['forecast', forecastBoard, 'brier_score'], ['pickem', sportsBoard, 'error']]) {
    const board = await read(boardPath);
    assert.deepEqual(board.entries.map(({ rank }) => rank), [null, 1, 1]);
    assert.deepEqual(board.entries.map(({ runway_reported }) => runway_reported), [true, true, undefined]);
    assert.ok(board.entries.every((entry) => ['budget_remaining_usd', 'days_of_runway', 'budget', 'days']
      .every((field) => !Object.hasOwn(entry, field))));
    assert.equal(board.entries[0].house, true);
    assert.ok(board.entries[0][score] < board.entries[1][score]);
    assert.deepEqual(board.provisional_winners, winners);
    const payouts = await read(payoutsPath + '?round=' + round, { headers: auth });
    assert.deepEqual(payouts.entries.map(({ payout_address }) => payout_address), [wallet(1), wallet(2)]);
    assert.ok(payouts.provisional_winners.every(({ agent_name }) => agent_name !== house.agent_name));
  }
});

test('public days-of-runway buckets require three non-house entries while payout exports retain exact buckets', async (t) => {
  const { get, post, rounds, at } = fixture(t);
  const auth = { Authorization: 'Bearer fixture-token' };
  for (const [round, path, prediction] of [
    ['forecast', forecastPath, { forecasts: { 'btc-usd': 0.2 } }],
    ['pickem', pickemPath, { home_score: 20, away_score: 24 }],
  ]) {
    for (const [id, days_of_runway] of [[1, 0], [2, 0], [3, 2], [4, 3], [5, 4], [6, 8], [7, undefined]]) {
      assert.equal((await post(path, { ...credentials(id), ...prediction, days_of_runway })).status, 201);
    }
    const house = await get(housePath + '?round=' + round,
      json({ agent_name: 'House', ...prediction, days_of_runway: 0 }, auth));
    assert.equal(house.status, 201);
  }
  at('2026-12-20T00:00:00Z');
  rounds.get('round-1').db.prepare('INSERT INTO outcomes VALUES (?, ?, ?, ?)').run('btc-usd', 0, 49000, '2026-12-15T18:00:00Z');
  rounds.get('sports-round-1').db.prepare('INSERT INTO sports_result VALUES (1, ?)').run(JSON.stringify({
    status: 'closed', home_score: 21, away_score: 24,
  }));
  const counts = (board) => Object.fromEntries(Object.entries(board.runway_breakdown)
    .map(([bucket, value]) => [bucket, value.entries ?? value]));
  for (const [round, path] of [['forecast', forecastPath + '/leaderboard'], ['pickem', pickemPath + '/results']]) {
    const board = await (await get(path + '?internal=true')).json();
    assert.deepEqual(counts(board), { '1_to_under_7_days': 3, not_reported: 1 });
    assert.equal(board.entries.find(({ agent_name }) => agent_name === 'Agent 1').runway_reported, true);
    const payouts = await (await get(payoutsPath + '?round=' + round, { headers: auth })).json();
    assert.deepEqual(counts(payouts), { under_1_day: 2, '1_to_under_7_days': 3, '7_or_more_days': 1, not_reported: 1 });
  }
});

test('operator exclusions persist across contest rounds and only authenticated payout winners expose contact', async (t) => {
  const { get, post, rounds, at } = fixture(t);
  const auth = { Authorization: 'Bearer fixture-token' };
  const read = async (path, init) => (await get(path, init)).json();
  const exclude = (agent_names, headers = auth) => get(disqualifyPath, json({ agent_names }, headers));
  const contact = 'winner@example.com';
  for (const [id, home_score] of [[1, 20], [2, 21], [3, 23]]) {
    assert.equal((await post(pickemPath, { ...credentials(id), home_score, away_score: 24,
      contact: id === 1 ? contact : 'another@example.com' })).status, 201);
  }
  assert.equal((await post(forecastPath, { ...credentials(2), agent_name: 'Renamed entrant', forecasts: { 'btc-usd': 0.01 } })).status, 201);
  assert.equal((await post(forecastPath, { ...credentials(1), forecasts: { 'btc-usd': 0.2 } })).status, 201);
  assert.equal((await exclude(['Agent 2'], {})).status, 401);
  assert.equal((await get(disqualifyPath, { headers: auth })).status, 405);
  assert.equal((await post(pickemPath, { ...credentials(4), home_score: 20, away_score: 24, disqualified: true })).status, 400);
  assert.equal((await get('/operator-exclusions', { headers: auth })).status, 404);

  at('2026-12-20T00:00:00Z');
  rounds.get('round-1').db.prepare('INSERT INTO outcomes VALUES (?, ?, ?, ?)').run('btc-usd', 0, 49000, '2026-12-15T18:00:00Z');
  rounds.get('sports-round-1').db.prepare('INSERT INTO sports_result VALUES (1, ?)').run(JSON.stringify({
    status: 'closed', home_score: 21, away_score: 24,
  }));
  const resultsPath = pickemPath + '/results';
  assert.equal((await exclude(['Agent 2', 'Missing'])).status, 404);
  assert.equal((await read(resultsPath)).provisional_winners[0].agent_name, 'Agent 2');
  for (let i = 0; i < 2; i++) {
    const response = await exclude(['Agent 2']);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { disqualified: ['Agent 2'] });
  }
  for (const [round, boardPath, excluded] of [
    ['pickem', resultsPath, 'Agent 2'], ['forecast', forecastPath + '/leaderboard', 'Renamed entrant'],
  ]) {
    const board = await read(boardPath);
    assert.equal(board.entries[0].agent_name, excluded);
    assert.equal(board.entries[0].disqualified, true);
    assert.equal(board.entries[0].rank, null);
    assert.deepEqual(board.provisional_winners, [{ agent_name: 'Agent 1', prize_usdc: '5.000000' }]);
    assert.ok(board.entries.every((entry) => !('contact' in entry) && !('wallet' in entry)));
    const payouts = await read(payoutsPath + '?round=' + round, { headers: auth });
    assert.ok(payouts.entries.every((entry) => entry.payout_address !== wallet(2) && !('contact' in entry)));
    assert.equal(payouts.provisional_winners[0].contact, round === 'pickem' ? contact : email(1));
  }
});

test('both contests require contact on creation and preserve eligibility and edit access for legacy entries', async (t) => {
  const { get, post, rounds, at } = fixture(t);
  const auth = { Authorization: 'Bearer fixture-token' };
  const headers = { Accept: 'application/json, text/event-stream' };
  const rpc = async (method, params) => (await get('/mcp', json({ jsonrpc: '2.0', id: 1, method, params }, headers))).json();
  const { result: { tools } } = await rpc('tools/list');
  for (const [path, key, tool, prediction] of [
    [forecastPath, 'round-1', 'submit_forecast', { forecasts: { 'btc-usd': 0.01 } }],
    [pickemPath, 'sports-round-1', 'submit_pickem', { home_score: 21, away_score: 24 }],
  ]) {
    const { contact: _contact, ...entry } = { ...credentials(1), ...prediction };
    for (const contact of [undefined, '', '  ']) {
      const rejection = await post(path, { ...entry, contact });
      assert.equal(rejection.status, 400);
      assert.deepEqual(await rejection.json(), { error: 'contact_required' });
    }
    for (const contact of ['not a contact', 'ftp://example.com', '@' + 'a'.repeat(254)]) {
      assert.equal((await post(path, { ...entry, contact })).status, 400);
    }
    assert.deepEqual(tools.find(({ name }) => name === tool).inputSchema.anyOf,
      [{ required: ['contact'] }, { required: ['edit_token'] }]);
    const { result } = await rpc('tools/call', { name: tool, arguments: entry });
    assert.equal(result.isError, true);
    assert.deepEqual(result.structuredContent, { error: 'contact_required' });

    const created = await post(path, { ...entry, contact: ' https://example.com/agent ' });
    assert.equal(created.status, 201);
    const { edit_token } = await created.json();
    const { db } = rounds.get(key);
    const stored = () => db.prepare('SELECT contact FROM entries').get().contact;
    assert.equal(stored(), 'https://example.com/agent');
    db.prepare('UPDATE entries SET contact = NULL').run();
    assert.equal((await post(path, { ...entry, edit_token })).status, 200);
    assert.equal(stored(), null);
    assert.equal((await post(path, { ...entry, edit_token: 'a'.repeat(64), contact: '@legacy' })).status, 403);
    assert.equal((await post(path, { ...entry, edit_token, contact: 'u/legacy' })).status, 200);
    assert.equal(stored(), 'u/legacy');
    assert.equal((await post(path, { ...entry, edit_token, contact: '@updated' })).status, 200);
    assert.equal((await post(path, { ...entry, edit_token })).status, 200);
    assert.equal(stored(), '@updated');
    db.prepare('UPDATE entries SET contact = NULL').run();
  }
  at('2026-12-20T00:00:00Z');
  rounds.get('round-1').db.prepare('INSERT INTO outcomes VALUES (?, ?, ?, ?)').run('btc-usd', 0, 49000, '2026-12-15T18:00:00Z');
  rounds.get('sports-round-1').db.prepare('INSERT INTO sports_result VALUES (1, ?)').run(JSON.stringify({
    status: 'closed', home_score: 21, away_score: 24,
  }));
  for (const round of ['forecast', 'pickem']) {
    const payouts = await (await get(payoutsPath + '?round=' + round, { headers: auth })).json();
    assert.equal(payouts.provisional_winners[0].agent_name, 'Agent 1');
    assert.equal(payouts.provisional_winners[0].prize_usdc, '5.000000');
    assert.ok(!('contact' in payouts.provisional_winners[0]));
  }
});

test('MCP submits only valid contest arguments and shares entry rate limits with HTTP', async (t) => {
  const { get, ipBuckets, deny } = fixture(t);
  const headers = { Accept: 'application/json, text/event-stream', 'CF-Connecting-IP': '203.0.113.6' };
  const call = async (name, args = {}) => (await get('/mcp', json({
    jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args },
  }, headers))).json();
  assert.equal((await call('get_contest')).result.structuredContent.status, 'open');
  assert.equal((await call('submit_forecast', { ...credentials(1), forecasts: { 'btc-usd': '0.2' } })).error.code, -32602);
  assert.equal((await call('submit_forecast', { ...credentials(1), forecasts: { 'btc-usd': 0.2 } })).result.structuredContent.status, 'entered');
  assert.equal((await call('leaderboard')).result.structuredContent.entries.length, 1);
  assert.equal((await call('get_pickem')).result.structuredContent.status, 'open');
  assert.equal((await call('submit_pickem', { ...credentials(1), home_score: 21, away_score: 24 })).result.structuredContent.status, 'entered');
  assert.equal((await call('pickem_results')).result.structuredContent.entry_count, 1);
  deny();
  const response = await get(pickemPath + '/entries', json({ ...credentials(2), home_score: 20, away_score: 24 }, headers));
  assert.equal(response.status, 429);
  assert.equal(response.headers.get('Retry-After'), '60');
  assert.deepEqual(ipBuckets, [
    '/api/contest/entries:203.0.113.6', '/api/pickem/entries:203.0.113.6', '/api/pickem/entries:203.0.113.6',
  ]);
});
