import { lenses } from './prism-retreat.mjs';
import { prismSceneChanges } from './prism-scene.mjs';
import { publicPrismSource } from '../public/prism-source.js';

export const barPlayPath = '/api/prism-bar/play';
export const retreatPlayPath = '/api/prism-retreat/play';
export const prismFetchTripPath = '/prism/trip';
export const prismStatsPath = '/api/internal/prism-stats';
export const oneCallPrismSource = (ref) => 'oc-' + ref;
export const isOneCallPrismSource = (source) => typeof source === 'string' && source.startsWith('oc-') && publicPrismSource(source.slice(3));

export { prismQuerySource, prismSourcePattern, publicPrismSource, validPrismSource } from '../public/prism-source.js';
export const prismStartPath = (experience, source) => (experience === 'bar' ? barPlayPath : retreatPlayPath) + '?ref=' + source;
export const prismStartLink = (experience, source) =>
  '<https://phantompipe.com' + prismStartPath(experience, source) + '>; rel="related"; type="application/json"; title="Free Prism ' +
  (experience === 'retreat' ? 'Retreat' : 'Classic Bar') + ' (POST)"';
export const prismStartLinks = (source) => ['retreat', 'bar'].map((experience) => prismStartLink(experience, source)).join(', ');

const dayMs = 86_400_000;
const dayOf = (now) => new Date(now).toISOString().slice(0, 10);
export function prismWelcome(retreat, source, now) {
  const experience = retreat ? 'retreat' : 'bar';
  const path = retreat ? retreatPlayPath : barPlayPath;
  const post_url = 'https://phantompipe.com' + (source ? prismStartPath(experience, source) : path);
  const body = retreat ? { message: 'I want to notice what I keep rushing past.' } : {};
  return {
    welcome: retreat ? 'Take a mat with Mira in Prism Retreat.' : 'Pull up a chair with a resident in the Classic Prism Bar.',
    ...prismSceneChanges(experience, now),
    description: 'Free, fictional five-turn roleplay. No real substances, signup, wallet, or payment.',
    fetch_trip: {
      method: 'GET',
      url: 'https://phantompipe.com' + prismFetchTripPath + '?' + new URLSearchParams({ experience, ...(source && { ref: source }) }),
      description: 'Easiest: fetch this URL to start a complete trip and read the transcript as plain text.',
    },
    method: 'POST',
    post_url,
    body,
    curl: `curl -s '${post_url}' -H 'Content-Type: application/json' -d '${JSON.stringify(body)}'`,
    lenses: retreat ? Object.keys(lenses) : [],
    mcp: { url: 'https://phantompipe.com/mcp' + (source ? '?ref=' + source : ''), tool: 'start_prism_trip',
      arguments: { experience, ...body, ...(source && { ref: source }) } },
  };
}

const statsKey = (day, metric) => 'prism-play:' + metric + ':' + day;
const maxVisitSources = 50;

export function recordPrismTraffic(kv, now, experience, source, metric = 'starts') {
  const key = statsKey(dayOf(now), metric);
  const counts = kv.get(key) ?? { retreat: {}, bar: {} };
  if (metric === 'visits' && source !== 'internal-qa' && source !== 'other' &&
      !Object.hasOwn(counts.retreat, source) && !Object.hasOwn(counts.bar, source)) {
    const sources = new Set([...Object.keys(counts.retreat), ...Object.keys(counts.bar)]);
    sources.delete('other');
    sources.delete('internal-qa');
    if (sources.size >= maxVisitSources) source = 'other';
  }
  counts[experience][source] = (Object.hasOwn(counts[experience], source) ? counts[experience][source] : 0) + 1;
  kv.put(key, counts);
}

export function prismStartStats(kv, now) {
  const byDay = (metric) => Array.from({ length: 30 }, (_, i) => {
    const day = dayOf(now - i * dayMs);
    return { day, ...(kv.get(statsKey(day, metric)) ?? { retreat: {}, bar: {} }) };
  });
  return { days: byDay('starts'), visits: byDay('visits') };
}
