const allowOrigin = '*';
const allowHeaders = 'Accept-Payment, Authorization, Capybara-Rental-Token, Content-Type, Payment-Authorization, Payment-Signature, X-Payment, Access-Control-Expose-Headers, Wallet-Watch-Token, Wallet-Watch-Baseline-Date, Protection-Token, Protection-Retry-Id, X-Request-Id, Idempotency-Key';
const exposeHeaders = 'Payment-Required, Payment-Response, X-Payment-Response, WWW-Authenticate, Payment-Receipt, Prepaid-Receipt, Retry-After, Protection-Token, Protection-Retry-Id';

export function paymentPreflight(request, methods) {
  if (request.method !== 'OPTIONS' || !request.headers.has('Origin') ||
      !methods.includes(request.headers.get('Access-Control-Request-Method'))) return null;
  return new Response(null, { status: 204, headers: {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': methods.join(', '),
    'Access-Control-Allow-Headers': allowHeaders,
    'Cache-Control': 'no-store',
  } });
}

export function withPaymentCors(response) {
  const headers = new Headers(response.headers);
  headers.set('Access-Control-Allow-Origin', allowOrigin);
  headers.set('Access-Control-Expose-Headers', exposeHeaders);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
