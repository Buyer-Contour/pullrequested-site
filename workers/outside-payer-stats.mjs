import { createHash } from 'node:crypto';
import { hasInternalPayer, internalPaymentPayers } from '../lib/payments/internal-payers.mjs';
import offer from '../public/offer.json' with { type: 'json' };
import { isDocsExample } from './docs-example-queries.mjs';
import { listDailyCounts } from './follow-on-stats.mjs';
import { paidRouteId } from './next-routes.mjs';
import { classifyPayer } from './payer-classifications.mjs';
import { likelySamplerWallets } from './payer-bursts.mjs';
import { operatorForPayer } from './payer-funding.mjs';

export const outsidePayerStatsPath = '/api/internal/outside-payer-stats';
export const outsidePaidCallTotalPath = '/outside-paid-call-total';
export const lastVerifiedPaidDeliveryPath = '/last-verified-paid-delivery';
const deliveryKey = 'outside-payers:last-verified-delivery';
const dayMs = 86_400_000;
const windowDays = 7;
const receiptGraceMs = 3_600_000;
const seenPrefix = 'outside-payers:seen:';
const countPrefix = 'outside-payers:count:';
const callPrefix = 'outside-payers:call:';
const callPageSize = 100;
const sweepThreshold = 5;
const routes = new Map(offer.pay_per_call.map(({ id, url }) => [new URL(url).pathname, id]));
const day = (time) => new Date(time).toISOString().slice(0, 10);
const expiry = (date) => Date.parse(date) + (windowDays + 1) * dayMs + receiptGraceMs;
const hash = (value) => createHash('sha256').update(value).digest('hex');

function verifiedDelivery(call, internal) {
  return call.outside && !call.buyer_id && !hasInternalPayer(internal, walletsFor(call)) &&
    (!call.rail || ['x402', 'mpp'].includes(call.rail)) && /^0x[0-9a-f]{64}$/i.test(call.tx) &&
    !isDocsExample(call);
}

function latestVerifiedDelivery(kv, internal) {
  const saved = kv.get(deliveryKey);
  if (saved && verifiedDelivery(saved, internal)) return saved;
  let latest;
  for (const [, call] of kv.list({ prefix: callPrefix })) {
    if (verifiedDelivery(call, internal) && (!latest || call.ts > latest.ts)) latest = call;
  }
  if (latest) kv.put(deliveryKey, latest);
  return latest;
}

export function lastVerifiedPaidDelivery(storage, env) {
  return { last_verified_paid_delivery_at: latestVerifiedDelivery(storage.kv, internalPaymentPayers(env))?.ts ?? null };
}

function normalizedQuery(route, scope) {
  const query = scope.slice(scope.indexOf(':') + 1);
  if (route === 'uk-new-companies') return query.split(':since:', 1)[0];
  if (route === 'sanctions-check' && query.startsWith('{')) return JSON.parse(query).address ?? query;
  const address = /^(?:address:)?(0x[0-9a-f]{40})$/i.exec(query);
  return address ? address[1].toLowerCase() : query;
}

export function recordOutsidePurchase(storage, env, { scope, payer, kind = 'wallet', funders, debitWallets, time, transaction, docsExample, referralTag, rail }) {
  const now = Date.now();
  time ??= now;
  const route = routes.get(scope?.split(':', 1)[0]) ?? paidRouteId(scope);
  if (!route || !payer) return;
  const internal = internalPaymentPayers(env);
  const id = payer.toLowerCase();
  const wallets = kind === 'prepaid' ? (funders ?? []).map((wallet) => wallet.toLowerCase()) : [id];
  const outside = wallets.length > 0 && !internal.has(id) && !hasInternalPayer(internal, wallets);
  const digest = hash(kind + ':' + id);
  const ts = new Date(time).toISOString();
  const date = ts.slice(0, 10);
  const seenKey = (date) => seenPrefix + date + ':' + route + ':' + digest;
  const countKey = (date) => countPrefix + date + ':' + route;
  const changePoll = route === 'uk-new-companies' && scope.includes(':since:');
  return storage.transactionSync(() => {
    const { kv } = storage;
    const call = {
      route, payer: wallets.length === 1 ? wallets[0] : null,
      ...(kind === 'prepaid' && { buyer_id: id, funding_wallets: wallets }),
      ...(debitWallets && { debit_wallets: debitWallets }),
      query_hash: hash(normalizedQuery(route, scope)),
      ts, outside, ...(transaction && { tx: transaction }), ...(rail && { rail }), ...(docsExample && { docs_example: true }),
      ...(changePoll && { change_poll: true }), ...(referralTag && { referral_tag: referralTag }),
    };
    kv.put(callPrefix + date + ':' + ts.slice(11) + ':' + crypto.randomUUID(), call);
    if (verifiedDelivery(call, internal)) {
      const previous = latestVerifiedDelivery(kv, internal);
      if (!previous || ts > previous.ts) kv.put(deliveryKey, call);
    }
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

export function expireOutsidePayers(storage, env, now = Date.now()) {
  let next;
  let deliveryBackfilled = false;
  for (const prefix of [seenPrefix, callPrefix]) {
    for (const [key] of storage.kv.list({ prefix })) {
      const expiresAt = expiry(key.slice(prefix.length, prefix.length + 10));
      if (expiresAt > now) {
        next = Math.min(next ?? expiresAt, expiresAt);
        break;
      }
      if (prefix === callPrefix && !deliveryBackfilled) {
        latestVerifiedDelivery(storage.kv, internalPaymentPayers(env));
        deliveryBackfilled = true;
      }
      storage.kv.delete(key);
    }
  }
  return next;
}

function walletsFor({ payer, funding_wallets }) {
  return funding_wallets ?? (payer ? [payer] : []);
}

function removeInternalCalls(dailyCalls, counts, internal, kv) {
  const histories = new Map();
  const affected = new Set();
  for (const calls of dailyCalls.values()) {
    for (const [key, call] of calls) {
      if (!call.outside) continue;
      const identity = JSON.stringify([call.route, call.buyer_id ? 'prepaid' : 'wallet', call.buyer_id ?? call.payer]);
      if (!histories.has(identity)) histories.set(identity, []);
      histories.get(identity).push(call);
      if (!hasInternalPayer(internal, walletsFor(call))) continue;
      calls.set(key, { ...call, outside: false });
      affected.add(identity);
    }
  }
  const tallies = new Map(counts.map((count) => [count.day + ':' + count.route, count]));
  for (const identity of affected) {
    const history = histories.get(identity);
    const first = history[0];
    const digest = hash(first.buyer_id ? 'prepaid:' + first.buyer_id : 'wallet:' + first.payer);
    const seen = kv.get(seenPrefix + first.ts.slice(0, 10) + ':' + first.route + ':' + digest);
    const firstWasRepeat = seen?.first === Date.parse(first.ts) && seen.firstRepeat;
    for (const direction of [-1, 1]) {
      let previous;
      let previousDay;
      let repeatedOnDay = false;
      for (const call of history) {
        if (direction === 1 && hasInternalPayer(internal, walletsFor(call))) continue;
        const date = call.ts.slice(0, 10);
        const time = Date.parse(call.ts);
        const repeat = call === first ? firstWasRepeat : previous !== undefined && time - previous <= windowDays * dayMs;
        const count = tallies.get(date + ':' + call.route);
        if (date !== previousDay) repeatedOnDay = false;
        if (count) {
          count.paid_calls += direction;
          if (date !== previousDay) count.outside_payers += direction;
          if (repeat) {
            count.repeat_calls += direction;
            if (!repeatedOnDay) count.repeat_payers += direction;
          }
        }
        repeatedOnDay ||= repeat;
        previous = time;
        previousDay = date;
      }
    }
  }
  return counts.filter(({ paid_calls }) => paid_calls > 0);
}

function operatorStats(dailyCalls, counts, from) {
  const operators = new Map();
  let attributed = 0;
  for (const [date, calls] of dailyCalls) {
    if (date < from) continue;
    for (const call of calls.values()) {
      if (!call.outside) continue;
      const wallets = new Set((call.debit_wallets ?? walletsFor(call)).map((wallet) => wallet.toLowerCase()));
      const identities = [...wallets].map(operatorForPayer);
      const keys = identities.map(({ operator_id, funding_source }) =>
        funding_source === 'exchange' ? 'exchange:' + operator_id : operator_id);
      if (new Set(keys).size !== 1) continue;
      const key = keys[0];
      if (!operators.has(key)) {
        operators.set(key, { ...identities[0], member_wallets: new Set(), paid_calls: 0 });
      }
      const operator = operators.get(key);
      for (const wallet of wallets) operator.member_wallets.add(wallet);
      operator.paid_calls++;
      attributed++;
    }
  }
  const paid_calls = counts.reduce((total, row) => total + row.paid_calls, 0);
  return {
    outside_operators: operators.size,
    paid_calls,
    unattributed_paid_calls: paid_calls - attributed,
    operators: [...operators.values()].sort((a, b) => a.operator_id.localeCompare(b.operator_id))
      .map((operator) => ({ ...operator, member_wallets: [...operator.member_wallets].sort() })),
  };
}

function classificationsFor(call) {
  return walletsFor(call).flatMap((address) => {
    const match = classifyPayer(address);
    return match ? [{ address, ...match }] : [];
  });
}

function classifiedCounts(dailyCalls, counts) {
  const countsByDay = Map.groupBy(counts, ({ day }) => day);
  return [...countsByDay].flatMap(([date, dailyCounts]) => {
    const rows = new Map(dailyCounts.map(({ route }) => [route, {
      classified: { paid_calls: 0, payers: new Set() }, unlisted: { paid_calls: 0, payers: new Set() },
    }]));
    for (const call of dailyCalls.get(date).values()) {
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
  });
}

async function readDailyCalls(storage, from, through) {
  const first = Date.parse(from) - windowDays * dayMs;
  const last = Date.parse(through);
  return new Map(await Promise.all(Array.from({ length: (last - first) / dayMs + 1 }, (_, index) => {
    const date = day(first + index * dayMs);
    return storage.list({ prefix: callPrefix + date + ':' }).then((calls) => [date, calls]);
  })));
}

function sweepWallets(dailyCalls, from) {
  const routesByWallet = new Map();
  for (const [date, calls] of dailyCalls) {
    if (date < from) continue;
    for (const call of calls.values()) {
      for (const wallet of walletsFor(call)) {
        if (!routesByWallet.has(wallet)) routesByWallet.set(wallet, new Set());
        routesByWallet.get(wallet).add(call.route);
      }
    }
  }
  return new Set([...routesByWallet].filter(([, routes]) => routes.size >= sweepThreshold).map(([wallet]) => wallet));
}

function annotateCall(call, sweeps, bursts) {
  const { rail, ...publicCall } = call;
  const payer_classifications = classificationsFor(call);
  const sweep = walletsFor(call).some((wallet) => sweeps.has(wallet));
  const docs_example = isDocsExample(call);
  const burst = walletsFor(call).some((wallet) => bursts.has(wallet));
  const possible_buyer = call.outside && !sweep && !burst && !docs_example && !payer_classifications.length;
  return { ...publicCall, payer_classifications, sweep, ...(sweep && { sweep_reason: 'paid_5_distinct_routes' }),
    ...(burst && { burst, likely_sampler: true }), docs_example, possible_buyer };
}

function possibleBuyerCounts(dailyCalls, counts, from, sweeps, bursts) {
  const rows = new Map(counts.map(({ day, route }) => [day + ':' + route, { payers: new Set(), repeaters: new Set(), calls: 0, repeats: 0 }]));
  const lastPayment = new Map();
  const wallets = new Set();
  let paid_calls = 0;
  let repeat_calls = 0;
  for (const [date, calls] of dailyCalls) {
    for (const call of calls.values()) {
      if (!annotateCall(call, sweeps, bursts).possible_buyer) continue;
      const payer = call.buyer_id ?? call.payer;
      const identity = JSON.stringify([call.route, payer]);
      const time = Date.parse(call.ts);
      const previous = lastPayment.get(identity);
      const repeated = previous !== undefined && time - previous <= windowDays * dayMs;
      lastPayment.set(identity, time);
      if (date < from) continue;
      const row = rows.get(date + ':' + call.route);
      if (!row) continue;
      for (const wallet of walletsFor(call)) wallets.add(wallet);
      paid_calls++;
      row.calls++;
      row.payers.add(payer);
      if (repeated) {
        repeat_calls++;
        row.repeats++;
        row.repeaters.add(payer);
      }
    }
  }
  return {
    counts: counts.map((count) => {
      const row = rows.get(count.day + ':' + count.route);
      return { ...count, possible_buyer_payers: row.payers.size, possible_buyer_calls: row.calls,
        possible_buyer_repeat_payers: row.repeaters.size, possible_buyer_repeat_calls: row.repeats };
    }),
    possible_buyers: { wallets: wallets.size, paid_calls, repeat_calls },
  };
}

export function outsidePaidCallTotal(storage, env, now = Date.now()) {
  const start = countPrefix + day(now - (windowDays - 1) * dayMs) + ':';
  const end = countPrefix + day(now + dayMs) + ':';
  let paid_calls = 0;
  for (const [, count] of storage.kv.list({ start, end })) paid_calls += count.paid_calls;
  const internal = internalPaymentPayers(env);
  for (const [, call] of storage.kv.list({ start: callPrefix + start.slice(countPrefix.length),
    end: callPrefix + end.slice(countPrefix.length) })) {
    if (call.outside && hasInternalPayer(internal, walletsFor(call))) paid_calls--;
  }
  return { through: day(now), paid_calls };
}

export async function listOutsidePayers(request, storage, env) {
  const response = await listDailyCounts(request, storage, countPrefix);
  if (!response.ok) return response;
  const params = new URL(request.url).searchParams;
  const counts = await response.json();
  const headers = { 'Cache-Control': 'no-store' };
  const includeCalls = params.get('include') === 'calls';
  const cursor = params.get('cursor');
  const startAfter = !includeCalls || cursor === null ? undefined : Buffer.from(cursor, 'base64url').toString('utf8');
  const cursorDay = startAfter?.slice(callPrefix.length, callPrefix.length + 10);
  if (startAfter !== undefined && (!startAfter.startsWith(callPrefix) || cursorDay < counts.from ||
      cursorDay > counts.through || Buffer.from(startAfter).toString('base64url') !== cursor)) {
    return Response.json({ error: 'invalid_cursor' }, { status: 400, headers });
  }
  const dailyCalls = await readDailyCalls(storage, counts.from, counts.through);
  const internal = internalPaymentPayers(env);
  counts.counts = removeInternalCalls(dailyCalls, counts.counts, internal, storage.kv);
  const sweeps = sweepWallets(dailyCalls, counts.from);
  const reportWallets = new Set();
  const noBursts = new Set();
  for (const [date, entries] of dailyCalls) {
    if (date < counts.from) continue;
    for (const call of entries.values()) {
      if (annotateCall(call, sweeps, noBursts).possible_buyer) {
        for (const wallet of walletsFor(call)) reportWallets.add(wallet);
      }
    }
  }
  const firstBaseCalls = new Map();
  if (reportWallets.size) {
    for (const [, call] of storage.kv.list({ prefix: callPrefix })) {
      if (!reportWallets.has(call.payer) || firstBaseCalls.has(call.payer) || !call.outside || call.buyer_id ||
          hasInternalPayer(internal, walletsFor(call)) || (call.rail && call.rail !== 'x402') ||
          !/^0x[0-9a-f]{64}$/i.test(call.tx) || call.ts.slice(0, 10) > counts.through) continue;
      firstBaseCalls.set(call.payer, call);
      if (firstBaseCalls.size === reportWallets.size) break;
    }
  }
  const bursts = await likelySamplerWallets(firstBaseCalls.values(), env);
  const stats = { ...counts, classified_counts: classifiedCounts(dailyCalls, counts.counts),
    ...possibleBuyerCounts(dailyCalls, counts.counts, counts.from, sweeps, bursts),
    operator_stats: operatorStats(dailyCalls, counts.counts, counts.from) };
  if (!includeCalls) return Response.json(stats, { headers });
  const page = [];
  for (const [date, entries] of dailyCalls) {
    if (date < counts.from || (cursorDay && date < cursorDay)) continue;
    for (const entry of entries) {
      if (startAfter && entry[0] <= startAfter) continue;
      page.push(entry);
      if (page.length > callPageSize) break;
    }
    if (page.length > callPageSize) break;
  }
  const calls = page.slice(0, callPageSize).map(([, call]) => annotateCall(call, sweeps, bursts));
  const next_cursor = page.length > callPageSize ? Buffer.from(page[callPageSize - 1][0]).toString('base64url') : null;
  return Response.json({ ...stats, calls, next_cursor }, { headers });
}
