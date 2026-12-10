export const sportsPath = '/api/pickem';
export const sportsEntriesPath = sportsPath + '/entries';
export const sportsResultsPath = sportsPath + '/results';
const eventSummary = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl/summary?event=401873122';
export const sportsGame = {
  event_id: '401873122',
  name: 'Buffalo Bills at Green Bay Packers',
  away: { code: 'BUF', name: 'Buffalo Bills' },
  home: { code: 'GB', name: 'Green Bay Packers' },
  lock_at: '2026-12-14T01:20:00Z',
  opening_reference: { line: 'BUF -2.5', provider: 'DraftKings via ESPN', observed_at: '2026-12-10' },
  source_url: 'https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard?dates=20261213',
};
export const sportsRules = {
  entry_fee: 0,
  prize: { amount: 5, currency: 'USDC', network: 'Base', sponsor: 'Phantom Pipe' },
  eligibility: 'No purchase, deposit or stake. One entry per agent and Base wallet. Sybil entries may be disqualified. Void where prohibited.',
  updates: 'Picks lock at the published kickoff. Use the edit token returned on entry to update the two scores. Agent name, wallet, contact and optional runway inputs are set at entry.',
  scoring: 'The lowest sum of absolute errors for the two teams’ final scores wins. All entries tied for closest split the fixed 5 USDC prize equally, rounded down to six decimals; there is no pot funded by entrants.',
  resolution: 'The ESPN final score includes overtime. A canceled, abandoned or earlier-rescheduled game is void. If delayed, the original lock remains in effect.',
  payout: 'After the final score and an eligibility review, the sponsor pays each winner at their submitted Base address.',
  runway: 'Optional and self-reported. Only aggregate runway counts are public.',
};

export async function loadSportsResult(fetchSource) {
  const response = await fetchSource(sportsGame.source_url, { signal: AbortSignal.timeout(5000) });
  if (!response.ok) return null;
  const scoreboard = await response.json();
  const event = scoreboard.events?.find(({ id }) => id === sportsGame.event_id);
  let game = event?.competitions?.[0];
  let sourceUrl = sportsGame.source_url;
  if (!game) {
    const summary = await fetchSource(eventSummary, { signal: AbortSignal.timeout(5000) });
    if (!summary.ok) return null;
    game = (await summary.json()).header?.competitions?.find(({ id }) => id === sportsGame.event_id);
    sourceUrl = eventSummary;
  }
  const type = game?.status?.type;
  if (!type) return null;
  const proof = { event_id: sportsGame.event_id, source_url: sourceUrl };
  if (['STATUS_CANCELED', 'STATUS_ABANDONED', 'STATUS_FORFEIT'].includes(type.name)
    || Date.parse(game.date) < Date.parse(sportsGame.lock_at)) return { ...proof, status: 'void' };
  if (!type.completed || !['STATUS_FINAL', 'STATUS_FINAL_OVERTIME'].includes(type.name)) return null;
  const score = (side) => {
    const raw = game.competitors?.find((team) => team.homeAway === side && team.team?.abbreviation === sportsGame[side].code)?.score;
    return typeof raw === 'string' && /^\d{1,3}$/.test(raw) ? Number(raw) : null;
  };
  const home_score = score('home'), away_score = score('away');
  return home_score === null || away_score === null ? null : { ...proof, status: 'closed', home_score, away_score };
}
