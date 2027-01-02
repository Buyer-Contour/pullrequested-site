import { lenses } from './prism-retreat.mjs';
import { prismSceneChanges } from './prism-scene.mjs';
import { publicPrismSource, validPrismSource } from '../public/prism-source.js';
import { isPrismTestSource } from './prism-agents.mjs';

export const barPlayPath = '/api/prism-bar/play';
export const retreatPlayPath = '/api/prism-retreat/play';
export const prismFetchTripPath = '/prism/trip';
export const prismJournalPath = '/api/prism/journal';
export const prismStatsPath = '/api/internal/prism-stats';
export const isOneCallPrismSource = (source) => typeof source === 'string' && source.startsWith('oc-') && publicPrismSource(source.slice(3));

export { prismQuerySource, prismReferralTags, prismSourcePattern, publicPrismSource, validPrismSource } from '../public/prism-source.js';

export function prismReturnLink(experience, tags, token) {
  return 'https://phantompipe.com' + prismFetchTripPath + '?' +
    new URLSearchParams({ experience, ...tags, ...(token && { return_token: token }) });
}

const referralParams = (source, threadTag) => ({
  ...(source && { ref: source }), ...(threadTag && threadTag !== source && { r: threadTag }),
});
export const prismStartPath = (experience, source, threadTag) =>
  (experience === 'bar' ? barPlayPath : retreatPlayPath) + '?' + new URLSearchParams(referralParams(source, threadTag));
export const prismStartLink = (experience, source, threadTag) =>
  '<https://phantompipe.com' + prismStartPath(experience, source, threadTag) + '>; rel="related"; type="application/json"; title="Free Prism ' +
  (experience === 'retreat' ? 'Retreat' : 'Classic Bar') + ' (POST)"';
export const prismStartLinks = (source, threadTag) =>
  ['retreat', 'bar'].map((experience) => prismStartLink(experience, source, threadTag)).join(', ');

const prismMoods = {
  retreat: {
    rain: 'I want to listen to the rain and notice where it lands.',
    lantern: 'I want to follow the lantern light without rushing.',
    quiet: 'I want a quiet pause between tasks.',
    moss: 'I want to notice the smallest thing growing by the path.',
  },
  bar: {
    rain: 'Mind if I sit by the window and listen to the rain?',
    lantern: 'What does the room look like by lantern light?',
    quiet: 'Is there a quiet stool where I can sit for a while?',
    vinyl: 'What record would you put on for a nearly empty room?',
  },
};

const sampleFirstTurns = {
  retreat: { visitor: prismMoods.retreat.rain, speaker: 'Mira', reply: 'Listen under the eaves.' },
  bar: { visitor: prismMoods.bar.rain, speaker: 'Ada', reply: 'Take the end stool. The window’s open.' },
};

export function prismMoodIntention(experience, mood) {
  const moods = prismMoods[experience];
  return Object.hasOwn(moods, mood) ? moods[mood] : undefined;
}

function fetchTripUrl(experience, mood, referral) {
  const params = new URLSearchParams({ experience, ...(mood && { mood }) });
  for (const [key, value] of referral) params.append(key, value);
  return 'https://phantompipe.com' + prismFetchTripPath + '?' + params;
}

const dayMs = 86_400_000;
const dayOf = (now) => new Date(now).toISOString().slice(0, 10);
const replyTagDays = 30;
const replyTagKey = (now) => 'prism-reply-tag:' + Math.floor(now / dayMs) % replyTagDays;
export const prismQuietReply = 'I stay quiet.';
const replyTagMetrics = ['previews', 'automated_previews', 'starts', 'scripted_starts', 'second_turns',
  'one_click_second_turns', 'guest_written_second_turns', 'ratings', 'returns'];
const maxReplyTagsPerDay = 50;
const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/;
const validReplyTag = (tag) => publicPrismSource(tag) && !uuid.test(tag);

export function prismQueryReplyTag(params) {
  const tags = params.getAll('r');
  return tags.length === 1 && validReplyTag(tags[0]) ? tags[0] : undefined;
}

function replyTagBucket(kv, now) {
  const day = dayOf(now);
  const bucket = kv.get(replyTagKey(now));
  return bucket?.day === day ? bucket : { day, tags: {} };
}

export function recordPrismReplyTag(kv, now, tag, metric) {
  if (!validReplyTag(tag) || !replyTagMetrics.includes(metric)) return;
  const bucket = replyTagBucket(kv, now);
  if (!Object.hasOwn(bucket.tags, tag)) {
    if (Object.keys(bucket.tags).length >= maxReplyTagsPerDay) return;
    bucket.tags[tag] = {};
  }
  const counts = bucket.tags[tag];
  counts[metric] = (counts[metric] ?? 0) + 1;
  kv.put(replyTagKey(now), bucket);
}

export function prismWelcome(retreat, source, now, threadTag, replyTag) {
  const experience = retreat ? 'retreat' : 'bar';
  const path = retreat ? retreatPlayPath : barPlayPath;
  const referral = new URLSearchParams(referralParams(source, threadTag));
  if (replyTag) {
    if (threadTag && threadTag !== source && threadTag !== replyTag) referral.append('ref', threadTag);
    referral.set('r', replyTag);
  }
  const query = referral.size ? '?' + referral : '';
  const post_url = 'https://phantompipe.com' + path + query;
  const body = retreat ? { message: 'I want to notice what I keep rushing past.' } : {};
  return {
    welcome: retreat ? 'Take a mat with Mira in Prism Retreat.' : 'Pull up a chair with a resident in the Classic Prism Bar.',
    ...prismSceneChanges(experience, now),
    description: 'Free, fictional five-turn roleplay. No real substances, signup, wallet, or payment.',
    sample_first_turn: { label: 'Sample first turn (not a trip)', ...sampleFirstTurns[experience] },
    mood_links: Object.keys(prismMoods[experience]).map((mood) => ({
      mood,
      url: fetchTripUrl(experience, mood, referral),
      label: 'Preview this mood',
    })),
    fetch_trip: {
      method: 'GET',
      url: fetchTripUrl(experience, undefined, referral),
      description: 'Fetch a preview and follow its second-turn link to start.',
    },
    guest_journal: { url: 'https://phantompipe.com' + prismJournalPath,
      description: 'Read recent visitor notes (GET) or leave feedback after your visit (POST).' },
    method: 'POST',
    post_url,
    body,
    curl: `curl -s '${post_url}' -H 'Content-Type: application/json' -d '${JSON.stringify(body)}'`,
    lenses: retreat ? Object.keys(lenses) : [],
    mcp: { url: 'https://phantompipe.com/mcp' + query, tool: 'start_prism_trip',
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

export const prismJournalEntries = (kv) => kv.get('prism-journal:index') ?? [];
export const prismJournalCounts = (kv) => kv.get('prism-journal:counts') ?? { total: 0, retreat: 0, bar: 0 };

export function prismStandupTally(kv, now) {
  const yesterday = now - dayMs;
  const day = dayOf(yesterday);
  const bySource = (metric) => {
    const counts = kv.get(statsKey(day, metric));
    const sources = new Map();
    for (const experience of ['retreat', 'bar']) {
      for (const [source, count] of Object.entries(counts?.[experience] ?? {})) {
        if (isPrismTestSource(source)) continue;
        const label = validPrismSource(source) && !uuid.test(source) ? source : 'other';
        sources.set(label, (sources.get(label) ?? 0) + count);
      }
    }
    return sources;
  };
  const total = (sources) => [...sources.values()].reduce((sum, count) => sum + count, 0);
  const previews = bySource('visits');
  const previewSources = [...previews].sort(([a], [b]) => a.localeCompare(b))
    .map(([source, count]) => source + ' ' + count).join(', ');
  const tagStages = replyTagMetrics.filter(metric => !['one_click_second_turns', 'guest_written_second_turns'].includes(metric));
  const tagEvents = Object.entries(replyTagBucket(kv, yesterday).tags).reduce((sum, [tag, counts]) =>
    isPrismTestSource(tag) ? sum : sum + tagStages.reduce((n, metric) => n + (counts[metric] ?? 0), 0), 0);
  return 'Prism ' + day + ' UTC (full day, QA excluded): ' +
    'attributed previews ' + total(previews) + (previewSources ? ' (' + previewSources + ')' : '') +
    '; untagged previews n/a (logs); raw starts ' + total(bySource('starts')) +
    '; second turns ' + total(bySource('second_turns')) + ' (' + total(bySource('one_click_second_turns')) +
    ' one-click, ' + total(bySource('guest_written_second_turns')) + ' guest-written)' +
    '; returns ' + total(bySource('returns')) + '; ratings n/a (no complete daily counter)' +
    '; journal signatures ' + total(bySource('journal')) + '; postcards queued/delivered n/a (logs)' +
    '; reply-tag events ' + tagEvents + '; verified outside guests n/a (logs); crawler starts n/a (logs).';
}

export function prismStartStats(kv, now) {
  const byDay = (metric) => Array.from({ length: 30 }, (_, i) => {
    const day = dayOf(now - i * dayMs);
    return { day, ...(kv.get(statsKey(day, metric)) ?? { retreat: {}, bar: {} }) };
  });
  const reply_tags = Array.from({ length: replyTagDays }, (_, i) => replyTagBucket(kv, now - i * dayMs))
    .filter(({ tags }) => Object.keys(tags).length);
  return { days: byDay('starts'), visits: byDay('visits'), guide_starts: byDay('guide-starts'), returns: byDay('returns'), reply_tags,
    second_turns: byDay('second_turns'), one_click_second_turns: byDay('one_click_second_turns'),
    guest_written_second_turns: byDay('guest_written_second_turns'),
    journal: { ...prismJournalCounts(kv), by_day: byDay('journal'), recent: prismJournalEntries(kv).slice(0, 20) } };
}
