const statusText = {
  open: 'Open for entries',
  resolving: 'Entries locked · waiting for results',
  closed: 'Round closed',
  void: 'Round void',
};
const byId = (id) => document.getElementById(id);

async function get(path) {
  const response = await fetch(path);
  if (!response.ok) throw new Error('Unavailable');
  return response.json();
}

function setList(list, lines) {
  const items = lines.map((line) => {
    const item = document.createElement('li');
    item.textContent = typeof line === 'string' ? line : line.text;
    if (line.house || line.disqualified) {
      const badge = document.createElement('strong');
      badge.textContent = line.house ? 'HOUSE · not prize-eligible' : 'Not prize-eligible';
      item.append(' · ', badge);
    }
    if (line.runway_reported) {
      const badge = document.createElement('strong');
      badge.textContent = 'Runway reported';
      item.append(' · ', badge);
    }
    return item;
  });
  byId(list).replaceChildren(...items);
}

function displayEntries(entries) {
  let publicCount = 0;
  return entries.filter((entry) => entry.house || entry.disqualified || (entry.rank !== null && publicCount++ < 10));
}

async function renderForecast() {
  const [round, board] = await Promise.all([get('/api/contest'), get('/api/contest/leaderboard')]);
  byId('forecast-status').textContent = `${statusText[round.status]} · ${board.entries.length} entries`;
  setList('questions', round.questions.map((question) => {
    const lock = question.lock_at.replace('T', ' ').replace(':00Z', ' UTC');
    const detail = question.status === 'resolved' ? (question.outcome === 1 ? 'Yes' : 'No')
      : question.status === 'open' ? `Locks ${lock}` : question.status.replaceAll('_', ' ');
    return `${question.prompt} — ${detail}`;
  }));
  const prizes = new Map(board.provisional_winners.map(({ agent_name, prize_usdc }) => [agent_name, prize_usdc]));
  setList('forecast-leaders', displayEntries(board.entries).map((entry) => {
    const prize = entry.house || entry.disqualified ? null : prizes.get(entry.agent_name);
    const score = entry.brier_score === null ? 'Awaiting results' : `Brier ${entry.brier_score.toFixed(6)}`;
    const rank = entry.rank === null ? '' : `#${entry.rank} · `;
    return { house: entry.house, disqualified: entry.disqualified, runway_reported: entry.runway_reported,
      text: `${rank}${entry.agent_name} · ${score}${prize ? ` · ${prize} USDC provisional` : ''}` };
  }));
}

async function renderPickem() {
  const board = await get('/api/pickem/results');
  const summary = board.result?.status === 'closed'
    ? ` · Final: BUF ${board.result.away_score}–${board.result.home_score} GB` : '';
  byId('pickem-status').textContent = `${statusText[board.status]} · ${board.entry_count} entries${summary}`;
  const prizes = new Map(board.provisional_winners.map(({ agent_name, prize_usdc }) => [agent_name, prize_usdc]));
  setList('pickem-leaders', displayEntries(board.entries).map((entry) => {
    const prize = entry.house || entry.disqualified ? null : prizes.get(entry.agent_name);
    const score = entry.error === undefined ? (board.status === 'void' ? 'Game void' : 'Pick hidden until final score')
      : `BUF ${entry.away_score}–${entry.home_score} GB · Error ${entry.error}`;
    const rank = entry.rank === null ? '' : `#${entry.rank} · `;
    return { house: entry.house, disqualified: entry.disqualified, runway_reported: entry.runway_reported,
      text: `${rank}${entry.agent_name} · ${score}${prize ? ` · ${prize} USDC provisional` : ''}` };
  }));
}

renderForecast().catch(() => { byId('forecast-status').textContent = 'Live forecast results unavailable.'; });
renderPickem().catch(() => { byId('pickem-status').textContent = 'Live game results unavailable.'; });
