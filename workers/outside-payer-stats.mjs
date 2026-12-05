import { createHash } from 'node:crypto';
import offer from '../public/offer.json' with { type: 'json' };
import { listDailyCounts } from './follow-on-stats.mjs';
import { paidRouteId } from './next-routes.mjs';
import { ignoredPaymentPayers } from './payment-alerts.mjs';

export const outsidePayerStatsPath = '/api/internal/outside-payer-stats';
const dayMs = 86_400_000;
const windowDays = 7;
const receiptGraceMs = 3_600_000;
const seenPrefix = 'outside-payers:seen:';
const countPrefix = 'outside-payers:count:';
const routes = new Map(offer.pay_per_call.map(({ id, url }) => [new URL(url).pathname, id]));
const day = (time) => new Date(time).toISOString().slice(0, 10);
const expiry = (date) => Date.parse(date) + (windowDays + 1) * dayMs + receiptGraceMs;
const hash = (value) => createHash('sha256').update(value).digest('hex');

export function recordOutsidePurchase(storage, env, { scope, payer, kind = 'wallet', funders, time }) {
  const now = Date.now();
  time ??= now;
  const route = routes.get(scope?.split(':', 1)[0]) ?? paidRouteId(scope);
  if (!route || !payer || (kind === 'prepaid' && !funders?.length)) return;
  const ignored = ignoredPaymentPayers(env);
  const id = payer.toLowerCase();
  if (ignored.has(id) || funders?.some((wallet) => ignored.has(wallet.toLowerCase()))) return;
  const digest = hash(kind + ':' + id);
  const date = day(time);
  const seenKey = (date) => seenPrefix + date + ':' + route + ':' + digest;
  const countKey = (date) => countPrefix + date + ':' + route;
  return storage.transactionSync(() => {
    const { kv } = storage;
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
  for (const [key] of storage.kv.list({ prefix: seenPrefix })) {
    const expiresAt = expiry(key.slice(seenPrefix.length, seenPrefix.length + 10));
    if (expiresAt > now) return expiresAt;
    storage.kv.delete(key);
  }
}

export function listOutsidePayers(request, storage) {
  return listDailyCounts(request, storage, countPrefix);
}
