import { Challenge, Credential, Receipt } from 'mppx';
import { Mppx, tempo } from 'mppx/server';
import { mppConfig, tempoOusd } from '../lib/payments/mpp.mjs';
import { paymentStores } from './payment-state.mjs';
import { companyPaymentHash, companyTempoPull, confirmedCompanyPayment, confirmedCompanyPaymentDetails } from './uk-company-payment.mjs';
import { CompaniesHouseThrottle, companiesPath, companiesPrice, companiesSource, parseCompanyQuery, searchCompanies } from './uk-company-query.mjs';
import { baseSettlement, parseX402, x402Offer, x402Response } from './uk-company-x402.mjs';

const challengeMs = 5 * 60_000;
const snapshotMs = 15 * 60_000;
const lookupCacheMs = 2 * 60_000;
const upstreamRequestsPerMinute = 80;
const json = (body, status = 200, headers = {}) => Response.json(body, {
  status,
  headers: { 'Cache-Control': 'no-store', ...headers },
});

function failure(error, status, sourceAt = null, headers) {
  return json({ ...(typeof error === 'string' ? { error } : { error: error.message, ...error.details }),
    data_source: companiesSource, source_retrieved_at: sourceAt }, status, headers);
}

async function paymentError(response, sourceAt, advertise = false, x402) {
  const headers = new Headers(response.headers);
  headers.delete('Content-Length');
  if (!advertise) headers.delete('WWW-Authenticate');
  headers.set('Cache-Control', 'no-store');
  headers.set('Content-Type', 'application/problem+json');
  let data = {};
  try { data = await response.json(); } catch {}
  if (x402) headers.set('Payment-Required', x402.header);
  return new Response(JSON.stringify({ ...data, ...x402?.legacy, data_source: companiesSource, source_retrieved_at: sourceAt }), {
    status: response.status, headers,
  });
}

function createPayment(env, pullOnly = false) {
  const config = mppConfig(env);
  if (!config || !env.UK_COMPANY_RESULTS || !env.COMPANIES_HOUSE_API_KEY) throw new Error('Missing company lookup configuration');
  const state = env.PAYMENTS_STATE.getByName(config.testnet ? 'companies-mpp-moderato' : 'companies-mpp-tempo');
  return {
    config,
    payment: Mppx.create({
      realm: 'phantompipe.com',
      secretKey: config.secretKey,
      methods: [tempo.charge({
        recipient: config.recipient, testnet: config.testnet, currencies: [tempoOusd],
        ...(pullOnly && { supportedModes: ['pull'] }),
        machineTokenEnabled: false, store: paymentStores(state).mpp,
      })],
    }),
  };
}

function settle(env, input) {
  return env.UK_COMPANY_RESULTS.getByName('company-payment-ledger').fetch('https://results.internal/settle', {
    method: 'POST', body: JSON.stringify(input),
  });
}

async function fingerprint(authorization) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(authorization));
  return Buffer.from(hash).toString('hex');
}

export async function handleUkCompanies(request, env) {
  if (request.method !== 'GET') {
    const response = failure('method_not_allowed', 405, null, { Allow: 'GET' });
    return request.method === 'HEAD' ? new Response(null, response) : response;
  }
  let query;
  try {
    query = parseCompanyQuery(new URL(request.url).searchParams);
  } catch (error) {
    return failure(error, 400);
  }

  const scope = companiesPath + ':' + JSON.stringify(query);
  const authorization = request.headers.get('Authorization');
  const legacyX402 = request.headers.get('X-Payment');
  const modernX402 = request.headers.get('Payment-Signature');
  let sourceAt = null;
  try {
    const x402Enabled = !!env.BASE_SETTLER_PRIVATE_KEY;
    const { config, payment } = createPayment(env, x402Enabled);
    const baseProof = legacyX402 !== null || modernX402 !== null;
    if ((legacyX402 !== null && modernX402 !== null) || (authorization !== null && baseProof)) {
      return failure('use_one_payment_credential', 400);
    }
    const terms = { amount: companiesPrice, scope, description: 'UK new companies lookup' };
    if (authorization !== null) {
      let credential;
      try {
        credential = Credential.deserialize(authorization);
        if (!/^[\w-]{43}$/.test(credential.challenge.id) ||
          !Challenge.verify(credential.challenge, { secretKey: config.secretKey })) throw new Error();
      } catch {
        return failure('invalid_payment_credential', 400);
      }
      const { challenge } = credential;
      const snapshot = env.UK_COMPANY_RESULTS.getByName(challenge.id);
      sourceAt = challenge.meta?.source_retrieved_at ?? null;
      const saved = await snapshot.fetch('https://results.internal/');
      if (!saved.ok) return failure('company_lookup_expired', 410, sourceAt);
      const { scope: savedScope, result, receipt, credentialHash } = await saved.json();
      sourceAt = result.source_retrieved_at;
      if (savedScope !== scope) return failure('payment_query_mismatch', 400, sourceAt);
      if (challenge.request.methodDetails?.supportedModes?.join(',') === 'pull') {
        const proof = await companyTempoPull(credential, config);
        if (!proof) return failure('invalid_payment_credential', 400, sourceAt);
        return await settle(env, { scope, result, proof, authorization, url: request.url });
      }
      const hash = await fingerprint(authorization);
      if (x402Enabled) {
        if (receipt && credentialHash !== hash) return failure('payment_replayed', 409, sourceAt);
        const transaction = await companyPaymentHash(credential, config);
        if (!transaction) return failure('invalid_payment_credential', 400, sourceAt);
        if (receipt || credential.payload.type === 'hash' || credentialHash === hash ||
            Date.parse(challenge.expires) <= Date.now()) {
          const confirmed = await confirmedCompanyPaymentDetails(credential, transaction, config);
          if (confirmed) return await settle(env, { scope, result, proof: { payer: confirmed.payer, hash: transaction },
            recordedReceipt: confirmed.receipt });
          if (receipt || credential.payload.type === 'hash' || Date.parse(challenge.expires) <= Date.now()) {
            return failure('company_payment_expired', 410, sourceAt);
          }
        }
        const proof = await companyTempoPull(credential, config);
        if (!proof) return failure('invalid_payment_credential', 400, sourceAt);
        return await settle(env, { scope, result, proof, authorization, url: request.url, legacy: true });
      }
      if (receipt) {
        if (credentialHash !== hash) return failure('payment_replayed', 409, sourceAt);
        return json(result, 200, { 'Payment-Receipt': receipt });
      }
      const transaction = await companyPaymentHash(credential, config);
      if (!transaction) return failure('invalid_payment_credential', 400, sourceAt);
      const claimed = await snapshot.fetch('https://results.internal/', { method: 'PATCH', body: hash });
      if (claimed.status === 409) return failure('payment_replayed', 409, sourceAt);
      if (!claimed.ok) return failure('company_lookup_expired', 410, sourceAt);
      const deadline = Date.parse(challenge.expires);
      let header = credentialHash === hash || deadline <= Date.now()
        ? await confirmedCompanyPayment(credential, transaction, config)
        : null;
      if (!header && deadline > Date.now()) {
        const paid = await payment.charge({ ...terms, meta: { source_retrieved_at: sourceAt } })(request);
        if (paid.status !== 402) header = (await paid.withReceipt(json(result))).headers.get('Payment-Receipt');
        else if (deadline > Date.now()) return paymentError(paid.challenge, sourceAt);
        else header = await confirmedCompanyPayment(credential, transaction, config);
      }
      if (!header) return failure('company_payment_expired', 410, sourceAt);
      const written = await snapshot.fetch('https://results.internal/', {
        method: 'PUT', body: JSON.stringify({ receipt: header, credentialHash: hash }),
      });
      if (!written.ok) return failure('company_receipt_pending', 503, sourceAt);
      return json(result, 200, { 'Payment-Receipt': header });
    }

    const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
    if (!(await env.UK_COMPANY_LOOKUPS.limit({ key: ip })).success) {
      return failure('company_lookup_rate_limited', 429, null, { 'Retry-After': '60' });
    }
    const now = Date.now();
    const cache = env.UK_COMPANY_RESULTS.getByName('cache:' + new Date(now).toISOString().slice(0, 10) + ':' + scope);
    const cached = await cache.fetch('https://results.internal/');
    let result = cached.ok ? (await cached.json()).result : null;
    if (!result) {
      const quota = env.UK_COMPANY_RESULTS.getByName('companies-house-quota');
      sourceAt = new Date(now).toISOString();
      try {
        result = await searchCompanies(query, env.COMPANIES_HOUSE_API_KEY, now, async () =>
          (await quota.fetch('https://results.internal/quota', { method: 'POST' })).ok);
      } catch (error) {
        if (error instanceof CompaniesHouseThrottle) {
          return failure('companies_house_throttled', 503, sourceAt, { 'Retry-After': '60' });
        }
        return failure('companies_house_unavailable', 502, sourceAt);
      }
      await cache.fetch('https://results.internal/cache', { method: 'POST', body: JSON.stringify({ result }) });
    }
    sourceAt = result.source_retrieved_at;
    if (result.companies.length === 0 && !baseProof) return json(result);
    if (baseProof) {
      if (!x402Enabled) return result.companies.length === 0 ? json(result) : failure('base_settlement_unavailable', 503, sourceAt);
      const version = legacyX402 !== null ? 1 : 2;
      const proof = await parseX402(legacyX402 ?? modernX402, version);
      if (!proof) return result.companies.length === 0 ? json(result) : failure('invalid_x402_credential', 400, sourceAt);
      return await settle(env, { scope, result, proof, version });
    }
    const challenge = await payment.charge({
      ...terms, meta: { source_retrieved_at: sourceAt }, expires: new Date(Date.now() + challengeMs),
    })(request);
    const { id } = Challenge.fromResponse(challenge.challenge);
    const saved = await env.UK_COMPANY_RESULTS.getByName(id).fetch('https://results.internal/', {
      method: 'POST', body: JSON.stringify({ scope, result }),
    });
    if (!saved.ok) return failure('company_lookup_unavailable', 503, sourceAt);
    return paymentError(challenge.challenge, sourceAt, true, x402Enabled ? x402Offer(request.url) : undefined);
  } catch {
    return failure('company_lookup_unavailable', 503, sourceAt);
  }
}

export class UkCompanyResults {
  constructor(ctx, env) {
    this.storage = ctx.storage;
    this.env = env;
    this.paymentQueue = Promise.resolve();
  }

  baseRail() {
    return baseSettlement(this.env);
  }

  async fetch(request) {
    const path = new URL(request.url).pathname;
    if (request.method === 'POST' && path === '/settle') {
      const input = await request.json();
      const next = this.paymentQueue.then(() => this.settlePayment(input));
      this.paymentQueue = next.catch(() => {});
      return next;
    }
    if (request.method === 'POST' && path === '/quota') {
      const minute = Math.floor(Date.now() / 60_000);
      const previous = this.storage.kv.get('quota');
      const used = previous?.minute === minute ? previous.used : 0;
      if (used >= upstreamRequestsPerMinute) return new Response(null, { status: 429 });
      this.storage.kv.put('quota', { minute, used: used + 1 });
      return new Response(null, { status: 204 });
    }
    if (request.method === 'POST') {
      const snapshot = await request.json();
      const expiresAt = Date.now() + (path === '/cache' ? lookupCacheMs : snapshotMs);
      await this.storage.setAlarm(expiresAt);
      this.storage.kv.put('result', { ...snapshot, expiresAt });
      return new Response(null, { status: 204 });
    }
    const payment = request.method === 'PUT' ? await request.json() : null;
    const hash = request.method === 'PATCH' ? await request.text() : null;
    const snapshot = this.storage.kv.get('result');
    if (!snapshot || snapshot.expiresAt <= Date.now()) return new Response(null, { status: 404 });
    if (hash) {
      if (snapshot.credentialHash && snapshot.credentialHash !== hash) return new Response(null, { status: 409 });
      if (!snapshot.credentialHash) this.storage.kv.put('result', { ...snapshot, credentialHash: hash });
      return new Response(null, { status: 204 });
    }
    if (payment) {
      this.storage.kv.put('result', { ...snapshot, ...payment });
      return new Response(null, { status: 204 });
    }
    return json(snapshot);
  }

  async confirmBaseAttempt(rail, key, saved, recovering = false) {
    let settlement = await rail.confirm({ ...saved.proof, ...saved }, recovering);
    let retriedNonce = false;
    while (settlement.status === 'retry_provider' || settlement.status === 'retry_nonce') {
      if (settlement.status === 'retry_provider') {
        const used = await rail.repin(saved.proof);
        if (used === null) return { status: 'pending' };
        if (used) {
          settlement = { status: 'pending', authorizationUsed: true };
          break;
        }
      } else {
        if (retriedNonce) return { status: 'pending' };
        retriedNonce = true;
      }
      const transaction = await rail.prepare(saved.proof, settlement.minimumNonce);
      if (BigInt(saved.fromBlock) < BigInt(transaction.fromBlock)) transaction.fromBlock = saved.fromBlock;
      saved = { ...saved, ...transaction };
      this.storage.kv.put(key, saved);
      settlement = await rail.confirm({ ...saved.proof, ...saved });
    }
    if (settlement.authorizationUsed && !saved.authorizationUsed) {
      this.storage.kv.put(key, { ...saved, authorizationUsed: true });
    }
    return settlement;
  }

  async settlePayment(input) {
    const { scope, result, proof, version, authorization, url, recordedReceipt, legacy } = input;
    const sourceAt = result.source_retrieved_at;
    const key = 'purchase:' + proof.payer + ':' + sourceAt.slice(0, 10) + ':' + scope;
    const identity = version ? 'base:' + proof.nonce : 'tempo:' + proof.hash;
    const nonceKey = 'nonce:' + proof.payer + ':' + identity;
    const mapped = this.storage.kv.get(nonceKey);
    if (mapped && mapped.scope !== scope) return failure('payment_query_mismatch', 400, sourceAt);
    const purchaseKey = mapped?.key ?? key;
    let saved = this.storage.kv.get(purchaseKey);
    const response = (paid) => json(paid.result, 200, paid.version
      ? x402Response(paid.hash, proof.payer, version ?? paid.version) : { 'Payment-Receipt': paid.receipt });
    const rail = version ? this.baseRail() : null;
    if (version && (saved || result.companies.length > 0)) {
      if (!rail) return failure('base_settlement_unavailable', 503, sourceAt);
      if (await rail.authorizationUsed(proof)) return failure('fresh_x402_authorization_required', 400, sourceAt);
      if (proof.validAfter >= Math.floor(Date.now() / 1000) || proof.validBefore <= Math.floor(Date.now() / 1000)
        || proof.validBefore > Math.floor(Date.now() / 1000) + 300) {
        return failure('invalid_x402_validity_window', 400, sourceAt);
      }
    }
    if (saved?.paid) {
      if (!mapped) this.storage.kv.put(nonceKey, { key: purchaseKey, scope });
      return response(saved);
    }
    if (!saved && purchaseKey !== key) return failure('payment_replayed', 409, sourceAt);
    if (!saved && result.companies.length === 0) return json(result);
    try {
      if (version && !saved && !await rail.canPay(proof.payer)) {
        return failure('insufficient_base_usdc', 402, sourceAt);
      }
      const now = Math.floor(Date.now() / 1000);
      let outcome;
      const basePending = this.storage.kv.get('base-pending');
      if (basePending && (version || basePending === purchaseKey)) {
        const pending = this.storage.kv.get(basePending);
        const pendingRail = rail ?? this.baseRail();
        const settlement = await this.confirmBaseAttempt(pendingRail, basePending, pending, true);
        if (settlement.status === 'pending') {
          return failure('company_receipt_pending', 503, sourceAt);
        }
        const paid = settlement.status === 'paid'
          ? { paid: true, hash: settlement.hash, result: pending.result, version: pending.version } : null;
        this.storage.transactionSync(() => {
          if (paid) this.storage.kv.put(basePending, paid);
          else this.storage.kv.delete(basePending);
          this.storage.kv.delete('base-pending');
        });
        if (basePending === purchaseKey) {
          if (paid) return response(paid);
          if (saved.identity === identity) return failure('base_settlement_unavailable', 503, sourceAt);
          saved = null;
        }
      }
      if (saved && saved.identity !== identity) {
        if (saved.version || saved.expires + 30 > now) return failure('company_receipt_pending', 503, sourceAt);
        const { config } = createPayment(this.env, true);
        const receipt = await confirmedCompanyPayment({ challenge: saved.challenge }, saved.hash, config);
        if (receipt) {
          const paid = { paid: true, receipt, result: saved.result };
          this.storage.kv.put(purchaseKey, paid);
          return response(paid);
        }
        saved = null;
      }
      if (!saved && result.companies.length === 0) return json(result);
      if (recordedReceipt) {
        const paid = { paid: true, hash: proof.hash, receipt: recordedReceipt, result };
        this.storage.transactionSync(() => {
          this.storage.kv.put(purchaseKey, paid);
          this.storage.kv.put(nonceKey, { key: purchaseKey, scope });
        });
        return response(paid);
      }
      if (version) {
        if (!rail) return failure('base_settlement_unavailable', 503, sourceAt);
        if (!saved) {
          if (this.storage.kv.get('base-pending')) return failure('company_receipt_pending', 503, sourceAt);
          const transaction = await rail.prepare(proof);
          saved = { ...transaction, version, identity, result, proof, expires: proof.validBefore };
          this.storage.transactionSync(() => {
            this.storage.kv.put(purchaseKey, saved);
            this.storage.kv.put(nonceKey, { key: purchaseKey, scope });
            this.storage.kv.put('base-pending', purchaseKey);
          });
        }
        const settlement = await this.confirmBaseAttempt(rail, purchaseKey, saved);
        outcome = settlement.status;
        if (settlement.hash) saved.hash = settlement.hash;
      } else {
        const credential = Credential.deserialize(authorization);
        const { config, payment } = createPayment(this.env, !legacy);
        const deadline = Date.parse(credential.challenge.expires);
        if (!saved && (deadline <= Date.now() || proof.validBefore <= now)) {
          return failure('company_payment_expired', 410, sourceAt);
        }
        if (!saved) {
          saved = { hash: proof.hash, identity, result, expires: proof.validBefore, challenge: credential.challenge };
          this.storage.transactionSync(() => {
            this.storage.kv.put(purchaseKey, saved);
            this.storage.kv.put(nonceKey, { key: purchaseKey, scope });
          });
        } else {
          saved.receipt = await confirmedCompanyPayment(credential, saved.hash, config);
        }
        if (!saved.receipt && deadline > Date.now() && saved.expires > now) {
          const retry = new Request(url, { headers: { Authorization: authorization } });
          const paid = await payment.charge({ amount: companiesPrice, scope, description: 'UK new companies lookup',
            meta: { source_retrieved_at: sourceAt } })(retry);
          if (paid.status !== 402) saved.receipt = (await paid.withReceipt(json(result))).headers.get('Payment-Receipt');
        }
        outcome = saved.receipt ? 'paid' : saved.expires + 30 <= now ? 'failed' : 'pending';
        if (saved.receipt) saved.hash = Receipt.deserialize(saved.receipt).reference;
      }
      if (outcome === 'pending') return failure('company_receipt_pending', 503, sourceAt);
      if (outcome === 'failed') {
        this.storage.transactionSync(() => {
          this.storage.kv.delete(purchaseKey);
          if (version) this.storage.kv.delete('base-pending');
        });
        return failure('company_payment_failed', 402, sourceAt);
      }
      const paid = { paid: true, hash: saved.hash, receipt: saved.receipt, result: saved.result, version: saved.version };
      this.storage.transactionSync(() => {
        this.storage.kv.put(purchaseKey, paid);
        if (version) this.storage.kv.delete('base-pending');
      });
      return response(paid);
    } catch (error) {
      if (version) console.warn('Base payment settlement failed', { errorClass: error.name });
      return failure('company_receipt_pending', 503, sourceAt);
    }
  }

  async alarm() {
    this.storage.kv.delete('result');
  }
}
