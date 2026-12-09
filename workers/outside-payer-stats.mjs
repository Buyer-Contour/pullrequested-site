import { createHash } from 'node:crypto';
import offer from '../public/offer.json' with { type: 'json' };
import { listDailyCounts } from './follow-on-stats.mjs';
import { paidRouteId } from './next-routes.mjs';
import { ignoredPaymentPayers } from './payment-alerts.mjs';
import { classifyPayer } from './payer-classifications.mjs';

export const outsidePayerStatsPath = '/api/internal/outside-payer-stats';
const dayMs = 86_400_000;
const windowDays = 7;
const receiptGraceMs = 3_600_000;
const seenPrefix = 'outside-payers:seen:';
const countPrefix = 'outside-payers:count:';
const callPrefix = 'outside-payers:call:';
const callPageSize = 100;
const routes = new Map(offer.pay_per_call.map(({ id, url }) => [new URL(url).pathname, id]));
const day = (time) => new Date(time).toISOString().slice(0, 10);
const expiry = (date) => Date.parse(date) + (windowDays + 1) * dayMs + receiptGraceMs;
const hash = (value) => createHash('sha256').update(value).digest('hex');

function normalizedQuery(route, scope) {
  const query = scope.slice(scope.indexOf(':') + 1);
  if (route === 'uk-new-companies') return query.split(':since:', 1)[0];
  if (route === 'sanctions-check' && query.startsWith('{')) return JSON.parse(query).address ?? query;
  const address = /^(?:address:)?(0x[0-9a-f]{40})$/i.exec(query);
  return address ? address[1].toLowerCase() : query;
}

export function recordOutsidePurchase(storage, env, { scope, payer, kind = 'wallet', funders, time, transaction }) {
  const now = Date.now();
  time ??= now;
  const route = routes.get(scope?.split(':', 1)[0]) ?? paidRouteId(scope);
  if (!route || !payer) return;
  const ignored = ignoredPaymentPayers(env);
  const id = payer.toLowerCase();
  const wallets = kind === 'prepaid' ? (funders ?? []).map((wallet) => wallet.toLowerCase()) : [id];
  const outside = wallets.length > 0 && !ignored.has(id) && !wallets.some((wallet) => ignored.has(wallet));
  const digest = hash(kind + ':' + id);
  const ts = new Date(time).toISOString();
  const date = ts.slice(0, 10);
  const seenKey = (date) => seenPrefix + date + ':' + route + ':' + digest;
  const countKey = (date) => countPrefix + date + ':' + route;
  return storage.transactionSync(() => {
    const { kv } = storage;
    kv.put(callPrefix + date + ':' + ts.slice(11) + ':' + crypto.randomUUID(), {
      route, payer: wallets.length === 1 ? wallets[0] : null,
      ...(kind === 'prepaid' && { buyer_id: id, funding_wallets: wallets }),
      query_hash: hash(normalizedQuery(route, scope)),
      ts, outside, ...(transaction && { tx: transaction }),
    });
    if (!outside) return expiry(date);
    const today = kv.get(seenKey(date));
    const recent = (previous) => previous && previous.last <= time && time - previous.last <= windowDays * dayMs;
    let repeat = Boolean(today && today.first <= time);
    for (let offset = 1; !repeat && offset <= windowDays; offset++) {
      repeat = Boolean(recent(kv.get(seenKey(day(time - offset * dayMs)))));
    }
    const count = kv.get(countKey(date)) ?? { day: date, route, outside_payers: 0, paid_calls: 0, repeat_payers: 0, repeat_calls: 0 };
    if (!today) count.outside_payers++;
    count.paid_calls++;
    const beforeFirst = !today || time < today.first;
    const newRepeats = Number(repeat) + Number(Boolean(today && beforeFirst && !today.firstRepeat));
    if (newRepeats) {
      count.repeat_calls += newRepeats;
      if (!today?.repeat) count.repeat_payers++;
    }
    kv.put(seenKey(date), {
      first: beforeFirst ? time : today.first, firstRepeat: beforeFirst ? repeat : today.firstRepeat,
      last: Math.max(today?.last ?? time, time), repeat: Boolean(newRepeats || today?.repeat),
    });
    kv.put(countKey(date), count);

    // A late receipt can also turn the next settled call into a repeat.
    if (!today || time >= today.last) {
      const currentDay = day(now);
      for (let offset = 1; offset <= windowDays; offset++) {
        const nextDate = day(time + offset * dayMs);
        if (nextDate > currentDay) break;
        const next = kv.get(seenKey(nextDate));
        if (!next) continue;
        if (!next.firstRepeat && next.first - time <= windowDays * dayMs) {
          const nextCount = kv.get(countKey(nextDate));
          nextCount.repeat_calls++;
          if (!next.repeat) nextCount.repeat_payers++;
          kv.put(countKey(nextDate), nextCount);
          kv.put(seenKey(nextDate), { ...next, firstRepeat: true, repeat: true });
        }
        break;
      }
    }
    return expiry(date);
  });
}

export function expireOutsidePayers(storage, now = Date.now()) {
  let next;
  for (const prefix of [seenPrefix, callPrefix]) {
    for (const [key] of storage.kv.list({ prefix })) {
      const expiresAt = expiry(key.slice(prefix.length, prefix.length + 10));
      if (expiresAt > now) {
        next = Math.min(next ?? expiresAt, expiresAt);
        break;
      }
      storage.kv.delete(key);
    }
  }
  return next;
}

function classificationsFor({ payer, funding_wallets }) {
  return (funding_wallets ?? (payer ? [payer] : [])).flatMap((address) => {
    const match = classifyPayer(address);
    return match ? [{ address, ...match }] : [];
  });
}

async function classifiedCounts(storage, counts) {
  const countsByDay = Map.groupBy(counts, ({ day }) => day);
  const split = await Promise.all([...countsByDay].map(async ([date, dailyCounts]) => {
    const rows = new Map(dailyCounts.map(({ route }) => [route, {
      classified: { paid_calls: 0, payers: new Set() }, unlisted: { paid_calls: 0, payers: new Set() },
    }]));
    for (const call of (await storage.list({ prefix: callPrefix + date + ':' })).values()) {
      if (!call.outside || !rows.has(call.route)) continue;
      const group = classificationsFor(call).length ? 'classified' : 'unlisted';
      const row = rows.get(call.route)[group];
      row.paid_calls++;
      row.payers.add(call.buyer_id ?? call.payer);
    }
    return dailyCounts.map(({ day, route, paid_calls }) => {
      const { classified, unlisted } = rows.get(route);
      return { day, route,
        classified_paid_calls: classified.paid_calls, unlisted_paid_calls: unlisted.paid_calls,
        classified_payers: classified.payers.size, unlisted_payers: unlisted.payers.size,
        unclassifiable_paid_calls: paid_calls - classified.paid_calls - unlisted.paid_calls,
      };
    });
  }));
  return split.flat();
}

export async function listOutsidePayers(request, storage) {
  const response = await listDailyCounts(request, storage, countPrefix);
  if (!response.ok) return response;
  const params = new URL(request.url).searchParams;
  const counts = await response.json();
  const headers = { 'Cache-Control': 'no-store' };
  if (params.get('include') !== 'calls') {
    return Response.json({ ...counts, classified_counts: await classifiedCounts(storage, counts.counts) }, { headers });
  }
  const cursor = params.get('cursor');
  const startAfter = cursor === null ? undefined : Buffer.from(cursor, 'base64url').toString('utf8');
  const cursorDay = startAfter?.slice(callPrefix.length, callPrefix.length + 10);
  if (startAfter !== undefined && (!startAfter.startsWith(callPrefix) || cursorDay < counts.from ||
      cursorDay > counts.through || Buffer.from(startAfter).toString('base64url') !== cursor)) {
    return Response.json({ error: 'invalid_cursor' }, { status: 400, headers });
  }
  const page = [];
  for (let time = Date.parse(counts.from); time <= Date.parse(counts.through) && page.length <= callPageSize; time += dayMs) {
    if (cursorDay && day(time) < cursorDay) continue;
    page.push(...await storage.list({ prefix: callPrefix + day(time) + ':',
      startAfter: day(time) === cursorDay ? startAfter : undefined, limit: callPageSize + 1 - page.length }));
  }
  const calls = page.slice(0, callPageSize).map(([, call]) => ({ ...call, payer_classifications: classificationsFor(call) }));
  const next_cursor = page.length > callPageSize ? Buffer.from(page[callPageSize - 1][0]).toString('base64url') : null;
  return Response.json({ ...counts, classified_counts: await classifiedCounts(storage, counts.counts), calls, next_cursor }, { headers });
}
