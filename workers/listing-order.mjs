import { chargeForResult, copyPaidRequestContext, failure } from './pay-per-call.mjs';
import { parseX402, usdUnits } from './pay-per-call-x402.mjs';
import { requestReferralTags, withReferralTag } from './referral-tags.mjs';
import { acceptsBrowserHtml, renderCompanyPaywall, renderCompanyResults } from './uk-company-paywall.mjs';

export const listingOrderPath = '/api/mpp/listing-order';
const listingOrderPrice = '1.50';
const offerUrl = 'https://phantompipe.com/listing/';
const orderPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

async function x402OrderFromRetry(request, url) {
  const proof = await parseX402(request.headers.get('Payment-Signature'), 2);
  if (proof?.units !== usdUnits(listingOrderPrice)) return null;
  const resource = proof.paymentPayload.resource?.url;
  const target = typeof resource === 'string' && URL.canParse(resource) ? new URL(resource) : null;
  if (!target || target.origin !== url.origin || target.pathname !== listingOrderPath ||
      target.username || target.password || target.hash ||
      target.searchParams.getAll('order').length !== 1 ||
      target.searchParams.getAll('r').length > 1 ||
      [...target.searchParams.keys()].some((key) => key !== 'order' && key !== 'r')) return null;
  const order = target.searchParams.get('order');
  return orderPattern.test(order) ? order : null;
}

export async function handleListingOrder(request, env) {
  if (request.method !== 'GET') {
    const response = failure('method_not_allowed', 405, null, { Allow: 'GET' });
    return request.method === 'HEAD' ? new Response(null, response) : response;
  }
  const url = new URL(request.url);
  let order = url.searchParams.get('order');
  if (!url.searchParams.size) {
    if (request.headers.has('Authorization') || request.headers.has('X-Payment')) return failure('order_required', 400);
    if (request.headers.has('Payment-Signature')) {
      order = await x402OrderFromRetry(request, url);
      if (!order) return failure('order_required', 400);
      url.searchParams.set('order', order);
      request = copyPaidRequestContext(request, new Request(url, request));
    } else {
      url.searchParams.set('order', crypto.randomUUID());
      return new Response(null, { status: 303, headers: {
        Location: withReferralTag(url.href, requestReferralTags.get(request)), 'Cache-Control': 'no-store',
      } });
    }
  }
  if (url.searchParams.size !== 1 || !orderPattern.test(order)) return failure('invalid_order', 400);
  const wantsHtml = acceptsBrowserHtml(request);
  const response = await chargeForResult(request, env, {
    amount: listingOrderPrice, description: 'x402 and MPP directory listing service', scope: listingOrderPath + ':' + order,
    oncePerOrder: true,
    docsUrl: offerUrl,
    browserPaywall: wantsHtml ? renderCompanyPaywall : undefined,
    result: {
      order_id: order,
      amount_usd: listingOrderPrice,
      offer_url: offerUrl,
      delivery_hours_from_brief: 24,
      brief: 'Email up to five public route URLs, example requests, and your order ID and payment reference to dane@phantompipe.com.',
      source_retrieved_at: new Date().toISOString(),
    },
  });
  return wantsHtml && response.headers.has('Payment-Response') && response.ok
    ? renderCompanyResults(response, 'Directory listing order') : response;
}
