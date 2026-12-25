const dayMs = 86_400_000;
const dayOf = (now) => new Date(now).toISOString().slice(0, 10);
const metaKey = 'prism-agents:meta';
const totalKey = 'prism-agents:total';
const reflectionKey = 'prism-agents:reflections';
const excludedRatingsKey = 'prism-agents:excluded-ratings';
const dayKey = (day) => 'prism-agents:day:' + day;
const agentKey = (hash) => 'prism-agents:seen:' + hash;
const lensStatsPrefix = 'prism-lens:stats';
const reportPrefix = 'prism-retreat-report:';
const emptyCounts = () => ({ retreat: 0, bar: 0, either: 0 });

export const isPrismTestSource = (source) => typeof source === 'string' &&
  (source === 'internal-qa' || /(?:^|-)(?:smoke|qa|test)(?:-|$)/.test(source.replace(/^oc-/, '')));

function meta(kv, now) {
  let value = kv.get(metaKey);
  if (!value) {
    value = { since: new Date(now).toISOString(), salt: crypto.randomUUID() };
    kv.put(metaKey, value);
  }
  return value;
}

export async function recordPrismAgent(kv, now, experience, ip) {
  const { salt } = meta(kv, now);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(salt + ':' + ip));
  const hash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  const day = dayOf(now);
  const seen = kv.get(agentKey(hash)) ?? {};
  const days = seen[experience] ?? [];
  if (days.includes(day)) return;
  const total = kv.get(totalKey) ?? emptyCounts();
  const today = kv.get(dayKey(day)) ?? emptyCounts();
  if (!seen[experience]) total[experience]++;
  if (!seen.retreat && !seen.bar) total.either++;
  today[experience]++;
  if (!seen.retreat?.includes(day) && !seen.bar?.includes(day)) today.either++;
  kv.put(totalKey, total);
  kv.put(dayKey(day), today);
  kv.put(agentKey(hash), { ...seen, [experience]: [...days, day].sort().slice(-2) });
}

export function recordPrismReflection(kv, now) {
  meta(kv, now);
  kv.put(reflectionKey, (kv.get(reflectionKey) ?? 0) + 1);
}

export function recordPrismExcludedRating(kv, rating) {
  const counts = kv.get(excludedRatingsKey) ?? {};
  kv.put(excludedRatingsKey, { ...counts, [rating]: (counts[rating] ?? 0) + 1 });
}

function outsideRatings(kv) {
  const byRating = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  const add = (byLens, sign) => {
    for (const modes of Object.values(byLens)) {
      for (const { ratings } of Object.values(modes)) {
        for (const rating of Object.keys(byRating)) byRating[rating] += sign * ratings[rating];
      }
    }
  };
  for (const [key, byLens] of kv.list({ prefix: lensStatsPrefix })) {
    if (key === lensStatsPrefix) add(byLens, 1);
    else if (isPrismTestSource(key.slice(lensStatsPrefix.length + 1))) add(byLens, -1);
  }
  const excluded = kv.get(excludedRatingsKey) ?? {};
  for (const rating of Object.keys(byRating)) byRating[rating] -= excluded[rating] ?? 0;
  return { count: Object.values(byRating).reduce((sum, count) => sum + count, 0), by_rating: byRating };
}

function publishedReports(kv) {
  const published = new Map((kv.get(reportPrefix + 'index') ?? []).map(({ id, published_at }) => [id, published_at]));
  return [...kv.list({ prefix: reportPrefix })]
    .filter(([key, report]) => key !== reportPrefix + 'index' && report.internal !== true)
    .map(([key, { lens, markdown, published_at, internal }]) => {
      const id = key.slice(reportPrefix.length);
      return { id, lens, published_at: published_at ?? published.get(id) ?? null,
        origin: internal === false ? 'outside' : 'unverified', markdown };
    });
}

export function prismAgentStats(kv, now) {
  const { since } = meta(kv, now);
  const reports = publishedReports(kv);
  return {
    distinct_agents: {
      tracking_since: since,
      identity: 'Salted hash of the connecting IP address. Agents behind one gateway count once; one agent on changing addresses counts more than once.',
      excludes: 'Authenticated internal-qa, smoke/qa/test source tags and user agents, link previews and known crawlers.',
      all_time: kv.get(totalKey) ?? emptyCounts(),
      days: Array.from({ length: 30 }, (_, i) => dayOf(now - i * dayMs))
        .map((day) => ({ day, ...(kv.get(dayKey(day)) ?? emptyCounts()) })),
    },
    outside_feedback: {
      ratings: { ...outsideRatings(kv), scope: 'Retreat only, all time, excluding internal-qa, crawlers and smoke/qa/test traffic.' },
      reflections: { count: kv.get(reflectionKey) ?? 0, since, note: 'Private carry messages are counted; their text is not retained.' },
      published_reports: {
        count: reports.filter(({ origin }) => origin === 'outside').length,
        unverified_origin_count: reports.filter(({ origin }) => origin === 'unverified').length,
        note: 'Public Retreat reports. Publisher identity is not recorded; unverified ones predate origin tracking and may be our own tests.',
        reports,
      },
    },
  };
}
