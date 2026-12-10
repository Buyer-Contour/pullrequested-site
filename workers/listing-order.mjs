import { chargeForResult, failure } from './pay-per-call.mjs';
import { requestReferralTags, withReferralTag } from './referral-tags.mjs';
import { acceptsBrowserHtml, renderCompanyPaywall, renderCompanyResults } from './uk-company-paywall.mjs';

export const listingOrderPath = '/api/mpp/listing-order';
const listingOrderPrice = '1.50';
const offerUrl = 'https://phantompipe.com/listing/';
const orderPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export async function handleListingOrder(request, env) {
  if (request.method !== 'GET') {
    const response = failure('method_not_allowed', 405, null, { Allow: 'GET' });
    return request.method === 'HEAD' ? new Response(null, response) : response;
  }
  const url = new URL(request.url);
  const order = url.searchParams.get('order');
  if (!url.searchParams.size) {
    if (['Authorization', 'Payment-Signature', 'X-Payment'].some((header) => request.headers.has(header))) return failure('order_required', 400);
    url.searchParams.set('order', crypto.randomUUID());
    return new Response(null, { status: 303, headers: {
      Location: withReferralTag(url.href, requestReferralTags.get(request)), 'Cache-Control': 'no-store',
    } });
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
