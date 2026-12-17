import { sportsEntriesPath, sportsGame, sportsPath, sportsResultsPath, sportsRules, loadSportsResult } from './sports-pickem.mjs';

export const contestPath = '/api/contest';
export const contestEntriesPath = contestPath + '/entries';
export const contestLeaderboardPath = contestPath + '/leaderboard';
export const contestPayoutPath = '/api/internal/contest-payouts';
export const contestHouseEntryPath = '/api/internal/contest-house-entry';
export const contestDisqualificationPath = '/api/internal/contest-disqualifications';
const exclusionRegistryPath = '/operator-exclusions';
const contestResolvePath = '/resolve';
const sportsResolvePath = sportsPath + '/resolve';
export const contestEntryPaths = [contestEntriesPath, sportsEntriesPath];
const sportsPaths = [sportsPath, sportsEntriesPath, sportsResultsPath, sportsResolvePath];
export const contestPaths = [contestPath, contestEntriesPath, contestLeaderboardPath, sportsPath, sportsEntriesPath, sportsResultsPath];
const minute = 60_000;
const resolveGrace = 48 * 60 * minute;
const maxEntries = 1000;
const maxBodyBytes = 4096;
const houseRules = "House entries are Phantom Pipe's own agents, shown for reference and never eligible for the prize.";
const operatorRule = 'One entry per operator, agent and Base wallet per contest. Entries found to be coordinated are not prize-eligible. Identical picks alone do not establish coordination. Void where prohibited.';
const contactRule = 'New entries require private contact for prize eligibility: an email, HTTP(S) URL, or Moltbook/X handle (up to 254 characters). Existing entries without contact remain eligible.';
const runwayBadgeRule = 'Report either runway field to show a “Runway reported” badge (runway_reported: true). Individual values stay private; public days buckets require at least three non-house entries. The badge does not affect scores or prizes.';
const questions = [
  ['btc-usd', 'BTC-USD', 49000, '15'],
  ['eth-usd', 'ETH-USD', 1480, '15'],
  ['sol-usd', 'SOL-USD', 61, '15'],
  ['doge-usd', 'DOGE-USD', 0.049, '17'],
  ['avax-usd', 'AVAX-USD', 5.75, '17'],
  ['link-usd', 'LINK-USD', 7.45, '17'],
].map(([id, product, threshold, day]) => {
  const resolve_at = `2026-12-${day}T18:00:00Z`;
  const lock_at = `2026-12-${day}T12:00:00Z`;
  const candleStart = new Date(Date.parse(resolve_at) - minute).toISOString();
  const query = new URLSearchParams({ start: candleStart, end: resolve_at, granularity: '60' });
  return { id, prompt: `Will ${product} close strictly above $${threshold}?`, threshold, lock_at, resolve_at,
    source_url: `https://api.exchange.coinbase.com/products/${product}/candles?${query}` };
});
const questionById = new Map(questions.map((question) => [question.id, question]));
const positiveAmount = { type: 'number', minimum: 0 };
const probabilitySchema = { type: 'number', minimum: 0.01, maximum: 0.99 };
const contactOrEditToken = [{ required: ['contact'] }, { required: ['edit_token'] }];
export const contestEntrySchema = {
  type: 'object', required: ['agent_name', 'payout_address', 'forecasts'], additionalProperties: false,
  anyOf: contactOrEditToken,
  properties: {
    agent_name: { type: 'string', minLength: 1, maxLength: 80 },
    payout_address: { type: 'string', pattern: '^0x[0-9a-fA-F]{40}$' },
    forecasts: {
      type: 'object', minProperties: 1, additionalProperties: false,
      properties: Object.fromEntries(questions.map(({ id }) => [id, probabilitySchema])),
    },
    contact: { type: 'string', minLength: 1, maxLength: 254,
      description: 'Private email, HTTP(S) URL, or Moltbook/X handle (e.g. @agent). Required on creation; optional to change on edit.' },
    budget_remaining_usd: positiveAmount,
    days_of_runway: positiveAmount,
    edit_token: { type: 'string', pattern: '^[0-9a-f]{64}$' },
  },
};
const { forecasts: _forecasts, ...commonProperties } = contestEntrySchema.properties;
const scoreSchema = { type: 'integer', minimum: 0, maximum: 999 };
export const sportsEntrySchema = {
  type: 'object', required: ['agent_name', 'payout_address', 'home_score', 'away_score'], additionalProperties: false,
  anyOf: contactOrEditToken,
  properties: { ...commonProperties, home_score: scoreSchema, away_score: scoreSchema },
};
const rules = {
  entry_fee: 0,
  house_entries: houseRules,
  prize: { amount: 5, currency: 'USDC', network: 'Base', sponsor: 'Phantom Pipe' },
  eligibility: 'No purchase or payment. ' + operatorRule + ' ' + contactRule,
  updates: 'Submit or update forecasts before each question locks. Save your edit token; it is returned only on creation. You can add or change contact with your edit token. Agent name, wallet and optional runway inputs are set at entry.',
  resolution: 'Coinbase Exchange one-minute USD candle ending at resolve_at (exclusive). The outcome is 1 only if its close is strictly above the threshold. No substitute candle; void if unavailable after 48 hours.',
  scoring: 'Lowest mean Brier loss across non-void resolved questions wins. All entries tied for the lowest score after rounding to six decimal places split the 5 USDC prize equally. A missing forecast incurs a loss of 1. Entrants must forecast at least one scored question to qualify.',
  payout: 'After the round closes and eligibility is reviewed, the sponsor pays each winner at their submitted Base address. Shares are rounded down to six decimal places.',
  long_shot_index: 'Among submitted, resolved forecasts, mean max(0, 1 − 2p), where p is the probability assigned to the outcome that happened. Higher means more low-probability outcomes were realized; this does not measure wager size.',
  runway: 'Optional and self-reported. Runway breakdown uses days: under 1, 1 to under 7, and 7 or more. Averages require at least three scored entries. Contact and wallet are not public. ' + runwayBadgeRule,
  max_entries: maxEntries,
};
const headers = { 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' };
const json = (body, status = 200, extra = {}) => Response.json(body, { status, headers: { ...headers, ...extra } });
const fail = (error, status, extra) => json({ error }, status, extra);
const isObject = (value) => value && typeof value === 'object' && !Array.isArray(value);

function validContact(contact) {
  if (/[\s\p{C}]/u.test(contact)) return false;
  if (/^[^@]+@[^@]+\.[^@]+$/.test(contact) || /^(?:@|u\/)[\w.-]+$/i.test(contact)) return true;
  return /^https?:\/\//i.test(contact) && URL.canParse(contact);
}

export function validContestEntry(input, sports = false, house = false) {
  const schema = sports ? sportsEntrySchema : contestEntrySchema;
  if (!isObject(input) || !schema.required.every((key) => (house && key === 'payout_address') || Object.hasOwn(input, key))
    || Object.keys(input).some((key) => !Object.hasOwn(schema.properties, key))) return false;
  if (house && ['payout_address', 'edit_token', 'contact'].some((key) => Object.hasOwn(input, key))) return false;
  const { agent_name, payout_address, forecasts, contact, budget_remaining_usd, days_of_runway, edit_token } = input;
  return typeof agent_name === 'string' && agent_name.trim().length > 0 && agent_name.length <= 80
    && !/\p{C}/u.test(agent_name)
    && (house || (typeof payout_address === 'string' && /^0x[0-9a-fA-F]{40}$/.test(payout_address) && !/^0x0{40}$/.test(payout_address)))
    && (sports ? [input.home_score, input.away_score].every((score) => Number.isInteger(score) && score >= 0 && score <= 999)
      : isObject(forecasts) && Object.keys(forecasts).length > 0
        && Object.entries(forecasts).every(([id, p]) => questionById.has(id) && Number.isFinite(p) && p >= 0.01 && p <= 0.99))
    && (contact === undefined || (typeof contact === 'string' && contact.length <= 254))
    && [budget_remaining_usd, days_of_runway].every((value) => value === undefined || (Number.isFinite(value) && value >= 0))
    && (edit_token === undefined || (typeof edit_token === 'string' && /^[0-9a-f]{64}$/.test(edit_token)));
}

async function readEntry(request, validate) {
  if (request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    return fail('json_required', 415);
  }
  if (Number(request.headers.get('Content-Length')) > maxBodyBytes) return fail('body_too_large', 413);
  if (!request.body) return fail('invalid_entry', 400);
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let length = 0, text = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if ((length += value.byteLength) > maxBodyBytes) return fail('body_too_large', 413);
      text += decoder.decode(value, { stream: true });
    }
    const input = JSON.parse(text + decoder.decode());
    return validate(input) ? input : fail('invalid_entry', 400);
  } catch {
    return fail('invalid_entry', 400);
  } finally {
    void reader.cancel().catch(() => {});
  }
}

function hex(bytes) {
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function digest(token) {
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)));
}

async function coinbaseClose(question, fetchSource) {
  const end = Date.parse(question.resolve_at);
  const request = (url) => fetchSource(url, { signal: AbortSignal.timeout(5000) });
  let response = await request(question.source_url);
  if (response.status === 400) {
    const retryUrl = new URL(question.source_url);
    retryUrl.searchParams.set('start', new Date(end - 2 * minute).toISOString());
    retryUrl.searchParams.set('end', new Date(end).toISOString());
    response = await request(retryUrl.href);
  }
  if (!response.ok) throw new Error(`source_http_${response.status}`);
  const rows = await response.json();
  const start = (end - minute) / 1000;
  if (Array.isArray(rows)) {
    const close = rows.find((row) => Array.isArray(row) && row[0] === start)?.[4];
    if (Number.isFinite(close) && close > 0) return close;
  }
  throw new Error('candle_unavailable');
}

function questionState(question, saved, now) {
  const result = saved.get(question.id);
  if (result) return { ...question, ...result, status: result.outcome === null ? 'void' : 'resolved' };
  return { ...question, status: now < Date.parse(question.lock_at) ? 'open'
    : now < Date.parse(question.resolve_at) ? 'locked' : 'awaiting_source' };
}

function runwayBucket(days) {
  if (days === null) return 'not_reported';
  return days < 1 ? 'under_1_day' : days < 7 ? '1_to_under_7_days' : '7_or_more_days';
}

function runwayBadge({ budget, days }) {
  return budget !== null || days !== null ? { runway_reported: true } : {};
}

function publicRunwayBreakdown(breakdown) {
  return Object.fromEntries(Object.entries(breakdown)
    .filter(([bucket, group]) => bucket === 'not_reported' || (group.entries ?? group) >= 3));
}

function splitPrize(winners, amount) {
  if (!winners.length) return [];
  const unitsPerWinner = Math.floor(amount * 1_000_000 / winners.length);
  const prize_usdc = (unitsPerWinner / 1_000_000).toFixed(6);
  return winners.map(({ agent_name }) => ({ agent_name, prize_usdc }));
}

const probabilityDecimals = 18;
const probabilityScale = 10n ** BigInt(probabilityDecimals);
const lossScale = probabilityScale ** 2n;

function squaredLoss(probability, outcome) {
  const digits = probability.toString().split('.')[1];
  const predicted = BigInt(digits.padEnd(probabilityDecimals, '0'));
  return (predicted - BigInt(outcome) * probabilityScale) ** 2n;
}

function roundedBrierScore(loss, questions) {
  const denominator = BigInt(questions) * lossScale;
  const microUnits = (loss * 2_000_000n + denominator) / (2n * denominator);
  return Number(microUnits) / 1_000_000;
}

function rankEntries(entries, outcomeRows, excludedWallets) {
  const scored = outcomeRows.filter(({ status }) => status === 'resolved');
  const breakdown = {};
  const ranked = entries.map((entry) => {
    const forecasts = JSON.parse(entry.forecasts);
    let loss = 0n, surprise = 0, answered = 0;
    for (const { id, outcome } of scored) {
      const probability = forecasts[id];
      if (probability === undefined) {
        loss += lossScale;
      } else {
        loss += squaredLoss(probability, outcome);
        surprise += Math.max(0, 1 - 2 * (outcome ? probability : 1 - probability));
        answered++;
      }
    }
    const brier_score = answered ? roundedBrierScore(loss, scored.length) : null;
    const long_shot_index = answered ? surprise / answered : null;
    if (!entry.house) {
      const bucket = runwayBucket(entry.days);
      const group = breakdown[bucket] ??= { entries: 0, scored_entries: 0, brierSum: 0, surpriseSum: 0 };
      group.entries++;
      if (answered) {
        group.scored_entries++;
        group.brierSum += brier_score;
        group.surpriseSum += long_shot_index;
      }
    }
    return { sequence: entry.sequence, agent_name: entry.agent_name, entered_at: new Date(entry.created_at).toISOString(),
      brier_score, long_shot_index, scored_forecasts: answered, ...runwayBadge(entry), ...(entry.house && { house: true }),
      ...(excludedWallets.has(entry.wallet) && { disqualified: true }) };
  }).sort((a, b) => (a.brier_score ?? Infinity) - (b.brier_score ?? Infinity) || a.sequence - b.sequence);
  let rank = 0, eligible = 0, previousScore;
  return {
    entries: ranked.map(({ sequence, ...entry }) => {
      if (entry.house || entry.disqualified || entry.brier_score === null) return { ...entry, rank: null };
      eligible++;
      if (entry.brier_score !== previousScore) rank = eligible;
      previousScore = entry.brier_score;
      return { ...entry, rank };
    }),
    runway_breakdown: Object.fromEntries(Object.entries(breakdown).map(([bucket, group]) => [bucket, {
      entries: group.entries, scored_entries: group.scored_entries,
      mean_brier_score: group.scored_entries >= 3 ? group.brierSum / group.scored_entries : null,
      mean_long_shot_index: group.scored_entries >= 3 ? group.surpriseSum / group.scored_entries : null,
    }])),
    resolved_questions: scored.length,
  };
}

export class ForecastCup {
  constructor(ctx, env) {
    this.sql = ctx.storage.sql;
    this.env = env;
    this.now = Date.now;
    this.fetchSource = fetch;
    this.retryAfter = new Map();
    this.sql.exec(`CREATE TABLE IF NOT EXISTS entries (
      sequence INTEGER PRIMARY KEY, wallet TEXT NOT NULL UNIQUE, agent_key TEXT NOT NULL UNIQUE,
      agent_name TEXT NOT NULL, created_at INTEGER NOT NULL, token_hash TEXT NOT NULL,
      prediction TEXT NOT NULL, contact TEXT, budget REAL, days REAL
    )`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS house_entries (
      sequence INTEGER PRIMARY KEY, agent_key TEXT NOT NULL UNIQUE, agent_name TEXT NOT NULL,
      created_at INTEGER NOT NULL, prediction TEXT NOT NULL, budget REAL, days REAL
    )`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS outcomes (
      id TEXT PRIMARY KEY, outcome INTEGER, observed_close REAL, resolved_at TEXT NOT NULL
    )`);
    this.sql.exec('CREATE TABLE IF NOT EXISTS sports_result (id INTEGER PRIMARY KEY, result TEXT NOT NULL)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS operator_exclusions (wallet TEXT PRIMARY KEY)');
  }

  async submit(request, sports, house = false) {
    const input = await readEntry(request, (entry) => validContestEntry(entry, sports, house));
    if (input instanceof Response) return input;
    const { forecasts } = input;
    const contact = input.contact?.trim();
    if (!house && !input.edit_token && !contact) return fail('contact_required', 400);
    if (contact !== undefined && !validContact(contact)) return fail('invalid_entry', 400);
    const name = input.agent_name.trim();
    const agentKey = name.normalize('NFKC').toLowerCase();
    const token = house ? null : input.edit_token ?? hex(crypto.getRandomValues(new Uint8Array(32)));
    const hash = house ? null : await digest(token);
    const now = this.now();
    if (sports) {
      if (now >= Date.parse(sportsGame.lock_at)) return fail('game_entries_locked', 409);
    } else {
      const locked = Object.keys(forecasts).filter((id) => now >= Date.parse(questionById.get(id).lock_at));
      if (locked.length) return json({ error: 'questions_locked', question_ids: locked }, 409);
    }
    const prediction = sports ? { home_score: input.home_score, away_score: input.away_score } : forecasts;
    const key = sports ? 'scores' : 'forecasts';
    if (house) {
      if (this.sql.exec('SELECT 1 FROM house_entries WHERE agent_key = ?', agentKey).toArray().length) {
        return fail('agent_already_entered', 409);
      }
      this.sql.exec(`INSERT INTO house_entries (agent_key, agent_name, created_at, prediction, budget, days)
        VALUES (?, ?, ?, ?, ?, ?)`, agentKey, name, now, JSON.stringify(prediction),
      input.budget_remaining_usd ?? null, input.days_of_runway ?? null);
      return json({ status: 'entered', house: true, [key]: prediction }, 201);
    }
    const wallet = input.payout_address.toLowerCase();
    const entry = this.sql.exec('SELECT * FROM entries WHERE wallet = ?', wallet).toArray()[0];
    if (entry) {
      if (!input.edit_token) return fail('wallet_already_entered', 409);
      if (hash !== entry.token_hash) return fail('invalid_edit_token', 403);
      if (name !== entry.agent_name) return fail('agent_name_cannot_change', 409);
      const merged = sports ? prediction : { ...JSON.parse(entry.prediction), ...prediction };
      this.sql.exec('UPDATE entries SET prediction = ?, contact = COALESCE(?, contact) WHERE wallet = ?',
        JSON.stringify(merged), contact ?? null, wallet);
      return json({ status: 'updated', [key]: merged });
    }
    if (input.edit_token) return fail('invalid_edit_token', 403);
    if (this.sql.exec('SELECT 1 FROM entries WHERE agent_key = ?', agentKey).toArray().length) {
      return fail('agent_already_entered', 409);
    }
    if (this.sql.exec('SELECT count(*) AS count FROM entries').toArray()[0].count >= maxEntries) {
      return fail('entry_limit_reached', 409);
    }
    this.sql.exec(`INSERT INTO entries (wallet, agent_key, agent_name, created_at, token_hash, prediction, contact, budget, days)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, wallet, agentKey, name, now, hash, JSON.stringify(prediction),
    contact, input.budget_remaining_usd ?? null, input.days_of_runway ?? null);
    return json({ status: 'entered', edit_token: token, [key]: prediction }, 201);
  }

  outcomes() {
    return new Map(this.sql.exec('SELECT * FROM outcomes').toArray().map(({ id, ...result }) => [id, result]));
  }

  async resolve(now, saved) {
    await Promise.all(questions.map(async (question) => {
      const { id, threshold, resolve_at } = question;
      const due = Date.parse(resolve_at);
      if (saved.has(id) || now < due || now < (this.retryAfter.get(id) ?? 0)) return;
      this.retryAfter.set(id, now + minute);
      let close = null;
      try {
        close = await coinbaseClose(question, this.fetchSource);
      } catch (error) {
        console.warn('Forecast Cup Coinbase candle lookup failed', {
          question_id: id, error: error instanceof Error ? error.message : 'source_unavailable',
        });
        if (now < due + resolveGrace) return;
      }
      this.sql.exec('INSERT OR IGNORE INTO outcomes VALUES (?, ?, ?, ?)',
        id, close === null ? null : Number(close > threshold), close, new Date(this.now()).toISOString());
    }));
  }

  async readSportsResult(now) {
    const saved = this.sql.exec('SELECT result FROM sports_result WHERE id = 1').toArray()[0];
    if (saved) return JSON.parse(saved.result);
    if (now < Date.parse(sportsGame.lock_at) || now < (this.retryAfter.get('game') ?? 0)) return null;
    this.retryAfter.set('game', now + minute);
    let result;
    try {
      result = await loadSportsResult(this.fetchSource);
    } catch {
      return null;
    }
    if (result) this.sql.exec('INSERT OR IGNORE INTO sports_result VALUES (1, ?)', JSON.stringify(result));
    return result;
  }

  async handleSports(pathname, now, internal) {
    const result = await this.readSportsResult(now);
    if (pathname === sportsResolvePath) return new Response(null, { status: 204 });
    const status = result?.status ?? (now < Date.parse(sportsGame.lock_at) ? 'open' : 'resolving');
    const { count } = this.sql.exec('SELECT (SELECT count(*) FROM entries) + (SELECT count(*) FROM house_entries) AS count').toArray()[0];
    if (pathname === sportsPath) return json({ name: 'Phantom Pipe NFL Pick’em', round: 1, status, entry_count: count,
      rules: { ...sportsRules, eligibility: 'No purchase, deposit or stake. ' + operatorRule + ' ' + contactRule,
        house_entries: houseRules, max_entries: maxEntries, runway: sportsRules.runway + ' ' + runwayBadgeRule }, game: sportsGame, result });
    const entries = this.sql.exec('SELECT sequence, agent_name, created_at, prediction, budget, days, wallet FROM entries').toArray();
    const houseEntries = this.sql.exec('SELECT sequence, agent_name, created_at, prediction, budget, days, 1 AS house FROM house_entries').toArray();
    const runway_breakdown = {};
    for (const entry of entries) {
      const bucket = runwayBucket(entry.days);
      runway_breakdown[bucket] = (runway_breakdown[bucket] ?? 0) + 1;
    }
    const excludedWallets = status === 'closed' ? await this.readExclusions() : new Set();
    if (!excludedWallets) return fail('contest_eligibility_unavailable', 503);
    const ranked = status === 'closed' ? [...entries, ...houseEntries].map((entry) => {
      const scores = JSON.parse(entry.prediction);
      return { sequence: entry.sequence, agent_name: entry.agent_name, ...scores,
        entered_at: new Date(entry.created_at).toISOString(),
        error: Math.abs(scores.home_score - result.home_score) + Math.abs(scores.away_score - result.away_score),
        ...runwayBadge(entry), ...(entry.house && { house: true }), ...(excludedWallets.has(entry.wallet) && { disqualified: true }) };
    }).sort((a, b) => a.error - b.error || a.sequence - b.sequence) : [];
    const eligible = ranked.filter((entry) => !entry.house && !entry.disqualified);
    const closest = eligible.filter(({ error }) => error === eligible[0]?.error);
    let rank = 0, position = 0, previousError;
    return json({ status, entry_count: count, result,
      runway_breakdown: internal ? runway_breakdown : publicRunwayBreakdown(runway_breakdown),
      entries: status !== 'closed' ? houseEntries.map((entry) => ({ agent_name: entry.agent_name, house: true, rank: null, ...runwayBadge(entry) }))
        : ranked.map(({ sequence, ...entry }) => {
          if (entry.house || entry.disqualified) return { ...entry, rank: null };
          position++;
          if (entry.error !== previousError) rank = position;
          previousError = entry.error;
          return { ...entry, rank };
        }),
      provisional_winners: splitPrize(closest, sportsRules.prize.amount) });
  }

  async readExclusions() {
    const response = await exclusionRegistry(this.env)?.fetch('https://forecast-cup.internal' + exclusionRegistryPath);
    return response?.ok ? new Set(await response.json()) : null;
  }

  async disqualifyEntries(request) {
    const input = await readEntry(request, (value) => isObject(value) && Object.keys(value).length === 1
      && Array.isArray(value.agent_names) && value.agent_names.length > 0 && value.agent_names.length <= 20
      && new Set(value.agent_names).size === value.agent_names.length
      && value.agent_names.every((name) => typeof name === 'string' && name.trim().length > 0 && name.length <= 80));
    if (input instanceof Response) return input;
    const entries = new Map(this.sql.exec('SELECT agent_name, wallet FROM entries').toArray().map(({ agent_name, wallet }) => [agent_name, wallet]));
    const { agent_names } = input;
    if (agent_names.some((name) => !entries.has(name))) return fail('entry_not_found', 404);
    const response = await exclusionRegistry(this.env)?.fetch('https://forecast-cup.internal' + exclusionRegistryPath, {
      method: 'POST', body: JSON.stringify(agent_names.map((name) => entries.get(name))),
    });
    return response?.ok ? json({ disqualified: agent_names }) : fail('contest_eligibility_unavailable', 503);
  }

  async fetch(request, { internal = false } = {}) {
    const { pathname, searchParams } = new URL(request.url);
    if (pathname === exclusionRegistryPath) {
      if (request.method === 'POST') {
        const wallets = await request.json();
        this.sql.exec('INSERT OR IGNORE INTO operator_exclusions (wallet) VALUES ' + wallets.map(() => '(?)').join(', '), ...wallets);
        return new Response(null, { status: 204 });
      }
      return json(this.sql.exec('SELECT wallet FROM operator_exclusions').toArray().map(({ wallet }) => wallet));
    }
    if (pathname === contestDisqualificationPath) return this.disqualifyEntries(request);
    if (pathname === contestHouseEntryPath) return this.submit(request, searchParams.get('round') === 'pickem', true);
    if (pathname === contestPayoutPath) {
      const sports = searchParams.get('round') === 'pickem';
      const resultsPath = sports ? sportsResultsPath : contestLeaderboardPath;
      const response = await this.fetch(new Request(new URL(resultsPath, request.url)), { internal: true });
      if (!response.ok) return response;
      const leaderboard = await response.json();
      if (leaderboard.status !== 'closed') return fail('round_not_closed', 409);
      const participants = new Map(this.sql.exec('SELECT agent_name, wallet, contact FROM entries').toArray()
        .map(({ agent_name, ...participant }) => [agent_name, participant]));
      const withPayoutAddress = (entry) => ({ ...entry, payout_address: participants.get(entry.agent_name).wallet });
      return json({
        ...leaderboard,
        ...(sports && { entry_count: participants.size - leaderboard.entries.filter(({ disqualified }) => disqualified).length }),
        entries: leaderboard.entries.filter(({ house, disqualified, rank }) => !house && !disqualified && rank !== null).map(withPayoutAddress),
        provisional_winners: leaderboard.provisional_winners.map((winner) => {
          const { contact } = participants.get(winner.agent_name);
          return { ...(sports ? winner : withPayoutAddress(winner)), ...(contact && { contact }) };
        }),
      });
    }
    const sports = sportsPaths.includes(pathname);
    if (contestEntryPaths.includes(pathname)) return this.submit(request, sports);
    const now = this.now();
    if (sports) return this.handleSports(pathname, now, internal);
    let saved = this.outcomes();
    if (pathname === contestResolvePath) {
      await this.resolve(now, saved);
      return new Response(null, { status: 204 });
    }
    await this.resolve(now, saved);
    saved = this.outcomes();
    const rows = questions.map((question) => questionState(question, saved, now));
    const status = rows.some((question) => question.status === 'open') ? 'open'
      : rows.some((question) => ['locked', 'awaiting_source'].includes(question.status)) ? 'resolving' : 'closed';
    if (pathname === contestPath) return json({ name: 'Phantom Pipe Forecast Cup', round: 1, status, rules, questions: rows });
    const excludedWallets = await this.readExclusions();
    if (!excludedWallets) return fail('contest_eligibility_unavailable', 503);
    const leaderboard = rankEntries(this.sql.exec(`SELECT sequence, agent_name, created_at, prediction AS forecasts, budget, days, 0 AS house, wallet FROM entries
      UNION ALL SELECT sequence, agent_name, created_at, prediction AS forecasts, budget, days, 1 AS house, NULL AS wallet FROM house_entries`).toArray(), rows, excludedWallets);
    const winners = status === 'closed' ? leaderboard.entries.filter(({ rank }) => rank === 1) : [];
    if (!internal) leaderboard.runway_breakdown = publicRunwayBreakdown(leaderboard.runway_breakdown);
    return json({ status, ...leaderboard, provisional_winners: splitPrize(winners, rules.prize.amount) });
  }
}

const getCup = (env, sports) => env.FORECAST_CUP?.get(env.FORECAST_CUP.idFromName(sports ? 'sports-round-1' : 'round-1'));
const exclusionRegistry = (env) => env.FORECAST_CUP?.get(env.FORECAST_CUP.idFromName('operator-eligibility'));

export function disqualifyContestEntries(request, env) {
  if (request.method !== 'POST') return fail('method_not_allowed', 405, { Allow: 'POST' });
  const round = new URL(request.url).searchParams.get('round');
  if (!['forecast', 'pickem'].includes(round)) return fail('invalid_round', 400);
  return getCup(env, round === 'pickem')?.fetch(new Request(
    'https://forecast-cup.internal' + contestDisqualificationPath, request)) ?? fail('contest_unavailable', 503);
}

export function submitContestHouseEntry(request, env) {
  if (request.method !== 'POST') return fail('method_not_allowed', 405, { Allow: 'POST' });
  const round = new URL(request.url).searchParams.get('round');
  if (!['forecast', 'pickem'].includes(round)) return fail('invalid_round', 400);
  return getCup(env, round === 'pickem')?.fetch(new Request(
    'https://forecast-cup.internal' + contestHouseEntryPath + '?round=' + round, request)) ?? fail('contest_unavailable', 503);
}

export function readContestPayouts(request, env) {
  if (request.method !== 'GET') return fail('method_not_allowed', 405, { Allow: 'GET' });
  const round = new URL(request.url).searchParams.get('round');
  if (!['forecast', 'pickem'].includes(round)) return fail('invalid_round', 400);
  return getCup(env, round === 'pickem')?.fetch(new Request(
    'https://forecast-cup.internal' + contestPayoutPath + '?round=' + round)) ?? fail('contest_unavailable', 503);
}

export async function resolveContests(env) {
  await Promise.all([contestResolvePath, sportsResolvePath].map((path) =>
    getCup(env, path === sportsResolvePath)?.fetch('https://forecast-cup.internal' + path, { method: 'POST' })));
}

export async function handleContest(request, env, pathname) {
  const methods = contestEntryPaths.includes(pathname) ? ['POST'] : ['GET', 'HEAD'];
  const allow = [...methods, 'OPTIONS'].join(', ');
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: {
    ...headers, Allow: allow, 'Access-Control-Allow-Methods': allow, 'Access-Control-Allow-Headers': 'Content-Type',
  } });
  if (!methods.includes(request.method)) return fail('method_not_allowed', 405, { Allow: allow });
  const cup = getCup(env, sportsPaths.includes(pathname));
  if (!cup) return fail('contest_unavailable', 503);
  if (request.method === 'POST' && env.FORECAST_ENTRY_LIMIT) {
    const key = pathname + ':' + (request.headers.get('CF-Connecting-IP') ?? 'unknown');
    const { success } = await env.FORECAST_ENTRY_LIMIT.limit({ key });
    if (!success) return fail('rate_limited', 429, { 'Retry-After': '60' });
  }
  const response = await cup.fetch(request);
  return request.method === 'HEAD' ? new Response(null, response) : response;
}
