import { createHash } from 'node:crypto';
import { bareUrl, runX402Checks } from '../lib/x402-probe.mjs';
import { chargeForResult, failure } from './pay-per-call.mjs';
import { nextLinksSchema } from './next-routes.mjs';

export const listingCheckPath = '/api/mpp/listing-check';
export const listingCheckPrice = '0.0015';
export const listingCheckExampleTarget = 'https://phantompipe.com/api/mpp/uk-new-companies?sic=62012';
export const listingCheckDescription = 'For paid API sellers: check bare-path 402, x402 and MPP payment challenges, discovery metadata, and Coinbase Bazaar indexing. Get exact fixes for 0.0015 USDC per endpoint.';
const source = 'Public payment endpoints and discovery indexes';
const docsUrl = 'https://phantompipe.com/docs/#listing-check';
const offerUrl = 'https://phantompipe.com/listing/';
const checkSchema = {
  type: 'object',
  required: ['id', 'pass', 'detail', 'fix'],
  properties: {
    id: { type: 'string' },
    pass: { type: ['boolean', 'null'] },
    detail: { type: 'string' },
    fix: { type: ['string', 'null'] },
  },
};
const discovery = {
  queryParams: { url: listingCheckExampleTarget },
  querySchema: {
    type: 'object', required: ['url'], additionalProperties: false,
    properties: { url: { type: 'string', format: 'uri', description: 'Full public HTTPS payment endpoint URL, without credentials.' } },
  },
  outputSchema: {
    type: 'object',
    required: ['url', 'checks', 'amount_usd', 'fix_offer_url', 'data_source', 'source_retrieved_at'],
    properties: {
      url: { type: 'string', format: 'uri' },
      checks: { type: 'array', items: checkSchema },
      next: nextLinksSchema,
      amount_usd: { const: listingCheckPrice },
      fix_offer_url: { const: offerUrl },
      data_source: { const: source },
      source_retrieved_at: { type: 'string', format: 'date-time' },
    },
  },
  outputExample: {
    url: bareUrl(listingCheckExampleTarget),
    checks: [
      { id: 'bare_path_402', pass: true, detail: 'GET without query returned HTTP 402.', fix: null },
      { id: 'cdp_discovery', pass: false, detail: 'No matching route in the merchant index.', fix: 'Settle one call through the CDP facilitator and recheck the exact path.' },
    ],
    amount_usd: listingCheckPrice,
    fix_offer_url: offerUrl,
    data_source: source,
    source_retrieved_at: '2026-12-04T00:00:00.000Z',
  },
};
const terms = { amount: listingCheckPrice, description: listingCheckDescription, source, docsUrl, discovery };
const fail = (error, status, headers) => failure(error, status, null, headers, source);

function checkBazaarMetadata(status, header) {
  const id = 'bazaar_metadata';
  const fix = 'Add extensions.bazaar to the x402 v2 PAYMENT-REQUIRED header with input and output examples in info, and matching schemas in schema.properties.';
  if (status !== 402) return { id, pass: null, detail: 'A bare-path 402 is needed to inspect Bazaar metadata.', fix };
  try {
    const { info, schema } = JSON.parse(atob(header)).extensions.bazaar;
    if (info.input?.type === 'http' && typeof info.input.method === 'string' &&
      info.output?.type === 'json' && Object.hasOwn(info.output, 'example') &&
      schema.properties?.input?.type === 'object' && schema.properties?.output?.type === 'object') {
      return { id, pass: true, detail: 'The x402 v2 challenge contains Bazaar input/output metadata and schemas.', fix: null };
    }
  } catch {}
  return { id, pass: false, detail: 'The x402 v2 challenge is missing structured Bazaar input/output metadata or schemas.', fix };
}

export function createListingCheck({ probe = runX402Checks, charge = chargeForResult } = {}) {
  return async function listingCheck(request, env, fetcher = fetch) {
    if (request.method !== 'GET') {
      const response = fail('method_not_allowed', 405, { Allow: 'GET' });
      return request.method === 'HEAD' ? new Response(null, response) : response;
    }
    const params = new URL(request.url).searchParams;
    if (!params.size) {
      return charge(request, env, { ...terms, scope: listingCheckPath + ':discovery',
        discoveryOnly: { error: 'url_required', hint: 'Discovery only. Send ?url=<public HTTPS endpoint> without credentials to get a payable challenge.' },
      });
    }
    if (params.size !== 1 || !params.get('url')) return fail('invalid_url', 400);
    const url = bareUrl(params.get('url'));
    if (!url) return fail('invalid_url', 400);
    const scope = listingCheckPath + ':' + createHash('sha256').update(url).digest('hex');
    return charge(request, env, {
      ...terms, scope, perPayment: true,
      result: async () => {
        const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
        if (env.UK_COMPANY_LOOKUPS && !(await env.UK_COMPANY_LOOKUPS.limit({ key: 'listing-check:' + ip })).success) {
          return fail('listing_check_rate_limited', 429, { 'Retry-After': '60' });
        }
        let paymentHeader;
        const { bare_path: bare, checks } = await probe(url, {
          async fetcher(resource, init) {
            const response = await fetcher(resource, init);
            if (resource === url && response.status === 402) {
              const header = response.headers.get('Payment-Required');
              if (header?.length <= 32 * 1024) paymentHeader = header;
            }
            return response;
          },
        });
        if (!bare || bare.status === 'unavailable' || bare.http_status >= 500) return fail('unreachable_url', 400);
        return { url, checks: [...checks, checkBazaarMetadata(bare.http_status, paymentHeader)],
          amount_usd: listingCheckPrice, fix_offer_url: offerUrl, data_source: source,
          source_retrieved_at: new Date().toISOString() };
      },
    });
  };
}

export const handleListingCheck = createListingCheck();
