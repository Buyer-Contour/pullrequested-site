import {
  decodeAbiParameters, decodeFunctionResult, encodeFunctionData, getAddress, namehash, parseAbi, toHex, zeroAddress,
} from 'viem';
import { normalize, packetToBytes } from 'viem/ens';
import { chargeForResult, failure } from './pay-per-call.mjs';
import { nextLinksSchema } from './next-routes.mjs';
import { baseNetwork } from './pay-per-call-x402.mjs';

export const nameLookupPath = '/api/mpp/name-lookup';
export const nameLookupDocs = 'https://phantompipe.com/docs/#name-lookup';
export const nameLookupPrice = '0.0015';
export const nameLookupExample = 'jesse.base.eth';
const ethereumNetwork = 'eip155:1';
const ensUniversalResolver = '0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe';
const basenameRegistry = '0xB94704422c2a1E396835A571837Aa5AE53285a95';
const baseReverseRegistrar = '0x0000000000D8e504002cC26E3Ec46D81971C1664';
const offchainLookup = '0x556f1830';
const source = 'Ethereum and Base mainnet public ENS and Basename contract state';
const gaps = [
  'Names that need an offchain (CCIP-Read) gateway, such as cb.id or many DNS names, are reported unresolved; Basenames are read directly on Base.',
  'Only the ETH-address record and verified primary names are read; text records, avatars, other coin types and ownership history are not included.',
];
const baseRpcs = ['https://mainnet.base.org', 'https://base-rpc.publicnode.com'];
const ethereumRpcs = ['https://ethereum-rpc.publicnode.com', 'https://eth.drpc.org'];
const retryAfter = '30';
const abi = parseAbi([
  'function resolver(bytes32 node) view returns (address)',
  'function addr(bytes32 node) view returns (address)',
  'function name(bytes32 node) view returns (string)',
  'function resolve(bytes name, bytes data) view returns (bytes)',
  'function nameForAddr(address addr) view returns (string)',
  'function resolveWithGateways(bytes name, bytes data, string[] gateways) view returns (bytes, address)',
  'function reverseWithGateways(bytes reverseName, uint256 coinType, string[] gateways) view returns (string, address, address)',
]);
const addressPattern = /^0x[0-9a-fA-F]{40}$/;
const namePattern = /^[^.\s/?#]+(\.[^.\s/?#]+)+$/;
const addressSchema = { type: 'string', pattern: addressPattern.source, not: { const: zeroAddress } };
const inputSchema = {
  type: 'object', additionalProperties: false, minProperties: 1, maxProperties: 1, required: [],
  properties: {
    name: { type: 'string', minLength: 3, maxLength: 255, pattern: namePattern.source,
      description: 'A Basename (name.base.eth) or ENS name to resolve to an address. Send name or address, not both.' },
    address: { ...addressSchema, description: 'A nonzero EVM address to reverse-resolve to its verified ENS and Basename primary names.' },
  },
};
const nullable = (schema) => ({ anyOf: [schema, { type: 'null' }] });
const reasons = ['not_found', 'offchain_resolver', 'no_verified_primary_name'];
const properties = {
  gaps: { type: 'array', items: { type: 'string' } },
  query_type: { type: 'string', enum: ['name', 'address'] },
  query: { type: 'string', description: 'The normalized name or checksummed address that was looked up.' },
  resolved: { type: 'boolean', description: 'False results are free.' },
  unresolved_reason: nullable({ type: 'string', enum: reasons }),
  address: nullable(addressSchema),
  name_type: nullable({ type: 'string', enum: ['basename', 'ens'] }),
  resolver: nullable({ type: 'string', pattern: addressPattern.source }),
  ens_primary_name: nullable({ type: 'string' }),
  basename_primary_name: nullable({ type: 'string' }),
  chains: { type: 'array', items: { type: 'object', required: ['chain', 'block_number', 'source_date'], properties: {
    chain: { type: 'string', enum: [ethereumNetwork, baseNetwork] }, block_number: { type: 'integer', minimum: 0 },
    source_date: { type: 'string', format: 'date-time' } } } },
  source_date: { type: 'string', format: 'date-time' },
  source_retrieved_at: { type: 'string', format: 'date-time' },
  snapshot_date: { type: 'string', format: 'date' },
  data_source: { const: source },
  amount_usd: { type: 'string', enum: ['0.000', nameLookupPrice], description: 'Price at purchase (0.000 for a free unresolved result); a saved result may reflect a previous price.' },
};
const exampleAddress = '0x2211d1D0020DAEA8039E46Cf1367962070d77DA9';
export const nameLookupDiscovery = {
  queryParams: { name: nameLookupExample },
  querySchema: inputSchema,
  outputSchema: { type: 'object', required: Object.keys(properties), properties: { ...properties, next: nextLinksSchema } },
  outputExample: {
    gaps, query_type: 'name', query: nameLookupExample, resolved: true, unresolved_reason: null, address: exampleAddress,
    name_type: 'basename', resolver: '0xC6d566A56A1aFf6508b41f6c90ff131615583BCD', ens_primary_name: null, basename_primary_name: null,
    chains: [{ chain: baseNetwork, block_number: 39_000_000, source_date: '2026-01-01T12:00:00.000Z' }],
    source_date: '2026-01-01T12:00:00.000Z', source_retrieved_at: '2026-01-01T12:03:00.000Z', snapshot_date: '2026-01-01',
    data_source: source, amount_usd: nameLookupPrice,
  },
};

const isBasename = (name) => name.endsWith('.base.eth');

export function normalizeLookupName(name) {
  if (typeof name !== 'string' || name.length > 255 || !namePattern.test(name.trim())) throw new Error('invalid_name');
  let normalized;
  try { normalized = normalize(name.trim()); }
  catch { throw new Error('invalid_name'); }
  if (!namePattern.test(normalized) || normalized.length > 255 || packetToBytes(normalized).length > 255) throw new Error('invalid_name');
  return normalized;
}

export function normalizeLookupAddress(address) {
  if (typeof address !== 'string' || !addressPattern.test(address) || address === zeroAddress) throw new Error('invalid_address');
  return getAddress(address);
}

export function parseNameLookup(input) {
  const keys = Object.keys(input);
  if (keys.length !== 1 || !['name', 'address'].includes(keys[0])) throw new Error('invalid_query');
  return keys[0] === 'name' ? { type: 'name', query: normalizeLookupName(input.name) }
    : { type: 'address', query: normalizeLookupAddress(input.address) };
}

async function readQuery(request) {
  const params = new URL(request.url).searchParams;
  if (request.method === 'GET') {
    if (!params.size) return null;
    if (params.size !== 1) throw new Error('invalid_query');
    return parseNameLookup(Object.fromEntries(params));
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
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('invalid_body');
  if (!Object.keys(body).length) return null;
  try { return parseNameLookup(body); }
  catch (error) { throw new Error(error.message === 'invalid_query' ? 'invalid_body' : error.message); }
}

class Reverted extends Error {
  constructor(data) { super('reverted'); this.offchain = typeof data === 'string' && data.startsWith(offchainLookup); }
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

async function connect(url, chainId, chain) {
  let id = 0;
  async function rpc(method, params) {
    const requestId = ++id;
    const response = await fetch(url, {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(2500), headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: requestId, method, params }),
    });
    if (!response.ok) throw new Error('rpc_unavailable');
    const data = await response.json();
    if (data?.jsonrpc !== '2.0' || data.id !== requestId) throw new Error('invalid_rpc_response');
    if (data.error) {
      const { code, message, data: revertData } = data.error;
      if (method === 'eth_call' && (code === 3 || /revert/i.test(message ?? ''))) throw new Reverted(revertData);
      throw new Error('rpc_error');
    }
    if (!Object.hasOwn(data, 'result')) throw new Error('invalid_rpc_response');
    return data.result;
  }
  const [chainResult, block] = await Promise.all([rpc('eth_chainId', []), rpc('eth_getBlockByNumber', ['finalized', false])]);
  if (quantity(chainResult) !== chainId) throw new Error('wrong_rpc_chain');
  const blockNumber = safeInteger(block?.number);
  const sourceDate = new Date(safeInteger(block.timestamp) * 1000).toISOString();
  async function read(to, functionName, args) {
    const result = await rpc('eth_call', [{ to, data: encodeFunctionData({ abi, functionName, args }) }, block.number]);
    if (typeof result !== 'string' || !/^0x(?:[0-9a-f]{2})*$/i.test(result)) throw new Error('invalid_rpc_call');
    if (result === '0x') throw new Reverted('0x');
    return decodeFunctionResult({ abi, functionName, data: result });
  }
  return { read, chain, block: { chain, block_number: blockNumber, source_date: sourceDate } };
}

async function withChain(urls, chainId, chain, fn) {
  for (const url of urls) {
    try { return await fn(await connect(url, chainId, chain)); }
    catch {}
  }
  throw new Error('source_unavailable');
}

const resolvedAddress = (value) => (typeof value === 'string' && value !== zeroAddress ? getAddress(value) : null);

function revertResult(resolver, error) {
  if (!(error instanceof Reverted)) throw error;
  return { resolver, address: null, offchain: error.offchain };
}

async function forwardEns(client, name) {
  const data = encodeFunctionData({ abi, functionName: 'addr', args: [namehash(name)] });
  try {
    const [result, resolver] = await client.read(ensUniversalResolver, 'resolveWithGateways', [toHex(packetToBytes(name)), data, []]);
    const address = decodeFunctionResult({ abi, functionName: 'addr', data: result });
    return { resolver: getAddress(resolver), address: resolvedAddress(address) };
  } catch (error) {
    return revertResult(null, error);
  }
}

async function forwardBasename(client, name) {
  const labels = name.split('.');
  for (let index = 0; index < labels.length - 2; index++) {
    const resolver = await client.read(basenameRegistry, 'resolver', [namehash(labels.slice(index).join('.'))]);
    if (resolver === zeroAddress) continue;
    const node = namehash(name);
    try {
      if (index === 0) return { resolver: getAddress(resolver), address: resolvedAddress(await client.read(resolver, 'addr', [node])) };
      const data = await client.read(resolver, 'resolve', [toHex(packetToBytes(name)), encodeFunctionData({ abi, functionName: 'addr', args: [node] })]);
      const [address] = decodeAbiParameters([{ type: 'address' }], data);
      return { resolver: getAddress(resolver), address: resolvedAddress(address) };
    } catch (error) {
      return revertResult(getAddress(resolver), error);
    }
  }
  return { resolver: null, address: null };
}

async function ensPrimaryName(client, address) {
  try {
    const [name] = await client.read(ensUniversalResolver, 'reverseWithGateways', [address, 60n, []]);
    return name || null;
  } catch (error) {
    if (!(error instanceof Reverted)) throw error;
    return null;
  }
}

async function legacyBasenamePrimaryName(client, reverseName, verify) {
  let name = '';
  try {
    const node = namehash(reverseName);
    const resolver = await client.read(basenameRegistry, 'resolver', [node]);
    if (resolver !== zeroAddress) name = await client.read(resolver, 'name', [node]);
  } catch (error) {
    if (!(error instanceof Reverted)) throw error;
  }
  return name ? verify(name) : null;
}

async function verified(name, address, resolve) {
  let normalized;
  try { normalized = normalizeLookupName(name); }
  catch { return null; }
  if (normalized !== name) return null;
  return (await resolve(name)).address === address ? name : null;
}

function finish(fields, blocks) {
  const retrievedAt = new Date().toISOString();
  const sourceDate = blocks.map(({ source_date }) => source_date).sort()[0];
  return { gaps, ...fields, chains: blocks, source_date: sourceDate, source_retrieved_at: retrievedAt,
    snapshot_date: retrievedAt.slice(0, 10), data_source: source, amount_usd: fields.resolved ? nameLookupPrice : '0.000' };
}

async function lookupName(env, name) {
  const basename = isBasename(name);
  const [urls, chainId, chain, forward] = basename
    ? [rpcUrls(env.BASE_RPC_URL, baseRpcs), 8453n, baseNetwork, forwardBasename]
    : [rpcUrls(env.ETH_RPC_URL, ethereumRpcs), 1n, ethereumNetwork, forwardEns];
  return withChain(urls, chainId, chain, async (client) => {
    const { resolver, address, offchain } = await forward(client, name);
    return finish({ query_type: 'name', query: name, resolved: address !== null,
      unresolved_reason: address !== null ? null : offchain ? 'offchain_resolver' : 'not_found',
      address, name_type: basename ? 'basename' : 'ens', resolver,
      ens_primary_name: null, basename_primary_name: null }, [client.block]);
  });
}

async function lookupAddress(env, address) {
  const hex = address.slice(2).toLowerCase();
  return withChain(rpcUrls(env.ETH_RPC_URL, ethereumRpcs), 1n, ethereumNetwork, (eth) =>
    withChain(rpcUrls(env.BASE_RPC_URL, baseRpcs), 8453n, baseNetwork, async (base) => {
      const verifyBasename = (name) => (isBasename(name) ? verified(name, address, (basename) => forwardBasename(base, basename)) : null);
      const [ensName, basenameName] = await Promise.all([
        ensPrimaryName(eth, address),
        (async () => {
          let name = '';
          try { name = await base.read(baseReverseRegistrar, 'nameForAddr', [address]); }
          catch (error) { if (!(error instanceof Reverted)) throw error; }
          return name ? verifyBasename(name) : legacyBasenamePrimaryName(base, hex + '.80002105.reverse', verifyBasename);
        })(),
      ]);
      const resolved = ensName !== null || basenameName !== null;
      return finish({ query_type: 'address', query: address, resolved,
        unresolved_reason: resolved ? null : 'no_verified_primary_name', address, name_type: null, resolver: null,
        ens_primary_name: ensName, basename_primary_name: basenameName }, [eth.block, base.block]);
    }));
}

export function runNameLookup(env, { type, query }) {
  return type === 'name' ? lookupName(env, query) : lookupAddress(env, query);
}

function rpcUrls(preferred, defaults) {
  return [...new Set([preferred?.trim(), ...defaults].filter(Boolean))];
}

const fail = (error, status, headers) => failure(error, status, null, headers, source);
const terms = { amount: nameLookupPrice, description: 'Basename and ENS name or address lookup',
  docsUrl: nameLookupDocs, source, discovery: nameLookupDiscovery };

export async function handleNameLookup(request, env) {
  if (request.method !== 'GET' && request.method !== 'POST') {
    const response = fail('method_not_allowed', 405, { Allow: 'GET, POST' });
    return request.method === 'HEAD' ? new Response(null, response) : response;
  }
  let query;
  try { query = await readQuery(request); }
  catch (error) { return fail(error.message, 400); }
  if (query === null) {
    return chargeForResult(request, env, {
      ...terms, scope: nameLookupPath + ':discovery',
      discoveryOnly: { error: 'name_or_address_required',
        hint: 'Discovery only. Supply a Basename or ENS name, or an address, without credentials to get a payable challenge.' },
    });
  }
  const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
  return chargeForResult(request, env, {
    ...terms, scope: nameLookupPath + ':' + query.type + ':' + query.query,
    free: (saved) => !saved.resolved,
    checkLookup: async () => {
      try {
        if (!(await env.UK_COMPANY_LOOKUPS.limit({ key: 'name-lookup:' + ip })).success) {
          return fail('name_lookup_rate_limited', 429, { 'Retry-After': '60' });
        }
      } catch {
        return fail({ message: 'source_unavailable', details: { charged: false, retry_after_seconds: Number(retryAfter) } },
          503, { 'Retry-After': retryAfter });
      }
    },
    result: async () => {
      try { return await runNameLookup(env, query); }
      catch {
        return fail({ message: 'source_unavailable', details: { charged: false, retry_after_seconds: Number(retryAfter) } },
          503, { 'Retry-After': retryAfter });
      }
    },
  });
}
