import { Buffer } from 'node:buffer';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { bareUrl } from '../lib/x402-probe.mjs';
import { dayMs, inspectProtection, protectionAlert } from './listing-protection-checks.mjs';
import { chargeForResult, failure } from './pay-per-call.mjs';
import { basePayTo } from './pay-per-call-x402.mjs';
import { validatePublicUrl } from './web-read.mjs';

export const protectionPath = '/api/mpp/listing-protection';
export const protectionPrice = '0.006';
export const protectionDocs = 'https://phantompipe.com/docs/#listing-protection';
const source = 'Public payment challenges, CDP Bazaar and Base mainnet';
const interval = dayMs / 4;
const period = 30 * dayMs;
const retainFor = 7 * dayMs;
const tokenHeader = 'Protection-Token';
const retryHeader = 'Protection-Retry-Id';
const statusMessage = {
  pending: 'Benvenuto. The family is getting your first check ready.',
  active: 'The family is keeping an eye on your listing.',
  expired: 'That’s a wrap. Your watch has ended; no dues are owed.',
};
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const walletPattern = /^0[xX][0-9a-fA-F]{40}$/;
const rails = ['x402', 'mpp', 'both'];
const dateTime = { type: 'string', format: 'date-time' };
const example = { url: 'https://phantompipe.com/api/mpp/counterparty-check', wallet: basePayTo.toLowerCase(), rail: 'both' };
const exampleId = '00000000-0000-4000-8000-000000000000';
const digest = (value) => createHash('sha256').update(value).digest();
const asDate = (time) => new Date(time).toISOString();

function order(watch, start, watch_id = crypto.randomUUID(), watch_token = randomBytes(32).toString('base64url')) {
  return {
    ...watch, watch_id, watch_token, poll_url: 'https://phantompipe.com' + protectionPath + '/' + watch_id,
    check_interval_seconds: interval / 1000, expires_at: asDate(start + period),
    retain_until: asDate(start + period + retainFor), amount_usd: protectionPrice,
    data_source: source, source_retrieved_at: asDate(start),
  };
}

const queryProperties = {
  url: { type: 'string', format: 'uri', description: 'Public HTTPS bare GET path you want to monitor. No credentials, query or fragment.' },
  wallet: { type: 'string', pattern: walletPattern.source, not: { pattern: '^0[xX]0+$' }, description: 'Nonzero Base payment recipient address.' },
  rail: { type: 'string', enum: rails, default: 'x402', description: 'Expected challenge(s) on the monitored route.' },
};
const output = {
  ...queryProperties,
  watch_id: { type: 'string', format: 'uuid' }, watch_token: { type: 'string' }, poll_url: { type: 'string', format: 'uri' },
  check_interval_seconds: { const: interval / 1000 }, expires_at: dateTime, retain_until: dateTime,
  amount_usd: { const: protectionPrice }, data_source: { const: source }, source_retrieved_at: dateTime,
};
export const protectionDiscovery = {
  queryParams: example,
  querySchema: { type: 'object', required: ['url', 'wallet'], additionalProperties: false, properties: queryProperties },
  outputSchema: { type: 'object', required: Object.keys(output).filter((field) => field !== 'watch_token'), properties: output },
  outputExample: order(example, Date.parse('2026-12-08T12:00:00Z'), exampleId, 'A'.repeat(43)),
};
export const protectionExampleUrl = 'https://phantompipe.com' + protectionPath + '?' + new URLSearchParams(example);
const terms = { amount: protectionPrice, perPayment: true, allowPrepaid: false, allowCappedPrepaid: true, source,
  description: 'Phantom Pipe Protection: 30-day opt-in payment route, Base wallet and Bazaar watch',
  docsUrl: protectionDocs, discovery: protectionDiscovery };
const fail = (error, status, headers) => failure(error, status, null, headers, source);
const unavailable = () => fail('protection_unavailable', 503, { 'Retry-After': '30' });
const json = (body) => Response.json(body, { headers: { 'Cache-Control': 'no-store' } });

export function parseProtection(input) {
  const { url, wallet, rail = 'x402' } = input;
  if (typeof url !== 'string' || /[?#]/.test(url) || !bareUrl(url) ||
      typeof wallet !== 'string' || !walletPattern.test(wallet) || /^0x0+$/i.test(wallet) || !rails.includes(rail)) return null;
  try { validatePublicUrl(url); } catch { return null; }
  return { url: bareUrl(url), wallet: wallet.toLowerCase(), rail };
}

function noOtherMethod(request) {
  const response = fail('method_not_allowed', 405, { Allow: 'GET' });
  return request.method === 'HEAD' ? new Response(null, response) : response;
}

async function permitted(request, env, action) {
  return (await env.UK_COMPANY_LOOKUPS.limit({
    key: 'listing-protection:' + action + ':' + (request.headers.get('CF-Connecting-IP') ?? 'unknown'),
  })).success;
}

export async function handleProtection(request, env) {
  if (request.method !== 'GET') return noOtherMethod(request);
  const params = new URL(request.url).searchParams;
  if (!params.size) return chargeForResult(request, env, {
    ...terms, scope: protectionPath + ':discovery',
    discoveryOnly: { error: 'watch_inputs_required', hint: 'Discovery only. Supply url and wallet for a payable watch.' },
  });
  const input = Object.fromEntries(params);
  const watch = params.size === Object.keys(input).length && Object.keys(input).every((key) => Object.hasOwn(queryProperties, key))
    ? parseProtection(input) : null;
  if (!watch) return fail('invalid_watch_inputs', 400);
  const x402 = request.headers.has('Payment-Signature') || request.headers.has('X-Payment');
  const suppliedToken = request.headers.get(tokenHeader);
  if (suppliedToken !== null && (!x402 || !tokenPattern.test(suppliedToken))) return fail('invalid_protection_token', 400);
  const retryId = request.headers.get(retryHeader);
  if (retryId !== null && (x402 || !/^Bearer /i.test(request.headers.get('Authorization') ?? '') || !idPattern.test(retryId))) {
    return fail('invalid_protection_retry', 400);
  }
  try {
    if (!env.LISTING_PROTECTION) return unavailable();
    if ((x402 || request.headers.has('Authorization')) && !await permitted(request, env, 'buy')) {
      return fail('protection_rate_limited', 429, { 'Retry-After': '60' });
    }
    const draft = order(watch, Date.now(), undefined, suppliedToken ?? undefined);
    const paid = await chargeForResult(request, env, {
      ...terms, scope: protectionPath + ':' + digest(JSON.stringify(watch)).toString('hex'), result: draft,
      prepaidRetry: { id: draft.watch_id, originalId: retryId },
    });
    if (!paid.ok) {
      if (x402 && paid.status === 503) {
        const detail = await paid.clone().json();
        if (detail.error === 'company_receipt_pending') {
          const headers = new Headers(paid.headers);
          headers.set(tokenHeader, draft.watch_token);
          return new Response(paid.body, { status: paid.status, statusText: paid.statusText, headers });
        }
      }
      return paid;
    }
    const saved = await paid.json();
    const { watch_token, ...rest } = saved;
    const ownsToken = !x402 || timingSafeEqual(digest(draft.watch_token), digest(watch_token));
    const headers = new Headers(paid.headers);
    headers.delete('Content-Length');
    if (Date.now() >= Date.parse(rest.retain_until)) return fail('protection_expired', 410);
    try {
      const activated = await env.LISTING_PROTECTION.getByName(rest.watch_id).fetch('https://protection.internal/activate', {
        method: 'POST', body: JSON.stringify(saved),
      });
      if (!activated.ok) throw new Error('activation_failed');
    } catch {
      headers.set('Retry-After', '30');
      if (x402 && ownsToken) headers.set(tokenHeader, watch_token);
      const prepaid = headers.has('Prepaid-Receipt');
      if (prepaid) headers.set(retryHeader, rest.watch_id);
      return Response.json({ ...rest, error: 'protection_activation_pending', charged: true,
        next_step: prepaid
          ? 'Retry the same URL with the original prepaid key and the Protection-Retry-Id response header. Do not pay again.'
          : 'Retry the same purchase with the original payment credential and any Protection-Token response header. Do not pay again.',
      }, { status: 503, headers });
    }
    return Response.json(ownsToken ? saved : rest, { headers });
  } catch {
    return unavailable();
  }
}

function pollToken(request) {
  const token = /^Bearer (\S+)$/i.exec(request.headers.get('Authorization') ?? '')?.[1];
  return tokenPattern.test(token ?? '') ? token : null;
}

export async function pollProtection(request, env, id) {
  if (request.method !== 'GET') return noOtherMethod(request);
  if (!idPattern.test(id) || new URL(request.url).search || !pollToken(request)) return fail('watch_not_found', 404);
  try {
    if (!await permitted(request, env, 'poll')) return fail('protection_rate_limited', 429, { 'Retry-After': '60' });
    return await env.LISTING_PROTECTION.getByName(id).fetch('https://protection.internal/poll', {
      headers: { Authorization: request.headers.get('Authorization') },
    });
  } catch {
    return unavailable();
  }
}

export class ProtectionWatches {
  constructor(ctx, { inspect = inspectProtection } = {}) {
    this.storage = ctx.storage;
    this.inspect = inspect;
  }

  async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === '/activate' && request.method === 'POST') {
      const { watch_token, ...order } = await request.json();
      return this.storage.transaction(async (txn) => {
        const now = Date.now();
        const purgeAt = Date.parse(order.retain_until);
        if (now >= purgeAt) return fail('protection_expired', 410);
        if (!await txn.get('watch')) {
          await txn.put('watch', { order, tokenHash: digest(watch_token).toString('hex'), current: null, alerts: [] });
          await txn.setAlarm(now < Date.parse(order.expires_at) ? now : purgeAt);
        }
        return new Response(null, { status: 204 });
      });
    }
    const token = pollToken(request);
    if (request.method !== 'GET' || path !== '/poll' || !token) return fail('watch_not_found', 404);
    const watch = await this.storage.get('watch');
    const now = Date.now();
    if (!watch || now >= Date.parse(watch.order.retain_until) ||
        !timingSafeEqual(digest(token), Buffer.from(watch.tokenHash, 'hex'))) return fail('watch_not_found', 404);
    const status = now >= Date.parse(watch.order.expires_at) ? 'expired' : watch.current ? 'active' : 'pending';
    return json({ ...watch.order, current: watch.current, alerts: watch.alerts, status, status_message: statusMessage[status] });
  }

  async alarm() {
    const watch = await this.storage.get('watch');
    if (!watch) return;
    const now = Date.now();
    const { order } = watch;
    const purgeAt = Date.parse(order.retain_until);
    const expiresAt = Date.parse(order.expires_at);
    if (now >= purgeAt) return await this.storage.deleteAll();
    if (now >= expiresAt) return await this.storage.setAlarm(purgeAt);
    const current = await this.inspect(order, { now });
    const alert = protectionAlert(watch.current, current);
    const alerts = alert ? [...watch.alerts, alert] : watch.alerts;
    await this.storage.transaction(async (txn) => {
      await txn.put('watch', { ...watch, current, alerts });
      await txn.setAlarm(Math.min(now + interval, expiresAt));
    });
  }
}
