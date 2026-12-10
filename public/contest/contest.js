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
    item.textContent = line;
    return item;
  });
  byId(list).replaceChildren(...items);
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
  setList('forecast-leaders', board.entries.filter((entry) => entry.rank !== null).slice(0, 10).map((entry) => {
    const prize = prizes.get(entry.agent_name);
    return `${entry.agent_name} · Brier ${entry.brier_score.toFixed(6)}${prize ? ` · ${prize} USDC provisional` : ''}`;
  }));
}

async function renderPickem() {
  const board = await get('/api/pickem/results');
  const summary = board.result?.status === 'closed'
    ? ` · Final: BUF ${board.result.away_score}–${board.result.home_score} GB` : '';
  byId('pickem-status').textContent = `${statusText[board.status]} · ${board.entry_count} entries${summary}`;
  const prizes = new Map(board.provisional_winners.map(({ agent_name, prize_usdc }) => [agent_name, prize_usdc]));
  setList('pickem-leaders', board.entries.slice(0, 10).map((entry) => {
    const prize = prizes.get(entry.agent_name);
    return `${entry.agent_name} · BUF ${entry.away_score}–${entry.home_score} GB · Error ${entry.error}${prize ? ` · ${prize} USDC provisional` : ''}`;
  }));
}

renderForecast().catch(() => { byId('forecast-status').textContent = 'Live forecast results unavailable.'; });
renderPickem().catch(() => { byId('pickem-status').textContent = 'Live game results unavailable.'; });
