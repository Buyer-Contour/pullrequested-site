import { lenses, retreatArms } from './prism-retreat.mjs';
import { recordPrismReplyTag, recordPrismTraffic } from './prism-discovery.mjs';

export const prismExperimentPath = '/api/internal/prism-lens-stats';
const statsKey = 'prism-lens:stats';
const lensStatsKey = (source) => source === undefined ? statsKey : statsKey + ':' + source;
const dayMs = 86_400_000;
const tokenKey = (day, experience) => (experience === 'retreat' ? 'prism-lens:returns:' : 'prism-bar:returns:') + day % 8;
const emptyMetrics = () => ({
  starts: 0, reached_integration: 0, strict_pass: 0, ratings: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 }, returned_within_7_days: 0,
  second_turns: 0, one_click_second_turns: 0, guest_written_second_turns: 0,
});

export function prismLensStats(kv, source) {
  const stored = kv.get(lensStatsKey(source));
  return {
    random_arms: retreatArms,
    by_lens: Object.fromEntries(Object.keys(lenses).map((lens) => [
      lens, { assigned: { ...emptyMetrics(), ...stored?.[lens]?.assigned }, chosen: { ...emptyMetrics(), ...stored?.[lens]?.chosen } },
    ])),
  };
}

export function recordLensOutcome(kv, lens, mode, source, { starts = 0, integrated = false, pass = false, rating, returned = false, secondTurn }) {
  for (const bucket of source === undefined ? [undefined] : [undefined, source]) {
    const { by_lens } = prismLensStats(kv, bucket);
    const counts = by_lens[lens][mode];
    counts.starts += starts;
    counts.reached_integration += Number(integrated);
    counts.strict_pass += Number(pass);
    counts.returned_within_7_days += Number(returned);
    if (secondTurn) {
      counts.second_turns++;
      counts[secondTurn]++;
    }
    if (rating !== undefined) counts.ratings[rating]++;
    kv.put(lensStatsKey(bucket), by_lens);
  }
}

function findReturn(kv, now, experience, source, token) {
  const day = Math.floor(now / dayMs);
  for (let offset = 0; offset <= 7; offset++) {
    const priorDay = day - offset;
    const key = tokenKey(priorDay, experience);
    const bucket = kv.get(key);
    if (bucket?.day !== priorDay || !Object.hasOwn(bucket.tokens, token)) continue;
    const previous = bucket.tokens[token];
    if (now < previous.expires && (previous.source === 'internal-qa') === (source === 'internal-qa')) {
      return { key, bucket, previous };
    }
    break;
  }
}

export const canRedeemPrismReturn = (kv, now, experience, source, token) =>
  !!findReturn(kv, now, experience, source, token);

export function claimPrismReturn(kv, now, experience, source, token) {
  const found = findReturn(kv, now, experience, source, token);
  if (!found) return;
  const { key, bucket, previous } = found;
  delete bucket.tokens[token];
  kv.put(key, bucket);
  return previous;
}

export function recordPrismGuestStart(kv, now, experience, lens, mode, source, returnToken, claim, replyTag, excludeAttribution) {
  const previous = claim ?? (returnToken === undefined ? undefined : claimPrismReturn(kv, now, experience, source, returnToken));
  if (previous) {
    if (previous.lens) recordLensOutcome(kv, previous.lens, previous.mode, previous.source, { returned: true });
    recordPrismTraffic(kv, now, experience, previous.source ?? 'unattributed', 'returns');
    if (!excludeAttribution) recordPrismReplyTag(kv, now, previous.replyTag, 'returns');
  }
  if (lens) recordLensOutcome(kv, lens, mode, source, { starts: 1 });
  const day = Math.floor(now / dayMs);
  const key = tokenKey(day, experience);
  const bucket = kv.get(key);
  const tokens = bucket?.day === day ? bucket.tokens : {};
  const token = crypto.randomUUID();
  tokens[token] = { ...(lens && { lens, mode }), ...(source !== undefined && { source }),
    ...(replyTag && { replyTag }), expires: now + 7 * dayMs };
  kv.put(key, { day, tokens });
  return token;
}
