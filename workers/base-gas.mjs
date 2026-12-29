import { decodeAbiParameters, formatUnits, toHex } from 'viem';
import { nextLinksSchema } from './next-routes.mjs';
import { chargeForResult, failure, isRouteHealthProbe, logRouteHealthFailure } from './pay-per-call.mjs';
import { baseNetwork } from './pay-per-call-x402.mjs';

export const baseGasPath = '/api/mpp/base-gas';
export const baseGasDocs = 'https://phantompipe.com/docs/#base-gas';
export const baseGasPrice = '0.001';
export const baseGasDescription = 'Poll before sending Base transactions to decide when to send, set maxFeePerGas and priority fees, and budget ETH or USDC transfer costs.';
const baseGasExample = {};
const source = 'Base mainnet eth_feeHistory and Chainlink ETH/USD on Base';
const sourceLicense = 'Public onchain facts; no proprietary vendor API data. Transfer estimates are derived by Phantom Pipe.';
const feed = '0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70';
const sources = ['https://docs.base.org/base-chain/api-reference/ethereum-json-rpc-api/eth_feeHistory',
  'https://data.chain.link/feeds/base/base/eth-usd'];
const rpcFallbacks = [
  'https://base.drpc.org',
  'https://base-rpc.publicnode.com',
  'https://mainnet.base.org',
  'https://base.gateway.tenderly.co',
];
const snapshotTimeoutMs = 2500;
const retryDelayMs = 150;
const retryAfter = '30';
const percentiles = [10, 50, 90];
const bandNames = ['low', 'standard', 'high'];
const ethGas = 21_000n;
const usdcGas = 65_000n;
const gaps = [
  'L2 execution only: excludes the L1 data fee and any operator fee. These are not total transaction fees.',
  'Gas units assume a simple ETH transfer and a typical USDC transfer. Actual USDC gas and future fees can vary.',
];
const amountSchema = { type: 'string', pattern: '^[0-9]+(\\.[0-9]+)?$' };
const integerAmount = { type: 'string', pattern: '^[0-9]+$' };
const timestamp = { type: 'string', format: 'date-time' };
const cost = {
  type: 'object', required: ['gas_units', 'eth', 'usd'],
  properties: { gas_units: { type: 'integer' }, eth: amountSchema, usd: amountSchema },
};
const band = {
  type: 'object', required: ['percentile', 'priority_fee_wei', 'eth_transfer', 'usdc_transfer'],
  properties: { percentile: { enum: percentiles }, priority_fee_wei: integerAmount, eth_transfer: cost, usdc_transfer: cost },
};
const querySchema = {
  type: 'object', required: [], additionalProperties: false,
  properties: { snapshot: { type: 'string', const: 'latest' } },
};
const properties = {
  gaps: { type: 'array', items: { type: 'string' } },
  chain: { const: baseNetwork },
  block_number: { type: 'integer', minimum: 0 },
  block_timestamp: timestamp,
  base_fee_wei: integerAmount,
  eth_usd: amountSchema,
  bands: { type: 'object', required: bandNames, properties: Object.fromEntries(bandNames.map((name) => [name, band])) },
  source_date: timestamp,
  source_retrieved_at: timestamp,
  snapshot_date: { type: 'string', format: 'date' },
  data_source: { const: source },
  data_license: { const: sourceLicense },
  sources: { type: 'array', items: { type: 'string', format: 'uri' } },
  amount_usd: { type: 'string', const: baseGasPrice },
};

function estimates(baseFee, rewards, ethUsd, decimals) {
  function costFor(gas, price) {
    const wei = gas * price;
    return { gas_units: Number(gas), eth: formatUnits(wei, 18), usd: formatUnits(wei * ethUsd, 18 + decimals) };
  }
  return Object.fromEntries(bandNames.map((name, i) => {
    const price = baseFee + rewards[i];
    return [name, { percentile: percentiles[i], priority_fee_wei: rewards[i].toString(),
      eth_transfer: costFor(ethGas, price), usdc_transfer: costFor(usdcGas, price) }];
  }));
}

export const baseGasDiscovery = {
  queryParams: baseGasExample,
  querySchema,
  outputSchema: { type: 'object', required: Object.keys(properties), properties: { ...properties, next: nextLinksSchema } },
  outputExample: {
    gaps, chain: baseNetwork, block_number: 39_000_000, block_timestamp: '2026-01-01T12:03:00.000Z',
    base_fee_wei: '5000000', eth_usd: '3000',
    bands: estimates(5_000_000n, [1_000_000n, 5_000_000n, 10_000_000n], 3000n, 0),
    source_date: '2026-01-01T12:00:00.000Z', source_retrieved_at: '2026-01-01T12:03:01.000Z',
    snapshot_date: '2026-01-01', data_source: source, data_license: sourceLicense, sources, amount_usd: baseGasPrice,
  },
};

function quantity(value) {
  if (typeof value !== 'string' || !/^0x(?:0|[1-9a-f][0-9a-f]{0,63})$/i.test(value)) throw new Error('invalid_rpc_quantity');
  return BigInt(value);
}

function integer(value) {
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('invalid_rpc_integer');
  return Number(value);
}

async function readSnapshot(url) {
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

  const [chain, history] = await parallel([
    rpc('eth_chainId', []), rpc('eth_feeHistory', ['0x1', 'latest', percentiles]),
  ]);
  if (quantity(chain) !== 8453n || !Array.isArray(history?.baseFeePerGas) || history.baseFeePerGas.length !== 2 ||
      !Array.isArray(history.reward) || history.reward.length !== 1 || history.reward[0]?.length !== percentiles.length ||
      !Array.isArray(history.reward[0])) throw new Error('invalid_fee_history');
  const blockNumber = quantity(history.oldestBlock);
  const blockTag = toHex(blockNumber);
  const baseFee = quantity(history.baseFeePerGas[0]);
  const rewards = history.reward[0].map(quantity);
  if (rewards.some((reward, i) => i && reward < rewards[i - 1])) throw new Error('invalid_fee_history');

  const [block, roundData, decimalsData] = await parallel([
    rpc('eth_getBlockByNumber', [blockTag, false]),
    rpc('eth_call', [{ to: feed, data: '0xfeaf968c' }, blockTag]),
    rpc('eth_call', [{ to: feed, data: '0x313ce567' }, blockTag]),
  ]);
  if (quantity(block?.number) !== blockNumber || quantity(block.baseFeePerGas) !== baseFee ||
      !/^0x[0-9a-f]{320}$/i.test(roundData) || !/^0x[0-9a-f]{64}$/i.test(decimalsData)) {
    throw new Error('invalid_base_snapshot');
  }
  const blockTime = integer(quantity(block.timestamp));
  const [round, price, , updatedAt, answeredInRound] = decodeAbiParameters(
    ['uint80', 'int256', 'uint256', 'uint256', 'uint80'].map((type) => ({ type })), roundData,
  );
  const [decimals] = decodeAbiParameters([{ type: 'uint8' }], decimalsData);
  const updated = integer(updatedAt);
  if (round <= 0n || price <= 0n || answeredInRound < round || updated <= 0 || updated > blockTime ||
      blockTime - updated > 3600 || decimals > 18) throw new Error('invalid_eth_usd');

  const retrievedAt = new Date().toISOString();
  return {
    gaps, chain: baseNetwork, block_number: integer(blockNumber), block_timestamp: new Date(blockTime * 1000).toISOString(),
    base_fee_wei: baseFee.toString(), eth_usd: formatUnits(price, decimals),
    bands: estimates(baseFee, rewards, price, decimals), source_date: new Date(updated * 1000).toISOString(),
    source_retrieved_at: retrievedAt, snapshot_date: retrievedAt.slice(0, 10),
    data_source: source, data_license: sourceLicense, sources, amount_usd: baseGasPrice,
  };
}

const fail = (error, status, headers) => failure(error, status, null, headers, source);
const terms = { amount: baseGasPrice, description: baseGasDescription,
  docsUrl: baseGasDocs, source, discovery: baseGasDiscovery, perBlock: true, recoverX402: true };

async function readQuery(request) {
  const params = new URL(request.url).searchParams;
  if (!request.body) {
    if (params.size && (params.size !== 1 || params.get('snapshot') !== 'latest')) throw new Error('invalid_query');
    return;
  }
  if (params.size) throw new Error('invalid_query');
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
      Object.keys(body).some((key) => key !== 'snapshot') ||
      (Object.hasOwn(body, 'snapshot') && body.snapshot !== 'latest')) throw new Error('invalid_body');
}

function rpcFailureReason(error) {
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') return 'timeout_or_abort';
  const { upstreamStatus, rpcCode } = error?.cause ?? {};
  if (upstreamStatus >= 300 && upstreamStatus <= 599) return 'http_' + upstreamStatus;
  if ([429, -32005].includes(rpcCode)) return 'rpc_rate_limit';
  if (error?.message === 'invalid_base_snapshot' || error?.message === 'invalid_rpc_quantity') return 'block_lag_or_invalid';
  if (error?.message?.startsWith('invalid_') || error?.name === 'SyntaxError') return 'invalid_data';
  return 'other';
}

function retryableRpcFailure(error, reason) {
  if (reason === 'timeout_or_abort' || reason === 'rpc_rate_limit' || reason === 'block_lag_or_invalid') return true;
  const { upstreamStatus, retryAfter: header } = error?.cause ?? {};
  if (upstreamStatus !== 429 && !(upstreamStatus >= 500 && upstreamStatus <= 599)) return false;
  if (!header) return true;
  const delay = /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now();
  return Number.isFinite(delay) && delay <= retryDelayMs;
}

async function runBaseGasLookup(env, onRpcFailure) {
  let retryUrl;
  for (const url of new Set([env.BASE_RPC_URL?.trim(), ...rpcFallbacks].filter(Boolean))) {
    try { return await readSnapshot(url); }
    catch (error) {
      const reason = rpcFailureReason(error);
      onRpcFailure?.(error, reason);
      if (!retryUrl && retryableRpcFailure(error, reason)) retryUrl = url;
    }
  }
  if (retryUrl) {
    await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    try { return await readSnapshot(retryUrl); }
    catch (error) { onRpcFailure?.(error, rpcFailureReason(error)); }
  }
  throw new Error('source_unavailable');
}

export async function handleBaseGas(request, env) {
  if (request.method !== 'GET' && request.method !== 'POST') {
    const response = fail('method_not_allowed', 405, { Allow: 'GET, POST' });
    return request.method === 'HEAD' ? new Response(null, response) : response;
  }
  try { await readQuery(request); }
  catch (error) { return fail(error.message, 400); }
  return chargeForResult(request, env, {
    ...terms, scope: baseGasPath + ':latest', free: false, deferLookup: true,
    checkLookup: async () => {
      if (!(request.headers.has('Authorization') || request.headers.has('Payment-Signature') ||
          request.headers.has('X-Payment')) || isRouteHealthProbe(request)) return;
      const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
      if (!(await env.UK_COMPANY_LOOKUPS.limit({ key: 'base-gas:' + ip })).success) {
        return fail('base_gas_rate_limited', 429, { 'Retry-After': '60' });
      }
    },
    result: async () => {
      const failures = [];
      try {
        return await runBaseGasLookup(env, (error, reason) => {
          failures.push(reason);
          logRouteHealthFailure(request, 'base-gas:rpc', error);
        });
      } catch {
        console.warn('base_gas_source_unavailable', { rpc_failures: failures });
      }
      return fail({ message: 'source_unavailable', details: { charged: false, retry_after_seconds: Number(retryAfter) } },
        503, { 'Retry-After': retryAfter });
    },
  });
}
