import { nextLinksSchema } from './next-routes.mjs';
import { chargeForResult, failure, isRouteHealthProbe, logRouteHealthFailure } from './pay-per-call.mjs';

export const chainTipPath = '/api/mpp/chain-tip';
export const chainTipDocs = 'https://phantompipe.com/docs/#chain-tip';
export const chainTipPrice = '0.0015';
export const chainTipDescription = 'Read the latest Ethereum mainnet block height, hash, timestamp, age and base fee with upstream provenance.';
export const chainTipRpcUrl = 'https://rpc.flashbots.net';
const source = 'Ethereum mainnet eth_getBlockByNumber';
const quantity = /^0x(?:0|[1-9a-f][0-9a-f]{0,63})$/i;
const blockHash = /^0x[0-9a-f]{64}$/i;
const timestamp = { type: 'string', format: 'date-time' };
const properties = {
  chain: { const: 'eip155:1' },
  block_number: { type: 'integer', minimum: 1 },
  block_hash: { type: 'string', pattern: blockHash.source },
  block_timestamp: timestamp,
  age_seconds: { type: 'integer', minimum: 0, maximum: 120 },
  base_fee_wei: { type: 'string', pattern: '^[0-9]+$' },
  upstream_source: { type: 'string', const: chainTipRpcUrl },
  fetched_at: timestamp,
  source_retrieved_at: timestamp,
  amount_usd: { type: 'string', const: chainTipPrice },
};

export const chainTipDiscovery = {
  queryParams: {},
  querySchema: { type: 'object', additionalProperties: false, properties: {}, required: [] },
  outputSchema: { type: 'object', required: Object.keys(properties), properties: { ...properties, next: nextLinksSchema } },
  outputExample: {
    chain: 'eip155:1', block_number: 24_000_000, block_hash: '0x' + '1'.repeat(64),
    block_timestamp: '2026-01-01T12:00:00.000Z', age_seconds: 4, base_fee_wei: '1000000000',
    upstream_source: chainTipRpcUrl, fetched_at: '2026-01-01T12:00:04.000Z',
    source_retrieved_at: '2026-01-01T12:00:04.000Z', amount_usd: chainTipPrice, next: [],
  },
};

async function readTip() {
  const response = await fetch(chainTipRpcUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getBlockByNumber', params: ['latest', false] }),
    signal: AbortSignal.timeout(2500),
    redirect: 'manual',
  });
  if (!response.ok) {
    throw new Error('upstream_http_error', { cause: { upstreamStatus: response.status } });
  }
  const { jsonrpc, id, error, result } = await response.json();
  const retrievedAt = Date.now();
  if (jsonrpc !== '2.0' || id !== 1 || error || !result ||
      ![result.number, result.timestamp, result.baseFeePerGas].every((value) => typeof value === 'string' && quantity.test(value)) ||
      typeof result.hash !== 'string' || !blockHash.test(result.hash)) throw new Error('invalid_rpc_response');
  const number = Number(result.number);
  const seconds = Number(result.timestamp);
  const age = Math.floor(retrievedAt / 1000) - seconds;
  if (!Number.isSafeInteger(number) || number < 1 || !Number.isSafeInteger(seconds) ||
      age < 0 || age > 120) throw new Error('invalid_rpc_response');
  const fetchedAt = new Date(retrievedAt).toISOString();
  return {
    chain: 'eip155:1', block_number: number, block_hash: result.hash,
    block_timestamp: new Date(seconds * 1000).toISOString(), age_seconds: age,
    base_fee_wei: BigInt(result.baseFeePerGas).toString(), upstream_source: chainTipRpcUrl,
    fetched_at: fetchedAt, source_retrieved_at: fetchedAt, amount_usd: chainTipPrice,
  };
}

const fail = (error, status, headers) => failure(error, status, null, headers, source);

export async function handleChainTip(request, env) {
  if (request.method !== 'GET') {
    const response = fail('method_not_allowed', 405, { Allow: 'GET' });
    return request.method === 'HEAD' ? new Response(null, response) : response;
  }
  if (new URL(request.url).searchParams.size) return fail('invalid_query', 400);
  return chargeForResult(request, env, {
    amount: chainTipPrice, description: chainTipDescription, docsUrl: chainTipDocs,
    source, discovery: chainTipDiscovery, scope: chainTipPath + ':ethereum:latest',
    free: false, allowPrepaid: false, perPayment: true, deferLookup: true,
    checkLookup: async () => {
      if (!(request.headers.has('Authorization') || request.headers.has('Payment-Signature') ||
          request.headers.has('X-Payment')) || isRouteHealthProbe(request)) return;
      const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
      if (!(await env.UK_COMPANY_LOOKUPS.limit({ key: 'chain-tip:' + ip })).success) {
        return fail('chain_tip_rate_limited', 429, { 'Retry-After': '60' });
      }
    },
    result: async () => {
      try {
        return await readTip();
      } catch (error) {
        logRouteHealthFailure(request, new URL(chainTipRpcUrl).hostname, error);
        return fail({ message: 'source_unavailable', details: { charged: false, retry_after_seconds: 30 } },
          503, { 'Retry-After': '30' });
      }
    },
  });
}
