import { decodeAbiParameters, formatUnits, hexToBytes, zeroAddress } from 'viem';
import { chargeForResult, failure } from './pay-per-call.mjs';
import { nextLinksSchema } from './next-routes.mjs';
import { baseNetwork, baseUsdc } from './pay-per-call-x402.mjs';
import { readAddress } from './wallet-check.mjs';

export const tokenCheckPath = '/api/mpp/token-check';
export const tokenCheckDocs = 'https://phantompipe.com/docs/#token-check';
export const tokenCheckPrice = '0.0015';
export const tokenCheckExample = baseUsdc;
const source = 'Base mainnet public chain state';
const gaps = [
  'Null metadata means no code or a missing, reverted or unreadable method.',
  'Contract code and metadata do not verify ERC-20 compliance, legitimacy or safety.',
];
const rpcFallbacks = ['https://mainnet.base.org', 'https://base-rpc.publicnode.com'];
const retryAfter = '30';
const selectors = { name: '0x06fdde03', symbol: '0x95d89b41', decimals: '0x313ce567', totalSupply: '0x18160ddd' };
const inputSchema = {
  type: 'object', required: ['address'], additionalProperties: false,
  properties: { address: { type: 'string', pattern: '^0x[0-9a-fA-F]{40}$', not: { const: zeroAddress },
    description: 'A nonzero Base token contract address.' } },
};
const properties = {
  gaps: { type: 'array', items: { type: 'string' } },
  address: inputSchema.properties.address,
  chain: { const: baseNetwork },
  is_contract: { type: 'boolean' },
  name: { type: ['string', 'null'] },
  symbol: { type: ['string', 'null'] },
  decimals: { type: ['integer', 'null'], minimum: 0, maximum: 255 },
  total_supply_raw: { type: ['string', 'null'], pattern: '^[0-9]+$' },
  total_supply: { type: ['string', 'null'], pattern: '^[0-9]+(\\.[0-9]+)?$' },
  block_number: { type: 'integer', minimum: 0 },
  source_date: { type: 'string', format: 'date-time' },
  source_retrieved_at: { type: 'string', format: 'date-time' },
  snapshot_date: { type: 'string', format: 'date' },
  basescan_url: { type: 'string', format: 'uri' },
  data_source: { const: source },
  amount_usd: { type: 'string', const: tokenCheckPrice },
};
export const tokenCheckDiscovery = {
  queryParams: { address: tokenCheckExample },
  querySchema: inputSchema,
  outputSchema: { type: 'object', required: Object.keys(properties), properties: { ...properties, next: nextLinksSchema } },
  outputExample: {
    gaps, address: tokenCheckExample, chain: baseNetwork, is_contract: true,
    name: 'USD Coin', symbol: 'USDC', decimals: 6, total_supply_raw: '1070000001234567', total_supply: '1070000001.234567',
    block_number: 39_000_000, source_date: '2026-01-01T12:00:00.000Z',
    source_retrieved_at: '2026-01-01T12:03:00.000Z', snapshot_date: '2026-01-01',
    basescan_url: 'https://basescan.org/token/' + tokenCheckExample, data_source: source, amount_usd: tokenCheckPrice,
  },
};

function blockInteger(value) {
  if (typeof value !== 'string' || !/^0x(?:0|[1-9a-f][0-9a-f]*)$/i.test(value) ||
      !Number.isSafeInteger(Number(value))) throw new Error('invalid_rpc_quantity');
  return Number(value);
}

function decodeText(value) {
  if (value === null || value === '0x') return null;
  try {
    if (value.length === 66) {
      return new TextDecoder('utf-8', { fatal: true }).decode(hexToBytes(value)).replace(/\0+$/, '');
    }
    return decodeAbiParameters([{ type: 'string' }], value)[0];
  } catch { return null; }
}

function decodeUint(value) {
  return value?.length === 66 ? BigInt(value) : null;
}

const hexData = /^0x(?:[0-9a-f]{2})*$/i;
const executionFault = /^(?:vm exception while processing transaction:\s*)?(?:execution reverted|invalid opcode|invalid jump(?: destination)?|out of gas|stack underflow|stack overflow|vm execution error|write protection|return data out of bounds)\b/i;
async function readSnapshot(url, address) {
  const signal = AbortSignal.timeout(2500);
  let id = 0;
  async function rpc(method, params) {
    const requestId = ++id;
    const response = await fetch(url, {
      method: 'POST', redirect: 'manual', signal, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: requestId, method, params }),
    });
    if (!response.ok) throw new Error('base_rpc_unavailable');
    const data = await response.json();
    if (data?.jsonrpc !== '2.0' || data.id !== requestId) throw new Error('invalid_rpc_response');
    if (method === 'eth_call' && data.error && !Object.hasOwn(data, 'result') &&
        (data.error.code === 3 || executionFault.test(data.error.message ?? ''))) return '0x';
    if (data.error || !Object.hasOwn(data, 'result')) throw new Error('invalid_rpc_response');
    return data.result;
  }
  const [chain, block] = await Promise.all([
    rpc('eth_chainId', []), rpc('eth_getBlockByNumber', ['finalized', false]),
  ]);
  if (blockInteger(chain) !== 8453) throw new Error('wrong_rpc_chain');
  const blockNumber = blockInteger(block?.number);
  const sourceDate = new Date(blockInteger(block.timestamp) * 1000).toISOString();
  const code = await rpc('eth_getCode', [address, block.number]);
  if (typeof code !== 'string' || !hexData.test(code)) throw new Error('invalid_rpc_code');
  const isContract = code.length > 2;
  async function readMethod(data) {
    const result = await rpc('eth_call', [{ to: address, data }, block.number]);
    if (typeof result !== 'string' || !hexData.test(result)) throw new Error('invalid_rpc_call');
    return result;
  }
  const [name, symbol, decimals, totalSupply] = isContract
    ? await Promise.all(Object.values(selectors).map(readMethod)) : [null, null, null, null];
  const precision = decodeUint(decimals);
  const places = precision !== null && precision <= 255n ? Number(precision) : null;
  const supply = decodeUint(totalSupply);
  const retrievedAt = new Date().toISOString();
  return {
    gaps, address, chain: baseNetwork, is_contract: isContract,
    name: decodeText(name), symbol: decodeText(symbol), decimals: places,
    total_supply_raw: supply?.toString() ?? null,
    total_supply: supply === null || places === null ? null : formatUnits(supply, places),
    block_number: blockNumber, source_date: sourceDate, source_retrieved_at: retrievedAt, snapshot_date: retrievedAt.slice(0, 10),
    basescan_url: 'https://basescan.org/token/' + address, data_source: source, amount_usd: tokenCheckPrice,
  };
}

const fail = (error, status, headers) => failure(error, status, null, headers, source);
const terms = { amount: tokenCheckPrice, description: 'Base ERC-20 token contract check',
  docsUrl: tokenCheckDocs, source, discovery: tokenCheckDiscovery };

export async function handleTokenCheck(request, env) {
  if (request.method !== 'GET' && request.method !== 'POST') {
    const response = fail('method_not_allowed', 405, { Allow: 'GET, POST' });
    return request.method === 'HEAD' ? new Response(null, response) : response;
  }
  let address;
  try { address = await readAddress(request, { allowPostQuery: true }); }
  catch (error) { return fail(error.message, 400); }
  if (address === null) {
    return chargeForResult(request, env, {
      ...terms, scope: tokenCheckPath + ':discovery',
      discoveryOnly: { error: 'address_required', hint: 'Discovery only. Supply a Base address without credentials to get a payable challenge.' },
    });
  }
  const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
  return chargeForResult(request, env, {
    ...terms, scope: tokenCheckPath + ':' + address, free: false,
    checkLookup: async () => {
      try {
        if (!(await env.UK_COMPANY_LOOKUPS.limit({ key: 'token-check:' + ip })).success) {
          return fail('token_check_rate_limited', 429, { 'Retry-After': '60' });
        }
      } catch {
        return fail({ message: 'source_unavailable', details: { charged: false, retry_after_seconds: Number(retryAfter) } },
          503, { 'Retry-After': retryAfter });
      }
    },
    result: async () => {
      for (const url of new Set([env.BASE_RPC_URL?.trim(), ...rpcFallbacks].filter(Boolean))) {
        try { return await readSnapshot(url, address); }
        catch { continue; }
      }
      return fail({ message: 'source_unavailable', details: { charged: false, retry_after_seconds: Number(retryAfter) } },
        503, { 'Retry-After': retryAfter });
    },
  });
}
