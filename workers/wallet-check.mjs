import { encodeFunctionData, formatEther, formatUnits, getAddress, parseAbi, zeroAddress } from 'viem';
import { chargeForResult, failure, logRouteHealthFailure } from './pay-per-call.mjs';
import { nextLinksSchema } from './next-routes.mjs';
import { baseNetwork, baseUsdc } from './pay-per-call-x402.mjs';
import { walletCheckReportPath } from './wallet-check-report.mjs';

export const walletCheckPath = '/api/mpp/wallet-check';
export const walletCheckDocs = 'https://phantompipe.com/docs/#wallet-check';
export const walletCheckPrice = '0.0015';
export const walletCheckExample = baseUsdc;
const identityRegistry = '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432';
const source = 'Base mainnet public chain state';
const gaps = [
  'First funder, transaction history and wallet ownership verification are not included.',
  'ERC-8004 reports current agent NFT ownership, not agent reputation, safety or operating status.',
];
const defaultRpc = 'https://mainnet.base.org';
const fallbackRpc = 'https://base-rpc.publicnode.com';
const snapshotTimeoutMs = 2500;
const retryDelayMs = 150;
const retryAfter = '30';
const balanceAbi = parseAbi(['function balanceOf(address owner) view returns (uint256)']);
const addressPattern = /^0x[0-9a-fA-F]{40}$/;
const inputSchema = {
  type: 'object', required: ['address'], additionalProperties: false,
  properties: { address: { type: 'string', pattern: addressPattern.source, not: { const: zeroAddress },
    description: 'A nonzero Base wallet or contract address.' } },
};
const decimal = { type: 'string', pattern: '^[0-9]+(\\.[0-9]+)?$' };
const properties = {
  gaps: { type: 'array', items: { type: 'string' } },
  address: inputSchema.properties.address,
  chain: { const: baseNetwork },
  is_contract: { type: 'boolean' },
  nonce: { type: 'integer', minimum: 0 },
  eth_balance: decimal,
  usdc_balance: decimal,
  erc8004_registered: { type: 'boolean' },
  block_number: { type: 'integer', minimum: 0 },
  source_date: { type: 'string', format: 'date-time' },
  source_retrieved_at: { type: 'string', format: 'date-time' },
  snapshot_date: { type: 'string', format: 'date' },
  basescan_url: { type: 'string', format: 'uri' },
  data_source: { const: source },
  amount_usd: { type: 'string', enum: ['0.001', walletCheckPrice],
    description: 'Price at purchase; a saved result may reflect the previous price.' },
};
export const walletCheckDiscovery = {
  queryParams: { address: walletCheckExample },
  querySchema: inputSchema,
  outputSchema: { type: 'object', required: Object.keys(properties), properties: { ...properties, next: nextLinksSchema,
    report_url: { type: 'string', format: 'uri',
      description: 'Free stable report link for this address. The report returns the latest saved check and its snapshot_id, ' +
        'plus a snapshots list of up to 50 recorded purchases (newest first) with block numbers, timestamps, and links. ' +
        'Read an immutable snapshot with ?snapshot=<snapshot_id>, ?ref=<tx_hash_or_receipt> (Base or Tempo transaction hash, or Prepaid-Receipt), ' +
        'or ?request_id=<id> (send a unique X-Request-Id or Idempotency-Key header on the paid request). ' +
        'If selectors resolve to different snapshots, the report returns 409 snapshot_reference_conflict. ' +
        'Without the report UUID, GET /r/wallet-check by payment reference or with a prepaid Bearer key and request ID. ' +
        'Prepaid receipt recovery also requires the original key. The report does not list payment references or client request IDs.' } } },
  outputExample: {
    gaps, address: walletCheckExample, chain: baseNetwork, is_contract: true, nonce: 1,
    eth_balance: '0', usdc_balance: '0', erc8004_registered: false, block_number: 39_000_000,
    source_date: '2026-01-01T12:00:00.000Z', source_retrieved_at: '2026-01-01T12:03:00.000Z',
    snapshot_date: '2026-01-01', basescan_url: 'https://basescan.org/address/' + walletCheckExample,
    data_source: source, amount_usd: walletCheckPrice,
    report_url: 'https://phantompipe.com' + walletCheckReportPath + 'b60e8104-1ccf-43d3-a0f3-b34554006843',
  },
};

export function normalizeWalletAddress(address) {
  if (typeof address !== 'string' || !addressPattern.test(address) || address === zeroAddress) throw new Error('invalid_address');
  return getAddress(address);
}

export async function readAddress(request, { allowPostQuery = false } = {}) {
  const params = new URL(request.url).searchParams;
  if (request.method === 'GET' || (allowPostQuery && params.size && !request.body)) {
    if (!params.size) return null;
    if (params.size !== 1 || !params.has('address')) throw new Error('invalid_query');
    return normalizeWalletAddress(params.get('address'));
  }
  if (params.size) throw new Error('invalid_query');
  if (!request.body) return null;
  const reader = request.body.getReader();
  const bytes = new Uint8Array(2048);
  let length = 0;
  let body;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (length + value.byteLength > bytes.length) {
        void reader.cancel().catch(() => {});
        throw new Error();
      }
      bytes.set(value, length);
      length += value.byteLength;
    }
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length));
    body = text.trim() ? JSON.parse(text) : {};
  } catch {
    throw new Error('invalid_body');
  } finally {
    reader.releaseLock();
  }
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).some((key) => key !== 'address')) throw new Error('invalid_body');
  return Object.hasOwn(body, 'address') ? normalizeWalletAddress(body.address) : null;
}

function quantity(value) {
  if (typeof value !== 'string' || !/^0x(?:0|[1-9a-f][0-9a-f]{0,63})$/i.test(value)) throw new Error('invalid_rpc_quantity');
  return BigInt(value);
}

function safeInteger(value) {
  const number = Number(quantity(value));
  if (!Number.isSafeInteger(number)) throw new Error('invalid_rpc_integer');
  return number;
}

async function readSnapshot(url, address, watchOnly = false) {
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(snapshotTimeoutMs)]);
  const parallel = (reads) => Promise.all(reads).catch((error) => {
    controller.abort();
    throw error;
  });
  let id = 0;
  async function rpc(method, params) {
    const requestId = ++id;
    const response = await fetch(url, {
      method: 'POST', redirect: 'manual', signal, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: requestId, method, params }),
    });
    const cause = { upstreamStatus: response.status, upstreamRay: response.headers.get('CF-Ray') };
    if (!response.ok) {
      throw new Error('base_rpc_unavailable', { cause: { ...cause, retryAfter: response.headers.get('Retry-After') } });
    }
    const data = await response.json();
    if (data?.jsonrpc !== '2.0' || data.id !== requestId || data.error || !Object.hasOwn(data, 'result')) {
      throw new Error('invalid_rpc_response', { cause: { ...cause, rpcCode: data?.error?.code } });
    }
    return data.result;
  }
  const [chain, block] = await parallel([
    rpc('eth_chainId', []), rpc('eth_getBlockByNumber', ['finalized', false]),
  ]);
  if (quantity(chain) !== 8453n) throw new Error('wrong_rpc_chain');
  const blockNumber = safeInteger(block?.number);
  const sourceDate = new Date(safeInteger(block.timestamp) * 1000).toISOString();
  const data = encodeFunctionData({ abi: balanceAbi, functionName: 'balanceOf', args: [address] });
  async function balanceOf(to) {
    const result = await rpc('eth_call', [{ to, data }, block.number]);
    if (typeof result !== 'string' || !/^0x[0-9a-f]{64}$/i.test(result)) throw new Error('invalid_rpc_balance');
    return BigInt(result);
  }
  const [eth, usdc, registrations, code, nonce] = await parallel([
    rpc('eth_getBalance', [address, block.number]), balanceOf(baseUsdc), balanceOf(identityRegistry),
    ...(!watchOnly ? [
      rpc('eth_getCode', [address, block.number]), rpc('eth_getTransactionCount', [address, block.number]),
    ] : []),
  ]);
  const retrievedAt = new Date().toISOString();
  const balances = {
    eth_balance: formatEther(quantity(eth)), usdc_balance: formatUnits(usdc, 6),
    erc8004_registered: registrations > 0n, block_number: blockNumber, source_date: sourceDate,
    source_retrieved_at: retrievedAt,
  };
  if (watchOnly) return { ...balances, erc8004_registration_count: registrations.toString() };
  if (typeof code !== 'string' || !/^0x(?:[0-9a-f]{2})*$/i.test(code)) throw new Error('invalid_rpc_code');
  return {
    gaps, address, chain: baseNetwork, is_contract: code !== '0x', nonce: safeInteger(nonce),
    ...balances, snapshot_date: retrievedAt.slice(0, 10),
    basescan_url: 'https://basescan.org/address/' + address, data_source: source, amount_usd: walletCheckPrice,
  };
}

export function readWalletWatchSnapshot(env, address) {
  return readSnapshot(env.BASE_RPC_URL?.trim() || 'https://base.drpc.org', address, true);
}

const fail = (error, status, headers) => failure(error, status, null, headers, source);
const terms = { amount: walletCheckPrice, description: 'Base wallet and ERC-8004 agent registration check',
  docsUrl: walletCheckDocs, source, discovery: walletCheckDiscovery };

function rpcFailureReason(error) {
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') return 'timeout_or_abort';
  const { upstreamStatus, rpcCode } = error?.cause ?? {};
  if (upstreamStatus >= 300 && upstreamStatus <= 599) return 'http_' + upstreamStatus;
  if ([429, -32005].includes(rpcCode)) return 'rpc_rate_limit';
  if (error?.message === 'wrong_rpc_chain') return 'wrong_chain';
  if (error?.message?.startsWith('invalid_rpc_') || error?.name === 'SyntaxError') return 'invalid_data';
  return 'other';
}

function retryableRpcFailure(error, reason) {
  if (reason === 'timeout_or_abort' || reason === 'rpc_rate_limit') return true;
  const { upstreamStatus, retryAfter } = error?.cause ?? {};
  if (upstreamStatus !== 429 && !(upstreamStatus >= 500 && upstreamStatus <= 599)) return false;
  if (!retryAfter) return true;
  const delay = /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now();
  return Number.isFinite(delay) && delay <= retryDelayMs;
}

export async function runWalletCheck(env, address, onRpcFailure) {
  let retryUrl;
  for (const url of new Set([env.BASE_RPC_URL?.trim(), defaultRpc, fallbackRpc].filter(Boolean))) {
    try { return await readSnapshot(url, address); }
    catch (error) {
      const reason = rpcFailureReason(error);
      onRpcFailure?.(error, reason);
      if (!retryUrl && retryableRpcFailure(error, reason)) retryUrl = url;
    }
  }
  if (retryUrl) {
    await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    try { return await readSnapshot(retryUrl, address); }
    catch (error) { onRpcFailure?.(error, rpcFailureReason(error)); }
  }
  throw new Error('source_unavailable');
}

export async function handleWalletCheck(request, env) {
  if (request.method !== 'GET' && request.method !== 'POST') {
    const response = fail('method_not_allowed', 405, { Allow: 'GET, POST' });
    return request.method === 'HEAD' ? new Response(null, response) : response;
  }
  let address;
  try { address = await readAddress(request); }
  catch (error) { return fail(error.message, 400); }
  if (address === null) {
    return chargeForResult(request, env, {
      ...terms, scope: walletCheckPath + ':discovery',
      discoveryOnly: { error: 'address_required', hint: 'Discovery only. Supply a Base address without credentials to get a payable challenge.' },
    });
  }
  const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
  return chargeForResult(request, env, {
    ...terms, scope: walletCheckPath + ':' + address, free: false,
    checkLookup: async () => {
      try {
        if (!(await env.UK_COMPANY_LOOKUPS.limit({ key: 'wallet-check:' + ip })).success) {
          return fail('wallet_check_rate_limited', 429, { 'Retry-After': '60' });
        }
      } catch {
        console.warn('wallet_check_source_unavailable', { stage: 'lookup_limit' });
        return fail({ message: 'source_unavailable', details: { charged: false, retry_after_seconds: Number(retryAfter) } },
          503, { 'Retry-After': retryAfter });
      }
    },
    result: async () => {
      const failures = [];
      try {
        return await runWalletCheck(env, address, (error, reason) => {
          failures.push(reason);
          logRouteHealthFailure(request, 'wallet-check:wallet-rpc', error);
        });
      } catch {
        console.warn('wallet_check_source_unavailable', failures.length ? { rpc_failures: failures } : { stage: 'lookup_limit' });
        return fail({ message: 'source_unavailable', details: { charged: false, retry_after_seconds: Number(retryAfter) } },
          503, { 'Retry-After': retryAfter });
      }
    },
  });
}
