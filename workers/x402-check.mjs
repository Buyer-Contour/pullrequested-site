import { readBoundedJson, runX402Checks } from '../lib/x402-probe.mjs';

export const x402CheckPath = '/tools/x402-check';
const listingServiceUrl = 'https://phantompipe.com/listing/';

function json(body, status = 200, headers = {}) {
  return Response.json({ ...body, listing_service_url: listingServiceUrl }, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
}

export async function handleX402Check(request, fetcher = fetch) {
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
  const result = await runX402Checks(payload?.url, { fetcher, extended: false });
  if (result.error) return json(result, 400);
  const { url, bare_path, requirements, coinbase } = result;
  return json({ url, bare_path, requirements, coinbase });
}
