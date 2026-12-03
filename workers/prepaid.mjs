import { createPublicClient, isAddressEqual, parseAbi, parseEventLogs, TransactionReceiptNotFoundError, zeroAddress } from 'viem';
import { base } from 'viem/chains';
import { baseNetwork, basePayTo, baseRpcTransport, baseUsdc } from './pay-per-call-x402.mjs';

const routes = new Map([
  ['/api/prepaid/keys', ['POST', '/prepaid/create']],
  ['/api/prepaid/top-up', ['POST', '/prepaid/top-up']],
  ['/api/prepaid/balance', ['GET', '/prepaid/balance']],
]);
const usdcEvents = parseAbi([
  'event Transfer(address indexed from, address indexed to, uint256 value)',
  'event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)',
]);
const hashPattern = /^0x[\da-f]{64}$/i;
const firstDepositUnits = 5_001;
const lastDepositUnits = 10_000;

export const payPerCallLedgerName = 'company-payment-ledger';
export const prepaidOffer = {
  scheme: 'Bearer',
  create_key: '/api/prepaid/keys',
  claim_top_up: '/api/prepaid/top-up',
  balance: '/api/prepaid/balance',
  network: baseNetwork,
  currency: 'USDC',
};

const json = (body, status = 200, headers) => Response.json(body, {
  status, headers: { 'Cache-Control': 'no-store', ...headers },
});
const error = (name, status, headers) => json({ error: name }, status, headers);

function usdc(units) {
  const value = BigInt(units);
  return String(value / 1_000_000n) + '.' + String(value % 1_000_000n).padStart(6, '0');
}

export async function prepaidKeyHash(authorization) {
  const match = /^Bearer (pp_[a-f0-9]{64})$/i.exec(authorization ?? '');
  if (!match || !/^pp_[a-f0-9]{64}$/.test(match[1])) return null;
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(match[1]));
  return Buffer.from(hash).toString('hex');
}

export function prepaidRequest(env, path, input) {
  return env.PAY_PER_CALL_STATE.getByName(payPerCallLedgerName).fetch('https://results.internal' + path, {
    method: 'POST', body: JSON.stringify(input),
  });
}

async function topUpHash(request) {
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
    const { tx_hash: hash } = JSON.parse(new TextDecoder().decode(bytes.subarray(0, length)));
    return typeof hash === 'string' && hashPattern.test(hash) ? hash.toLowerCase() : null;
  } catch {
    return null;
  }
}

export async function handlePrepaid(request, env) {
  const route = routes.get(new URL(request.url).pathname);
  if (!route) return null;
  const [method, path] = route;
  if (request.method !== method) return error('method_not_allowed', 405, { Allow: method });
  try {
    const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
    if (path === '/prepaid/create') {
      if (!(await env.UK_COMPANY_LOOKUPS.limit({ key: 'prepaid:' + ip })).success) {
        return error('prepaid_key_creation_rate_limited', 429, { 'Retry-After': '60' });
      }
      return await prepaidRequest(env, path, {});
    }
    const keyHash = await prepaidKeyHash(request.headers.get('Authorization'));
    if (!keyHash) return error('invalid_prepaid_key', 401);
    let hash;
    if (path === '/prepaid/top-up') {
      hash = await topUpHash(request);
      if (!hash) return error('invalid_top_up', 400);
      const limits = await Promise.all(['prepaid-claim-ip:' + ip, 'prepaid-claim-key:' + keyHash]
        .map((key) => env.UK_COMPANY_LOOKUPS.limit({ key })));
      if (limits.some(({ success }) => !success)) return error('prepaid_claim_rate_limited', 429, { 'Retry-After': '60' });
    }
    return await prepaidRequest(env, path, { keyHash, hash });
  } catch {
    return error('prepaid_unavailable', 503);
  }
}

export async function verifyBaseDeposit(env, hash, account) {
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
  if (block.timestamp < BigInt(account.createdAt)) return { logs: [] };
  const events = parseEventLogs({ abi: usdcEvents, logs: receipt.logs.filter(({ address }) => isAddressEqual(address, baseUsdc)) });
  if (events.some(({ eventName }) => eventName === 'AuthorizationUsed')) return { logs: [] };
  const logs = events.filter(({ args, removed, logIndex }) =>
    !removed && Number.isSafeInteger(logIndex) && logIndex >= 0 &&
    !isAddressEqual(args.from, zeroAddress) && isAddressEqual(args.to, basePayTo) &&
    args.value === BigInt(account.depositUnits));
  return { logs: [...new Set(logs.map(({ logIndex }) => logIndex))] };
}

function balance(account) {
  return { buyer_id: account.id, currency: 'USDC', balance: usdc(account.balanceUnits) };
}

export async function handlePrepaidLedger(storage, path, input, verifyDeposit) {
  const { kv } = storage;
  if (path === '/prepaid/create') {
    const key = 'pp_' + Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex');
    const keyHash = await prepaidKeyHash('Bearer ' + key);
    return storage.transactionSync(() => {
      const depositUnits = kv.get('prepaid:next-deposit') ?? firstDepositUnits;
      if (depositUnits > lastDepositUnits) return error('prepaid_keys_unavailable', 503);
      const id = crypto.randomUUID();
      const account = { id, depositUnits, balanceUnits: '0', createdAt: Math.floor(Date.now() / 1000) };
      kv.put('prepaid:next-deposit', depositUnits + 1);
      kv.put('prepaid:key:' + keyHash, id);
      kv.put('prepaid:account:' + id, account);
      return json({ key, ...balance(account), deposit: {
        network: baseNetwork, asset: baseUsdc, pay_to: basePayTo, amount_usdc: usdc(depositUnits),
      } }, 201);
    });
  }
  const id = kv.get('prepaid:key:' + input.keyHash);
  const accountKey = 'prepaid:account:' + id;
  const account = id && kv.get(accountKey);
  if (!account) return error('invalid_prepaid_key', 401);
  if (path === '/prepaid/balance') return json(balance(account));
  if (path === '/prepaid/top-up') {
    const receiptKey = 'prepaid:top-up:' + id + ':' + input.hash;
    const prior = kv.get(receiptKey);
    if (prior) return json({ ...prior, ...balance(account) });
    let deposit;
    try { deposit = await verifyDeposit(input.hash, account); } catch {
      return error('prepaid_rpc_unavailable', 503);
    }
    if (deposit.pending) return error('deposit_not_finalized', 409);
    if (!deposit.logs.length) return error('no_matching_deposit', 400);
    return storage.transactionSync(() => {
      const current = kv.get(accountKey);
      const prior = kv.get(receiptKey);
      if (prior) return json({ ...prior, ...balance(current) });
      const keys = deposit.logs.map((index) => 'prepaid:credit:' + baseNetwork + ':' + input.hash + ':' + index);
      if (keys.some((key) => kv.get(key))) return error('deposit_already_claimed', 409);
      const units = BigInt(account.depositUnits) * BigInt(keys.length);
      current.balanceUnits = String(BigInt(current.balanceUnits) + units);
      const topUp = { tx_hash: input.hash, credited_usdc: usdc(units), log_indices: deposit.logs };
      for (const key of keys) kv.put(key, id);
      kv.put(accountKey, current);
      kv.put(receiptKey, topUp);
      return json({ ...topUp, ...balance(current) });
    });
  }
  if (path !== '/prepaid/purchase') return error('not_found', 404);
  const { scope, result, units, free, sample } = input;
  return storage.transactionSync(() => {
    const snapshot = result.snapshot_date ?? result.source_retrieved_at?.slice(0, 10) ?? '';
    const key = sample ? 'prepaid:sample:' + id : 'prepaid:purchase:' + id + ':' + snapshot + ':' + scope;
    const purchased = kv.get(key);
    if (purchased?.scope === scope) {
      return json(purchased.result, 200, { 'Prepaid-Receipt': purchased.receipt });
    }
    if (free) return json(result);
    if (purchased) return error('sample_already_used', 409);
    if (!sample && BigInt(account.balanceUnits) < BigInt(units)) return error('insufficient_prepaid_balance', 402);
    if (!sample) {
      account.balanceUnits = String(BigInt(account.balanceUnits) - BigInt(units));
      kv.put(accountKey, account);
    }
    const receipt = crypto.randomUUID();
    kv.put(key, { scope, result, receipt });
    return json(result, 200, { 'Prepaid-Receipt': receipt });
  });
}
