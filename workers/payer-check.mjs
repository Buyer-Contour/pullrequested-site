import { zeroAddress } from 'viem';
import { nextLinksSchema } from './next-routes.mjs';
import { chargeForResult, failure } from './pay-per-call.mjs';
import { baseNetwork } from './pay-per-call-x402.mjs';
import { classifyPayer, classifyPayerUserAgent, payerCategories, payerCheckExample, payerConfidences } from './payer-classifications.mjs';

export const payerCheckPath = '/api/mpp/payer-check';
export const payerCheckDocs = 'https://phantompipe.com/docs/#payer-check';
export const payerCheckPrice = '0.0015';
export const payerCheckDescription = 'Look up observed x402 grader, canary, points-farming or self-funded traffic for a Base wallet.';
const source = 'Phantom Pipe payer census and published x402 probe identities';
const gaps = [
  'Labels describe observed activity, not wallet ownership, all activity, or reputation. An unlisted wallet is not necessarily an organic buyer.',
  'User-agent matches are unauthenticated hints and never classify an address. Generic Node traffic cannot identify a probe.',
];
const addressPattern = /^0x[0-9a-fA-F]{40}$/;
const uaPattern = /^[ -~]{1,512}$/;
const input = {
  address: { type: 'string', pattern: addressPattern.source, not: { const: zeroAddress }, description: 'A nonzero Base wallet address.' },
  ua: { type: 'string', pattern: uaPattern.source, description: 'Optional HTTP User-Agent string to check separately from the wallet.' },
};
const classification = {
  category: { enum: [...payerCategories, null] },
  label: { type: ['string', 'null'] },
  operator: { type: ['string', 'null'] },
  confidence: { enum: [...payerConfidences, null] },
  evidence_links: { type: 'array', items: { type: 'string', format: 'uri' } },
};
const properties = {
  gaps: { type: 'array', items: { type: 'string' } },
  address: input.address,
  chain: { const: baseNetwork },
  known: { type: 'boolean', description: 'True if the address itself appears in the list, including tentative labels.' },
  ...classification,
  user_agent_match: { type: ['object', 'null'], required: Object.keys(classification), properties: classification },
  data_source: { const: source },
  source_retrieved_at: { type: 'string', format: 'date-time' },
  snapshot_date: { type: 'string', format: 'date' },
  amount_usd: { const: payerCheckPrice },
  next: nextLinksSchema,
};

function resultFor({ address, ua }, retrievedAt) {
  const match = classifyPayer(address);
  return {
    gaps, address, chain: baseNetwork, known: match !== null,
    ...(match ?? { category: null, label: null, operator: null, confidence: null, evidence_links: [] }),
    user_agent_match: classifyPayerUserAgent(ua),
    data_source: source, source_retrieved_at: retrievedAt, snapshot_date: retrievedAt.slice(0, 10), amount_usd: payerCheckPrice,
  };
}

export const payerCheckDiscovery = {
  queryParams: { address: payerCheckExample },
  querySchema: { type: 'object', required: ['address'], additionalProperties: false, properties: input },
  outputSchema: { type: 'object', required: Object.keys(properties), properties },
  outputExample: { ...resultFor({ address: payerCheckExample }, '2026-12-07T12:00:00.000Z'), next: [] },
};

export function normalizePayerCheckQuery({ address, ua }) {
  if (typeof address !== 'string' || !addressPattern.test(address) || address === zeroAddress) throw new Error('invalid_address');
  address = address.toLowerCase();
  if (ua === undefined) return { address };
  if (typeof ua !== 'string' || !uaPattern.test(ua) || !ua.trim()) throw new Error('invalid_user_agent');
  return { address, ua: ua.trim().toLowerCase() };
}

const terms = { amount: payerCheckPrice, description: payerCheckDescription, docsUrl: payerCheckDocs, source, discovery: payerCheckDiscovery };

export function handlePayerCheck(request, env) {
  const fail = (error, status, headers) => failure(error, status, null, headers, source);
  if (request.method !== 'GET') {
    const response = fail('method_not_allowed', 405, { Allow: 'GET' });
    return request.method === 'HEAD' ? new Response(null, response) : response;
  }
  const params = new URL(request.url).searchParams;
  if (!params.size) {
    return chargeForResult(request, env, {
      ...terms, scope: payerCheckPath + ':discovery',
      discoveryOnly: { error: 'address_required', hint: 'Discovery only. Supply a Base address without credentials to get a payable challenge.' },
    });
  }
  if (params.size !== new Set(params.keys()).size || [...params.keys()].some((key) => !Object.hasOwn(input, key))) {
    return fail('invalid_query', 400);
  }
  let query;
  try { query = normalizePayerCheckQuery(Object.fromEntries(params)); }
  catch (error) { return fail(error.message, 400); }
  const result = resultFor(query, new Date().toISOString());
  const scope = payerCheckPath + ':' + (query.ua === undefined ? query.address : JSON.stringify(query));
  return chargeForResult(request, env, { ...terms, scope, result, recoverX402: true, replaySnapshot: result.snapshot_date });
}
