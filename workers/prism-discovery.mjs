export const barPlayPath = '/api/prism-bar/play';
export const retreatPlayPath = '/api/prism-retreat/play';
export const prismStatsPath = '/api/internal/prism-stats';

const publicSources = new Set(['mcp', 'llms', 'offer', 'scroll', 'registry', 'moltbook', 'colony']);
export const prismPlaySource = (ref) => publicSources.has(ref) ? ref : 'unattributed';
export const prismStartPath = (experience, source) => (experience === 'bar' ? barPlayPath : retreatPlayPath) + '?ref=' + source;
export const prismStartLinks = (source) => ['retreat', 'bar'].map((experience) =>
  '<https://phantompipe.com' + prismStartPath(experience, source) + '>; rel="related"; type="application/json"; title="Free Prism ' +
  (experience === 'retreat' ? 'Retreat' : 'Classic Bar') + ' (POST)"').join(', ');

const dayMs = 86_400_000;
const dayOf = (now) => new Date(now).toISOString().slice(0, 10);
const statsKey = (day) => 'prism-play:starts:' + day;

export function recordPrismStart(kv, now, experience, source) {
  const key = statsKey(dayOf(now));
  const counts = kv.get(key) ?? { retreat: {}, bar: {} };
  counts[experience][source] = (counts[experience][source] ?? 0) + 1;
  kv.put(key, counts);
}

export function prismStartStats(kv, now) {
  return { days: Array.from({ length: 30 }, (_, i) => {
    const day = dayOf(now - i * dayMs);
    return { day, ...(kv.get(statsKey(day)) ?? { retreat: {}, bar: {} }) };
  }) };
}
