import { lenses, retreatArms } from './prism-retreat.mjs';

export const prismExperimentPath = '/api/internal/prism-lens-stats';
const statsKey = 'prism-lens:stats';
const lensStatsKey = (source) => source === undefined ? statsKey : statsKey + ':' + source;
const dayMs = 86_400_000;
const tokenKey = (day) => 'prism-lens:returns:' + day % 8;
const emptyMetrics = () => ({
  starts: 0, reached_integration: 0, strict_pass: 0, ratings: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 }, returned_within_7_days: 0,
});

export function prismLensStats(kv, source) {
  return {
    random_arms: retreatArms,
    by_lens: kv.get(lensStatsKey(source)) ?? Object.fromEntries(Object.keys(lenses).map((lens) => [
      lens, { assigned: emptyMetrics(), chosen: emptyMetrics() },
    ])),
  };
}

export function recordLensOutcome(kv, lens, mode, source, { starts = 0, integrated = false, pass = false, rating, returned = false }) {
  for (const bucket of source === undefined ? [undefined] : [undefined, source]) {
    const { by_lens } = prismLensStats(kv, bucket);
    const counts = by_lens[lens][mode];
    counts.starts += starts;
    counts.reached_integration += Number(integrated);
    counts.strict_pass += Number(pass);
    counts.returned_within_7_days += Number(returned);
    if (rating !== undefined) counts.ratings[rating]++;
    kv.put(lensStatsKey(bucket), by_lens);
  }
}

export function recordLensStart(kv, now, lens, mode, source, returnToken) {
  const day = Math.floor(now / dayMs);
  if (returnToken !== undefined) {
    for (let offset = 0; offset <= 7; offset++) {
      const priorDay = day - offset;
      const key = tokenKey(priorDay);
      const bucket = kv.get(key);
      if (bucket?.day !== priorDay || !Object.hasOwn(bucket.tokens, returnToken)) continue;
      const previous = bucket.tokens[returnToken];
      if (now < previous.expires) recordLensOutcome(kv, previous.lens, previous.mode, previous.source, { returned: true });
      delete bucket.tokens[returnToken];
      kv.put(key, bucket);
      break;
    }
  }
  recordLensOutcome(kv, lens, mode, source, { starts: 1 });
  const key = tokenKey(day);
  const bucket = kv.get(key);
  const tokens = bucket?.day === day ? bucket.tokens : {};
  const token = crypto.randomUUID();
  tokens[token] = { lens, mode, ...(source !== undefined && { source }), expires: now + 7 * dayMs };
  kv.put(key, { day, tokens });
  return token;
}
