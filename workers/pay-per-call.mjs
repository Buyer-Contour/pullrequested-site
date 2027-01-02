import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { Challenge, Credential, PaymentRequest, Receipt, Store } from 'mppx';
import { Mppx, tempo } from 'mppx/server';
import { formatUnits } from 'viem';
import x402Manifest from '../public/.well-known/x402.json' with { type: 'json' };
import { hasInternalPayer, internalPaymentPayers } from '../lib/payments/internal-payers.mjs';
import { mppConfig, tempoOusd } from '../lib/payments/mpp.mjs';
import { followOnStatsPath, legacyFollowOnPath, listFollowOns, recordFollowOn } from './follow-on-stats.mjs';
import { docsExampleRequests, exampleDiscovery } from './docs-example-queries.mjs';
import { paidNext, paidRouteId } from './next-routes.mjs';
import { expireOutsidePayers, lastVerifiedPaidDelivery, lastVerifiedPaidDeliveryPath, listOutsidePayers, outsidePaidCallTotal, outsidePaidCallTotalPath, outsidePayerStatsPath, recordOutsidePurchase } from './outside-payer-stats.mjs';
import { notifyPayment } from './payment-alerts.mjs';
import { paymentStores } from './payment-state.mjs';
import { approvalTokenHash, autoRefundKey, cappedCreditRefund, checkPrepaidRefundAlerts, creditPrepaidMppTopUp, creditWeeklyCapMppApproval, depositAmountUnits, finalizePrepaidRefund, finalizeRefundPath, handlePrepaidLedger, payPerCallLedgerName, prepaidKeyHash, prepaidLedgerFunders, prepaidMppNetwork, prepaidMppTestNetwork, prepaidMppTopUpOffer, prepaidMppTopUpPath, prepaidOffer, prepaidRecovery, prepaidRefundPrefix, prepaidRequest, prepaidSteps, refundAlertsPath, verifyBaseDeposit, weeklyCapMppApprovalPath, weeklyCapOffer } from './prepaid.mjs';
import { autoRefundPath, payoutEligibility, refundPayoutRail, sweepInternalRefunds } from './prepaid-refund-autopay.mjs';
import { operatorQuote } from './operator-quotes.mjs';
import { handleRouteRequestsStorage, internalRouteRequestsPath, routeRequestLink } from './route-requests.mjs';
import { referralTag, requestReferralTags, withReferralTag } from './referral-tags.mjs';
import { scrollStartLink, scrollStartUrl } from './scroll-discovery.mjs';
import { tempoPaymentHash, tempoPull, confirmedTempoPayment, confirmedTempoPaymentDetails, tempoReceiptStatusAfter } from './pay-per-call-tempo.mjs';
import { cdpFacilitator } from './pay-per-call-cdp.mjs';
import { baseReader, baseSettlement, cdpSettlementInput, parseX402, usdUnits, x402Offer, x402Response } from './pay-per-call-x402.mjs';
import { isWalletCheckReportPath, normalizeWalletCheckReference, saveWalletCheckReport, walletCheckReportIdPath, walletCheckReportResponse, walletCheckReportUrl } from './wallet-check-report.mjs';

const challengeMs = 5 * 60_000;
const { delivery_record_url } = x402Manifest;
const prepaidTopUpExpiryGraceMs = 10 * 60_000;
const snapshotMs = 15 * 60_000;
const upstreamRequestsPerMinute = 80;
export const ledgerExportPath = '/api/internal/ledger-export';
export const routeHealthStoragePath = '/route-health';
const routeHealthProbes = new WeakMap();
const paidRouteSamples = new WeakSet();
const outsidePaidCallTotals = new WeakMap();
const ledgerExportPrefixes = new Set(['purchase:', 'prepaid:top-up:', 'prepaid:purchase:', prepaidRefundPrefix]);
const ledgerExportPageSize = 10;
const json = (body, status = 200, headers = {}) => Response.json(body, {
  status,
  headers: { 'Cache-Control': 'no-store', ...headers },
});

export function ledgerTokenError(request, env) {
  if (!env.LEDGER_EXPORT_TOKEN) return json({ error: 'not_found' }, 404);
  const token = /^Bearer (\S+)$/i.exec(request.headers.get('Authorization') ?? '')?.[1];
  const hash = (value) => createHash('sha256').update(value).digest();
  if (!token || !timingSafeEqual(hash(token), hash(env.LEDGER_EXPORT_TOKEN))) {
    return json({ error: 'unauthorized' }, 401, { 'WWW-Authenticate': 'Bearer' });
  }
}

function ledgerReadError(request, env) {
  if (env.LEDGER_EXPORT_TOKEN && request.method !== 'GET') {
    return json({ error: 'method_not_allowed' }, 405, { Allow: 'GET' });
  }
  return ledgerTokenError(request, env);
}

export async function readLedgerExport(request, env) {
  const denied = ledgerReadError(request, env);
  if (denied) return denied;
  const url = new URL('https://results.internal' + ledgerExportPath);
  const prefix = new URL(request.url).searchParams.get('prefix');
  if (prefix !== null) url.searchParams.set('prefix', prefix);
  const cursor = request.headers.get('Ledger-Export-Cursor');
  try {
    return await env.PAY_PER_CALL_STATE.getByName(payPerCallLedgerName).fetch(url.toString(), {
      headers: cursor === null ? {} : { 'Ledger-Export-Cursor': cursor },
    });
  } catch {
    return json({ error: 'ledger_export_unavailable' }, 503);
  }
}

export async function prepaidRefundOperatorAction(request, env) {
  const denied = ledgerTokenError(request, env);
  if (denied) return denied;
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, { Allow: 'POST' });
  const forwarded = new Request('https://results.internal' + new URL(request.url).pathname, request);
  forwarded.headers.delete('Authorization');
  try {
    return await env.PAY_PER_CALL_STATE.getByName(payPerCallLedgerName).fetch(forwarded);
  } catch {
    return json({ error: 'prepaid_unavailable' }, 503);
  }
}

export async function readPaidRouteStats(request, env) {
  const denied = ledgerReadError(request, env);
  if (denied) return denied;
  const { pathname, search } = new URL(request.url);
  const url = new URL(pathname + search, 'https://results.internal');
  try {
    return await env.PAY_PER_CALL_STATE.getByName(payPerCallLedgerName).fetch(url.toString());
  } catch {
    return json({ error: pathname === followOnStatsPath ? 'follow_on_stats_unavailable' : 'outside_payer_stats_unavailable' }, 503);
  }
}

export async function readOutsidePaidCallTotal(env, today) {
  const namespace = env.PAY_PER_CALL_STATE;
  if (!namespace) return;
  const cached = outsidePaidCallTotals.get(namespace);
  const now = Date.now();
  if (cached?.day === today && cached.until > now) return cached.count;
  const entry = { day: today, until: now + 60_000, count: undefined };
  outsidePaidCallTotals.set(namespace, entry);
  const read = async () => {
    const response = await namespace.getByName(payPerCallLedgerName).fetch('https://results.internal' + outsidePaidCallTotalPath);
    if (!response.ok) return;
    const { through, paid_calls } = await response.json();
    if (through === today && Number.isSafeInteger(paid_calls) && paid_calls >= 0) return paid_calls;
  };
  let timer;
  try {
    entry.count = await Promise.race([
      read(),
      new Promise((resolve) => { timer = setTimeout(resolve, 200); }),
    ]);
    return entry.count;
  } catch {
    return;
  } finally {
    clearTimeout(timer);
  }
}

export async function readInternalRouteRequests(request, env) {
  const denied = ledgerReadError(request, env);
  if (denied) return denied;
  const { search } = new URL(request.url);
  try {
    return await env.PAY_PER_CALL_STATE.getByName(payPerCallLedgerName).fetch(
      'https://results.internal' + internalRouteRequestsPath + search,
    );
  } catch {
    return json({ error: 'route_requests_unavailable' }, 503);
  }
}

export async function readLastVerifiedPaidDelivery(env) {
  if (!env.VERIFIED_DELIVERY_STATE) return null;
  let timer;
  try {
    const read = async () => {
      const response = await env.VERIFIED_DELIVERY_STATE.getByName(payPerCallLedgerName)
        .fetch('https://results.internal' + lastVerifiedPaidDeliveryPath);
      if (!response.ok) return null;
      const { last_verified_paid_delivery_at: timestamp } = await response.json();
      return typeof timestamp === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(timestamp) ? timestamp : null;
    };
    return await Promise.race([read(), new Promise((resolve) => { timer = setTimeout(resolve, 200, null); })]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function exportRecord(key, value, prefix, kv, internal) {
  if (value?.result?.watch_token || value?.result?.rental_token) {
    const { watch_token, rental_token, ...result } = value.result;
    value = { ...value, result };
  }
  if (prefix === 'prepaid:top-up:' || prefix === 'prepaid:purchase:') {
    const funders = prepaidLedgerFunders(kv, key, value, internal);
    if (funders?.length) value = { ...value, outside: !hasInternalPayer(internal, funders) };
  }
  if (prefix === prepaidRefundPrefix) {
    const auto_payout = kv.get(autoRefundKey(value.request_id));
    if (auto_payout) value = { ...value, auto_payout };
  }
  if (prefix !== 'purchase:') return { key, value };
  const payer = value?.payer ?? /^purchase:(0x[0-9a-f]{40}):/i.exec(key)?.[1];
  if (value?.paid && (payer || value.prepaidReceipt)) {
    value = { ...value, outside: !!payer && !hasInternalPayer(internal, [payer]) };
  }
  if (!value?.serializedTransaction && !value?.proof) return { key, value };
  const { serializedTransaction, proof, ...metadata } = value;
  return { key, value: { ...metadata, ...(proof && { proof: { payer: proof.payer, units: proof.units } }) } };
}

async function exportLedgerPage(request, storage, env) {
  if (request.method !== 'GET') return json({ error: 'method_not_allowed' }, 405, { Allow: 'GET' });
  const prefix = new URL(request.url).searchParams.get('prefix') ?? 'purchase:';
  if (!ledgerExportPrefixes.has(prefix)) return json({ error: 'invalid_prefix' }, 400);
  const cursor = request.headers.get('Ledger-Export-Cursor');
  const startAfter = cursor === null ? undefined : Buffer.from(cursor, 'base64url').toString('utf8');
  if (startAfter !== undefined &&
      (!startAfter.startsWith(prefix) || Buffer.from(startAfter).toString('base64url') !== cursor)) {
    return json({ error: 'invalid_cursor' }, 400);
  }
  const page = [...await storage.list({ prefix, startAfter, limit: ledgerExportPageSize + 1 })];
  const internal = internalPaymentPayers(env);
  const entries = page.slice(0, ledgerExportPageSize).map(([key, value]) => exportRecord(key, value, prefix, storage.kv, internal));
  const next_cursor = page.length > ledgerExportPageSize ? Buffer.from(entries.at(-1).key).toString('base64url') : null;
  return json({ prefix, entries, next_cursor });
}

const mppSteps = {
  currency: 'OUSD', network: 'Tempo',
  challenge_header: 'WWW-Authenticate', request_header: 'Authorization: Payment <credential>', receipt_header: 'Payment-Receipt',
  steps: ['Use an MPP-compatible Tempo wallet to sign the challenge, then retry the same URL with the Payment credential.'],
};
const x402Steps = {
  currency: 'USDC', network: 'eip155:8453', scheme: 'exact',
  steps: ['Use an x402 client to sign the exact EIP-3009 authorization from the challenge, then retry the same URL. The service submits the transfer and pays Base gas.'],
  v2: { challenge_header: 'PAYMENT-REQUIRED', request_header: 'PAYMENT-SIGNATURE', receipt_header: 'PAYMENT-RESPONSE' },
  v1: { challenge_body_field: 'x402_v1.accepts', request_header: 'X-PAYMENT', receipt_header: 'X-PAYMENT-RESPONSE' },
};
const paymentRecovery = {
  ...prepaidRecovery,
  use_one_payment_credential: 'Send only one payment credential: Authorization, PAYMENT-SIGNATURE, or X-PAYMENT.',
  invalid_payment_credential: 'GET the same URL without a credential for a fresh WWW-Authenticate challenge, then use your Tempo MPP wallet to sign it.',
  invalid_x402_credential: 'GET the same URL without a credential and sign the exact offer. Use PAYMENT-SIGNATURE for v2 or X-PAYMENT for v1.',
  invalid_x402_validity_window: 'Get a fresh x402 offer and sign an authorization valid now for at most five minutes into the future.',
  fresh_x402_authorization_required: 'Sign a fresh x402 authorization with the same wallet and retry the same URL only if the same snapshot is still current. A new snapshot can incur a new charge. Otherwise, do not sign again to recover the prior payment: check the original Base transaction hash from your receipt or wallet activity.',
  insufficient_base_usdc: 'Check your native Base USDC balance, then GET the same URL without a credential for a fresh offer.',
  payment_query_mismatch: 'Retry the URL and filter associated with this credential; get a fresh challenge to change the query.',
  company_lookup_expired: 'The saved result expired. Check the original payment status before fetching a new challenge on the same URL.',
  company_payment_expired: 'Check whether the original payment settled before fetching a new challenge on the same URL.',
  company_receipt_pending: 'Wait for Retry-After, then retry the same URL with the original credential to check settlement. Do not send another transfer.',
  company_payment_failed: 'Check the original payment status before fetching a fresh challenge on the same URL.',
};

function standingOrderFields(quote) {
  return quote && { standing_order: {
    quote_url: quote.weekly_cap_url, docs_url: weeklyCapOffer.docs_url,
    daily_cap_usdc: quote.daily_cap_usdc, weekly_cap_usdc: quote.weekly_hard_cap_usdc,
    optional_quote_parameters: ['expires_at', 'max_price_per_call_usdc'],
    refund: cappedCreditRefund,
    instructions: 'Get a capped quote, create the key, and share only the returned approval link. One Base USDC deposit or Tempo MPP payment funds calls without per-call approval; expiring caps give the operator 24 hours to renew or refund before auto-refunding.',
  } };
}

export function failure(error, status, sourceAt = null, headers, source, filter, quote) {
  const details = typeof error === 'string' ? { error } : { error: error.message, ...error.details };
  const nextStep = Object.hasOwn(paymentRecovery, details.error) ? paymentRecovery[details.error] : undefined;
  if (status === 402) {
    headers = { ...headers, Link: scrollStartLink('402') };
  }
  return json({ ...(status === 402 && { prepaid: prepaidSteps }), ...details, ...(nextStep && { next_step: nextStep }),
    ...(status === 402 && { delivery_record_url, request_a_route: routeRequestLink, free_agent_scroll: scrollStartUrl('402'), operator_quote: quote,
      ...standingOrderFields(quote) }),
    ...(filter && { filter, snapshot_date: sourceAt?.slice(0, 10) ?? null }),
    data_source: source, source_retrieved_at: sourceAt }, status,
  details.error === 'company_receipt_pending' ? { 'Retry-After': '5', ...headers } : headers);
}

async function paymentError(response, sourceAt, advertise = false, x402, source, metadata, directPayFirst = false) {
  const headers = new Headers(response.headers);
  headers.delete('Content-Length');
  if (!advertise) headers.delete('WWW-Authenticate');
  headers.set('Cache-Control', 'no-store');
  headers.set('Content-Type', 'application/problem+json');
  if (response.status === 402) headers.append('Link', scrollStartLink('402'));
  let data = {};
  try { data = await response.json(); } catch {}
  if (x402) headers.set('Payment-Required', x402.header);
  const prepaid = response.status === 402 && metadata?.payment_options?.prepaid !== null
    ? { prepaid: metadata?.payment_options?.prepaid ?? prepaidSteps } : {};
  return new Response(JSON.stringify({
    ...(directPayFirst ? { hint: metadata.hint, payment_options: metadata.payment_options } : prepaid),
    ...data, ...(x402 && x402ChallengeBody(x402)), ...metadata, ...(directPayFirst && prepaid), ...(response.status === 402 && {
      delivery_record_url, request_a_route: routeRequestLink, free_agent_scroll: scrollStartUrl('402'), ...standingOrderFields(metadata?.operator_quote),
    }),
    data_source: source, source_retrieved_at: sourceAt }), {
    status: response.status, headers,
  });
}

function x402ChallengeBody(offer) {
  return { ...offer.v2, x402_v1: offer.legacy };
}

function discoveryExampleUrl(resourceUrl, method, inputs) {
  const url = new URL(resourceUrl);
  if (method === 'GET') {
    for (const [key, value] of Object.entries(inputs)) url.searchParams.set(key, value);
  }
  return url.href;
}

function createPayment(env, pullOnly = false, discoveryOnly = false, prepaidTopUp = false) {
  const config = mppConfig(env);
  if (!config) throw new Error('Missing pay-per-call configuration');
  // Discovery rejects credentials and never stores a payable snapshot.
  const store = discoveryOnly ? Store.memory()
    : paymentStores(env.PAYMENTS_STATE.getByName((prepaidTopUp ? 'prepaid-mpp-' : 'companies-mpp-') +
      (config.testnet ? 'moderato' : 'tempo'))).mpp;
  if (prepaidTopUp) config.secretKey = createHmac('sha256', config.secretKey).update(prepaidMppTopUpPath).digest('hex');
  return {
    config,
    payment: Mppx.create({
      realm: 'phantompipe.com',
      secretKey: config.secretKey,
      ...(prepaidTopUp && { requiresAuth: true }),
      methods: [tempo.charge({
        recipient: config.recipient, testnet: config.testnet, currencies: [tempoOusd],
        ...(pullOnly && { supportedModes: ['pull'] }),
        machineTokenEnabled: false, store,
      })],
    }),
  };
}

function prepaidMppTerms(keyHash, units, secretKey) {
  return {
    amount: formatUnits(BigInt(units), 6),
    description: 'Phantom Pipe prepaid top-up',
    scope: prepaidMppTopUpPath + ':' + createHmac('sha256', secretKey).update(keyHash).digest('hex'),
  };
}

function weeklyCapMppTerms(approvalHash, units, secretKey) {
  return {
    amount: formatUnits(BigInt(units), 6),
    description: 'Phantom Pipe spend-cap approval',
    scope: weeklyCapMppApprovalPath + ':' + createHmac('sha256', secretKey).update(approvalHash).digest('hex'),
  };
}

export async function handleWeeklyCapMppApproval(request, env) {
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, { Allow: 'POST' });
  try {
    const approvalHash = await approvalTokenHash(request.headers.get('Authorization'));
    if (!approvalHash) return json({ error: 'invalid_prepaid_approval' }, 401);
    const authorization = request.headers.get('Payment-Authorization');
    const quoteResponse = await prepaidRequest(env, '/prepaid/weekly-cap/approval-mpp-quote', {
      approvalHash, retry: authorization !== null,
    });
    if (!quoteResponse.ok) return quoteResponse;
    const { units } = await quoteResponse.json();
    if (authorization !== null) {
      return await prepaidRequest(env, '/prepaid/weekly-cap/approval-mpp', { approvalHash, units, authorization });
    }
    const { config, payment } = createPayment(env, true, false, true);
    const quote = await payment.charge({
      ...weeklyCapMppTerms(approvalHash, units, config.secretKey), expires: new Date(Date.now() + challengeMs),
    })(request);
    return json({ error: 'payment_required', delivery_record_url, amount_ousd: formatUnits(BigInt(units), 6),
      network: config.testnet ? prepaidMppTestNetwork : prepaidMppNetwork, currency: 'OUSD',
      next_step: 'Retry this POST with the same approval Bearer token and the signed Payment credential in Payment-Authorization.',
    }, 402, { 'WWW-Authenticate': quote.challenge.headers.get('WWW-Authenticate') });
  } catch {
    return json({ error: 'prepaid_unavailable' }, 503);
  }
}

export async function handlePrepaidMppTopUp(request, env) {
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, { Allow: 'POST' });
  try {
    const keyHash = await prepaidKeyHash(request.headers.get('Authorization'));
    if (!keyHash) return json({ error: 'invalid_prepaid_key' }, 401);
    const amounts = new URL(request.url).searchParams.getAll('amount');
    const units = amounts.length <= 1 && depositAmountUnits(amounts[0] ?? prepaidMppTopUpOffer.default_amount);
    if (!units) return json({ error: 'invalid_deposit_amount', next_step: prepaidRecovery.invalid_deposit_amount }, 400);
    const authorization = request.headers.get('Payment-Authorization');
    const eligible = await prepaidRequest(env, '/prepaid/mpp-eligible', { keyHash, retry: authorization !== null });
    if (!eligible.ok) return eligible;
    if (authorization !== null) {
      return await prepaidRequest(env, '/prepaid/mpp-top-up', { keyHash, units, authorization });
    }
    const { config, payment } = createPayment(env, true, false, true);
    const quote = await payment.charge({
      ...prepaidMppTerms(keyHash, units, config.secretKey), expires: new Date(Date.now() + challengeMs),
    })(request);
    return json({ error: 'payment_required', delivery_record_url, amount_ousd: formatUnits(BigInt(units), 6),
      network: config.testnet ? prepaidMppTestNetwork : prepaidMppNetwork, currency: 'OUSD',
      next_step: 'Retry this POST with the same Bearer key and the signed Payment credential in Payment-Authorization.',
    }, 402, { 'WWW-Authenticate': quote.challenge.headers.get('WWW-Authenticate') });
  } catch {
    return json({ error: 'prepaid_unavailable' }, 503);
  }
}

function withFilter(result, filter) {
  return filter ? { ...result, filter, snapshot_date: result.source_retrieved_at?.slice(0, 10) ?? null } : result;
}

function settle(env, input) {
  return env.PAY_PER_CALL_STATE.getByName(payPerCallLedgerName).fetch('https://results.internal/settle', {
    method: 'POST', body: JSON.stringify(input),
  });
}

const orderKey = (scope) => 'purchase:order::' + scope;
const dailyPurchaseKey = (payer, snapshot, scope) => 'purchase:' + payer + ':' + snapshot + ':' + scope;

function paidOrderResponse(paid, version = paid.version) {
  const headers = paid.prepaidReceipt ? { 'Prepaid-Receipt': paid.prepaidReceipt }
    : paid.version ? x402Response(paid.hash, paid.payer, version) : { 'Payment-Receipt': paid.receipt };
  return json(paid.result, 200, headers);
}

function findPaidPayment(env, input) {
  return env.PAY_PER_CALL_STATE.getByName(payPerCallLedgerName).fetch('https://results.internal/paid-payment', {
    method: 'POST', body: JSON.stringify(input),
  });
}

async function fingerprint(authorization) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(authorization));
  return Buffer.from(hash).toString('hex');
}

export function isRouteHealthProbe(request) {
  return routeHealthProbes.has(request);
}

export function logRouteHealthFailure(request, stage, error) {
  if (!isRouteHealthProbe(request)) return;
  const { upstreamStatus: status, upstreamRay } = error?.cause ?? {};
  let reason = 'other';
  if (typeof error?.message === 'string' && /\b(?:too many subrequests|subrequest limit)\b/i.test(error.message)) {
    reason = 'subrequest_limit';
  } else if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
    reason = 'timeout_or_abort';
  } else if (Number.isInteger(status) && status >= 300 && status <= 599) {
    reason = 'upstream_http_' + status;
  } else if (typeof error?.message === 'string' &&
    /^(?:invalid_(?:ecb_(?:csv|observation|rate)|rpc_(?:quantity|integer|response|balance|code))|duplicate_ecb_observation|ecb_rate_unavailable|wrong_rpc_chain)$/.test(error.message)) {
    reason = 'invalid_upstream_data';
  }
  console.warn('route_health_upstream_failure', {
    stage, reason, ...(/^[a-f0-9]{16}-[A-Z]{3}$/i.test(upstreamRay ?? '') && { upstream_ray: upstreamRay }),
  });
}

export function copyPaidRequestContext(from, to) {
  const example = docsExampleRequests.get(from);
  if (example) docsExampleRequests.set(to, example);
  const probe = routeHealthProbes.get(from);
  if (probe) routeHealthProbes.set(to, probe);
  const tag = requestReferralTags.get(from);
  if (tag) requestReferralTags.set(to, tag);
  return to;
}

export async function probePaidRoute(fetcher, url, method, body) {
  const request = new Request(url, { method, headers: { Accept: 'application/json',
    ...(body !== undefined && { 'Content-Type': 'application/json' }) },
    ...(body !== undefined && { body: JSON.stringify(body) }) });
  const probe = {};
  routeHealthProbes.set(request, probe);
  try {
    return { response: await fetcher(request), ...probe };
  } finally {
    routeHealthProbes.delete(request);
  }
}

export function isPaidRouteSample(request) {
  return paidRouteSamples.has(request);
}

export async function chargeForResult(request, env, options) {
  const resultResponse = await charge(request, env, options);
  const route = paidRouteId(options.scope);
  if (!resultResponse.ok) return resultResponse;
  if (options.sample) paidRouteSamples.add(request);
  const headers = new Headers(resultResponse.headers);
  headers.append('Link', scrollStartLink('paid'));
  if (!route || options.sample || !['Prepaid-Receipt', 'Payment-Receipt', 'Payment-Response', 'X-Payment-Response']
    .some((header) => headers.has(header))) {
    return new Response(resultResponse.body, { status: resultResponse.status, headers });
  }
  const result = await resultResponse.json();
  headers.delete('Content-Length');
  const report_url = route === 'wallet-check' ? await walletCheckReportUrl(env, result.address).catch(() => undefined) : undefined;
  const next = paidNext(route, result, options.scope);
  if (report_url) next.unshift({ route: 'wallet-check-report', url: report_url, price: '0', why: 'Read the latest saved wallet check for this address.' });
  return Response.json({ ...result, ...(report_url && { report_url }), next }, { status: resultResponse.status, headers });
}

async function charge(request, env, {
  amount, amountForResult, scope, description, result: suppliedResult, free, source, filter, docsUrl, browserPaywall, discovery,
  sample = false, supportsSample = false, publicSampleHint, legacyTempoFallback = false, discoveryOnly = false, exposeInputSchema = false,
  oncePerOrder = false, perPayment = false,
  recoverX402 = false, replaySnapshot, perBlock = false, challengeMetadata,
  allowPrepaid = true, allowCappedPrepaid = false, x402Only = false, checkLookup, prepaidRetry,
  deferLookup = !amountForResult, scopeForResult,
}) {
  let result = typeof suppliedResult === 'function' ? undefined : suppliedResult;
  source ??= result?.data_source;
  let sourceAt = result?.source_retrieved_at ?? null;
  const operatorTerms = operatorQuote(scope.split(':', 1)[0]);
  const fail = (error, status, date = sourceAt, headers) => failure(error, status, date, headers, source, filter, operatorTerms);
  const authorization = request.headers.get('Authorization');
  const legacyX402 = request.headers.get('X-Payment');
  const modernX402 = request.headers.get('Payment-Signature');
  const requestId = paidRouteId(scope) === 'wallet-check'
    ? normalizeWalletCheckReference(request.headers.get('X-Request-Id') ?? request.headers.get('Idempotency-Key'))
    : undefined;
  const baseProof = legacyX402 !== null || modernX402 !== null;
  if (discoveryOnly && (request.method !== 'GET' || new URL(request.url).searchParams.size || authorization !== null || baseProof)) {
    return fail({ message: discoveryOnly.error ?? 'domain_required',
      details: discoveryOnly.hint ? { hint: discoveryOnly.hint.replace(/^Discovery only\. /, '') } : {} }, 400);
  }
  const exampleUrl = docsExampleRequests.get(request);
  const tag = requestReferralTags.get(request) ?? referralTag(new URL(request.url));
  const attribution = tag ? { referralTag: tag } : {};
  const resourceUrl = exampleUrl ?? withReferralTag(request.url, tag);
  if (exampleUrl && request.method === 'GET') discovery = exampleDiscovery(discovery, resourceUrl);
  try {
    if (oncePerOrder) {
      const url = 'https://results.internal/paid-order?' + new URLSearchParams({ scope });
      const existing = await env.PAY_PER_CALL_STATE.getByName(payPerCallLedgerName).fetch(url);
      if (existing.status !== 404) return existing;
    }
    const cdpEnabled = !!(env.CDP_API_KEY_ID?.trim() && env.CDP_API_KEY_SECRET?.trim()) && env.X402_FACILITATOR !== 'direct';
    const x402Enabled = !!env.BASE_SETTLER_PRIVATE_KEY || cdpEnabled;
    const pullOnly = x402Enabled || !legacyTempoFallback;
    const version = legacyX402 !== null ? 1 : 2;
    if ((legacyX402 !== null && modernX402 !== null) || (authorization !== null && baseProof)) {
      return fail('use_one_payment_credential', 400);
    }
    if (x402Only && authorization !== null) return fail('unsupported_payment_rail', 400);
    if (x402Only && !x402Enabled) return fail('base_settlement_unavailable', 503);
    const terms = { scope, description, oncePerOrder, perPayment, perBlock, ...(exampleUrl && { docsExample: true }),
      ...(requestId && { requestId }) };
    const bearer = /^Bearer(?:\s|$)/i.test(authorization ?? '');
    const keyHash = bearer ? await prepaidKeyHash(authorization) : null;
    if (bearer && !allowPrepaid && (!allowCappedPrepaid || !keyHash)) return fail('unsupported_payment_rail', 400);
    if (bearer && !keyHash) return fail('invalid_prepaid_key', 401);
    const freeSample = sample && !!publicSampleHint;
    if (freeSample && (authorization !== null || baseProof)) return fail('sample_does_not_accept_payment', 400);
    if (sample && !freeSample && !keyHash) return fail('sample_requires_prepaid_key', 401);
    if (bearer && prepaidRetry?.originalId) {
      return await prepaidRequest(env, '/prepaid/paid-purchase', { keyHash, scope, retryId: prepaidRetry.originalId });
    }
    if (bearer && replaySnapshot) {
      const existing = await prepaidRequest(env, '/prepaid/paid-purchase', { keyHash, scope, snapshot: replaySnapshot });
      if (existing.status !== 404) return existing;
    }
    if (authorization !== null && !bearer && free !== true) {
      const { config, payment } = createPayment(env, pullOnly);
      let credential;
      try {
        credential = Credential.deserialize(authorization);
        if (!/^[\w-]{43}$/.test(credential.challenge.id) ||
          !Challenge.verify(credential.challenge, { secretKey: config.secretKey })) throw new Error();
      } catch {
        return fail('invalid_payment_credential', 400);
      }
      const { challenge } = credential;
      const pull = challenge.request.methodDetails?.supportedModes?.join(',') === 'pull';
      const dailySnapshot = replaySnapshot ?? (deferLookup && !perPayment && !oncePerOrder && !perBlock && !scopeForResult ? new Date().toISOString().slice(0, 10) : undefined);
      let proof;
      const tempoAttempt = (proof) => ({
        ...terms, ...attribution, amount, proof, filter, authorization, url: request.url,
        deferredLookup: !challenge.meta?.source_retrieved_at,
      });
      if ((perPayment || deferLookup) && !scopeForResult && pull && !amountForResult && BigInt(challenge.request.amount) === BigInt(usdUnits(amount))) {
        proof = await tempoPull(credential, config);
        if (!proof) return fail('invalid_payment_credential', 400);
        const existing = await findPaidPayment(env, { scope, payer: proof.payer, identity: 'tempo:' + proof.hash,
          tempoAttempt: tempoAttempt(proof), snapshot: dailySnapshot });
        if (existing.status !== 404) return existing;
      }
      const snapshot = env.PAY_PER_CALL_STATE.getByName(challenge.id);
      sourceAt = challenge.meta?.source_retrieved_at ?? sourceAt;
      const saved = await snapshot.fetch('https://results.internal/');
      if (!saved.ok) return fail('company_lookup_expired', 410, sourceAt);
      const { scope: savedScope, result: savedResult, receipt, credentialHash } = await saved.json();
      if (savedResult === null && typeof suppliedResult === 'function') {
        if (savedScope !== scope) return fail('payment_query_mismatch', 400, sourceAt);
        if (!amountForResult && BigInt(challenge.request.amount) !== BigInt(usdUnits(amount))) {
          return fail('payment_query_mismatch', 400, sourceAt);
        }
        if (pull && !scopeForResult) {
          proof ??= await tempoPull(credential, config);
          if (!proof) return fail('invalid_payment_credential', 400, sourceAt);
          const existing = await findPaidPayment(env, { scope, payer: proof.payer, identity: 'tempo:' + proof.hash,
            tempoAttempt: tempoAttempt(proof), snapshot: dailySnapshot });
          if (existing.status !== 404) return existing;
        }
        if (!pull) return fail('company_payment_expired', 410, sourceAt);
        proof ??= await tempoPull(credential, config);
        if (!proof) return fail('invalid_payment_credential', 400, sourceAt);
        const expired = !Number.isFinite(Date.parse(challenge.expires)) || Date.parse(challenge.expires) <= Date.now();
        let recordedReceipt;
        if (expired) {
          const confirmed = await confirmedTempoPaymentDetails(credential, proof.hash, config);
          if (!confirmed) return fail('company_payment_expired', 410, sourceAt);
          recordedReceipt = confirmed.receipt;
        }
        const blocked = await checkLookup?.();
        if (blocked) return blocked;
        result = await suppliedResult(Date.now());
        if (result instanceof Response) return result;
        result = withFilter(result, filter);
        if (typeof free === 'function' ? free(result) : !!free) return json(result);
        const settleScope = scopeForResult ? scopeForResult(result) : scope;
        return await settle(env, { ...terms, scope: settleScope, ...attribution, amount, result, proof, filter, authorization,
          url: request.url, deferredLookup: true, ...(recordedReceipt && { recordedReceipt }) });
      }
      result = withFilter(savedResult, filter);
      sourceAt = result.source_retrieved_at;
      if (savedScope !== scope) return fail('payment_query_mismatch', 400, sourceAt);
      amount = amountForResult ? amountForResult(result) : amount;
      if (BigInt(challenge.request.amount) !== BigInt(usdUnits(amount))) {
        if (oncePerOrder || perPayment) return fail('payment_query_mismatch', 400, sourceAt);
        if (receipt) {
          if (credentialHash !== await fingerprint(authorization)) return fail('payment_replayed', 409, sourceAt);
          return json(result, 200, { 'Payment-Receipt': receipt });
        }
        const transaction = await tempoPaymentHash(credential, config);
        if (!transaction) return fail('invalid_payment_credential', 400, sourceAt);
        const confirmed = await confirmedTempoPaymentDetails(credential, transaction, config);
        if (!confirmed) return fail('payment_query_mismatch', 400, sourceAt);
        return await settle(env, { ...terms, ...attribution, amount: formatUnits(BigInt(challenge.request.amount), 6),
          result, filter, proof: { payer: confirmed.payer, hash: transaction }, recordedReceipt: confirmed.receipt });
      }
      if (pull) {
        proof ??= await tempoPull(credential, config);
        if (!proof) return fail('invalid_payment_credential', 400, sourceAt);
        return await settle(env, { ...terms, ...attribution, amount, result, proof, filter, authorization, url: request.url });
      }
      if (oncePerOrder) return fail('invalid_payment_credential', 400, sourceAt);
      const hash = await fingerprint(authorization);
      if (x402Enabled) {
        if (receipt && credentialHash !== hash) return fail('payment_replayed', 409, sourceAt);
        const transaction = await tempoPaymentHash(credential, config);
        if (!transaction) return fail('invalid_payment_credential', 400, sourceAt);
        if (receipt || credential.payload.type === 'hash' || credentialHash === hash ||
            Date.parse(challenge.expires) <= Date.now()) {
          const confirmed = await confirmedTempoPaymentDetails(credential, transaction, config);
          if (confirmed) return await settle(env, { ...terms, ...attribution, amount, result, filter, proof: { payer: confirmed.payer, hash: transaction },
            recordedReceipt: confirmed.receipt, previouslyRecorded: !!receipt });
          if (receipt || credential.payload.type === 'hash' || Date.parse(challenge.expires) <= Date.now()) {
            return fail('company_payment_expired', 410, sourceAt);
          }
        }
        const proof = await tempoPull(credential, config);
        if (!proof) return fail('invalid_payment_credential', 400, sourceAt);
        return await settle(env, { ...terms, ...attribution, amount, result, proof, filter, authorization, url: request.url, legacy: true });
      }
      if (receipt) {
        if (credentialHash !== hash) return fail('payment_replayed', 409, sourceAt);
        return json(result, 200, { 'Payment-Receipt': receipt });
      }
      const transaction = await tempoPaymentHash(credential, config);
      if (!transaction) return fail('invalid_payment_credential', 400, sourceAt);
      const claimed = await snapshot.fetch('https://results.internal/', { method: 'PATCH', body: hash });
      if (claimed.status === 409) return fail('payment_replayed', 409, sourceAt);
      if (!claimed.ok) return fail('company_lookup_expired', 410, sourceAt);
      const deadline = Date.parse(challenge.expires);
      let header = credentialHash === hash || deadline <= Date.now()
        ? await confirmedTempoPayment(credential, transaction, config)
        : null;
      if (!header && deadline > Date.now()) {
        const paid = await payment.charge({ ...terms, amount, meta: { source_retrieved_at: sourceAt } })(request);
        if (paid.status !== 402) header = (await paid.withReceipt(json(result))).headers.get('Payment-Receipt');
        else if (deadline > Date.now()) return paymentError(paid.challenge, sourceAt, false, undefined, source, { operator_quote: operatorTerms });
        else header = await confirmedTempoPayment(credential, transaction, config);
      }
      if (!header) return fail('company_payment_expired', 410, sourceAt);
      const written = await snapshot.fetch('https://results.internal/', {
        method: 'PUT', body: JSON.stringify({
          receipt: header, credentialHash: hash, alert: { challenge, source: credential.source, filter, ...attribution },
        }),
      });
      if (!written.ok) return fail('company_receipt_pending', 503, sourceAt);
      return json(result, 200, { 'Payment-Receipt': header });
    }

    let proof;
    const dailySnapshot = replaySnapshot ?? (deferLookup && !perPayment && !oncePerOrder && !perBlock && !scopeForResult ? new Date().toISOString().slice(0, 10) : undefined);
    if ((perPayment || recoverX402 || (deferLookup && !scopeForResult)) && baseProof && x402Enabled) {
      proof = await parseX402(legacyX402 ?? modernX402, version);
      if (proof && (amountForResult || proof.units === usdUnits(amount))) {
        const existing = await findPaidPayment(env, { scope, payer: proof.payer, identity: 'base:' + proof.nonce,
          baseAttempt: { amount: amountForResult ? undefined : amount, proof, version, perPayment, recoverX402,
            docsExample: terms.docsExample, requestId, ...attribution }, snapshot: dailySnapshot });
        if (existing.status !== 404) return existing;
      } else if (perPayment || recoverX402) {
        return fail('invalid_x402_credential', 400);
      }
    }
    const probe = routeHealthProbes.get(request);
    const deferred = deferLookup && typeof suppliedResult === 'function' && pullOnly && !probe && !sample && free !== true && !baseProof && authorization === null;
    if (!deferred && !discoveryOnly) {
      const blocked = await checkLookup?.();
      if (blocked) return blocked;
    }
    const lookupTime = Date.now();
    const snapshotDay = new Date(lookupTime).toISOString().slice(0, 10);
    const quote = amountForResult && !discoveryOnly && !sample && !probe
      ? env.PAY_PER_CALL_STATE.getByName('quote:' + snapshotDay + ':' + scope) : null;
    const savedQuote = quote ? await quote.fetch('https://results.internal/') : null;
    let quoted = savedQuote?.ok ? await savedQuote.json() : null;
    if (discoveryOnly || deferred) result = {};
    else if (quoted) result = quoted.result;
    else if (typeof suppliedResult === 'function') result = await suppliedResult(lookupTime);
    if (result instanceof Response) return result;
    result = withFilter(result, filter);
    sourceAt = result.source_retrieved_at ?? null;
    const freeResult = (value) => typeof free === 'function' ? free(value) : !!free;
    if (quote && !quoted && !freeResult(result)) {
      const saved = await quote.fetch('https://results.internal/quote-cache', {
        method: 'POST', body: JSON.stringify({ result }),
      });
      if (!saved.ok) return fail('company_lookup_unavailable', 503);
      quoted = await saved.json();
      result = quoted.result;
      sourceAt = result.source_retrieved_at ?? null;
    }
    const isFree = !deferred && !discoveryOnly && freeResult(result);
    const paymentScope = !deferred && !discoveryOnly && scopeForResult ? scopeForResult(result) : scope;
    if (probe && !discoveryOnly) probe.result = result;
    if (freeSample) return json(result);
    if (isFree && !bearer && (!baseProof || free === true)) return json(result);
    if (amountForResult && !isFree && !discoveryOnly) amount = amountForResult(result);
    const units = !isFree || baseProof ? usdUnits(amount) : undefined;
    let prepaidError;
    if (bearer) {
      const response = await prepaidRequest(env, '/prepaid/purchase', { keyHash, scope: paymentScope, result, units, free: isFree, sample, oncePerOrder, perBlock,
        requiresCap: !allowPrepaid, retryId: prepaidRetry?.id, docsExample: terms.docsExample, requestId, ...attribution });
      if (response.ok) return response;
      const { error, weekly_cap, quoted_usdc, ...details } = await response.json();
      if (error === 'daily_cap_reached') return fail({ message: error, details }, response.status);
      if (weekly_cap) return fail({ message: error, details: { weekly_cap, quoted_usdc } }, response.status);
      if (error === 'sample_requires_top_up') {
        return fail({ message: error, details: { prepaid: prepaidOffer, docs_url: docsUrl } }, response.status);
      }
      if (error === 'sample_funding_history_unavailable') {
        return fail(error, response.status, sourceAt, { 'Retry-After': response.headers.get('Retry-After') });
      }
      if (response.status !== 402) return fail(error, response.status);
      prepaidError = error;
    }
    if (isFree && !baseProof) return json(result);
    if (baseProof) {
      if (!x402Enabled) return isFree ? json(result) : fail('base_settlement_unavailable', 503, sourceAt);
      proof ??= await parseX402(legacyX402 ?? modernX402, version);
      if (!proof) return isFree ? json(result) : fail('invalid_x402_credential', 400, sourceAt);
      if (oncePerOrder && proof.units !== units) return fail('invalid_x402_credential', 400, sourceAt);
      const cdpRequest = proof.units === units
        ? cdpSettlementInput(proof, x402Offer(resourceUrl, units, description, discovery, request.method), version)
        : undefined;
      return await settle(env, { ...terms, scope: paymentScope, ...attribution, amount, result, proof, cdpRequest, filter, version, free: isFree, deferredLookup: deferLookup });
    }
    if (x402Only) {
      const offer = x402Offer(resourceUrl, units, description, discovery, request.method,
        probe ? undefined : await readLastVerifiedPaidDelivery(env));
      const response = json({ error: 'payment_required', ...x402ChallengeBody(offer), docs_url: docsUrl, delivery_record_url }, 402, {
        'Payment-Required': offer.header, ...(browserPaywall && { Vary: 'Accept' }),
      });
      return browserPaywall ? browserPaywall(response, offer.v2) : response;
    }
    const { payment } = createPayment(env, pullOnly, !!discoveryOnly);
    const challenge = await payment.charge({
      ...terms, amount, meta: sourceAt === null ? undefined : { source_retrieved_at: sourceAt },
      expires: new Date(quoted?.expiresAt ?? Date.now() + challengeMs),
    })(bearer ? new Request(request.url, { method: request.method }) : request);
    if (!discoveryOnly && !probe) {
      const { id } = Challenge.fromResponse(challenge.challenge);
      const saved = await env.PAY_PER_CALL_STATE.getByName(id).fetch('https://results.internal/', {
        method: 'POST', body: JSON.stringify({ scope, result: deferred ? null : result, docsExample: terms.docsExample }),
      });
      if (!saved.ok) return fail('company_lookup_unavailable', 503, sourceAt);
    }
    const directPayFirst = allowPrepaid && !discoveryOnly && !prepaidError && Number(amount) < 0.01;
    const prepaid = { ...prepaidSteps, ...(directPayFirst && { recommended: false }), amount, ...(supportsSample && {
      sample: publicSampleHint ? { query: 'sample=true', requires_credited_top_up: false, max_rows: 1, next_step: publicSampleHint }
        : { query: 'sample=true', requires_credited_top_up: true, once_per: ['buyer_id', 'funding_wallet'],
        next_step: 'After a credited top-up, add sample=true to the lookup URL for one free non-empty sample of up to 10 rows.' },
    }) };
    const mpp = { ...mppSteps, amount, ...(pullOnly && {
      steps: ['Sign the Tempo pull challenge; do not send a separate transfer. Retry the same URL with the Payment credential.'],
    }) };
    const x402 = x402Enabled ? x402Offer(resourceUrl, units, description, discovery, request.method,
      probe ? undefined : await readLastVerifiedPaidDelivery(env)) : undefined;
    const directPaymentOptions = { ...(x402 && { x402: { ...x402Steps, amount } }), mpp };
    const prepaidOption = { prepaid: allowPrepaid ? prepaid : null };
    const retryHint = request.method === 'POST' ? 'Retry the same JSON request with only one credential.'
      : 'Retry the same URL with only one credential.';
    const payInBrowser = x402 && browserPaywall ? resourceUrl : undefined;
    const exampleMethod = challengeMetadata?.method ?? request.method;
    const payableExampleUrl = discoveryOnly && !discoveryOnly.omitExampleUrl
      ? discoveryExampleUrl(resourceUrl, exampleMethod, discovery.queryParams) : undefined;
    const response = await paymentError(challenge.challenge, sourceAt, true, x402,
      source, {
        hint: discoveryOnly ? [
          discoveryOnly.hint ?? 'Discovery only. Supply a company domain without credentials to get a payable challenge.',
          ...(payableExampleUrl ? [`${exampleMethod} example_url${exampleMethod === 'POST' ? ' with example_input as the request body' : ''} without payment credentials first to get a payable 402 challenge.`] : []),
          'Do not retry the bare URL with payment credentials.',
        ].join(' ')
          : !allowPrepaid ? 'Retry the same URL with one Base x402 or Tempo MPP credential.'
          : prepaidError ? paymentRecovery[prepaidError]
          : directPayFirst
            ? `Pay per call directly with ${x402 ? 'one Base x402 or Tempo MPP credential' : 'a Tempo MPP credential'}, or use a refundable prepaid top-up for batch calls. ${retryHint}`
            : 'Use a refundable prepaid top-up, or pay per call. ' + retryHint,
        ...(discoveryOnly && { discovery_only: true, example_url: payableExampleUrl }),
        ...((discoveryOnly || exposeInputSchema) && { input_schema: discovery.querySchema, example_input: discovery.queryParams }),
        ...(prepaidError && { error: prepaidError, next_step: paymentRecovery[prepaidError] }),
        docs_url: docsUrl, pay_in_browser: payInBrowser, amount_usd: amount, changed_fields: result.changed_fields,
        payment_options: directPayFirst ? { ...directPaymentOptions, ...prepaidOption } : { ...prepaidOption, ...directPaymentOptions },
        ...(quoted && { quote_expires_at: new Date(quoted.expiresAt).toISOString() }),
        filter: result.filter, snapshot_date: result.snapshot_date, sources: result.sources, ...challengeMetadata, operator_quote: operatorTerms,
      }, directPayFirst);
    if (payInBrowser) {
      response.headers.set('Vary', 'Accept');
      if (authorization === null) return browserPaywall(response, x402.v2, operatorTerms);
    }
    return response;
  } catch {
    return fail('company_lookup_unavailable', 503, sourceAt);
  }
}

export class PayPerCallLedger {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.storage = ctx.storage;
    this.env = env;
    this.paymentQueue = Promise.resolve();
    this.refundAlertQueue = Promise.resolve();
    this.refundPayoutQueue = Promise.resolve();
  }

  baseRail() {
    return baseSettlement(this.env);
  }

  cdpRail() {
    return cdpFacilitator(this.env);
  }

  baseInspector() {
    return baseReader(this.env);
  }

  refundPayoutRail(network) {
    return refundPayoutRail(this.env, network);
  }

  queuePayment(run) {
    const next = this.paymentQueue.then(run);
    this.paymentQueue = next.catch(() => {});
    return next;
  }

  recordPaidCall(event) {
    if (recordFollowOn(this.storage, event) === 'duplicate') return;
    if (paidRouteId(event.scope) === 'wallet-check') {
      try {
        saveWalletCheckReport(this.storage, event.result, event.time,
          { transaction: event.transaction, receipt: event.receipt, requestId: event.requestId,
            buyerScope: event.kind === 'prepaid'
              ? event.keyHash && 'prepaid:' + event.keyHash
              : event.payer && 'payer:' + event.payer.toLowerCase() });
      }
      catch { console.warn('Wallet check report unavailable'); }
    }
    const failed = () => console.warn('Outside payer counter unavailable');
    try {
      const expiresAt = recordOutsidePurchase(this.storage, this.env, event);
      if (expiresAt && this.ctx.waitUntil) {
        this.ctx.waitUntil(this.storage.getAlarm()
          .then((alarm) => (alarm === null || expiresAt < alarm) && this.storage.setAlarm(expiresAt)).catch(failed));
      }
    } catch {
      failed();
    }
  }

  async recoverExpiredTempoOrder(key, scope, saved) {
    if (saved.version || saved.expires + 30 > Math.floor(Date.now() / 1000)) return saved;
    const config = mppConfig(this.env);
    if (!config) return saved;
    const receipt = await confirmedTempoPayment({ challenge: saved.challenge }, saved.hash, config);
    if (!receipt) {
      this.storage.kv.delete(key);
      return null;
    }
    const paid = { paid: true, hash: saved.hash, receipt, result: saved.result };
    this.storage.kv.put(key, paid);
    this.recordPaidCall({ scope, payer: saved.payer, transaction: saved.hash, result: paid.result,
      docsExample: saved.docsExample, referralTag: saved.referralTag, rail: config.testnet ? 'tempo-testnet' : 'mpp' });
    notifyPayment(this.ctx, this.env, () => ({
      rail: 'mpp', scope, funders: [saved.payer], units: saved.challenge.request.amount, transaction: saved.hash,
    }));
    return paid;
  }

  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (path === routeHealthStoragePath) {
      if (request.method === 'GET') {
        const report = this.storage.kv.get('latest-route-health');
        return report ? json(report) : json({ status: 'pending', routes: [] }, 503);
      }
      if (request.method === 'PUT') {
        this.storage.kv.put('latest-route-health', await request.json());
        return new Response(null, { status: 204 });
      }
      return new Response(null, { status: 405 });
    }
    if (path === ledgerExportPath) return exportLedgerPage(request, this.storage, this.env);
    if (path === finalizeRefundPath && request.method === 'POST') {
      return finalizePrepaidRefund(request, this.storage, this.env, payoutEligibility);
    }
    if (path === autoRefundPath && request.method === 'POST') {
      const next = this.refundPayoutQueue.then(() =>
        sweepInternalRefunds(this.storage, this.env, (network) => this.refundPayoutRail(network), (run) => this.queuePayment(run)));
      this.refundPayoutQueue = next.catch(() => {});
      return next;
    }
    if (path === refundAlertsPath && request.method === 'POST') {
      const next = this.refundAlertQueue.then(() => checkPrepaidRefundAlerts(request, this.storage, this.env));
      this.refundAlertQueue = next.catch(() => {});
      return next;
    }
    if (path === followOnStatsPath) return listFollowOns(request, this.storage);
    if (path === outsidePayerStatsPath) return listOutsidePayers(request, this.storage, this.env);
    if (path === outsidePaidCallTotalPath) return json(outsidePaidCallTotal(this.storage, this.env));
    if (path === lastVerifiedPaidDeliveryPath && request.method === 'GET') return json(lastVerifiedPaidDelivery(this.storage, this.env));
    if (path === internalRouteRequestsPath) return handleRouteRequestsStorage(request, this.storage);
    if (request.method === 'GET' && (path === walletCheckReportIdPath || isWalletCheckReportPath(path))) {
      return walletCheckReportResponse(this.storage, url, request);
    }
    if (path === legacyFollowOnPath && request.method === 'POST') {
      this.recordPaidCall(await request.json());
      return new Response(null, { status: 204 });
    }
    if (request.method === 'GET' && path === '/paid-order') {
      const paid = this.storage.kv.get(orderKey(url.searchParams.get('scope')));
      return paid?.paid ? paidOrderResponse(paid) : new Response(null, { status: 404 });
    }
    if (request.method === 'POST' && path === '/paid-payment') {
      const { scope, payer, identity, baseAttempt, tempoAttempt, snapshot } = await request.json();
      return this.queuePayment(() => {
        const mapped = this.storage.kv.get('nonce:' + payer + ':' + identity);
        if (mapped && mapped.scope !== scope) return failure('payment_query_mismatch', 400);
        const saved = mapped && this.storage.kv.get(mapped.key);
        if (saved?.paid) return paidOrderResponse({ ...saved, payer }, baseAttempt?.version);
        if (saved?.version && baseAttempt) {
          const amount = baseAttempt.amount ?? formatUnits(BigInt(saved.proof.units), 6);
          if (baseAttempt.proof.units !== usdUnits(amount)) return failure('invalid_x402_credential', 400);
          return this.settlePayment({ ...baseAttempt, amount, scope, result: saved.result });
        }
        if (saved && !saved.version && tempoAttempt) {
          return this.settlePayment({ ...tempoAttempt, scope, result: saved.result });
        }
        if (!mapped && snapshot) {
          const daily = this.storage.kv.get(dailyPurchaseKey(payer, snapshot, scope));
          if (daily?.paid) {
            return baseAttempt ? this.settlePayment({ ...baseAttempt, scope, result: daily.result })
              : paidOrderResponse({ ...daily, payer });
          }
        }
        return new Response(null, { status: 404 });
      });
    }
    if (request.method === 'POST' && path.startsWith('/prepaid/')) {
      const input = await request.json();
      if (path === '/prepaid/mpp-top-up') return this.settlePrepaidMppTopUp(input);
      if (path === '/prepaid/weekly-cap/approval-mpp') return this.settlePrepaidMppTopUp({ ...input, approval: true });
      const purchase = (key) => handlePrepaidLedger(this.storage, path, input, (...args) => verifyBaseDeposit(this.env, ...args),
        (event) => notifyPayment(this.ctx, this.env, () => event), key,
        (payer, funders, debitWallets, receipt) => this.recordPaidCall({
          scope: input.scope, payer, funders, debitWallets, kind: 'prepaid', result: input.result,
          docsExample: input.docsExample, referralTag: input.referralTag, receipt, requestId: input.requestId, keyHash: input.keyHash,
        }));
      if (path === '/prepaid/purchase' && input.oncePerOrder) {
        return this.queuePayment(async () => {
          const key = orderKey(input.scope);
          let saved = this.storage.kv.get(key);
          if (saved && !saved.paid) {
            saved = await this.recoverExpiredTempoOrder(key, input.scope, saved).catch(() => saved);
          }
          if (saved) return saved.paid ? paidOrderResponse(saved) : failure('company_receipt_pending', 503);
          return purchase(key);
        });
      }
      return purchase();
    }
    if (request.method === 'POST' && path === '/settle') {
      const input = await request.json();
      return this.queuePayment(() => this.settlePayment(input));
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
      const now = Date.now();
      if (path === '/daily-cache') {
        const expiresAt = Math.max(now, Date.parse(snapshot.result.source_retrieved_at.slice(0, 10)) + 86_400_000);
        await this.storage.setAlarm(expiresAt);
        const current = this.storage.kv.get('result');
        if (current?.expiresAt > now) return json(current);
        const saved = { result: snapshot.result, expiresAt };
        this.storage.kv.put('result', saved);
        return json(saved);
      }
      if (path === '/quote-cache') {
        const expiresAt = Math.min(now + challengeMs, Date.parse(snapshot.result.snapshot_date) + 86_400_000);
        await this.storage.setAlarm(expiresAt);
        return this.storage.transactionSync(() => {
          const current = this.storage.kv.get('result');
          if (current?.expiresAt > now) return json(current);
          const saved = { result: snapshot.result, expiresAt };
          this.storage.kv.put('result', saved);
          return json(saved);
        });
      }
      const expiresAt = now + (path === '/cache' ? 2 * 60_000 : snapshotMs);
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
      const { alert, ...recorded } = payment;
      this.storage.kv.put('result', { ...snapshot, ...recorded });
      if (alert && !snapshot.receipt && recorded.receipt && this.ctx.waitUntil) {
        const transaction = Receipt.deserialize(recorded.receipt).reference;
        const time = Date.now();
        const payment = confirmedTempoPaymentDetails(alert, transaction, mppConfig(this.env));
        this.ctx.waitUntil(payment.then((confirmed) => confirmed && this.env.PAY_PER_CALL_STATE.getByName(payPerCallLedgerName)
          .fetch('https://results.internal' + legacyFollowOnPath, { method: 'POST', body: JSON.stringify({
            scope: snapshot.scope, payer: confirmed.payer, receipt: transaction, transaction, time, docsExample: snapshot.docsExample,
            referralTag: alert.referralTag, rail: this.env.MPP_NETWORK === 'tempo' ? 'mpp' : 'tempo-testnet',
          }) })).catch(() => console.warn('Legacy Tempo follow-on purchase counter unavailable')));
        notifyPayment(this.ctx, this.env, async () => {
          const confirmed = await payment;
          return {
            rail: 'mpp', scope: snapshot.scope, funders: confirmed ? [confirmed.payer] : [],
            units: alert.challenge.request.amount, transaction, query: alert.filter ?? snapshot.result.filter,
            companies: snapshot.result.companies,
          };
        });
      }
      return new Response(null, { status: 204 });
    }
    return json(snapshot);
  }

  async settlePrepaidMppTopUp({ keyHash, approvalHash, units, authorization, approval = false }) {
    const pending = () => json({ error: 'prepaid_mpp_receipt_pending',
      next_step: 'Retry the same signed credential; do not send another payment.' }, 503, { 'Retry-After': '5' });
    const failed = () => json({ error: 'top_up_failed',
      next_step: 'The Tempo transaction reverted. Request a new challenge with the same Bearer token and no Payment-Authorization header.' }, 409);
    try {
      const { config, payment } = createPayment(this.env, true, false, true);
      const terms = approval
        ? weeklyCapMppTerms(approvalHash, units, config.secretKey)
        : prepaidMppTerms(keyHash, units, config.secretKey);
      const network = config.testnet ? prepaidMppTestNetwork : prepaidMppNetwork;
      let credential;
      try {
        credential = Credential.deserialize(authorization);
        const { challenge } = credential;
        if (!Challenge.verify(challenge, { secretKey: config.secretKey }) ||
            PaymentRequest.deserialize(challenge.opaque)._mppx_scope !== terms.scope || challenge.request.amount !== String(units) ||
            challenge.request.methodDetails?.chainId !== Number(network.split(':')[1])) throw new Error();
      } catch {
        return json({ error: 'invalid_payment_credential' }, 400);
      }
      const { challenge } = credential;
      const hash = (await tempoPaymentHash(credential, config))?.toLowerCase();
      if (!hash) return json({ error: 'invalid_payment_credential' }, 400);
      const credit = (confirmed) => this.storage.transactionSync(() => approval
        ? creditWeeklyCapMppApproval(this.storage.kv, approvalHash, hash, network, challenge.id, confirmed)
        : creditPrepaidMppTopUp(this.storage.kv, keyHash, hash, network, challenge.id, confirmed));
      const respond = (outcome) => {
        if (outcome.alreadyApproved) return json({ error: 'prepaid_already_approved' }, 409);
        if (outcome.conflict) return json({ error: 'payment_replayed' }, 409);
        if (!outcome.result) return pending();
        if (outcome.event) notifyPayment(this.ctx, this.env, () => outcome.event);
        for (const extra of outcome.extraEvents ?? []) notifyPayment(this.ctx, this.env, () => extra);
        return json(outcome.result, 200, { 'Payment-Receipt': outcome.receipt });
      };
      const prior = credit();
      if (prior.alreadyApproved || prior.conflict || prior.result) return respond(prior);
      const recover = () => confirmedTempoPaymentDetails(credential, hash, config, { allowLateSettlement: true, reportRevert: true });
      const confirmed = await recover();
      if (confirmed?.reverted) return failed();
      if (confirmed) return respond(credit({ ...confirmed, units }));
      const proof = await tempoPull(credential, config);
      const now = Date.now();
      const quoteExpiry = Date.parse(challenge.expires);
      const expiredAfter = Math.max(quoteExpiry + prepaidTopUpExpiryGraceMs, (proof?.validBefore ?? Infinity) * 1000);
      if (now >= expiredAfter) {
        const status = await tempoReceiptStatusAfter(hash, expiredAfter, config);
        if (status === 'reverted') return failed();
        if (status === 'absent') return json({ error: 'top_up_expired',
          next_step: 'Request a new challenge with the same Bearer token and no Payment-Authorization header. Retrying the same credential still credits a matching transfer if it appears later.',
        }, 409);
      }
      if (!proof || proof.validBefore * 1000 <= now || quoteExpiry <= now) return pending();
      const retry = new Request('https://phantompipe.com' + (approval ? weeklyCapMppApprovalPath : prepaidMppTopUpPath), {
        method: 'POST', headers: { 'Payment-Authorization': authorization },
      });
      const paid = await payment.charge(terms)(retry);
      if (paid.status === 402) {
        const confirmedAfterBroadcast = await recover();
        if (confirmedAfterBroadcast?.reverted) return failed();
        return confirmedAfterBroadcast ? respond(credit({ ...confirmedAfterBroadcast, units })) : pending();
      }
      const receipt = (await paid.withReceipt(json(null))).headers.get('Payment-Receipt');
      if (Receipt.deserialize(receipt).reference.toLowerCase() !== hash) return pending();
      return respond(credit({ payer: proof.payer, units, receipt }));
    } catch {
      return pending();
    }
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
    const { scope, amount, description, result, proof, cdpRequest, version, authorization, url, recordedReceipt, previouslyRecorded,
      legacy, free: isFree, filter, oncePerOrder, perPayment, recoverX402, perBlock, docsExample, referralTag, requestId, deferredLookup } = input;
    const attribution = referralTag ? { referralTag } : {};
    const requestReference = requestId ? { requestId } : {};
    const sourceAt = result.source_retrieved_at ?? null;
    const quote = operatorQuote(scope.split(':', 1)[0]);
    const fail = (error, status, date = sourceAt) => failure(error, status, date, undefined, result.data_source, filter, quote);
    const identity = version ? 'base:' + proof.nonce : 'tempo:' + proof.hash;
    const snapshot = perBlock ? 'block-' + result.block_number : result.snapshot_date ?? sourceAt?.slice(0, 10) ?? '';
    const key = oncePerOrder ? orderKey(scope)
      : dailyPurchaseKey(proof.payer, perPayment ? identity.replace(':', '-') : snapshot, scope);
    const nonceKey = 'nonce:' + proof.payer + ':' + identity;
    const paymentIdentity = oncePerOrder ? proof.payer + ':' + identity : identity;
    const mapped = this.storage.kv.get(nonceKey);
    if (mapped && mapped.scope !== scope) return fail('payment_query_mismatch', 400, sourceAt);
    const purchaseKey = mapped?.key ?? key;
    let saved = this.storage.kv.get(purchaseKey);
    const historicalBase = version && proof.units !== undefined && proof.units !== usdUnits(amount);
    if (historicalBase && (!mapped || !saved ||
        (!saved.paid && (saved.identity !== paymentIdentity || saved.proof?.units !== proof.units)))) {
      return isFree ? json(result) : fail('invalid_x402_credential', 400, sourceAt);
    }
    if (oncePerOrder && saved?.paid) return paidOrderResponse(saved);
    const response = (paid) => json(withFilter(paid.result, filter), 200, paid.version
      ? x402Response(paid.hash, proof.payer, version ?? paid.version) : { 'Payment-Receipt': paid.receipt });
    const paymentPayer = oncePerOrder ? { payer: proof.payer } : {};
    const alertPurchase = (paid, { scope: paidScope = scope, payer = proof.payer, units, query = filter,
      example = docsExample, tag = referralTag, originalRequestId = requestId } = {}) => {
      const transaction = paid.hash ?? (paid.receipt && Receipt.deserialize(paid.receipt).reference);
      this.recordPaidCall({ scope: paidScope, payer, transaction, result: paid.result, docsExample: example,
        referralTag: tag, requestId: originalRequestId,
        rail: paid.version ? 'x402' : this.env.MPP_NETWORK === 'tempo' ? 'mpp' : 'tempo-testnet' });
      notifyPayment(this.ctx, this.env, () => ({
        rail: paid.version ? 'x402' : 'mpp', scope: paidScope, funders: [payer],
        transaction,
        units: units ?? usdUnits(amount), query: paid.result.filter ?? query, companies: paid.result.companies,
      }));
    };
    const cdp = version ? this.cdpRail() : null;
    const rail = version ? this.baseRail() : null;
    const knownAttempt = (oncePerOrder || perPayment || recoverX402 || (deferredLookup && saved?.paid)) && mapped && saved;
    if (version && !historicalBase && !knownAttempt && (saved || !isFree)) {
      if (!rail && !cdp) return fail('base_settlement_unavailable', 503, sourceAt);
      if (!saved?.cdpPending && !cdp && await rail.authorizationUsed(proof)) {
        return perPayment ? fail('payment_replayed', 409, sourceAt) : fail('fresh_x402_authorization_required', 400, sourceAt);
      }
      if (!saved?.cdpPending && (proof.validAfter >= Math.floor(Date.now() / 1000) || proof.validBefore <= Math.floor(Date.now() / 1000)
        || proof.validBefore > Math.floor(Date.now() / 1000) + 300)) {
        return fail('invalid_x402_validity_window', 400, sourceAt);
      }
    }
    if (saved?.paid) {
      if (!mapped) this.storage.kv.put(nonceKey, { key: purchaseKey, scope });
      return response(saved);
    }
    if (!saved && purchaseKey !== key) return fail('payment_replayed', 409, sourceAt);
    if (!saved && isFree) return json(result);
    try {
      if (saved?.cdpPending) {
        const view = await this.baseInspector().inspect({ ...saved.proof, ...saved }, true);
        if (view.status === 'paid') {
          const paid = { paid: true, hash: view.hash, result: saved.result, version: saved.version,
            ...(oncePerOrder && { payer: saved.proof.payer }) };
          this.storage.kv.put(purchaseKey, paid);
          alertPurchase(paid, { payer: saved.proof.payer, units: saved.proof.units, example: saved.docsExample,
            tag: saved.referralTag ?? null, originalRequestId: saved.requestId ?? null });
          return oncePerOrder ? paidOrderResponse(paid) : response(paid);
        }
        if (view.status === 'expired') {
          this.storage.kv.delete(purchaseKey);
          if (saved.identity === paymentIdentity) return fail('base_settlement_unavailable', 503, sourceAt);
          saved = null;
        } else {
          return fail('company_receipt_pending', 503, sourceAt);
        }
      }
      if (version && !saved && !cdp && !await rail.canPay(proof.payer, usdUnits(amount))) {
        return fail('insufficient_base_usdc', 402, sourceAt);
      }
      const now = Math.floor(Date.now() / 1000);
      let outcome;
      const recoverBasePending = async () => {
        const basePending = this.storage.kv.get('base-pending');
        if (!basePending) return null;
        const pending = this.storage.kv.get(basePending);
        const pendingRail = rail ?? this.baseRail();
        const settlement = pendingRail
          ? await this.confirmBaseAttempt(pendingRail, basePending, pending, true)
          : await this.baseInspector().inspect({ ...pending.proof, ...pending }, true);
        if (settlement.status === 'pending') {
          return fail('company_receipt_pending', 503, sourceAt);
        }
        const paid = settlement.status === 'paid'
          ? { paid: true, hash: settlement.hash, result: pending.result, version: pending.version,
            ...(basePending.startsWith('purchase:order::') && { payer: pending.proof.payer }) } : null;
        this.storage.transactionSync(() => {
          if (paid) this.storage.kv.put(basePending, paid);
          else this.storage.kv.delete(basePending);
          this.storage.kv.delete('base-pending');
        });
        if (paid) {
          alertPurchase(paid, {
            scope: basePending.split(':').slice(3).join(':'), payer: pending.proof.payer,
            units: pending.proof.units, query: null, example: pending.docsExample, tag: pending.referralTag ?? null,
            originalRequestId: pending.requestId ?? null,
          });
        }
        if (basePending === purchaseKey) {
          if (paid) return oncePerOrder ? paidOrderResponse(paid) : response(paid);
          if (saved.identity === paymentIdentity) return fail('base_settlement_unavailable', 503, sourceAt);
          saved = null;
        }
        return null;
      };
      const basePending = this.storage.kv.get('base-pending');
      if (basePending && (basePending === purchaseKey || (version && !cdp))) {
        const blocked = await recoverBasePending();
        if (blocked) return blocked;
      }
      if (oncePerOrder && saved && saved.identity !== paymentIdentity) {
        saved = await this.recoverExpiredTempoOrder(purchaseKey, scope, saved);
        if (saved?.paid) return paidOrderResponse(saved);
        if (saved) return fail('company_receipt_pending', 503, sourceAt);
      } else if (saved && saved.identity !== paymentIdentity) {
        if (saved.version || saved.expires + 30 > now) return fail('company_receipt_pending', 503, sourceAt);
        const { config } = createPayment(this.env, true);
        const receipt = await confirmedTempoPayment({ challenge: saved.challenge }, saved.hash, config);
        if (receipt) {
          const paid = { paid: true, receipt, result: saved.result };
          this.storage.kv.put(purchaseKey, paid);
          alertPurchase(paid, { units: saved.challenge.request.amount, example: saved.docsExample, tag: saved.referralTag ?? null,
            originalRequestId: saved.requestId ?? null });
          return response(paid);
        }
        saved = null;
      }
      if (historicalBase && !saved) return fail('invalid_x402_credential', 400, sourceAt);
      if (!saved && isFree) return json(result);
      if (recordedReceipt) {
        const paid = { paid: true, hash: proof.hash, receipt: recordedReceipt, result };
        this.storage.transactionSync(() => {
          this.storage.kv.put(purchaseKey, paid);
          this.storage.kv.put(nonceKey, { key: purchaseKey, scope });
        });
        if (!previouslyRecorded) alertPurchase(paid);
        return response(paid);
      }
      if (version) {
        if (!saved && cdp && cdpRequest) {
          const verified = await cdp.verify(cdpRequest);
          if (verified.status === 'insufficient_funds') return fail('insufficient_base_usdc', 402, sourceAt);
          if (verified.status === 'rejected') return fail('invalid_x402_credential', 400, sourceAt);
          if (verified.status === 'valid') {
            let fromBlock;
            try {
              fromBlock = await this.baseInspector().currentBlock();
            } catch {
              return fail('company_receipt_pending', 503, sourceAt);
            }
            const pendingProof = { ...proof, units: usdUnits(amount) };
            this.storage.transactionSync(() => {
              this.storage.kv.put(purchaseKey, {
                cdpPending: true, fromBlock, version, identity: paymentIdentity, result, proof: pendingProof, expires: proof.validBefore,
                docsExample, ...attribution, ...requestReference,
              });
              this.storage.kv.put(nonceKey, { key: purchaseKey, scope });
            });
            const settled = await cdp.settle(cdpRequest);
            if (settled.status === 'paid') {
              const paid = { paid: true, hash: settled.hash, result, version, ...paymentPayer };
              this.storage.kv.put(purchaseKey, paid);
              alertPurchase(paid);
              return response(paid);
            }
            if (settled.status === 'insufficient_funds' || settled.status === 'rejected') {
              this.storage.transactionSync(() => {
                this.storage.kv.delete(purchaseKey);
                this.storage.kv.delete(nonceKey);
              });
              return fail(settled.status === 'insufficient_funds' ? 'insufficient_base_usdc' : 'company_payment_failed', 402, sourceAt);
            }
            if (settled.status === 'uncertain') {
              const view = await this.baseInspector().inspect({ ...pendingProof, fromBlock }, false);
              if (view.status === 'paid') {
                const paid = { paid: true, hash: view.hash, result, version, ...paymentPayer };
                this.storage.kv.put(purchaseKey, paid);
                alertPurchase(paid);
                return response(paid);
              }
              return fail('company_receipt_pending', 503, sourceAt);
            }
            this.storage.transactionSync(() => {
              this.storage.kv.delete(purchaseKey);
              this.storage.kv.delete(nonceKey);
            });
            console.warn('CDP facilitator settle unavailable, falling back to direct Base settlement', { status: settled.httpStatus });
          } else {
            console.warn('CDP facilitator verify unavailable, falling back to direct Base settlement', { status: verified.httpStatus });
          }
          if (!rail) return fail('base_settlement_unavailable', 503, sourceAt);
          if (await rail.authorizationUsed(proof)) return fail('fresh_x402_authorization_required', 400, sourceAt);
          if (!await rail.canPay(proof.payer, usdUnits(amount))) return fail('insufficient_base_usdc', 402, sourceAt);
        }
        if (!rail) return fail('base_settlement_unavailable', 503, sourceAt);
        if (!saved) {
          const blocked = await recoverBasePending();
          if (blocked) return blocked;
          if (this.storage.kv.get('base-pending')) return fail('company_receipt_pending', 503, sourceAt);
          const transaction = await rail.prepare(proof);
          saved = { ...transaction, version, identity: paymentIdentity, result, proof: { ...proof, units: usdUnits(amount) }, expires: proof.validBefore,
            docsExample, ...attribution, ...requestReference };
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
          return fail('company_payment_expired', 410, sourceAt);
        }
        if (!saved) {
          saved = { hash: proof.hash, identity: paymentIdentity, result, expires: proof.validBefore, challenge: credential.challenge, docsExample,
            ...paymentPayer, ...attribution, ...requestReference };
          this.storage.transactionSync(() => {
            this.storage.kv.put(purchaseKey, saved);
            this.storage.kv.put(nonceKey, { key: purchaseKey, scope });
          });
        } else {
          saved.receipt = await confirmedTempoPayment(credential, saved.hash, config);
        }
        if (!saved.receipt && deadline > Date.now() && saved.expires > now) {
          const retry = new Request(url, { headers: { Authorization: authorization } });
          const paid = await payment.charge({ amount, scope, description,
            meta: deferredLookup ? undefined : { source_retrieved_at: sourceAt } })(retry);
          if (paid.status !== 402) saved.receipt = (await paid.withReceipt(json(result))).headers.get('Payment-Receipt');
        }
        outcome = saved.receipt ? 'paid' : saved.expires + 30 <= now ? 'failed' : 'pending';
        if (saved.receipt) saved.hash = Receipt.deserialize(saved.receipt).reference;
      }
      if (outcome === 'pending') return fail('company_receipt_pending', 503, sourceAt);
      if (outcome === 'failed') {
        this.storage.transactionSync(() => {
          this.storage.kv.delete(purchaseKey);
          if (version) this.storage.kv.delete('base-pending');
        });
        return fail('company_payment_failed', 402, sourceAt);
      }
      const paid = { paid: true, hash: saved.hash, receipt: saved.receipt, result: saved.result, version: saved.version, ...paymentPayer };
      this.storage.transactionSync(() => {
        this.storage.kv.put(purchaseKey, paid);
        if (version) this.storage.kv.delete('base-pending');
      });
      alertPurchase(paid, { ...(historicalBase && { units: proof.units }), example: saved.docsExample, tag: saved.referralTag ?? null,
        originalRequestId: saved.requestId ?? null });
      return response(paid);
    } catch (error) {
      if (version) console.warn('Base payment settlement failed', { errorClass: error.name });
      return fail('company_receipt_pending', 503, sourceAt);
    }
  }

  async alarm() {
    this.storage.kv.delete('result');
    const nextCleanup = expireOutsidePayers(this.storage, this.env);
    if (nextCleanup) await this.storage.setAlarm(nextCleanup);
  }
}
