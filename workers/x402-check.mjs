import { parseBareUrl, readBoundedJson, runX402Checks } from '../lib/x402-probe.mjs';
import { protectionPath } from './listing-protection.mjs';

export const x402CheckPath = '/tools/x402-check';
const checkerUrl = 'https://phantompipe.com' + x402CheckPath;
const listingServiceUrl = 'https://phantompipe.com/listing/';
const exampleTarget = 'https://phantompipe.com/api/mpp/uk-new-companies';
const example = {
  get: `curl -sS '${checkerUrl}?url=${encodeURIComponent(exampleTarget)}'`,
  post: `curl -sS '${checkerUrl}' -H 'Content-Type: application/json' -d '${JSON.stringify({ url: exampleTarget })}'`,
};
const problems = {
  'method-not-allowed': [405, 'Method not allowed', 'Use GET with a url query parameter or POST with a JSON body.'],
  'unsupported-media-type': [415, 'Unsupported media type', 'Use Content-Type: application/json.'],
  'invalid-body': [400, 'Invalid request body', 'Send a JSON object no larger than 4096 bytes.'],
  'missing-url': [400, 'Missing URL', 'Send a nonempty URL in the url query parameter or JSON field.'],
  'invalid-url': [400, 'Invalid URL', 'Enter a public HTTPS API URL up to 2048 characters, without credentials or a custom port.'],
  'unsafe-host': [400, 'Disallowed hostname', 'Use a public DNS hostname, not an IP address, local name, or reserved domain.'],
  'rate-limited': [429, 'Rate limit reached', 'The family is handling a few checks. Try again in a minute.'],
};

function problem(reason, headers) {
  const [status, title, detail] = problems[reason];
  console.log({ x402_check_rejection: reason });
  return Response.json({
    type: 'https://phantompipe.com/docs/#x402-check-' + reason,
    title, status, detail, error: detail, listing_service_url: listingServiceUrl,
    ...((reason === 'missing-url' || reason === 'method-not-allowed') ? { example } : {}),
  }, { status, headers: { 'Cache-Control': 'no-store', 'Content-Type': 'application/problem+json', ...headers } });
}

export async function handleX402Check(request, env, fetcher = fetch) {
  let input;
  if (request.method === 'GET') {
    console.log({ x402_check_method: 'GET' });
    input = new URL(request.url).searchParams.get('url');
  } else if (request.method === 'POST') {
    if (request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return problem('unsupported-media-type');
    }
    let payload;
    try {
      payload = await readBoundedJson(request.body, 4096);
    } catch {
      return problem('invalid-body');
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return problem('invalid-body');
    input = payload.url;
  } else {
    return problem('method-not-allowed', { Allow: 'GET, POST' });
  }
  if (typeof input !== 'string' || !input.trim()) return problem('missing-url');
  if (/^[^\s:/?#\\@]+(?::[0-9]+)?(?:[/?#]|$)/.test(input.trim())) {
    input = 'https://' + input.trim();
  }
  const { reason } = parseBareUrl(input);
  if (reason) return problem(reason);
  if (env.UK_COMPANY_LOOKUPS && !(await env.UK_COMPANY_LOOKUPS.limit({
    key: 'x402-check:' + (request.headers.get('CF-Connecting-IP') ?? 'unknown'),
  })).success) return problem('rate-limited', { 'Retry-After': '60' });
  const { url, bare_path, requirements, coinbase } = await runX402Checks(input, { fetcher, extended: false });
  const { status, last_called_at = null, estimated_drop_at = null, days_left = null } = coinbase;
  return Response.json({ url, bare_path, requirements, coinbase: { ...coinbase,
    listed: status === 'indexed' ? true : status === 'not_found' ? false : null,
    last_called_at, estimated_drop_at, days_left,
  }, protection_watch_url: 'https://phantompipe.com' + protectionPath, listing_service_url: listingServiceUrl },
  { headers: { 'Cache-Control': 'no-store' } });
}
