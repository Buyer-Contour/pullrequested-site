import { evmPaywall } from '@x402/paywall/evm';

const coinbaseConnector = 'TE({appName:window.x402.appName||"x402 Paywall"})';
const coinbaseEoaConnector = 'TE({appName:window.x402.appName||"x402 Paywall",preference:"eoaOnly"})';

const retryPendingPayment = `async (input, init) => {
  while (true) {
    const response = await paymentFetch(input, init);
    if (response.status !== 503 || (await response.clone().json().catch(() => null))?.error !== 'company_receipt_pending') return response;
    const delay = Number(response.headers.get('Retry-After')) || 5;
    await new Promise((resolve) => setTimeout(resolve, delay * 1000));
  }
}`;

const retryAccept = (retryPending) => `<script>
const paymentFetch = window.fetch.bind(window);
const fetchWithPayment = ${retryPending ? retryPendingPayment : 'paymentFetch'};
window.fetch = (input, init) => {
  const headers = new Headers(init?.headers);
  if (input === window.x402?.currentUrl && headers.has('PAYMENT-SIGNATURE')) {
    headers.set('Accept', 'text/html');
    return fetchWithPayment(input, { ...init, headers });
  }
  return paymentFetch(input, init);
};
</script>`;

const escapeHtml = (value) => String(value).replace(/[&<>]/g, (character) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[character]);

export function acceptsBrowserHtml(request) {
  return (request.headers.get('Accept') ?? '').split(',').some((range) => {
    const [type, ...parameters] = range.toLowerCase().split(';').map((part) => part.trim());
    const quality = parameters.find((parameter) => /^q\s*=/.test(parameter));
    return type === 'text/html' && (quality === undefined || Number(quality.split('=')[1]) > 0);
  });
}

function htmlResponse(content, response) {
  const headers = new Headers(response.headers);
  headers.set('Content-Type', 'text/html; charset=utf-8');
  headers.set('Vary', 'Accept');
  headers.set('X-Content-Type-Options', 'nosniff');
  return new Response(content, { status: response.status, headers });
}

export function renderCompanyPaywall(response, offer, quote, { retryPending = false } = {}) {
  const html = evmPaywall.generateHtml(offer.accepts[0], offer, { appName: 'Phantom Pipe', testnet: false });
  if (!html.includes(coinbaseConnector)) throw new Error('Unsupported x402 paywall template');
  const banner = quote ? `<p style="margin:0;padding:.75rem;text-align:center;background:#fff;color:#111">${escapeHtml(quote.line.replace(quote.weekly_cap_url, ''))}<a href="${quote.weekly_cap_url}">Weekly cap</a></p>` : '';
  return htmlResponse(html.replace('</head>', () => retryAccept(retryPending) + '</head>')
    .replace(coinbaseConnector, coinbaseEoaConnector)
    .replace('<body>', '<body><p style="margin:0;padding:.75rem;text-align:center;background:#fff;color:#111">Payment network: <strong>Base</strong></p>' + banner), response);
}

export async function renderCompanyResults(response, label = 'UK new companies') {
  const result = await response.json();
  const receipt = response.headers.get('Payment-Response');
  const receiptDetails = receipt ? Buffer.from(receipt, 'base64').toString('utf8') : null;
  const heading = receipt ? 'Payment complete' : 'No payment taken';
  return htmlResponse(`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${heading} · Phantom Pipe</title>
<link rel="stylesheet" href="/styles.css"></head><body><main class="wrap notes-prose">
<h1>${heading}</h1><h2>${escapeHtml(label)}</h2>
<pre>${escapeHtml(JSON.stringify(result, null, 2))}</pre>
${receiptDetails ? `<h2>Base USDC payment receipt</h2><pre>${escapeHtml(receiptDetails)}</pre>` : ''}
</main></body></html>`, response);
}
