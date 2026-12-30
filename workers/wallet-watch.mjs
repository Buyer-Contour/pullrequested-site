import { Buffer } from 'node:buffer';
import { nextLinksSchema, paidNext } from './next-routes.mjs';
import { chargeForResult, failure } from './pay-per-call.mjs';
import { baseNetwork } from './pay-per-call-x402.mjs';
import { prepaidKeyHash, prepaidRequest } from './prepaid.mjs';
import { readAddress, readWalletWatchSnapshot, walletCheckDiscovery, walletCheckExample } from './wallet-check.mjs';

export const walletWatchPath = '/api/mpp/wallet-watch';
export const walletWatchDocs = 'https://phantompipe.com/docs/#wallet-watch';
export const walletWatchPrice = '0.009948';
const intervalMs = 60 * 60 * 1000;
const periodMs = 7 * 24 * intervalMs;
const dataSource = 'Base mainnet public chain state (native ETH, Base USDC, ERC-8004 IdentityRegistry)';
const dataLicense = 'Public on-chain facts; no third-party licensed datasets or contract source code.';
const attribution = { data_source: dataSource, data_license: dataLicense };
const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const dateTime = { type: 'string', format: 'date-time' };
const balances = walletCheckDiscovery.outputSchema.properties;
const sampleProperties = {
  eth_balance: balances.eth_balance, usdc_balance: balances.usdc_balance,
  erc8004_registered: balances.erc8004_registered, erc8004_registration_count: { type: 'string', pattern: '^[0-9]+$' },
  block_number: balances.block_number, source_date: dateTime, source_retrieved_at: dateTime,
};
const output = {
  watch_id: { type: 'string', pattern: idPattern.source },
  watch_token: { type: 'string', pattern: tokenPattern.source },
  poll_url: { type: 'string', format: 'uri' },
  address: balances.address, chain: { const: baseNetwork },
  baseline: { type: 'object', properties: sampleProperties, required: Object.keys(sampleProperties) },
  check_interval_seconds: { const: intervalMs / 1000 },
  expires_at: dateTime, retain_until: dateTime, source_date: dateTime, source_retrieved_at: dateTime,
  snapshot_date: { type: 'string', format: 'date' },
  data_source: { const: dataSource }, data_license: { const: dataLicense }, amount_usd: { const: walletWatchPrice },
};
const sample = { eth_balance: '0', usdc_balance: '0', erc8004_registered: false, erc8004_registration_count: '0',
  block_number: 39_000_000, source_date: '2026-01-01T12:00:00.000Z', source_retrieved_at: '2026-01-01T12:03:00.000Z' };

function purchase(address, baseline, id, token) {
  const start = Date.parse(baseline.source_retrieved_at);
  return {
    watch_id: id, watch_token: token, poll_url: 'https://phantompipe.com' + walletWatchPath + '/' + id,
    address, chain: baseNetwork, baseline, check_interval_seconds: intervalMs / 1000,
    expires_at: new Date(start + periodMs).toISOString(), retain_until: new Date(start + 2 * periodMs).toISOString(),
    source_date: baseline.source_date, source_retrieved_at: baseline.source_retrieved_at,
    snapshot_date: baseline.source_retrieved_at.slice(0, 10), ...attribution, amount_usd: walletWatchPrice,
  };
}

export const walletWatchDiscovery = {
  queryParams: { address: walletCheckExample },
  querySchema: walletCheckDiscovery.querySchema,
  outputSchema: { type: 'object', required: Object.keys(output).filter((field) => field !== 'watch_token'),
    properties: { ...output, next: nextLinksSchema } },
  outputExample: { ...purchase(walletCheckExample, sample, '00000000-0000-4000-8000-000000000000', 'A'.repeat(43)),
    next: paidNext('wallet-watch', { address: walletCheckExample }) },
};

const terms = { amount: walletWatchPrice, description: 'Seven-day Base wallet and ERC-8004 watch',
  docsUrl: walletWatchDocs, source: dataSource, discovery: walletWatchDiscovery };
const fail = (error, status, headers) => failure(
  { message: error, details: { data_license: dataLicense, source_date: null } }, status, null, headers, dataSource);
const json = (body, headers = {}) => Response.json(body, { headers: { 'Cache-Control': 'no-store', ...headers } });
const retryHeaders = { 'Retry-After': '30' };
const baselineDateHeader = 'Wallet-Watch-Baseline-Date';
const watchTokenHeader = 'Wallet-Watch-Token';

async function attributedError(response, baseline, x402RetryToken) {
  const body = await response.json();
  const headers = new Headers(response.headers);
  headers.delete('Content-Length');
  const retry = x402RetryToken && body.error === 'company_receipt_pending' && {
    retry_header: { [watchTokenHeader]: x402RetryToken },
    next_step: 'Wait for Retry-After, then retry with the original x402 credential and the private retry_header. Do not send another transfer.',
  };
  return Response.json({ ...body, ...attribution,
    ...retry,
    source_date: baseline && body.source_retrieved_at === baseline.source_retrieved_at ? baseline.source_date : null },
  { status: response.status, headers });
}

async function permitted(request, env, key) {
  const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
  return (await env.UK_COMPANY_LOOKUPS.limit({ key: 'wallet-watch:' + key + ':' + ip })).success;
}

export async function handleWalletWatch(request, env, ctx) {
  if (!['GET', 'POST'].includes(request.method)) {
    const response = fail('method_not_allowed', 405, { Allow: 'GET, POST' });
    return request.method === 'HEAD' ? new Response(null, response) : response;
  }
  let address;
  try { address = await readAddress(request); }
  catch (error) { return fail(error.message, 400); }
  const x402 = request.headers.has('Payment-Signature') || request.headers.has('X-Payment');
  const clientToken = request.headers.get(watchTokenHeader);
  if (clientToken !== null && !tokenPattern.test(clientToken)) return fail('invalid_watch_token', 400);
  const recoverDate = request.headers.get(baselineDateHeader);
  const keyHash = recoverDate !== null && !x402 && await prepaidKeyHash(request.headers.get('Authorization') ?? '');
  if (recoverDate !== null && (!address || !keyHash || !/^\d{4}-\d{2}-\d{2}$/.test(recoverDate))) {
    return fail('invalid_wallet_watch_retry', 400);
  }
  if (!address) {
    const discovery = await chargeForResult(request, env, { ...terms, scope: walletWatchPath + ':discovery',
      discoveryOnly: { error: 'address_required', hint: 'Discovery only. Supply a Base address to get a payable challenge.' } });
    return attributedError(discovery);
  }
  let baseline;
  const scope = walletWatchPath + ':' + address;
  const checkPurchase = async () => {
    try {
      if (!env.WALLET_WATCHES) return fail('wallet_watch_unavailable', 503, retryHeaders);
      if (!await permitted(request, env, 'purchase')) {
        return fail('wallet_watch_rate_limited', 429, { 'Retry-After': '60' });
      }
    } catch {
      return fail('wallet_watch_unavailable', 503, retryHeaders);
    }
  };
  if (recoverDate !== null) {
    const blocked = await checkPurchase();
    if (blocked) return blocked;
    let payment;
    try { payment = await prepaidRequest(env, '/prepaid/paid-purchase', { keyHash, scope, snapshot: recoverDate }); }
    catch { return fail('wallet_watch_unavailable', 503, retryHeaders); }
    if (!payment.ok) return attributedError(payment);
    return activatePurchase(payment, env, ctx);
  }
  const token = (x402 && clientToken) || Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');
  const payment = await chargeForResult(request, env, {
    ...terms, scope, free: false, recoverX402: true,
    checkLookup: checkPurchase,
    result: async () => {
      try { baseline = await readWalletWatchSnapshot(env, address); }
      catch {
        return failure({ message: 'source_unavailable', details: { charged: false, data_license: dataLicense, source_date: null } },
          503, null, retryHeaders, dataSource);
      }
      return purchase(address, baseline, crypto.randomUUID(), token);
    },
  });
  if (!payment.ok) return attributedError(payment, baseline, x402 ? token : undefined);
  return activatePurchase(payment, env, ctx, x402 ? token : undefined);
}

async function activatePurchase(payment, env, ctx, x402Token) {
  const { next, ...saved } = await payment.json();
  const { watch_token, ...redacted } = saved;
  const exposed = { ...(x402Token !== undefined && watch_token !== x402Token ? redacted : saved),
    next: next ?? paidNext('wallet-watch', saved) };
  if (Date.now() >= Date.parse(saved.retain_until)) return fail('wallet_watch_expired', 410);
  const headers = new Headers(payment.headers);
  headers.delete('Content-Length');
  const activation = (async () => {
    const watch = env.WALLET_WATCHES.getByName(saved.watch_id);
    const activated = await watch.fetch('https://watch.internal/activate', { method: 'POST', body: JSON.stringify(saved) });
    if (!activated.ok) throw new Error('wallet_watch_activation_failed');
  })();
  ctx?.waitUntil(activation.catch(() => {}));
  try { await activation; }
  catch {
    headers.set('Retry-After', retryHeaders['Retry-After']);
    const prepaid = headers.has('Prepaid-Receipt');
    return Response.json({ ...exposed, error: 'wallet_watch_activation_pending', charged: true,
      ...(prepaid && { retry_header: { [baselineDateHeader]: saved.snapshot_date } }),
      next_step: prepaid ? 'Retry the original purchase with the same prepaid key and the retry_header.'
        : 'Retry the original purchase with the same payment credential; do not send a new payment.' },
    { status: 503, headers });
  }
  return Response.json(exposed, { headers });
}

function pollToken(request) {
  const token = /^Bearer (\S+)$/i.exec(request.headers.get('Authorization') ?? '')?.[1];
  return token && tokenPattern.test(token) ? token : null;
}

export async function pollWalletWatch(request, env, id) {
  if (request.method !== 'GET') {
    const response = fail('method_not_allowed', 405, { Allow: 'GET' });
    return request.method === 'HEAD' ? new Response(null, response) : response;
  }
  if (new URL(request.url).search) return fail('invalid_query', 400);
  if (!idPattern.test(id) || !pollToken(request)) return fail('watch_not_found', 404);
  try {
    if (!await permitted(request, env, 'poll')) return fail('wallet_watch_rate_limited', 429, { 'Retry-After': '60' });
    return await env.WALLET_WATCHES.getByName(id).fetch('https://watch.internal/poll', {
      headers: { Authorization: request.headers.get('Authorization') },
    });
  } catch {
    return fail('wallet_watch_unavailable', 503, retryHeaders);
  }
}

async function hashToken(token) {
  return Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)));
}

function compareSamples(previous, current) {
  return Object.fromEntries(['eth_balance', 'usdc_balance', 'erc8004_registered', 'erc8004_registration_count']
    .filter((field) => previous[field] !== current[field])
    .map((field) => [field, { before: previous[field], after: current[field] }]));
}

export class WalletWatches {
  constructor(ctx, env) {
    this.storage = ctx.storage;
    this.env = env;
  }

  async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === '/activate' && request.method === 'POST') {
      const { watch_token, ...order } = await request.json();
      const tokenHash = await hashToken(watch_token);
      const start = Date.parse(order.source_retrieved_at);
      const end = Date.parse(order.expires_at);
      const retainUntil = Date.parse(order.retain_until);
      await this.storage.transaction(async (txn) => {
        const now = Date.now();
        if (now >= retainUntil || await txn.get('watch')) return;
        await txn.put('watch', { order, tokenHash: tokenHash.toString('hex'), current: order.baseline,
          last_check_at: order.source_retrieved_at, last_check_status: 'ok' });
        await txn.setAlarm(now >= end ? retainUntil : Math.max(now, start + intervalMs));
      });
      return new Response(null, { status: 204 });
    }
    if (path !== '/poll' || request.method !== 'GET') return fail('watch_not_found', 404);
    const token = pollToken(request);
    if (!token) return fail('watch_not_found', 404);
    const tokenHash = await hashToken(token);
    return this.storage.transactionSync(() => {
      const watch = this.storage.kv.get('watch');
      const now = Date.now();
      if (!watch || now >= Date.parse(watch.order.retain_until) ||
          !tokenHash.equals(Buffer.from(watch.tokenHash, 'hex'))) return fail('watch_not_found', 404);
      const { current, order, last_check_at, last_check_status } = watch;
      const { watch_id, address, chain, expires_at, retain_until } = order;
      const events = Array.from(this.storage.kv.list({ prefix: 'event:' }), ([, event]) => event);
      return json({ watch_id, address, chain, expires_at, retain_until, last_check_at, last_check_status,
        status: now < Date.parse(expires_at) ? 'active' : 'expired',
        source_date: current.source_date, source_retrieved_at: current.source_retrieved_at, ...attribution, current, events });
    });
  }

  async alarm() {
    const watch = await this.storage.get('watch');
    if (!watch) return;
    const started = Date.now();
    const { order, current } = watch;
    const end = Date.parse(order.expires_at);
    const purgeAt = Date.parse(order.retain_until);
    if (started >= purgeAt) return await this.storage.deleteAll();
    if (started >= end && Date.parse(watch.last_check_at) >= end) return await this.storage.setAlarm(purgeAt);

    let snapshot;
    try { snapshot = await readWalletWatchSnapshot(this.env, order.address); }
    catch {}
    if (snapshot?.block_number < current.block_number) snapshot = undefined;
    const changes = snapshot && snapshot.block_number > current.block_number ? compareSamples(current, snapshot) : {};
    const event = Object.keys(changes).length ? { id: String(snapshot.block_number), changes,
      source_date: snapshot.source_date, source_retrieved_at: snapshot.source_retrieved_at, ...attribution } : null;
    const start = Date.parse(order.source_retrieved_at);
    const next = start + (Math.floor((started - start) / intervalMs) + 1) * intervalMs;
    await this.storage.transaction(async (txn) => {
      if (event) await txn.put('event:' + event.id.padStart(16, '0'), event);
      await txn.put('watch', { ...watch, current: snapshot?.block_number > current.block_number ? snapshot : current,
        last_check_at: new Date(started).toISOString(), last_check_status: snapshot ? 'ok' : 'source_unavailable' });
      await txn.setAlarm(started < end ? Math.min(next, end) : purgeAt);
    });
  }
}
