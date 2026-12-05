import { createHash } from 'node:crypto';
import { paidRouteId } from './next-routes.mjs';

export const followOnStatsPath = '/api/internal/follow-on-stats';
export const legacyFollowOnPath = '/record-legacy-follow-on';
const dayMs = 86_400_000;
const lastPrefix = 'follow-on:last:';
const countPrefix = 'follow-on:count:';
const hash = (value) => createHash('sha256').update(value).digest('hex');
const utcDate = (time) => new Date(time).toISOString().slice(0, 10);

export function recordFollowOn(storage, { scope, payer, kind = 'wallet', time = Date.now(), receipt }) {
  const route = paidRouteId(scope);
  if (!route || !payer) return;
  const key = lastPrefix + hash(kind + ':' + payer.toLowerCase());
  const seenKey = receipt && 'follow-on:legacy-receipt:' + hash(receipt);
  try {
    return storage.transactionSync(() => {
      const { kv } = storage;
      if (seenKey && kv.get(seenKey)) return 'duplicate';
      const previous = kv.get(key);
      if (previous && time < previous.time) {
        if (seenKey) kv.put(seenKey, true);
        return;
      }
      if (previous && previous.route !== route && time - previous.time <= dayMs) {
        const day = utcDate(time);
        const counter = countPrefix + day + ':' + previous.route + ':' + route;
        const count = (kv.get(counter)?.count ?? 0) + 1;
        kv.put(counter, { day, from: previous.route, to: route, count });
      }
      kv.put(key, { route, time });
      if (seenKey) kv.put(seenKey, true);
    });
  } catch {
    console.warn('Follow-on purchase counter unavailable');
  }
}

function parseDay(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
  const time = Date.parse(value);
  return Number.isFinite(time) && utcDate(time) === value ? time : NaN;
}

export function listFollowOns(request, storage, now) {
  return listDailyCounts(request, storage, countPrefix, now);
}

export async function listDailyCounts(request, storage, prefix, now = Date.now()) {
  const headers = { 'Cache-Control': 'no-store' };
  const params = new URL(request.url).searchParams;
  const today = utcDate(now);
  const through = params.get('through') ?? today;
  const last = parseDay(through);
  const from = params.get('from') ?? (Number.isFinite(last) ? utcDate(last - 6 * dayMs) : '');
  const first = parseDay(from);
  if (!Number.isFinite(first) || !Number.isFinite(last) || first > last || last - first >= 31 * dayMs || through > today) {
    return Response.json({ error: 'invalid_date_range' }, { status: 400, headers });
  }
  const days = Array.from({ length: (last - first) / dayMs + 1 }, (_, index) => utcDate(first + index * dayMs));
  const tallies = await Promise.all(days.map((day) => storage.list({ prefix: prefix + day + ':' })));
  return Response.json({ from, through, counts: tallies.flatMap((tally) => [...tally.values()]) }, { headers });
}
