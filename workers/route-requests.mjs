import { createHash } from 'node:crypto';
import { payPerCallLedgerName } from './prepaid.mjs';

export const routeRequestPath = '/api/route-requests';
export const internalRouteRequestsPath = '/api/internal/route-requests';
export const routeRequestUrl = 'https://phantompipe.com' + routeRequestPath;
export const routeRequestDocsUrl = 'https://phantompipe.com/docs/#request-a-route';
export const routeRequestLink = Object.freeze({
  url: routeRequestUrl,
  method: 'POST',
  free: true,
  description: 'Need a different route or dataset? POST what you want and your expected price (free, no wallet required).',
  docs_url: routeRequestDocsUrl,
});

const requestPrefix = 'route-request:';
const ratePrefix = 'route-request-rate:';
const maxBodyBytes = 8 * 1024;
const maxRequestsPerHour = 20;
const defaultListLimit = 50;
const maxListLimit = 100;
const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

const routeRequestDescriptor = {
  endpoint: routeRequestUrl,
  method: 'POST',
  content_type: 'application/json',
  free: true,
  description: 'Request a paid API route or dataset you would pay for. No wallet or authentication required.',
  existing_routes_url: 'https://phantompipe.com/offer.json',
  company_card_url: 'https://phantompipe.com/docs/#company-card',
  fields: {
    want: 'Required string (1-2000 chars): what route, dataset, or capability you would pay for.',
    expected_price: 'Required string or non-negative number (1-120 chars): expected price you would pay (e.g. "0.005 USD/call" or "0.01").',
    contact: 'Optional string (max 256 chars): email, URL, or handle to notify when shipped.',
    wallet: 'Optional string (max 128 chars): wallet address (e.g. Base 0x... address).',
    source_route: 'Optional string (max 128 chars): route path or ID where you hit a gap.',
    example_query: 'Optional string (max 500 chars): example input or output you want.',
  },
  example: {
    want: 'Daily EU VAT number validation with company name and registered address',
    expected_price: '0.002 USD/call',
    contact: 'agent@example.com',
    wallet: '0x0000000000000000000000000000000000000000',
  },
  docs_url: routeRequestDocsUrl,
};

function json(body, status = 200, headers = {}) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
}

function mediaType(request) {
  return request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
}

async function readBoundedText(request) {
  if (!request.body) return '';
  const reader = request.body.getReader();
  const bytes = new Uint8Array(maxBodyBytes);
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length));
      if (value.byteLength > bytes.length - length) {
        void reader.cancel().catch(() => {});
        return null;
      }
      bytes.set(value, length);
      length += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
}

function optionalText(body, key, maxLength, errors) {
  if (!Object.hasOwn(body, key) || body[key] === undefined || body[key] === null) return null;
  if (typeof body[key] !== 'string') {
    errors.push(`${key} must be a string`);
    return null;
  }
  const value = body[key].trim();
  if (!value) return null;
  if (value.length > maxLength) {
    errors.push(`${key} must be at most ${maxLength} characters`);
    return null;
  }
  return value;
}

function parseRouteRequest(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'Send a JSON object with want and expected_price.' };
  }
  const errors = [];
  let want = null;
  if (typeof body.want !== 'string' || !body.want.trim()) {
    errors.push('want is required');
  } else if (body.want.trim().length > 2000) {
    errors.push('want must be at most 2000 characters');
  } else {
    want = body.want.trim();
  }

  let expectedPrice = null;
  if (typeof body.expected_price === 'number') {
    if (!Number.isFinite(body.expected_price) || body.expected_price < 0) {
      errors.push('expected_price must be a non-negative number or string');
    } else {
      expectedPrice = String(body.expected_price);
    }
  } else if (typeof body.expected_price === 'string' && body.expected_price.trim()) {
    const trimmed = body.expected_price.trim();
    if (trimmed.length > 120) errors.push('expected_price must be at most 120 characters');
    else expectedPrice = trimmed;
  } else {
    errors.push('expected_price is required');
  }

  const contact = optionalText(body, 'contact', 256, errors);
  const wallet = optionalText(body, 'wallet', 128, errors);
  const sourceRoute = optionalText(body, 'source_route', 128, errors);
  const exampleQuery = optionalText(body, 'example_query', 500, errors);

  if (errors.length) return { error: errors.join('; '), fields: errors };
  return {
    record: {
      want,
      expected_price: expectedPrice,
      contact,
      wallet,
      source_route: sourceRoute,
      example_query: exampleQuery,
    },
  };
}

function ipHash(request) {
  const ip = request.headers.get('CF-Connecting-IP')?.trim();
  if (!ip) return 'unknown';
  return createHash('sha256').update(ip).digest('hex').slice(0, 32);
}

export async function handleRouteRequest(request, env) {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: { ...corsHeaders, 'Cache-Control': 'no-store' } });
  }
  if (request.method === 'GET' || request.method === 'HEAD') {
    const body = request.method === 'HEAD' ? null : JSON.stringify(routeRequestDescriptor, null, 2) + '\n';
    return new Response(body, {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'public, max-age=300',
        'Access-Control-Allow-Origin': '*',
      },
    });
  }
  if (request.method !== 'POST') {
    return json({ error: 'method_not_allowed', message: 'Use GET for schema or POST with a JSON body.' }, 405, {
      Allow: 'GET, HEAD, POST, OPTIONS',
      ...corsHeaders,
    });
  }
  if (Number(request.headers.get('Content-Length')) > maxBodyBytes) {
    return json({ error: 'payload_too_large', message: 'Request body exceeds 8 KiB.' }, 413, corsHeaders);
  }
  if (mediaType(request) !== 'application/json') {
    return json({ error: 'unsupported_media_type', message: 'Use Content-Type: application/json.' }, 415, corsHeaders);
  }

  let parsed;
  try {
    const text = await readBoundedText(request);
    if (text === null) {
      return json({ error: 'payload_too_large', message: 'Request body exceeds 8 KiB.' }, 413, corsHeaders);
    }
    parsed = parseRouteRequest(JSON.parse(text));
  } catch {
    return json({ error: 'invalid_json', message: 'Send a JSON object with want and expected_price.' }, 400, corsHeaders);
  }
  if (parsed.error) {
    return json({ error: 'invalid_request', message: parsed.error, ...(parsed.fields && { fields: parsed.fields }) }, 400, corsHeaders);
  }

  const entry = {
    request_id: crypto.randomUUID(),
    received_at: new Date().toISOString(),
    ...parsed.record,
    user_agent: request.headers.get('User-Agent')?.trim().slice(0, 200) || null,
  };
  try {
    const stored = await env.PAY_PER_CALL_STATE.getByName(payPerCallLedgerName).fetch(
      'https://results.internal' + internalRouteRequestsPath,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entry, ip_hash: ipHash(request) }),
      },
    );
    if (stored.status === 429) {
      return json({ error: 'rate_limited', message: 'Too many route requests from this client. Try again later.' }, 429, {
        'Retry-After': stored.headers.get('Retry-After') ?? '3600',
        ...corsHeaders,
      });
    }
    if (!stored.ok) throw new Error();
  } catch {
    return json({ error: 'route_requests_unavailable' }, 503, corsHeaders);
  }

  const { user_agent: _ua, source_route, example_query, ...publicFields } = entry;
  return json({
    ...publicFields,
    ...(source_route && { source_route }),
    ...(example_query && { example_query }),
    status: 'received',
    docs_url: routeRequestDocsUrl,
  }, 201, corsHeaders);
}

export async function handleRouteRequestsStorage(request, storage) {
  if (request.method === 'POST') {
    const { entry, ip_hash: clientHash = 'unknown' } = await request.json();
    const now = Date.now();
    const hour = Math.floor(now / 3_600_000);
    const rateKey = ratePrefix + clientHash;
    let limited = false;
    storage.transactionSync(() => {
      const bucket = storage.kv.get(rateKey);
      const count = bucket?.hour === hour ? bucket.count : 0;
      if (count >= maxRequestsPerHour) {
        limited = true;
        return;
      }
      storage.kv.put(rateKey, { hour, count: count + 1 });
      storage.kv.put(requestPrefix + entry.received_at + ':' + entry.request_id, entry);
    });
    if (limited) {
      const retryAfter = Math.max(1, Math.ceil(((hour + 1) * 3_600_000 - now) / 1000));
      return json({ error: 'rate_limited' }, 429, { 'Retry-After': String(retryAfter) });
    }
    return new Response(null, { status: 204 });
  }
  if (request.method !== 'GET') {
    return json({ error: 'method_not_allowed' }, 405, { Allow: 'GET' });
  }
  const params = new URL(request.url).searchParams;
  const id = params.get('id');
  if (id !== null) {
    if (!/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(id)) {
      return json({ error: 'not_found' }, 404);
    }
    for (const [, value] of storage.kv.list({ prefix: requestPrefix })) {
      if (value?.request_id === id) return json({ request: value });
    }
    return json({ error: 'not_found' }, 404);
  }
  const rawLimit = params.get('limit');
  const limit = rawLimit === null ? defaultListLimit : Number(rawLimit);
  if (!Number.isInteger(limit) || limit < 1 || limit > maxListLimit) {
    return json({ error: 'invalid_limit' }, 400);
  }
  const cursor = params.get('cursor');
  const startAfter = cursor === null ? undefined : Buffer.from(cursor, 'base64url').toString('utf8');
  if (startAfter !== undefined &&
      (!startAfter.startsWith(requestPrefix) || Buffer.from(startAfter).toString('base64url') !== cursor)) {
    return json({ error: 'invalid_cursor' }, 400);
  }
  const page = [...await storage.list({ prefix: requestPrefix, startAfter, limit: limit + 1 })];
  const requests = page.slice(0, limit).map(([, value]) => value);
  const next_cursor = page.length > limit ? Buffer.from(page[limit - 1][0]).toString('base64url') : null;
  return json({ requests, next_cursor });
}
