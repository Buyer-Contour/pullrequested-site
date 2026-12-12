import { bareUrl, readBoundedJson, runX402Checks } from '../lib/x402-probe.mjs';
import { protectionPath } from './listing-protection.mjs';

export const x402CheckPath = '/tools/x402-check';
const listingServiceUrl = 'https://phantompipe.com/listing/';

function json(body, status = 200, headers = {}) {
  return Response.json({ ...body, listing_service_url: listingServiceUrl }, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
}

export async function handleX402Check(request, env, fetcher = fetch) {
  if (request.method !== 'POST') return json({ error: 'Use POST with a JSON body.' }, 405, { Allow: 'POST' });
  if (request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    return json({ error: 'Use Content-Type: application/json.' }, 415);
  }
  let payload;
  try {
    payload = await readBoundedJson(request.body, 4096);
  } catch {
    return json({ error: 'Send a JSON object with a public API URL in the url field.' }, 400);
  }
  let input = payload?.url;
  if (typeof input === 'string' && /^[^\s:/?#\\@]+(?::[0-9]+)?(?:[/?#]|$)/.test(input.trim())) {
    input = 'https://' + input.trim();
  }
  const urlInput = bareUrl(input);
  if (urlInput && env.UK_COMPANY_LOOKUPS && !(await env.UK_COMPANY_LOOKUPS.limit({
    key: 'x402-check:' + (request.headers.get('CF-Connecting-IP') ?? 'unknown'),
  })).success) return json({ error: 'The family is handling a few checks. Try again in a minute.' }, 429, { 'Retry-After': '60' });
  const result = await runX402Checks(input, { fetcher, extended: false });
  if (result.error) return json(result, 400);
  const { url, bare_path, requirements, coinbase } = result;
  const { status, last_called_at = null, estimated_drop_at = null, days_left = null } = coinbase;
  return json({ url, bare_path, requirements, coinbase: { ...coinbase,
    listed: status === 'indexed' ? true : status === 'not_found' ? false : null,
    last_called_at, estimated_drop_at, days_left,
  }, protection_watch_url: 'https://phantompipe.com' + protectionPath });
}
