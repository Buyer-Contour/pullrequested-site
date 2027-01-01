import { createPublicClient, http, isAddressEqual, parseAbi, parseEventLogs, TransactionReceiptNotFoundError, zeroAddress } from 'viem';
import { base, tempo, tempoModerato } from 'viem/chains';
import { hasInternalPayer, internalPaymentPayers } from '../lib/payments/internal-payers.mjs';
import { tempoOusd } from '../lib/payments/mpp.mjs';
import { baseNetwork, basePayTo, baseRpcTransport, baseUsdc, usdUnits } from './pay-per-call-x402.mjs';
import { companiesPath, companiesPrice } from './uk-company-query.mjs';
import { minimumOperatorCap, operatorQuote, operatorQuoteLine } from './operator-quotes.mjs';
import { sendPaymentAlert } from './payment-alerts.mjs';

export const capPath = '/cap/';
export const capExpiryDecisionWindowHours = 24;
const capExpiryDecisionWindowMs = capExpiryDecisionWindowHours * 60 * 60 * 1000;
export const weeklyCapMppApprovalPath = '/api/prepaid/weekly-cap/approval/mpp';
export const sweepExpiredCapsPath = '/prepaid/sweep-expired-caps';
export const cappedCreditRefund = {
  trigger: 'on_request_or_expiry',
  refunded_to: 'original_funding_wallet',
  processing: 'manual',
  arrives_within_hours: 48,
  expiry_decision_window_hours: capExpiryDecisionWindowHours,
  expiry_choices: ['renew', 'refund'],
  expiry_default: 'auto_refund',
  request: 'POST /api/prepaid/refund',
  status: 'GET /api/prepaid/refund?request_id=<request_id>',
  timing: 'At spend-cap expiry, the operator has 24 hours on the approval link to renew or refund unused credit; otherwise leftover credit is automatically queued for refund to the original funding wallet and arrives within 48 hours. Cap resets do not trigger refunds.',
};

export const weeklyCapOffer = {
  route: companiesPath,
  create: '/api/prepaid/weekly-cap',
  approval: '/api/prepaid/weekly-cap/approval',
  mpp_approval: weeklyCapMppApprovalPath,
  operator_page: 'https://phantompipe.com/weekly-cap/',
  docs_url: 'https://phantompipe.com/docs/#weekly-cap',
  minimum_cap_usdc: companiesPrice,
  reset: 'Monday 00:00 UTC (week); 00:00 UTC (day)',
};

export const standingOrderOffer = {
  set_cap: '/api/prepaid/cap',
  cap_hits: '/api/prepaid/cap-hits',
  balance: '/api/prepaid/balance',
  docs_url: 'https://phantompipe.com/docs/standing-order/',
  reset: '00:00 UTC',
};

const routes = new Map([
  ['/api/prepaid/keys', ['POST', '/prepaid/create']],
  ['/api/prepaid/top-up', ['POST', '/prepaid/top-up']],
  ['/api/prepaid/balance', ['GET', '/prepaid/balance']],
  ['/api/prepaid/refund', ['GET, POST', '/prepaid/refund']],
  [weeklyCapOffer.create, ['POST', '/prepaid/weekly-cap']],
  [weeklyCapOffer.approval, ['GET, POST', '/prepaid/weekly-cap/approval']],
  [standingOrderOffer.set_cap, ['POST', '/prepaid/cap']],
  [standingOrderOffer.cap_hits, ['GET', '/prepaid/cap-hits']],
]);
const usdcEvents = parseAbi([
  'event Transfer(address indexed from, address indexed to, uint256 value)',
  'event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)',
]);
const hashPattern = /^0x[\da-f]{64}$/i;
const addressPattern = /^0x[\da-f]{40}$/i;
const refundIdPattern = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/;
const firstDepositUnits = 5_001;
const defaultLastDepositUnits = 10_000;
const lastDepositUnits = 5_000_000;
const depositSlotCount = defaultLastDepositUnits - firstDepositUnits + 1;
const depositCursorKey = 'prepaid:deposit-cursor';
const depositSlotsFullKey = 'prepaid:slots-full-until';
const depositWindow = 24 * 60 * 60;
const miningGrace = 24 * 60 * 60;
const claimGrace = 60 * 60;

export const payPerCallLedgerName = 'company-payment-ledger';
export const prepaidRefundPrefix = 'prepaid:refund:';
export const autoRefundKey = (id) => 'prepaid:refund-auto:' + id;
export const finalizeRefundPath = '/api/internal/prepaid/refunds/finalize';
export const refundAlertsPath = '/api/internal/prepaid/refunds/check-alerts';
export const refundAlertKey = (id) => 'prepaid:refund-alert:' + id;
const hourMs = 3_600_000;
export const prepaidMppTopUpPath = '/api/prepaid/top-up/mpp';
export const prepaidMppNetwork = 'eip155:4217';
export const prepaidMppTestNetwork = 'eip155:42431';
export const prepaidMppTopUpOffer = {
  url: 'https://phantompipe.com' + prepaidMppTopUpPath,
  method: 'POST', network: prepaidMppNetwork, currency: 'OUSD',
  key_header: 'Authorization', credential_header: 'Payment-Authorization',
  min_amount: usdc(firstDepositUnits), max_amount: usdc(lastDepositUnits), default_amount: '0.05',
  docs_url: 'https://phantompipe.com/docs/standing-order/#tempo-mpp',
  acceptance_test: 'https://phantompipe.com/api/health/acceptance?route=prepaid-mpp-top-up',
};
export const weeklyCapMppApprovalOffer = {
  url: 'https://phantompipe.com' + weeklyCapMppApprovalPath,
  method: 'POST', network: prepaidMppNetwork, currency: 'OUSD',
  approval_header: 'Authorization', credential_header: 'Payment-Authorization',
  docs_url: 'https://phantompipe.com/docs/#weekly-cap',
};
export const prepaidOffer = {
  recommended: true,
  scheme: 'Bearer',
  create_key: '/api/prepaid/keys',
  claim_top_up: '/api/prepaid/top-up',
  balance: '/api/prepaid/balance',
  network: baseNetwork,
  currency: 'USDC',
  min_deposit_usdc: usdc(firstDepositUnits),
  max_deposit_usdc: usdc(lastDepositUnits),
  deposit_quote: 'After your first paid call, try the 0.05 USDC starter credit pack: pass ?amount=0.05 on POST /api/prepaid/keys, or on POST /api/prepaid/top-up with the Bearer key and no body. Credit equals the amount paid; unused credit is refundable. Failed lookups and empty results are not charged. For a 5 USDC top-up in one transfer, pass ?amount=5.00 on POST /api/prepaid/keys or on POST /api/prepaid/top-up with the Bearer key and no body. Request 0.005001 to 5.000000 USDC with up to six decimal places. The quote may differ slightly. Without amount, new quotes from /api/prepaid/keys use the default 0.005001–0.010000 USDC range. Send the exact quoted amount as a direct Base USDC transfer, not an x402 payment.',
  balance_policy: 'Unused balance never expires and is refunded on request to the wallet that paid.',
  refund: {
    request: 'POST /api/prepaid/refund',
    status: 'GET /api/prepaid/refund?request_id=<request_id>',
    instructions: 'Use the same Bearer key and JSON {"refund_address":"0x…"} with a wallet that funded the key. For tracked balances, only that wallet’s unspent share is reserved and queued for manual payout in Base USDC. Purchases use funds in first-funder order. For older keys without full tracking, the remaining balance is reserved for DANE to verify eligible amounts and funding wallets.',
  },
};

export const prepaidSteps = {
  ...prepaidOffer,
  mpp_top_up: prepaidMppTopUpOffer,
  request_header: 'Authorization: Bearer <key>',
  receipt_header: 'Prepaid-Receipt',
  steps: [
    'POST /api/prepaid/keys (use ?amount=0.05 for the starter pack) and save the key, which is shown once.',
    'Send the exact deposit.amount_usdc in native Base USDC to deposit.pay_to before deposit.expires_at.',
    'After finalization, POST /api/prepaid/top-up with the Bearer key and JSON {"tx_hash":"0x…"} before deposit.claim_by.',
    'Check GET /api/prepaid/balance and retry the same data URL with the Bearer key.',
  ],
};

export const prepaidRecovery = {
  invalid_prepaid_key: 'Use Authorization: Bearer <key> with the key returned by POST /api/prepaid/keys.',
  invalid_deposit_amount: 'Pass one amount query parameter as a decimal in USDC from 0.005001 to 5.000000, with at most six fractional digits.',
  invalid_top_up: 'POST JSON {"tx_hash":"0x…"} with the Bearer key and the 32-byte Base transaction hash.',
  invalid_refund_address: 'POST JSON {"refund_address":"0x…"} with a wallet that funded the Bearer key.',
  refund_address_not_funder: 'Use the address and network of a wallet that funded this key.',
  prepaid_quote_requires_empty_body: 'Request a quote with ?amount and no body. To claim a transfer, remove the amount query parameter and send JSON {"tx_hash":"0x…"}.',
  deposit_not_finalized: 'Wait for Base finalization and retry the same claim with the same hash and key. Do not send another transfer.',
  deposit_claim_window_expired: 'POST /api/prepaid/keys?amount=0.10 (replace 0.10 with the amount you want) with the same Bearer key for fresh deposit instructions.',
  approval_claim_window_expired: 'Do not send another transfer. If you have not paid, ask your agent for a new approval link.',
  no_matching_deposit: 'Check that a direct, finalized Base USDC transfer (not an x402 payment) used the exact reserved amount and address before expires_at.',
  deposit_already_claimed: 'Use the key for the buyer that claimed this deposit; do not send another transfer to retry the claim.',
  prepaid_rpc_unavailable: 'Retry the same claim with the same hash and key later. Do not send another transfer.',
  sample_requires_prepaid_key: 'Add Authorization: Bearer <key> after crediting a Base USDC top-up, or remove sample=true for a regular lookup.',
  sample_requires_top_up: 'Claim a finalized Base USDC top-up with this key, then retry the same URL with sample=true.',
  sample_already_used: 'The sample limit applies to the buyer and each funding wallet across keys. Remove sample=true for a regular lookup.',
  sample_funding_history_unavailable: 'Wait for Retry-After, then retry the same sample URL with the same key.',
  insufficient_prepaid_balance: 'Check GET /api/prepaid/balance and credit a top-up with the same Bearer key, or remove it and use one of the other rails.',
  prepaid_weekly_cap_pending: 'Have your operator fund and confirm the original approval link before using this key.',
  prepaid_daily_cap_exceeded: 'Stop paid calls for this UTC day. Check the next quote before retrying.',
  prepaid_weekly_cap_exceeded: 'Stop paid calls until Monday 00:00 UTC. Adding funds does not increase your cap.',
  prepaid_weekly_cap_route_mismatch: 'This capped key can only spend on the route shown in its operator approval.',
  prepaid_cap_expired: 'Spending has expired. Have your operator open the approval link to renew or refund within 24 hours; otherwise unused credit is automatically queued for refund.',
  prepaid_cap_no_expiry: 'This capped key has no spend expiry to renew.',
  prepaid_cap_already_refunded: 'Unused credit on this capped key has already been queued or refunded.',
  invalid_approval_action: 'POST {"tx_hash":"0x…"} to confirm a Base USDC deposit, {"action":"renew","expires_at":"…"} to extend an expiring cap, or {"action":"refund"} to refund unused credit.',
  prepaid_call_price_exceeded: 'Do not pay per call automatically. Ask your operator to review the quoted price.',
  daily_cap_reached: 'Wait until resets_at before retrying. Read GET /api/prepaid/cap-hits with the same Bearer key.',
  daily_cap_spend_tracking_pending: 'Earlier spend on this key may be untracked. Retry at resets_at or create a new key.',
};

const json = (body, status = 200, headers) => Response.json(body, {
  status, headers: { 'Cache-Control': 'no-store', ...headers },
});
const error = (name, status, headers) => json({
  error: name, ...(Object.hasOwn(prepaidRecovery, name) && { next_step: prepaidRecovery[name] }),
}, status, headers);

function usdc(units) {
  const value = BigInt(units);
  return String(value / 1_000_000n) + '.' + String(value % 1_000_000n).padStart(6, '0');
}

function positiveUnits(amount) {
  if (typeof amount !== 'string' || !/^(?:[0-4](?:\.[0-9]{1,6})?|5(?:\.0{1,6})?)$/.test(amount)) return null;
  const [whole, fraction = ''] = amount.split('.');
  const units = Number(whole) * 1_000_000 + Number(fraction.padEnd(6, '0'));
  return units > 0 ? units : null;
}

export function depositAmountUnits(amount) {
  const units = positiveUnits(amount);
  return units >= firstDepositUnits ? units : null;
}

function randomToken(prefix) {
  return prefix + Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex');
}

async function tokenHash(token) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return Buffer.from(hash).toString('hex');
}

export async function prepaidKeyHash(authorization) {
  const match = /^Bearer (pp_[a-f0-9]{64})$/i.exec(authorization ?? '');
  if (!match || !/^pp_[a-f0-9]{64}$/.test(match[1])) return null;
  return tokenHash(match[1]);
}

export async function approvalTokenHash(authorization) {
  const match = /^Bearer (pa_[a-f0-9]{64})$/.exec(authorization ?? '');
  return match ? tokenHash(match[1]) : null;
}

export function prepaidRequest(env, path, input) {
  return env.PAY_PER_CALL_STATE.getByName(payPerCallLedgerName).fetch('https://results.internal' + path, {
    method: 'POST', body: JSON.stringify(input),
  });
}

export async function sweepExpiredPrepaidCaps(env) {
  if (!env.PAY_PER_CALL_STATE) return null;
  const response = await prepaidRequest(env, sweepExpiredCapsPath, {});
  return response.ok ? response.json() : null;
}

export async function runPrepaidRefundAlerts(env) {
  if (!env.PAY_PER_CALL_STATE || !env.AGENTMAIL_API_KEY) return;
  const response = await prepaidRequest(env, refundAlertsPath, {});
  if (!response.ok || (await response.json()).failed) throw new Error('Prepaid refund alert check failed');
}

async function smallJson(request) {
  if (!request.body || Number(request.headers.get('Content-Length')) > 512) return null;
  const reader = request.body.getReader();
  const bytes = new Uint8Array(512);
  let length = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (length + value.length > bytes.length) {
      await reader.cancel();
      return null;
    }
    bytes.set(value, length);
    length += value.length;
  }
  try {
    return JSON.parse(new TextDecoder().decode(bytes.subarray(0, length)));
  } catch {
    return null;
  }
}

function parseFutureUtc(value, now = Date.now()) {
  const parsed = typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)
    ? Date.parse(value) : NaN;
  if (!Number.isFinite(parsed) || parsed <= now ||
      new Date(parsed).toISOString().replace('.000Z', 'Z') !== value.replace('.000Z', 'Z')) {
    return null;
  }
  return parsed;
}

function validateCap(route, weekly, daily, expiresAt, maxPrice) {
  const minimum = minimumOperatorCap(route);
  if (!minimum) return error('invalid_prepaid_cap_route', 400);
  const minimumUnits = Number(usdUnits(minimum));
  const weeklyUnits = positiveUnits(weekly);
  const dailyUnits = positiveUnits(daily);
  if ((weeklyUnits !== null && weeklyUnits < minimumUnits) || (dailyUnits !== null && dailyUnits < minimumUnits)) {
    return json({
      error: 'prepaid_cap_below_row_price',
      next_step: 'Set both caps to at least ' + minimum + ' USDC, this route’s minimum charge.',
    }, 400);
  }
  if (!weeklyUnits || !dailyUnits || dailyUnits > weeklyUnits) return error('invalid_prepaid_cap', 400);
  const now = Date.now();
  const expiry = expiresAt !== undefined ? parseFutureUtc(expiresAt, now) : undefined;
  if (expiresAt !== undefined && expiry === null) {
    return error('invalid_prepaid_cap_expiry', 400);
  }
  const maxPriceUnits = positiveUnits(maxPrice);
  if (maxPrice !== undefined && (!maxPriceUnits || maxPriceUnits < minimumUnits || maxPriceUnits > dailyUnits)) {
    return error('invalid_prepaid_max_call_price', 400);
  }
  return { route, weeklyUnits, dailyUnits,
    ...(expiry !== undefined && { expiresAt: expiry, windowMs: Math.max(60_000, expiry - now), decisionWindowMs: capExpiryDecisionWindowMs }),
    ...(maxPriceUnits && { maxPriceUnits }) };
}

export function readWeeklyCapQuote(request, pathname) {
  const route = '/api/mpp/' + pathname.slice(capPath.length);
  let quote = operatorQuote(route);
  if (!quote) return error('not_found', 404);
  if (!['GET', 'HEAD'].includes(request.method)) return error('method_not_allowed', 405, { Allow: 'GET, HEAD' });
  const { searchParams } = new URL(request.url);
  const weekly = searchParams.getAll('weekly');
  const daily = searchParams.getAll('daily');
  const expiry = searchParams.getAll('expires_at');
  const maxPrice = searchParams.getAll('max_price_per_call_usdc');
  if (weekly.length || daily.length || expiry.length || maxPrice.length) {
    if ((weekly.length || daily.length) && (weekly.length !== 1 || daily.length !== 1) ||
        expiry.length > 1 || maxPrice.length > 1) return error('invalid_prepaid_cap', 400);
    const weeklyLimit = weekly[0] ?? quote.weekly_hard_cap_usdc;
    const dailyLimit = daily[0] ?? quote.daily_cap_usdc;
    const caps = validateCap(route, weeklyLimit, dailyLimit, expiry[0], maxPrice[0]);
    if (caps instanceof Response) return caps;
    const weekly_cap_url = quote.weekly_cap_url + '?' + new URLSearchParams({
      ...(weekly.length && { weekly: weeklyLimit, daily: dailyLimit }), ...(expiry.length && { expires_at: expiry[0] }),
      ...(maxPrice.length && { max_price_per_call_usdc: maxPrice[0] }),
    });
    quote = { ...quote, weekly_hard_cap_usdc: weeklyLimit, daily_cap_usdc: dailyLimit, weekly_cap_url };
    quote.line = operatorQuoteLine(quote);
  }
  return new Response(request.method === 'HEAD' ? null : JSON.stringify({
    operator_quote: quote,
    refund: cappedCreditRefund,
    create: {
      method: 'POST', url: 'https://phantompipe.com' + weeklyCapOffer.create,
      body: {
        route,
        weekly_cap_usdc: quote.weekly_hard_cap_usdc, daily_cap_usdc: quote.daily_cap_usdc,
        ...(expiry.length && { expires_at: expiry[0] }),
        ...(maxPrice.length && { max_price_per_call_usdc: maxPrice[0] }),
      },
    },
    instructions: 'The agent creates the capped key and keeps it private. Forward only approval_url; the operator funds it with one Base USDC deposit or Tempo MPP OUSD payment on that link. If expires_at is set, the operator has 24 hours after expiry to renew or refund unused credit before it automatically queues for refund.',
  }), { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=300' } });
}

export async function handlePrepaid(request, env) {
  const { pathname, searchParams } = new URL(request.url);
  const route = routes.get(pathname);
  if (!route) return null;
  const [method, path] = route;
  if (!method.split(', ').includes(request.method)) return error('method_not_allowed', 405, { Allow: method });
  try {
    const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
    if (path === '/prepaid/weekly-cap') {
      if (!(await env.UK_COMPANY_LOOKUPS.limit({ key: 'prepaid:' + ip })).success) {
        return error('prepaid_key_creation_rate_limited', 429, { 'Retry-After': '60' });
      }
      const terms = await smallJson(request);
      const caps = validateCap(terms?.route === undefined ? companiesPath : terms.route,
        terms?.weekly_cap_usdc, terms?.daily_cap_usdc, terms?.expires_at, terms?.max_price_per_call_usdc);
      if (caps instanceof Response) return caps;
      return await prepaidRequest(env, '/prepaid/create', {
        requestedUnits: Math.max(firstDepositUnits, caps.weeklyUnits), caps,
      });
    }
    if (path === '/prepaid/weekly-cap/approval') {
      const approvalHash = await approvalTokenHash(request.headers.get('Authorization'));
      if (!approvalHash) return error('invalid_prepaid_approval', 401);
      if (request.method === 'GET') return await prepaidRequest(env, path, { approvalHash });
      const body = await smallJson(request);
      if (body?.action === 'renew') {
        if (body.expires_at !== undefined && parseFutureUtc(body.expires_at) === null) {
          return error('invalid_prepaid_cap_expiry', 400);
        }
        return await prepaidRequest(env, '/prepaid/weekly-cap/renew', { approvalHash, expiresAt: body.expires_at });
      }
      if (body?.action === 'refund') {
        return await prepaidRequest(env, '/prepaid/weekly-cap/refund', { approvalHash });
      }
      if (body?.action !== undefined) return error('invalid_approval_action', 400);
      const hash = body?.tx_hash;
      if (typeof hash !== 'string' || !hashPattern.test(hash)) return error('invalid_top_up', 400);
      const limits = await Promise.all(['prepaid-claim-ip:' + ip, 'prepaid-claim-approval:' + approvalHash]
        .map((key) => env.UK_COMPANY_LOOKUPS.limit({ key })));
      if (limits.some(({ success }) => !success)) return error('prepaid_claim_rate_limited', 429, { 'Retry-After': '60' });
      return await prepaidRequest(env, '/prepaid/top-up', { approvalHash, hash: hash.toLowerCase() });
    }
    const quoteTopUp = path === '/prepaid/top-up' && searchParams.has('amount');
    if (path === '/prepaid/create' || quoteTopUp) {
      if (!(await env.UK_COMPANY_LOOKUPS.limit({ key: 'prepaid:' + ip })).success) {
        return error('prepaid_key_creation_rate_limited', 429, { 'Retry-After': '60' });
      }
      const authorization = request.headers.get('Authorization');
      const keyHash = await prepaidKeyHash(authorization);
      if ((quoteTopUp || authorization !== null) && !keyHash) return error('invalid_prepaid_key', 401);
      const amounts = searchParams.getAll('amount');
      const requestedUnits = amounts.length === 1 ? depositAmountUnits(amounts[0]) : undefined;
      if (amounts.length > 1 || requestedUnits === null) return error('invalid_deposit_amount', 400);
      if (quoteTopUp && request.body) return error('prepaid_quote_requires_empty_body', 400);
      return await prepaidRequest(env, '/prepaid/create', { keyHash, requestedUnits });
    }
    const authorization = request.headers.get('Authorization');
    const keyHash = await prepaidKeyHash(authorization);
    if (!keyHash) return error('invalid_prepaid_key', 401);
    if (path === '/prepaid/cap') {
      const capUnits = (await smallJson(request))?.cap_units;
      if (!Number.isSafeInteger(capUnits) || capUnits <= 0) return error('invalid_daily_cap', 400);
      return await prepaidRequest(env, path, { keyHash, capUnits });
    }
    if (path === '/prepaid/cap-hits') {
      const cursors = searchParams.getAll('cursor');
      if (cursors.length > 1 || (cursors.length === 1 && !/^\d{16}$/.test(cursors[0]))) {
        return error('invalid_cap_hit_cursor', 400);
      }
      return await prepaidRequest(env, path, { keyHash, cursor: cursors[0] });
    }
    let hash;
    if (path === '/prepaid/refund') {
      if (request.method === 'GET') {
        const ids = searchParams.getAll('request_id');
        if (ids.length !== 1 || !refundIdPattern.test(ids[0])) return error('invalid_refund_request_id', 400);
        return await prepaidRequest(env, '/prepaid/refund-status', { keyHash, requestId: ids[0] });
      }
      const terms = await smallJson(request);
      const refundAddress = terms?.refund_address;
      if (typeof refundAddress !== 'string' || refundAddress.length !== 42 || !addressPattern.test(refundAddress)) {
        return error('invalid_refund_address', 400);
      }
      const network = terms.network ?? baseNetwork;
      if (![baseNetwork, env.MPP_NETWORK === 'moderato' ? prepaidMppTestNetwork : prepaidMppNetwork].includes(network)) {
        return error('invalid_refund_network', 400);
      }
      return await prepaidRequest(env, path, {
        keyHash, keyIdentifier: 'pp_…' + authorization.slice(-4), refundAddress: refundAddress.toLowerCase(), network,
      });
    }
    if (path === '/prepaid/top-up') {
      hash = (await smallJson(request))?.tx_hash;
      if (typeof hash !== 'string' || !hashPattern.test(hash)) return error('invalid_top_up', 400);
      hash = hash.toLowerCase();
      const limits = await Promise.all(['prepaid-claim-ip:' + ip, 'prepaid-claim-key:' + keyHash]
        .map((key) => env.UK_COMPANY_LOOKUPS.limit({ key })));
      if (limits.some(({ success }) => !success)) return error('prepaid_claim_rate_limited', 429, { 'Retry-After': '60' });
    }
    return await prepaidRequest(env, path, { keyHash, hash });
  } catch {
    return error('prepaid_unavailable', 503);
  }
}

export async function verifyBaseDeposit(env, hash, findReservation, creditedIndices) {
  const rpc = createPublicClient({ chain: base, transport: baseRpcTransport(env.BASE_RPC_URL) });
  let receipt;
  try {
    receipt = await rpc.getTransactionReceipt({ hash });
  } catch (cause) {
    if (cause instanceof TransactionReceiptNotFoundError) return { pending: true };
    throw cause;
  }
  if (receipt.status !== 'success' || receipt.transactionHash.toLowerCase() !== hash) return { logs: [] };
  const finalized = await rpc.getBlock({ blockTag: 'finalized' });
  if (receipt.blockNumber > finalized.number) return { pending: true };
  const block = await rpc.getBlock({ blockNumber: receipt.blockNumber });
  if (block.hash !== receipt.blockHash) return { pending: true };
  const usdcLogs = receipt.logs.filter(({ address }) => isAddressEqual(address, baseUsdc));
  // USDC emits AuthorizationUsed immediately before its corresponding Transfer.
  const authorizers = new Map(parseEventLogs({ abi: usdcEvents, eventName: 'AuthorizationUsed', logs: usdcLogs })
    .filter(({ removed, logIndex }) => !removed && Number.isSafeInteger(logIndex) && logIndex >= 0)
    .map(({ args, logIndex }) => [logIndex + 1, args.authorizer.toLowerCase()]));
  const logs = new Map();
  for (const { args, removed, logIndex } of parseEventLogs({ abi: usdcEvents, eventName: 'Transfer', logs: usdcLogs })) {
    if (removed || !Number.isSafeInteger(logIndex) || logIndex < 0 ||
        isAddressEqual(args.from, zeroAddress) || !isAddressEqual(args.to, basePayTo)) continue;
    const from = args.from.toLowerCase();
    const units = Number(args.value);
    const authorized = authorizers.get(logIndex) === from;
    if (creditedIndices) {
      if (creditedIndices.includes(logIndex)) logs.set(logIndex, { index: logIndex, from, units, authorized });
    } else {
      if (authorized || args.value < BigInt(firstDepositUnits) || args.value > BigInt(lastDepositUnits)) continue;
      const reservation = findReservation(units);
      if (!reservation || block.timestamp < BigInt(reservation.start) ||
          block.timestamp >= BigInt(reservation.expires + miningGrace)) continue;
      logs.set(logIndex, { index: logIndex, from, units, start: reservation.start });
    }
  }
  return { logs: [...logs.values()] };
}

const refundTransferEvents = parseAbi([
  'event Transfer(address indexed from, address indexed to, uint256 value)',
  'event TransferWithMemo(address indexed from, address indexed to, uint256 value, bytes32 indexed memo)',
]);

async function verifyRefundPayout(env, refund, hash) {
  const baseRefund = refund.network === baseNetwork && refund.currency === 'USDC';
  const chain = baseRefund ? base : refund.currency !== 'OUSD' ? null :
    refund.network === prepaidMppNetwork ? tempo : refund.network === prepaidMppTestNetwork ? tempoModerato : null;
  if (!chain) return false;
  const amount = BigInt(usdUnits(baseRefund ? refund.amount_usdc : refund.amount_ousd));
  const rpc = createPublicClient({ chain, transport: baseRefund ? baseRpcTransport(env.BASE_RPC_URL) : http() });
  if (await rpc.getChainId() !== chain.id) throw new Error('Unexpected refund RPC chain');
  let receipt;
  try {
    receipt = await rpc.getTransactionReceipt({ hash });
  } catch (cause) {
    if (cause instanceof TransactionReceiptNotFoundError) return null;
    throw cause;
  }
  if (baseRefund && receipt.blockNumber > (await rpc.getBlock({ blockTag: 'finalized' })).number) return;
  if (receipt.status !== 'success' || receipt.transactionHash.toLowerCase() !== hash) return false;
  const token = baseRefund ? baseUsdc : tempoOusd;
  const wallets = internalPaymentPayers(env);
  if (!parseEventLogs({
    abi: refundTransferEvents, eventName: baseRefund ? 'Transfer' : undefined,
    logs: receipt.logs.filter(({ address, removed }) => !removed && isAddressEqual(address, token)),
  }).some(({ args: { from, to, value } }) =>
    value === amount && isAddressEqual(to, refund.refund_address) && !isAddressEqual(from, to) &&
    wallets.has(from.toLowerCase()))) return false;
  const block = await rpc.getBlock({ blockNumber: receipt.blockNumber });
  if (block.hash !== receipt.blockHash) return;
  const requestedAt = Date.parse(refund.requested_at);
  return block.timestampMillis != null
    ? Number(block.timestampMillis) >= requestedAt
    : Number(block.timestamp) >= Math.floor(requestedAt / 1000);
}

export async function finalizePrepaidRefund(request, storage, env, eligibleForAutopay) {
  const input = await smallJson(request);
  if (typeof input?.request_id !== 'string' || input.request_id.length !== 36 || !refundIdPattern.test(input.request_id) ||
      typeof input.payout_tx !== 'string' || input.payout_tx.length !== 66 || !hashPattern.test(input.payout_tx)) {
    return error('invalid_refund_finalization', 400);
  }
  return completePrepaidRefund(storage, env, input.request_id, input.payout_tx.toLowerCase(), eligibleForAutopay);
}

export async function completePrepaidRefund(storage, env, request_id, payout_tx, eligibleForAutopay) {
  const refundKey = prepaidRefundPrefix + request_id;
  const payoutKey = 'prepaid:refund-payout:' + payout_tx;
  const claimKey = autoRefundKey(request_id);
  const { kv } = storage;
  const blocked = (refund) => {
    if (!refund) return error('refund_request_not_found', 404);
    if (refund.status === 'refunded' && refund.payout_tx === payout_tx) return json(refund);
    if (refund.status !== 'queued') return error('refund_already_finalized', 409);
    if (kv.get(payoutKey)) return error('refund_payout_already_used', 409);
  };
  let manualClaim;
  const refund = storage.transactionSync(() => {
    const current = kv.get(refundKey);
    const denied = blocked(current);
    if (denied) return denied;
    if (eligibleForAutopay) {
      const claim = kv.get(claimKey);
      if (['in_flight', 'submitted'].includes(claim?.status) && claim.payout_tx !== payout_tx) {
        return error('refund_payout_already_claimed', 409);
      }
      if (claim?.status === 'manual_submitted') {
        manualClaim = claim;
      } else if (!claim && eligibleForAutopay(current, env)) {
        manualClaim = { status: 'manual_submitted', payout_tx, claimed_at: new Date().toISOString() };
        kv.put(claimKey, manualClaim);
      }
    }
    return current;
  });
  if (refund instanceof Response) return refund;
  const sameManualClaim = () => {
    const claim = kv.get(claimKey);
    return manualClaim && claim?.status === 'manual_submitted' && claim.payout_tx === manualClaim.payout_tx &&
      claim.claimed_at === manualClaim.claimed_at;
  };
  const replacing = manualClaim && manualClaim.payout_tx !== payout_tx;
  const claimedPayoutBelongsToAnotherRefund = () => {
    const owner = kv.get('prepaid:refund-payout:' + manualClaim.payout_tx);
    return owner !== undefined && owner !== request_id;
  };
  const clearManualClaim = () => {
    if (!replacing && sameManualClaim()) kv.delete(claimKey);
  };
  let verified;
  try {
    if (replacing && !claimedPayoutBelongsToAnotherRefund()) {
      const prior = await verifyRefundPayout(env, refund, manualClaim.payout_tx);
      if (prior !== null && prior !== false && !claimedPayoutBelongsToAnotherRefund()) {
        return error('refund_payout_already_claimed', 409);
      }
    }
    verified = await verifyRefundPayout(env, refund, payout_tx);
  } catch {
    return error('refund_payout_verification_unavailable', 503);
  }
  return storage.transactionSync(() => {
    const current = kv.get(refundKey);
    const denied = blocked(current);
    if (denied) {
      if (!denied.ok) clearManualClaim();
      return denied;
    }
    if (!verified) {
      if (verified === false) clearManualClaim();
      return error('refund_payout_unverified', 422);
    }
    if (manualClaim && !sameManualClaim()) return error('refund_payout_already_claimed', 409);
    const finalized = { ...current, status: 'refunded', payout_tx, refunded_at: new Date().toISOString() };
    if (manualClaim) kv.put(claimKey, { ...manualClaim, status: 'refunded', payout_tx });
    kv.put(payoutKey, request_id);
    kv.put(refundKey, finalized);
    return json(finalized);
  });
}

export async function checkPrepaidRefundAlerts(request, storage, env) {
  const input = await smallJson(request);
  const id = input?.request_id;
  const now = input?.now === undefined ? Date.now() :
    typeof input.now === 'string' ? Date.parse(input.now) : NaN;
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      (id !== undefined && (typeof id !== 'string' || !refundIdPattern.test(id))) ||
      !Number.isFinite(now) || (input.now !== undefined && !id)) {
    return error('invalid_refund_alert_check', 400);
  }
  const { kv } = storage;
  if (id && !kv.get(prepaidRefundPrefix + id)) return error('refund_request_not_found', 404);
  const counts = { reminders: 0, overdue: 0, failed: 0 };
  if (!env.AGENTMAIL_API_KEY) return error('refund_alerts_unavailable', 503);
  async function check(key) {
    const refund = kv.get(key);
    if (refund?.status !== 'queued') return;
    const requested = Date.parse(refund.requested_at);
    if (!Number.isFinite(requested) || now < requested + 24 * hourMs) return;
    const due = requested + cappedCreditRefund.arrives_within_hours * hourMs;
    const overdue = now > due;
    const marker = overdue ? 'overdue_alerted_at' : 'reminded_at';
    const metadataKey = refundAlertKey(refund.request_id);
    const metadata = kv.get(metadataKey);
    if (metadata?.[marker]) return;
    try {
      const sent = await sendPaymentAlert(env, {
        rail: 'prepaid_refund', scope: '/api/prepaid/refund', receipt: refund.request_id,
        funders: [refund.refund_address], units: usdUnits(refund.amount_ousd ?? refund.amount_usdc),
        manualReview: refund.manual_review_required, network: refund.network, currency: refund.currency,
        keyIdentifier: metadata?.keyIdentifier ?? 'buyer:' + refund.buyer_id.slice(0, 8),
        requestedAt: refund.requested_at, dueBy: new Date(due).toISOString(),
        refundAlert: overdue ? 'overdue' : 'reminder', hoursRemaining: Math.max(0, (due - now) / hourMs),
      });
      if (!sent) {
        counts.failed++;
        return;
      }
    } catch {
      console.warn('Refund alert delivery failed', { request_id: refund.request_id });
      counts.failed++;
      return;
    }
    storage.transactionSync(() => {
      kv.put(metadataKey, { ...kv.get(metadataKey), [marker]: new Date().toISOString() });
    });
    counts[overdue ? 'overdue' : 'reminders']++;
  }
  if (id) await check(prepaidRefundPrefix + id);
  else {
    let startAfter;
    for (;;) {
      const keys = [...kv.list({ prefix: prepaidRefundPrefix, ...(startAfter && { startAfter }), limit: 100 })]
        .map(([key]) => key);
      for (const key of keys) await check(key);
      if (keys.length < 100) break;
      startAfter = keys.at(-1);
    }
  }
  return json(counts);
}

function utcDayStart(now) {
  const day = new Date(now);
  day.setUTCHours(0, 0, 0, 0);
  return day;
}

function capWindows(cap, now = Date.now()) {
  const day = utcDayStart(now);
  const week = new Date(day);
  week.setUTCDate(week.getUTCDate() - (week.getUTCDay() + 6) % 7);
  const dayStart = day.toISOString();
  const weekStart = week.toISOString();
  return {
    dayStart, weekStart,
    dailySpent: cap.dayStart === dayStart ? cap.dailySpent : 0,
    weeklySpent: cap.weekStart === weekStart ? cap.weeklySpent : 0,
  };
}

const capExpiryPrefix = 'prepaid:cap-expiry:';
const capExpiryKey = (id) => capExpiryPrefix + id;

function capDecisionDeadline(cap) {
  return cap.expiresAt + (cap.decisionWindowMs ?? capExpiryDecisionWindowMs);
}

function capExpiryState(account, now = Date.now()) {
  const cap = account?.cap;
  if (!cap || cap.expiresAt === undefined) return null;
  const deadline = capDecisionDeadline(cap);
  let state;
  if (!cap.approvalTx) state = 'pending_approval';
  else if (cap.expiryOutcome === 'refunded') state = 'refunded';
  else if (cap.expiryOutcome === 'auto_refunded') state = 'auto_refunded';
  else if (now < cap.expiresAt) state = 'active';
  else if (BigInt(account.balanceUnits) === 0n) state = 'expired';
  else if (now < deadline) state = 'awaiting_decision';
  else state = 'auto_refund_due';
  return { state, deadline };
}

function defaultRenewExpiry(cap, now = Date.now()) {
  const duration = Number.isFinite(cap.windowMs) && cap.windowMs >= 60_000 ? cap.windowMs : 7 * 86_400_000;
  return Math.max(now, cap.expiresAt ?? now) + duration;
}

function capTerms(cap, account, kv, now = Date.now()) {
  const expiry = account ? capExpiryState(account, now) : null;
  const refunds = expiry && cap.expiryRefundIds?.length && kv
    ? cap.expiryRefundIds.map((rid) => kv.get(prepaidRefundPrefix + rid)).filter(Boolean)
    : null;
  return {
    route: cap.route ?? companiesPath, weekly_cap_usdc: usdc(cap.weeklyUnits), daily_cap_usdc: usdc(cap.dailyUnits),
    approved: !!cap.approvalTx, reset: weeklyCapOffer.reset,
    ...(cap.expiresAt !== undefined && { expires_at: new Date(cap.expiresAt).toISOString() }),
    ...(expiry && {
      decision_deadline: new Date(expiry.deadline).toISOString(),
      expiry_state: expiry.state,
    }),
    ...(refunds?.length && { expiry_refunds: refunds }),
    ...(cap.maxPriceUnits !== undefined && { max_price_per_call_usdc: usdc(cap.maxPriceUnits) }),
  };
}

function capStatus(cap, windows = capWindows(cap), account, kv, now = Date.now()) {
  return {
    ...capTerms(cap, account, kv, now),
    day_start: windows.dayStart, week_start: windows.weekStart,
    daily_remaining_usdc: usdc(cap.dailyUnits - windows.dailySpent),
    weekly_remaining_usdc: usdc(cap.weeklyUnits - windows.weeklySpent),
  };
}

function nextUtcDay(day) {
  return new Date(day.getTime() + 86_400_000).toISOString();
}

function spentOnDay(account, day) {
  return account.dailySpend?.dayStart === day.toISOString() ? account.dailySpend.units : 0;
}

function standingOrderStatus(account, day = utcDayStart(Date.now())) {
  return {
    cap_units: account.standingOrder.capUnits,
    spent_today_units: spentOnDay(account, day),
    resets_at: nextUtcDay(day),
  };
}

function balance(account, kv, now = Date.now()) {
  return {
    buyer_id: account.id, currency: 'USDC', balance: usdc(account.balanceUnits),
    ...(account.cap && { weekly_cap: capStatus(account.cap, capWindows(account.cap, now), account, kv, now) }),
    ...(account.standingOrder && { standing_order: standingOrderStatus(account, utcDayStart(now)) }),
  };
}

function queueAllAccountRefunds(kv, account, { reason, now = Date.now() }) {
  const balanceUnits = BigInt(account.balanceUnits);
  if (balanceUnits <= 0n) return { refunds: [], events: [] };
  const buckets = [];
  const manualReviewBase = !account.funderBalances || account.legacyRefundReview === true;
  let trackedNonBase = 0n;
  for (const [key, rawAmount] of Object.entries(account.funderBalances ?? {})) {
    const units = BigInt(rawAmount ?? 0);
    if (units <= 0n) continue;
    const colon = key.lastIndexOf(':');
    if (colon === -1) {
      if (!manualReviewBase) buckets.push({ bucket: key, network: baseNetwork, refundAddress: key, units, manualReview: false });
    } else {
      trackedNonBase += units;
      buckets.push({
        bucket: key, network: key.slice(0, colon), refundAddress: key.slice(colon + 1), units, manualReview: false,
      });
    }
  }
  if (manualReviewBase) {
    const baseUnits = balanceUnits - trackedNonBase;
    if (baseUnits > 0n) {
      const refundAddress = account.fundingWallets?.[0] ?? zeroAddress;
      buckets.push({ bucket: refundAddress, network: baseNetwork, refundAddress, units: baseUnits, manualReview: true });
    }
  }
  const refunds = [];
  const events = [];
  const dueBy = new Date(now + cappedCreditRefund.arrives_within_hours * 3_600_000).toISOString();
  const requestedAtIso = new Date(now).toISOString();
  const scope = '/api/prepaid/refund';
  for (const item of buckets) {
    const requestId = crypto.randomUUID();
    const refund = {
      request_id: requestId, status: 'queued', buyer_id: account.id, network: item.network,
      currency: item.network === baseNetwork ? 'USDC' : 'OUSD',
      refund_address: item.refundAddress, amount_usdc: usdc(item.units),
      requested_at: requestedAtIso, trigger: reason,
      ...(item.network !== baseNetwork && { amount_ousd: usdc(item.units) }),
      ...(item.manualReview && { manual_review_required: true }),
    };
    kv.put(prepaidRefundPrefix + requestId, refund);
    const keyIdentifier = 'cap:' + account.id.slice(0, 8);
    kv.put(refundAlertKey(requestId), { keyIdentifier });
    account.latestRefunds = { ...account.latestRefunds, [item.bucket]: requestId };
    refunds.push(refund);
    events.push({
      rail: 'prepaid_refund', scope, receipt: requestId, units: item.units, funders: [item.refundAddress],
      keyIdentifier, requestedAt: requestedAtIso, dueBy,
      manualReview: item.manualReview, ...(item.network !== baseNetwork && { network: item.network, currency: 'OUSD' }),
    });
  }
  if (account.funderBalances) {
    for (const key of Object.keys(account.funderBalances)) account.funderBalances[key] = '0';
  }
  account.balanceUnits = '0';
  if (account.cap) {
    account.cap.expiryOutcome = reason === 'auto_expiry_refund' ? 'auto_refunded' : 'refunded';
    account.cap.expiryRefundIds = [...(account.cap.expiryRefundIds ?? []), ...refunds.map(({ request_id }) => request_id)];
  }
  kv.delete?.(capExpiryKey(account.id));
  kv.put('prepaid:account:' + account.id, account);
  return { refunds, events };
}

function maybeAutoRefundExpiredCap(storage, accountKey, notify, now = Date.now()) {
  const { kv } = storage;
  const current = kv.get(accountKey);
  if (!current || capExpiryState(current, now)?.state !== 'auto_refund_due') return current;
  let events = [];
  const updated = storage.transactionSync(() => {
    const fresh = kv.get(accountKey);
    if (!fresh || capExpiryState(fresh, now)?.state !== 'auto_refund_due') return fresh;
    const queued = queueAllAccountRefunds(kv, fresh, { reason: 'auto_expiry_refund', now });
    events = queued.events;
    return fresh;
  });
  for (const event of events) notify?.(event);
  return updated;
}

export function sweepExpiredCaps(storage, notify, now = Date.now()) {
  const { kv } = storage;
  if (!kv.list) return { swept: 0, refunded: 0 };
  const entries = [...kv.list({ prefix: capExpiryPrefix })];
  let swept = 0;
  let refunded = 0;
  for (const [key, entry] of entries) {
    if (!entry || now < entry.decisionDeadline) continue;
    let events = [];
    const didRefund = storage.transactionSync(() => {
      const account = kv.get('prepaid:account:' + entry.buyerId);
      if (!account || !account.cap || account.cap.expiresAt === undefined || !account.cap.approvalTx || account.cap.expiryOutcome) {
        kv.delete?.(key);
        return false;
      }
      if (now < capDecisionDeadline(account.cap)) return false;
      if (BigInt(account.balanceUnits) === 0n) {
        kv.delete?.(key);
        return false;
      }
      events = queueAllAccountRefunds(kv, account, { reason: 'auto_expiry_refund', now }).events;
      return events.length > 0;
    });
    swept++;
    if (didRefund) refunded++;
    for (const event of events) notify?.(event);
  }
  return { swept, refunded };
}

const buyerSampleKey = (id) => 'prepaid:sample:' + id;
const capHitPrefix = (id) => 'prepaid:cap-hit:' + id + ':';
const capHitRetention = 100;
const capHitPageSize = 50;
const capHitKey = (id, sequence) => capHitPrefix(id) + String(sequence).padStart(16, '0');
const spendTrackingStartKey = 'prepaid:spend-tracking-start';
function spendTrackingStart(kv, day) {
  const start = kv.get(spendTrackingStartKey);
  if (start) return start;
  const today = day.toISOString();
  kv.put(spendTrackingStartKey, today);
  return today;
}
const purchaseRetryKey = (id, retryId) => 'prepaid:purchase-retry:' + id + ':' + retryId;
const walletSampleKey = (address) => 'prepaid:sample-wallet:' + address;
const topUpPrefix = 'prepaid:top-up:';
const topUpFundersKey = (id, hash) => 'prepaid:top-up-funders:' + id + ':' + hash;
const creditKey = (hash, index) => 'prepaid:credit:' + baseNetwork + ':' + hash + ':' + index;
const fundingBackfillKey = 'prepaid:funding-backfill';
const fundingBackfills = new WeakMap();

function funderKey(network, wallet) {
  return network === baseNetwork ? wallet : network + ':' + wallet;
}

function recordSampleWallets(kv, id, wallets) {
  for (const wallet of wallets) {
    const key = walletSampleKey(wallet);
    if (!kv.get(key)) kv.put(key, id);
  }
}

function saveFundingWallets(kv, account, hash, logs) {
  const wallets = [...new Set(logs.map(({ from }) => from))];
  account.fundingWallets = [...new Set([...(account.fundingWallets ?? []), ...wallets])];
  if (kv.get(buyerSampleKey(account.id))) recordSampleWallets(kv, account.id, wallets);
  kv.put(topUpFundersKey(account.id, hash), wallets);
}

export function prepaidLedgerFunders(kv, key, value, internal) {
  const [, kind, id, ...suffix] = key.split(':');
  if (kind === 'purchase') return value.funding_wallets;
  if (value.funding_wallet) return [value.funding_wallet];
  const funders = kv.get(topUpFundersKey(id, suffix.join(':')));
  if (Array.isArray(funders)) return funders;
  if (funders === true) {
    const wallets = kv.get('prepaid:account:' + id)?.fundingWallets;
    if (wallets?.length && !hasInternalPayer(internal, wallets)) return wallets;
  }
}

function addFunding(balances, logs) {
  for (const { from, units } of logs) balances[from] = String(BigInt(balances[from] ?? 0) + BigInt(units));
}

function debitFunding(balances, balanceUnits, units) {
  const trackedUnits = Object.values(balances).reduce((sum, amount) => sum + BigInt(amount), 0n);
  const untrackedUnits = BigInt(balanceUnits) - trackedUnits;
  let remaining = BigInt(units) - untrackedUnits;
  const wallets = [];
  if (remaining <= 0n) return wallets;
  for (const [wallet, balance] of Object.entries(balances)) {
    const amount = BigInt(balance);
    const used = amount < remaining ? amount : remaining;
    balances[wallet] = String(amount - used);
    if (used > 0n) wallets.push(wallet.split(':').at(-1));
    remaining -= used;
    if (!remaining) break;
  }
  return untrackedUnits === 0n ? wallets : [];
}

function capClosedForCredit(cap, now) {
  return Boolean(cap && (cap.expiryOutcome || (cap.expiresAt !== undefined && now >= capDecisionDeadline(cap))));
}

export function creditPrepaidMppTopUp(kv, keyHash, hash, network, challengeId, payment) {
  const id = kv.get('prepaid:key:' + keyHash);
  const accountKey = 'prepaid:account:' + id;
  const account = id && kv.get(accountKey);
  if (!account || (account.cap && !account.cap.approvalTx)) return {};
  const receiptKey = topUpPrefix + id + ':' + network + ':' + hash;
  const identityKey = 'prepaid:mpp-credit:' + network + ':' + hash;
  const identity = kv.get(identityKey);
  if (identity && (identity.id !== id || identity.challengeId !== challengeId)) return { conflict: true };
  const prior = kv.get(receiptKey);
  if (prior) return { result: { ...prior, ...balance(account) }, receipt: identity.receipt };
  if (!payment) return {};
  const { payer, units, receipt } = payment;
  if (!account.funderBalances) {
    account.funderBalances = {};
    account.legacyRefundReview = true;
  }
  const deposits = [{ from: payer, units }];
  saveFundingWallets(kv, account, network + ':' + hash, deposits);
  addFunding(account.funderBalances, [{ from: funderKey(network, payer), units }]);
  account.balanceUnits = String(BigInt(account.balanceUnits) + BigInt(units));
  const creditNow = Date.now();
  const extraEvents = capClosedForCredit(account.cap, creditNow)
    ? queueAllAccountRefunds(kv, account, { reason: 'auto_expiry_refund', now: creditNow }).events : [];
  const topUp = { tx_hash: hash, credited_usdc: usdc(units), network, currency_paid: 'OUSD', funding_wallet: payer };
  kv.put(accountKey, account);
  kv.put(receiptKey, topUp);
  kv.put(identityKey, { id, challengeId, receipt });
  return {
    result: { ...topUp, ...balance(account, kv) }, receipt,
    event: { rail: 'prepaid_top_up', scope: prepaidMppTopUpPath, transaction: hash, deposits, network, currency: 'OUSD' },
    extraEvents,
  };
}

export function creditWeeklyCapMppApproval(kv, approvalHash, hash, network, challengeId, payment) {
  const id = kv.get('prepaid:approval:' + approvalHash);
  const accountKey = 'prepaid:account:' + id;
  const account = id && kv.get(accountKey);
  if (!account || !account.cap) return {};
  const receiptKey = topUpPrefix + id + ':' + network + ':' + hash;
  const identityKey = 'prepaid:mpp-credit:' + network + ':' + hash;
  const identity = kv.get(identityKey);
  if (identity && (identity.id !== id || identity.challengeId !== challengeId)) return { conflict: true };
  const prior = kv.get(receiptKey);
  if (prior) {
    return {
      result: { ...prior, ...capTerms(account.cap, account, kv), balance_usdc: usdc(account.balanceUnits) },
      receipt: identity.receipt,
    };
  }
  if (!payment) {
    if (account.cap.approvalTx && account.cap.approvalTx !== hash) return { alreadyApproved: true };
    return {};
  }
  const { payer, units, receipt } = payment;
  if (!account.funderBalances) {
    account.funderBalances = {};
    account.legacyRefundReview = true;
  }
  const deposits = [{ from: payer, units }];
  saveFundingWallets(kv, account, network + ':' + hash, deposits);
  addFunding(account.funderBalances, [{ from: funderKey(network, payer), units }]);
  account.balanceUnits = String(BigInt(account.balanceUnits) + BigInt(units));
  const firstApproval = !account.cap.approvalTx;
  if (firstApproval) {
    account.cap.approvalTx = hash;
    account.cap.approvalNetwork = network;
    if (account.cap.expiresAt !== undefined) {
      kv.put(capExpiryKey(id), { buyerId: id, expiresAt: account.cap.expiresAt, decisionDeadline: capDecisionDeadline(account.cap) });
    }
  }
  const creditNow = Date.now();
  const extraEvents = capClosedForCredit(account.cap, creditNow)
    ? queueAllAccountRefunds(kv, account, { reason: 'auto_expiry_refund', now: creditNow }).events : [];
  const topUp = {
    tx_hash: hash, credited_usdc: usdc(units), network, currency_paid: 'OUSD', funding_wallet: payer,
    ...(firstApproval && { weekly_cap_approval: { route: capTerms(account.cap).route, approved_at: new Date().toISOString() } }),
  };
  kv.put(accountKey, account);
  kv.put(receiptKey, topUp);
  kv.put(identityKey, { id, challengeId, receipt });
  return {
    result: { ...topUp, ...capTerms(account.cap, account, kv), balance_usdc: usdc(account.balanceUnits) }, receipt,
    event: { rail: 'prepaid_top_up', scope: weeklyCapMppApprovalPath, transaction: hash, deposits, network, currency: 'OUSD' },
    extraEvents,
  };
}

function hasVerifiedFundingHistory(kv, { id, fundingWallets }) {
  if (!fundingWallets?.length) return false;
  if (kv.get(fundingBackfillKey) === true) return true;
  const prefix = topUpPrefix + id + ':';
  let hasReceipts = false;
  for (const [key] of kv.list({ prefix })) {
    if (!kv.get(topUpFundersKey(id, key.slice(prefix.length)))) return false;
    hasReceipts = true;
  }
  return hasReceipts;
}

async function backfillFundingWallets(storage, verifyDeposit) {
  const { kv } = storage;
  const startAfter = kv.get(fundingBackfillKey);
  if (startAfter === true) return true;
  const limit = 8;
  const receipts = [...kv.list({ prefix: topUpPrefix, startAfter, limit })];
  const verified = await Promise.all(receipts.map(async ([key, receipt]) => {
    const [id, ...reference] = key.slice(topUpPrefix.length).split(':');
    const hash = reference.join(':');
    if (kv.get(topUpFundersKey(id, hash))) return null;
    const { logs } = await verifyDeposit(hash, undefined, receipt.log_indices);
    if (!logs?.length || logs.length !== receipt.log_indices.length ||
        logs.some(({ index }) => kv.get(creditKey(hash, index)) !== id)) {
      throw new Error('Could not verify an existing prepaid credit');
    }
    return { id, hash, logs };
  }));
  return storage.transactionSync(() => {
    for (const item of verified) {
      if (!item || kv.get(topUpFundersKey(item.id, item.hash))) continue;
      const accountKey = 'prepaid:account:' + item.id;
      const account = kv.get(accountKey);
      saveFundingWallets(kv, account, item.hash, item.logs);
      kv.put(accountKey, account);
    }
    const complete = receipts.length < limit;
    kv.put(fundingBackfillKey, complete ? true : receipts.at(-1)[0]);
    return complete;
  });
}

async function ensureFundingWallets(storage, verifyDeposit) {
  if (!fundingBackfills.has(storage)) {
    const pending = backfillFundingWallets(storage, verifyDeposit).finally(() => fundingBackfills.delete(storage));
    fundingBackfills.set(storage, pending);
  }
  return fundingBackfills.get(storage);
}

function depositInstructions({ units, expires, claimBy }, spendExpiry = Infinity) {
  return {
    network: baseNetwork, asset: baseUsdc, pay_to: basePayTo, amount_usdc: usdc(units),
    expires_at: new Date(Math.min(expires * 1000, spendExpiry)).toISOString(), claim_by: new Date(claimBy * 1000).toISOString(),
  };
}

const previousDepositKey = (units) => 'prepaid:previous-deposit:' + units;

function depositForAmount(kv, account, units) {
  if (account.deposit?.units === units) return account.deposit;
  const previous = kv.get(previousDepositKey(units));
  return previous?.buyerId === account.id ? previous : undefined;
}

function reserveDeposit(kv, now, requestedUnits) {
  const useDefault = requestedUnits === undefined;
  if (useDefault && (kv.get(depositSlotsFullKey) ?? 0) > now) return null;
  const cursor = useDefault ? kv.get(depositCursorKey) ?? firstDepositUnits : requestedUnits;
  const roomAbove = lastDepositUnits - cursor;
  let earliest = Infinity;
  for (let offset = 0; offset < depositSlotCount; offset++) {
    const units = useDefault ? firstDepositUnits + (cursor - firstDepositUnits + offset) % depositSlotCount
      : offset <= roomAbove ? cursor + offset : cursor - (offset - roomAbove);
    const key = 'prepaid:slot:' + units;
    const availableAt = kv.get(key) ?? 0;
    if (availableAt > now) {
      earliest = Math.min(earliest, availableAt);
      continue;
    }
    const expires = now + depositWindow;
    const claimBy = expires + miningGrace + claimGrace;
    kv.put(key, claimBy);
    if (useDefault) kv.put(depositCursorKey, units === defaultLastDepositUnits ? firstDepositUnits : units + 1);
    return { units, start: now, expires, claimBy, ...(useDefault ? {} : { requestedUnits }) };
  }
  if (useDefault) kv.put(depositSlotsFullKey, earliest);
  return null;
}

export async function handlePrepaidLedger(storage, path, input, verifyDeposit, notify, orderKey, recordPurchase) {
  const { kv } = storage;
  if (path === sweepExpiredCapsPath) return json(sweepExpiredCaps(storage, notify));
  if (path === '/prepaid/create') {
    const key = input.keyHash ? null : randomToken('pp_');
    const keyHash = input.keyHash ?? await prepaidKeyHash('Bearer ' + key);
    const approval = key && input.caps ? randomToken('pa_') : null;
    const approvalHash = approval && await tokenHash(approval);
    return storage.transactionSync(() => {
      const id = key ? crypto.randomUUID() : kv.get('prepaid:key:' + keyHash);
      const accountKey = 'prepaid:account:' + id;
      const account = key ? { id, balanceUnits: '0', funderBalances: {}, spendTrackedFromCreation: true } : id && kv.get(accountKey);
      if (!account) return error('invalid_prepaid_key', 401);
      if (account.cap && !account.cap.approvalTx) return error('prepaid_weekly_cap_pending', 403);
      const now = Math.floor(Date.now() / 1000);
      const { requestedUnits } = input;
      if (!account.deposit || now >= account.deposit.claimBy || (requestedUnits !== undefined &&
          requestedUnits !== (account.deposit.requestedUnits ?? account.deposit.units))) {
        const deposit = reserveDeposit(kv, now, requestedUnits);
        if (!deposit) return error('prepaid_deposit_slots_full', 503, { 'Retry-After': '60' });
        if (account.deposit?.claimBy > now) {
          kv.put(previousDepositKey(account.deposit.units), { ...account.deposit, buyerId: id });
        }
        account.deposit = deposit;
        if (approval) {
          account.cap = input.caps;
          kv.put('prepaid:approval:' + approvalHash, id);
        }
        kv.put(accountKey, account);
        if (key) {
          spendTrackingStart(kv, utcDayStart(now * 1000));
          kv.put('prepaid:key:' + keyHash, id);
        }
      }
      const details = { ...balance(account), ...(approval
        ? { approval_url: weeklyCapOffer.operator_page + '#' + approval }
        : { deposit: depositInstructions(account.deposit) }) };
      return key ? json({ key, ...details }, 201) : json(details);
    });
  }
  const id = input.approvalHash
    ? kv.get('prepaid:approval:' + input.approvalHash) : kv.get('prepaid:key:' + input.keyHash);
  const accountKey = 'prepaid:account:' + id;
  let account = id && kv.get(accountKey);
  if (!account) return error(input.approvalHash ? 'invalid_prepaid_approval' : 'invalid_prepaid_key', 401);
  if (path === '/prepaid/weekly-cap/approval-mpp-quote') {
    if (!account.cap) return error('invalid_prepaid_approval', 401);
    if (!input.retry) {
      if (account.cap.approvalTx) return error('prepaid_already_approved', 409);
      const now = Date.now();
      if (account.cap.expiresAt !== undefined && now >= account.cap.expiresAt) return error('prepaid_cap_expired', 409);
    }
    return json({ units: Math.max(firstDepositUnits, account.cap.weeklyUnits) });
  }
  if (path === '/prepaid/weekly-cap/approval') {
    const now = Date.now();
    account = maybeAutoRefundExpiredCap(storage, accountKey, notify, now);
    const terms = capTerms(account.cap, account, kv, now);
    const { expected_rows_per_day, dedup_key } = operatorQuote(terms.route);
    const awaitingDecision = terms.expiry_state === 'awaiting_decision';
    return json({
      ...terms, expected_rows_per_day, dedup_key, refund: cappedCreditRefund,
      ...(account.cap.approvalTx
        ? { balance_usdc: usdc(account.balanceUnits) }
        : { deposit: depositInstructions(account.deposit, account.cap.expiresAt), mpp_approval: weeklyCapMppApprovalOffer }),
      ...(awaitingDecision && {
        expiry_choices: {
          renew: {
            method: 'POST', url: 'https://phantompipe.com' + weeklyCapOffer.approval,
            body: { action: 'renew', expires_at: new Date(defaultRenewExpiry(account.cap, now)).toISOString() },
          },
          refund: {
            method: 'POST', url: 'https://phantompipe.com' + weeklyCapOffer.approval,
            body: { action: 'refund' },
          },
          decision_deadline: terms.decision_deadline,
          default_outcome: 'auto_refund',
        },
      }),
    });
  }
  if (path === '/prepaid/weekly-cap/renew') {
    const now = Date.now();
    account = maybeAutoRefundExpiredCap(storage, accountKey, notify, now);
    return storage.transactionSync(() => {
      const current = kv.get(accountKey);
      if (!current?.cap) return error('invalid_prepaid_approval', 401);
      if (!current.cap.approvalTx) return error('prepaid_weekly_cap_pending', 409);
      if (current.cap.expiresAt === undefined) return error('prepaid_cap_no_expiry', 409);
      if (current.cap.expiryOutcome === 'refunded' || current.cap.expiryOutcome === 'auto_refunded') {
        return error('prepaid_cap_already_refunded', 409);
      }
      const nextExpiry = input.expiresAt !== undefined
        ? parseFutureUtc(input.expiresAt, now)
        : defaultRenewExpiry(current.cap, now);
      if (nextExpiry === null) return error('invalid_prepaid_cap_expiry', 400);
      current.cap.expiresAt = nextExpiry;
      current.cap.windowMs = Math.max(60_000, nextExpiry - now);
      current.cap.decisionWindowMs = current.cap.decisionWindowMs ?? capExpiryDecisionWindowMs;
      current.cap.renewedCount = (current.cap.renewedCount ?? 0) + 1;
      current.cap.lastRenewedAt = now;
      delete current.cap.expiryOutcome;
      kv.put(capExpiryKey(current.id), {
        buyerId: current.id, expiresAt: nextExpiry, decisionDeadline: capDecisionDeadline(current.cap),
      });
      kv.put(accountKey, current);
      return json({ ...capTerms(current.cap, current, kv, now), balance_usdc: usdc(current.balanceUnits), renewed: true });
    });
  }
  if (path === '/prepaid/weekly-cap/refund') {
    const now = Date.now();
    account = maybeAutoRefundExpiredCap(storage, accountKey, notify, now);
    let events = [];
    const response = storage.transactionSync(() => {
      const current = kv.get(accountKey);
      if (!current?.cap) return error('invalid_prepaid_approval', 401);
      if (!current.cap.approvalTx) return error('prepaid_weekly_cap_pending', 409);
      if (current.cap.expiryOutcome === 'refunded' || current.cap.expiryOutcome === 'auto_refunded') {
        const terms = capTerms(current.cap, current, kv, now);
        return json({ ...terms, balance_usdc: usdc(current.balanceUnits), refunds: terms.expiry_refunds ?? [] }, 202);
      }
      if (BigInt(current.balanceUnits) <= 0n) return error('no_refundable_balance', 409);
      const queued = queueAllAccountRefunds(kv, current, { reason: 'operator_refund', now });
      events = queued.events;
      return json({
        ...capTerms(current.cap, current, kv, now), balance_usdc: usdc(current.balanceUnits), refunds: queued.refunds,
      }, 202);
    });
    for (const event of events) notify?.(event);
    return response;
  }
  if (path === '/prepaid/balance') {
    const now = Date.now();
    account = maybeAutoRefundExpiredCap(storage, accountKey, notify, now);
    return json(balance(account, kv, now));
  }
  if (path === '/prepaid/mpp-eligible') {
    account = maybeAutoRefundExpiredCap(storage, accountKey, notify, Date.now());
    if (account.cap && !account.cap.approvalTx) return error('prepaid_weekly_cap_pending', 403);
    if (!input.retry && account.cap?.expiryOutcome) return error('prepaid_cap_already_refunded', 409);
    return new Response(null, { status: 204 });
  }
  if (path === '/prepaid/cap') {
    return storage.transactionSync(() => {
      const current = kv.get(accountKey);
      if (current.cap) return error('weekly_cap_key', 409);
      if (current.standingOrder) {
        return current.standingOrder.capUnits === input.capUnits ? json(balance(current)) : error('daily_cap_already_set', 409);
      }
      const day = utcDayStart(Date.now());
      if (!current.spendTrackedFromCreation && day.toISOString() === spendTrackingStart(kv, day)) {
        const code = 'daily_cap_spend_tracking_pending';
        return json({ error: code, next_step: prepaidRecovery[code], resets_at: nextUtcDay(day) }, 409);
      }
      current.standingOrder = { capUnits: input.capUnits };
      kv.put(accountKey, current);
      return json(balance(current));
    });
  }
  if (path === '/prepaid/cap-hits') {
    if (!account.standingOrder) return json({ hits: [], next_cursor: null });
    const prefix = capHitPrefix(id);
    const entries = [...kv.list({ prefix, ...(input.cursor && { end: prefix + input.cursor }),
      reverse: true, limit: capHitPageSize + 1 })];
    const page = entries.slice(0, capHitPageSize);
    return json({
      hits: page.map(([, hit]) => hit),
      next_cursor: entries.length > page.length ? page.at(-1)[0].slice(prefix.length) : null,
    });
  }
  if (path === '/prepaid/paid-purchase') {
    const { scope, snapshot, retryId } = input;
    const key = retryId ? kv.get(purchaseRetryKey(id, retryId)) : 'prepaid:purchase:' + id + ':' + snapshot + ':' + scope;
    const purchase = key && kv.get(key);
    return purchase?.scope === scope
      ? json(purchase.result, 200, { 'Prepaid-Receipt': purchase.receipt })
      : error('prepaid_purchase_not_found', 404);
  }
  if (path === '/prepaid/refund-status') {
    const refund = kv.get(prepaidRefundPrefix + input.requestId);
    return refund?.buyer_id === id ? json(refund) : error('refund_request_not_found', 404);
  }
  if (path === '/prepaid/refund') {
    const now = Date.now();
    account = maybeAutoRefundExpiredCap(storage, accountKey, notify, now);
    const { refundAddress, network = baseNetwork } = input;
    const bucket = funderKey(network, refundAddress);
    let event;
    const response = storage.transactionSync(() => {
      const current = kv.get(accountKey);
      const manualReview = network === baseNetwork && (!current.funderBalances || current.legacyRefundReview === true);
      const balanceUnits = BigInt(current.balanceUnits);
      const otherRailBalances = manualReview ? Object.entries(current.funderBalances ?? {})
        .filter(([key]) => key.includes(':')) : [];
      const units = manualReview
        ? balanceUnits - otherRailBalances.reduce((sum, [, amount]) => sum + BigInt(amount), 0n)
        : BigInt(current.funderBalances?.[bucket] ?? 0);
      if (units === 0n) {
        const lastId = current.latestRefunds?.[bucket];
        if (lastId) return json(kv.get(prepaidRefundPrefix + lastId), 202);
        if (balanceUnits > 0n && !manualReview && !Object.hasOwn(current.funderBalances ?? {}, bucket)) {
          return error('refund_address_not_funder', 400);
        }
        return error('no_refundable_balance', 409);
      }
      const requestId = crypto.randomUUID();
      const requestedAt = Date.now();
      const refund = {
        request_id: requestId, status: 'queued', buyer_id: id, network, currency: network === baseNetwork ? 'USDC' : 'OUSD',
        refund_address: refundAddress, amount_usdc: usdc(units), requested_at: new Date(requestedAt).toISOString(),
        ...(network !== baseNetwork && { amount_ousd: usdc(units) }),
        ...(manualReview && { manual_review_required: true }),
      };
      kv.put(prepaidRefundPrefix + requestId, refund);
      if (/^pp_…[a-f0-9]{4}$/.test(input.keyIdentifier ?? '')) {
        kv.put(refundAlertKey(requestId), { keyIdentifier: input.keyIdentifier });
      }
      if (!manualReview) current.funderBalances[bucket] = '0';
      else if (current.funderBalances) current.funderBalances = Object.fromEntries(otherRailBalances);
      current.balanceUnits = String(balanceUnits - units);
      current.latestRefunds = { ...current.latestRefunds, [bucket]: requestId };
      if (current.cap?.expiresAt !== undefined && BigInt(current.balanceUnits) === 0n) {
        kv.delete?.(capExpiryKey(id));
        if (requestedAt >= current.cap.expiresAt && !current.cap.expiryOutcome) {
          current.cap.expiryOutcome = 'refunded';
          current.cap.expiryRefundIds = [...(current.cap.expiryRefundIds ?? []), requestId];
        }
      }
      kv.put(accountKey, current);
      event = { rail: 'prepaid_refund', scope: '/api/prepaid/refund', receipt: requestId, units, funders: [refundAddress],
        keyIdentifier: input.keyIdentifier, requestedAt: refund.requested_at,
        dueBy: new Date(requestedAt + cappedCreditRefund.arrives_within_hours * 3_600_000).toISOString(),
        manualReview, ...(network !== baseNetwork && { network, currency: 'OUSD' }) };
      return json(refund, 202);
    });
    if (event) notify?.(event);
    return response;
  }
  if (path === '/prepaid/top-up') {
    if (input.approvalHash && account.cap.approvalTx && account.cap.approvalTx !== input.hash) {
      return error('prepaid_already_approved', 409);
    }
    if (!input.approvalHash && account.cap && !account.cap.approvalTx) return error('prepaid_weekly_cap_pending', 403);
    const receiptKey = topUpPrefix + id + ':' + input.hash;
    const prior = kv.get(receiptKey);
    const fundersKey = topUpFundersKey(id, input.hash);
    if (prior && kv.get(fundersKey)) return json(input.approvalHash ? capTerms(account.cap) : { ...prior, ...balance(account) });
    const claimAt = Math.floor(Date.now() / 1000);
    const expired = input.approvalHash ? 'approval_claim_window_expired' : 'deposit_claim_window_expired';
    if (!prior && (!account.deposit || claimAt >= account.deposit.claimBy)) {
      return error(expired, 409);
    }
    let deposit;
    const findReservation = (units) => depositForAmount(kv, account, units);
    try { deposit = await verifyDeposit(input.hash, findReservation, prior?.log_indices); } catch {
      return error('prepaid_rpc_unavailable', 503);
    }
    if (deposit.pending) return error('deposit_not_finalized', 409);
    if (!deposit.logs.length) return error('no_matching_deposit', 400);
    let event;
    let refundEvents = [];
    const response = storage.transactionSync(() => {
      const current = kv.get(accountKey);
      if (input.approvalHash && current.cap.approvalTx && current.cap.approvalTx !== input.hash) {
        return error('prepaid_already_approved', 409);
      }
      const credited = kv.get(receiptKey);
      if (credited && kv.get(fundersKey)) return json(input.approvalHash ? capTerms(current.cap) : { ...credited, ...balance(current) });
      const now = Math.floor(Date.now() / 1000);
      const logs = credited ? deposit.logs : deposit.logs.filter(({ units, start }) => {
        const reservation = depositForAmount(kv, current, units);
        return reservation && reservation.start === start && now < reservation.claimBy;
      });
      if (!logs.length) return error(expired, 409);
      const keys = logs.map(({ index }) => creditKey(input.hash, index));
      if (credited && (keys.length !== credited.log_indices.length || keys.some((key) => kv.get(key) !== id))) {
        return error('no_matching_deposit', 400);
      }
      if (!credited && keys.some((key) => kv.get(key))) return error('deposit_already_claimed', 409);
      saveFundingWallets(kv, current, input.hash, logs);
      if (credited) {
        kv.put(accountKey, current);
        return json({ ...credited, ...balance(current) });
      }
      const units = logs.reduce((sum, log) => sum + BigInt(log.units), 0n);
      current.balanceUnits = String(BigInt(current.balanceUnits) + units);
      if (!current.funderBalances) {
        current.funderBalances = {};
        current.legacyRefundReview = true;
      }
      addFunding(current.funderBalances, logs);
      if (input.approvalHash) {
        current.cap.approvalTx = input.hash;
        if (current.cap.expiresAt !== undefined) {
          kv.put(capExpiryKey(id), {
            buyerId: id, expiresAt: current.cap.expiresAt, decisionDeadline: capDecisionDeadline(current.cap),
          });
        }
      }
      let extraEvents = [];
      const creditNow = Date.now();
      if (!input.approvalHash && capClosedForCredit(current.cap, creditNow)) {
        extraEvents = queueAllAccountRefunds(kv, current, { reason: 'auto_expiry_refund', now: creditNow }).events;
      }
      const topUp = { tx_hash: input.hash, credited_usdc: usdc(units), log_indices: logs.map(({ index }) => index),
        ...(input.approvalHash && { weekly_cap_approval: { route: capTerms(current.cap).route, approved_at: new Date().toISOString() } }) };
      for (const key of keys) kv.put(key, id);
      kv.put(accountKey, current);
      kv.put(receiptKey, topUp);
      event = { rail: 'prepaid_top_up', scope: '/api/prepaid/top-up', transaction: input.hash, deposits: logs };
      refundEvents = extraEvents;
      return json(input.approvalHash ? capTerms(current.cap) : { ...topUp, ...balance(current, kv) });
    });
    if (event) notify?.(event);
    for (const refundEvent of refundEvents) notify?.(refundEvent);
    return response;
  }
  if (path !== '/prepaid/purchase') return error('not_found', 404);
  const { scope, result, units, free, sample, perBlock, requiresCap, retryId } = input;
  if (requiresCap && !account.cap && !account.standingOrder) return error('unsupported_payment_rail', 400);
  if (account.cap && scope.split(':', 1)[0] !== (account.cap.route ?? companiesPath)) {
    return error('prepaid_weekly_cap_route_mismatch', 403);
  }
  const snapshot = perBlock ? 'block-' + result.block_number : result.snapshot_date ?? result.source_retrieved_at?.slice(0, 10) ?? '';
  const key = sample ? buyerSampleKey(id) : 'prepaid:purchase:' + id + ':' + snapshot + ':' + scope;
  if (sample && !free && kv.get(fundingBackfillKey) !== true && kv.get(key)?.scope !== scope) {
    const ready = await ensureFundingWallets(storage, verifyDeposit).catch(() => false);
    if (!ready) return error('sample_funding_history_unavailable', 503, { 'Retry-After': '5' });
  }
  let event;
  let autoRefundEvents = [];
  const response = storage.transactionSync(() => {
    const account = kv.get(accountKey);
    const purchased = kv.get(key);
    if (purchased?.scope === scope) {
      const saved = purchased.result;
      const data = result.filter && !saved.filter
        ? { ...saved, filter: result.filter, snapshot_date: saved.source_retrieved_at?.slice(0, 10) ?? null }
        : saved;
      return json(data, 200, { 'Prepaid-Receipt': purchased.receipt });
    }
    if (sample) {
      const wallets = account.fundingWallets;
      if (!wallets?.length) return free ? json(result) : error('sample_requires_top_up', 403);
      if (wallets.some((wallet) => {
        const redeemedBy = kv.get(walletSampleKey(wallet));
        return redeemedBy && redeemedBy !== id;
      })) return free ? json(result) : error('sample_already_used', 409);
    }
    if (free) return json(result);
    if (purchased) return error('sample_already_used', 409);
    const cap = account.cap;
    const now = Date.now();
    if (cap && !sample) {
      if (capExpiryState(account, now)?.state === 'auto_refund_due') {
        const queued = queueAllAccountRefunds(kv, account, { reason: 'auto_expiry_refund', now });
        autoRefundEvents = queued.events;
      }
      const windows = capWindows(cap, now);
      const status = capStatus(cap, windows, account, kv, now);
      const debit = Number(units);
      const refusal = !cap.approvalTx ? 'prepaid_weekly_cap_pending'
        : cap.expiresAt !== undefined && now >= cap.expiresAt ? 'prepaid_cap_expired'
        : cap.maxPriceUnits !== undefined && debit > cap.maxPriceUnits ? 'prepaid_call_price_exceeded'
        : debit > cap.weeklyUnits - windows.weeklySpent ? 'prepaid_weekly_cap_exceeded'
        : debit > cap.dailyUnits - windows.dailySpent ? 'prepaid_daily_cap_exceeded' : null;
      if (refusal) {
        return json({
          error: refusal,
          ...(Object.hasOwn(prepaidRecovery, refusal) && { next_step: prepaidRecovery[refusal] }),
          quoted_usdc: usdc(units), weekly_cap: status,
        }, 403);
      }
      account.cap = { ...cap, ...windows, dailySpent: windows.dailySpent + debit, weeklySpent: windows.weeklySpent + debit };
    }
    const day = utcDayStart(now);
    const order = account.standingOrder;
    if (order && !sample) {
      const status = standingOrderStatus(account, day);
      const priceUnits = Number(units);
      if (priceUnits > status.cap_units - status.spent_today_units) {
        order.hitCount = (order.hitCount ?? 0) + 1;
        kv.put(capHitKey(id, order.hitCount), {
          timestamp: new Date(now).toISOString(), route: scope.split(':', 1)[0], price_units: priceUnits, ...status,
        });
        if (order.hitCount > capHitRetention) kv.delete(capHitKey(id, order.hitCount - capHitRetention));
        kv.put(accountKey, account);
        return json({ error: 'daily_cap_reached', price_units: priceUnits, ...status,
          cap_hits: standingOrderOffer.cap_hits }, 402);
      }
    }
    if (!sample && BigInt(account.balanceUnits) < BigInt(units)) return error('insufficient_prepaid_balance', 402);
    let debitWallets;
    if (!sample) {
      debitWallets = account.funderBalances ? debitFunding(account.funderBalances, account.balanceUnits, units) : [];
      if (!debitWallets.length && hasVerifiedFundingHistory(kv, account)) debitWallets = undefined;
      account.balanceUnits = String(BigInt(account.balanceUnits) - BigInt(units));
      if (!account.dailySpend && !account.spendTrackedFromCreation) spendTrackingStart(kv, day);
      account.dailySpend = { dayStart: day.toISOString(), units: spentOnDay(account, day) + Number(units) };
      kv.put(accountKey, account);
    }
    const receipt = crypto.randomUUID();
    if (sample) recordSampleWallets(kv, id, account.fundingWallets);
    kv.put(key, { scope, result, receipt, ...(!sample && account.fundingWallets && { funding_wallets: account.fundingWallets }) });
    if (retryId) kv.put(purchaseRetryKey(id, retryId), key);
    if (orderKey) kv.put(orderKey, { paid: true, result, prepaidReceipt: receipt });
    if (!sample) event = {
      rail: 'prepaid_debit', scope, receipt, units, funders: account.fundingWallets, debitWallets, query: result.filter, companies: result.companies,
    };
    return json(result, 200, { 'Prepaid-Receipt': receipt });
  });
  for (const autoEvent of autoRefundEvents) notify?.(autoEvent);
  if (event) {
    recordPurchase?.(id, event.funders, event.debitWallets, event.receipt);
    notify?.(event);
  }
  return response;
}
