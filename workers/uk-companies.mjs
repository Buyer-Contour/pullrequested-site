import { Challenge, Credential } from 'mppx';
import { Mppx, tempo } from 'mppx/server';
import { mppConfig, tempoOusd } from '../lib/payments/mpp.mjs';
import { paymentStores } from './payment-state.mjs';
import { companyPaymentHash, confirmedCompanyPayment } from './uk-company-payment.mjs';
import { CompaniesHouseThrottle, companiesPath, companiesPrice, companiesSource, parseCompanyQuery, searchCompanies } from './uk-company-query.mjs';

const challengeMs = 5 * 60_000;
const snapshotMs = 15 * 60_000;
const lookupCacheMs = 2 * 60_000;
const upstreamRequestsPerMinute = 80;
const json = (body, status = 200, headers = {}) => Response.json(body, {
  status,
  headers: { 'Cache-Control': 'no-store', ...headers },
});

function failure(error, status, sourceAt = null, headers) {
  return json({ error, data_source: companiesSource, source_retrieved_at: sourceAt }, status, headers);
}

async function paymentError(response, sourceAt, advertise = false) {
  const headers = new Headers(response.headers);
  headers.delete('Content-Length');
  if (!advertise) headers.delete('WWW-Authenticate');
  headers.set('Cache-Control', 'no-store');
  headers.set('Content-Type', 'application/problem+json');
  let data = {};
  try { data = await response.json(); } catch {}
  return new Response(JSON.stringify({ ...data, data_source: companiesSource, source_retrieved_at: sourceAt }), {
    status: response.status, headers,
  });
}

function createPayment(env) {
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
        machineTokenEnabled: false, store: paymentStores(state).mpp,
      })],
    }),
  };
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
    return failure(error.message, 400);
  }

  const scope = companiesPath + ':' + JSON.stringify(query);
  const authorization = request.headers.get('Authorization');
  let sourceAt = null;
  try {
    const { config, payment } = createPayment(env);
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
      const hash = await fingerprint(authorization);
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
    if (result.companies.length === 0) return json(result);
    const challenge = await payment.charge({
      ...terms, meta: { source_retrieved_at: sourceAt }, expires: new Date(Date.now() + challengeMs),
    })(request);
    const { id } = Challenge.fromResponse(challenge.challenge);
    const saved = await env.UK_COMPANY_RESULTS.getByName(id).fetch('https://results.internal/', {
      method: 'POST', body: JSON.stringify({ scope, result }),
    });
    if (!saved.ok) return failure('company_lookup_unavailable', 503, sourceAt);
    return paymentError(challenge.challenge, sourceAt, true);
  } catch {
    return failure('company_lookup_unavailable', 503, sourceAt);
  }
}

export class UkCompanyResults {
  constructor(ctx) {
    this.storage = ctx.storage;
  }

  async fetch(request) {
    const path = new URL(request.url).pathname;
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

  async alarm() {
    this.storage.kv.delete('result');
  }
}
