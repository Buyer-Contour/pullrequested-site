import { listAuditBrief, listAuditUrl } from '../lib/payments/list-audit.mjs';
import { listAuditSlug, microserviceFor } from '../lib/payments/quotes.mjs';
import { chargeForResult, failure } from './pay-per-call.mjs';
import { acceptsBrowserHtml, renderCompanyPaywall, renderCompanyResults } from './uk-company-paywall.mjs';

export const listAuditPath = '/api/mpp/list-audit';
const product = microserviceFor(listAuditSlug);
const amount = (product.amount_cents / 100).toFixed(2);
const result = { service_slug: listAuditSlug, offer_url: listAuditUrl, brief: listAuditBrief };
const discovery = {
  queryParams: {},
  querySchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  outputExample: { ...result, status: 'paid', channel: 'x402', payment_id: '0x' + '1'.repeat(64) },
  outputSchema: {
    type: 'object',
    required: ['service_slug', 'offer_url', 'brief', 'status', 'channel', 'payment_id'],
    properties: {
      service_slug: { const: listAuditSlug }, offer_url: { const: listAuditUrl }, brief: { type: 'string' },
      status: { const: 'paid' }, channel: { const: 'x402' }, payment_id: { type: 'string', pattern: '^0x[0-9a-fA-F]{64}$' },
    },
  },
};

export async function handleListAudit(request, env) {
  if (request.method !== 'GET') {
    const response = failure('method_not_allowed', 405, null, { Allow: 'GET' });
    return request.method === 'HEAD' ? new Response(null, response) : response;
  }
  if (new URL(request.url).search) return failure('unexpected_query_parameters', 400);
  const wantsHtml = acceptsBrowserHtml(request);
  const response = await chargeForResult(request, env, {
    amount, scope: listAuditPath, description: product.description, result, discovery,
    docsUrl: listAuditUrl, x402Only: true, perPayment: true,
    browserPaywall: wantsHtml ? (response, offer) => renderCompanyPaywall(response, offer, undefined, { retryPending: true }) : undefined,
  });
  if (response.status === 402 && !response.headers.has('Payment-Required')) {
    const { prepaid: _prepaid, ...error } = await response.json();
    return Response.json(error, { status: response.status, headers: response.headers });
  }
  if (!response.ok) return response;
  const receipt = response.headers.get('Payment-Response') ?? response.headers.get('X-Payment-Response');
  const { transaction } = JSON.parse(Buffer.from(receipt, 'base64'));
  const paid = Response.json({ ...await response.json(), status: 'paid', channel: 'x402', payment_id: transaction }, {
    headers: response.headers,
  });
  return wantsHtml ? renderCompanyResults(paid, product.description) : paid;
}
