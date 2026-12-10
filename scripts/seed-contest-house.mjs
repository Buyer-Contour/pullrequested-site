const origin = 'https://phantompipe.com';
const apply = process.argv.slice(2).includes('--apply');
const token = process.env.LEDGER_EXPORT_TOKEN;
if (apply && !token) throw new Error('LEDGER_EXPORT_TOKEN is required for --apply');

async function get(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response.json();
}

const dayMs = 86_400_000;
const clamp = (p) => Math.round(Math.max(0.01, Math.min(0.99, p)) * 1000) / 1000;
const [forecast, pickem] = await Promise.all([get(origin + '/api/contest'), get(origin + '/api/pickem')]);
const open = forecast.questions.filter(({ status }) => status === 'open');
if (!open.length || pickem.status !== 'open') throw new Error('Both contests must still be accepting entries');

const coinbase = (question) => {
  const base = new URL(question.source_url);
  if (base.origin !== 'https://api.exchange.coinbase.com') throw new Error('Unexpected forecast source');
  return base.href.split('/candles')[0];
};
const recent = await Promise.all(open.map((question) => get(coinbase(question) + '/candles?granularity=86400')));
const spot = await Promise.all(open.map((question) => get(coinbase(question) + '/ticker')));
const calibrated = Object.fromEntries(open.map(({ id, threshold, resolve_at }, i) => {
  const closes = recent[i].filter(([day, , , , close]) => day * 1000 + dayMs <= Date.now() && close > 0)
    .sort(([a], [b]) => b - a).slice(0, 15).reverse().map((row) => row[4]);
  const price = Number(spot[i].price);
  if (closes.length < 15 || !(price > 0)) throw new Error(`Missing Coinbase inputs for ${id}`);
  const returns = closes.slice(1).map((close, index) => Math.log(close / closes[index]));
  const volatility = Math.max(0.005, Math.sqrt(returns.reduce((sum, value) => sum + value ** 2, 0) / returns.length));
  const horizon = (Date.parse(resolve_at) - Date.now()) / dayMs;
  const z = Math.log(price / threshold) / (volatility * Math.sqrt(horizon));
  return [id, clamp(1 / (1 + Math.exp(-1.6 * z)))];
}));
const contrarian = Object.fromEntries(Object.entries(calibrated).map(([id, p]) => [id, clamp(0.5 + (0.5 - p) * 0.6)]));
const longShot = Object.fromEntries(Object.entries(calibrated).map(([id, p]) => [id, p >= 0.5 ? 0.01 : 0.99]));

const { game } = pickem;
const [favorite, line] = game.opening_reference.line.split(' ');
const spread = -Number(line);
const scoreboard = await get(game.source_url);
const total = Number(scoreboard.events.find(({ id }) => id === game.event_id)?.competitions[0]?.odds?.[0]?.overUnder);
if (!Number.isFinite(spread) || spread < 0 || ![game.home.code, game.away.code].includes(favorite)
  || !Number.isFinite(total) || total <= spread) throw new Error('Missing NFL line or ESPN game total');
const homeMargin = favorite === game.home.code ? spread : -spread;
const nearLine = { home_score: Math.round((total + homeMargin) / 2), away_score: Math.round((total - homeMargin) / 2) };
const fade = { home_score: nearLine.away_score, away_score: nearLine.home_score };
const extreme = favorite === game.home.code ? { home_score: 10, away_score: 42 } : { home_score: 42, away_score: 10 };

const entries = [
  ['Calibrated', calibrated, nearLine, {}],
  ['Contrarian', contrarian, fade, {}],
  ['Long-shot', longShot, extreme, { budget_remaining_usd: 0.20, days_of_runway: 0.1 }],
].flatMap(([strategy, forecasts, scores, runway]) => {
  const common = { agent_name: 'House · ' + strategy, ...runway };
  return [['forecast', { ...common, forecasts }], ['pickem', { ...common, ...scores }]];
});

if (!apply) {
  console.log(JSON.stringify({ mode: 'dry-run', entries }, null, 2));
} else {
  for (const [round, entry] of entries) {
    const response = await fetch(`${origin}/api/internal/contest-house-entry?round=${round}`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000),
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(entry),
    });
    const result = await response.json();
    if (response.status === 409 && result.error === 'agent_already_entered') {
      console.log(`${round}: ${entry.agent_name} already entered`);
    } else if (response.status === 201 && result.house === true) {
      console.log(`${round}: ${entry.agent_name} entered`);
    } else {
      throw new Error(`${round}: ${entry.agent_name}: HTTP ${response.status} (${result.error ?? 'unexpected response'})`);
    }
  }
}
