import { nextLinksSchema } from './next-routes.mjs';
import { chargeForResult, failure, isRouteHealthProbe, logRouteHealthFailure } from './pay-per-call.mjs';

export const bitcoinOptechPath = '/api/mpp/bitcoin-optech';
export const bitcoinOptechDocs = 'https://phantompipe.com/docs/#bitcoin-optech';
export const bitcoinOptechPrice = '0.0015';
export const bitcoinOptechDescription = 'Read up to five recent Bitcoin Optech newsletters: titles, dates, and canonical links, without excerpts.';
export const bitcoinOptechSource = 'https://bitcoinops.org/feed.xml';
export const bitcoinOptechPublisher = 'Bitcoin Optech';
export const bitcoinOptechNewsletterUrl = /^https:\/\/bitcoinops\.org\/en\/newsletters\/\d{4}\/\d{2}\/\d{2}\/$/;
export const bitcoinOptechLimit = 5;
export const bitcoinOptechNotice = `The MIT License (MIT)

Copyright (c) 2018 Bitcoin Optech contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

const properties = {
  newsletters: { type: 'array', minItems: 1, maxItems: bitcoinOptechLimit, items: {
    type: 'object', additionalProperties: false, required: ['title', 'date', 'url'], properties: {
      title: { type: 'string', minLength: 1 }, date: { type: 'string', format: 'date' },
      url: { type: 'string', pattern: bitcoinOptechNewsletterUrl.source },
    },
  } },
  upstream_source: { const: bitcoinOptechSource }, publisher: { const: bitcoinOptechPublisher },
  license: { const: 'MIT' }, license_notice: { const: bitcoinOptechNotice },
  source_retrieved_at: { type: 'string', format: 'date-time' }, amount_usd: { const: bitcoinOptechPrice },
};
export const bitcoinOptechDiscovery = {
  queryParams: {},
  querySchema: { type: 'object', additionalProperties: false, properties: {}, required: [] },
  outputSchema: { type: 'object', required: Object.keys(properties), properties: { ...properties, next: nextLinksSchema } },
  outputExample: {
    newsletters: [{ title: 'Bitcoin Optech Newsletter #436: 2026 Year-in-Review Special', date: '2026-12-18',
      url: 'https://bitcoinops.org/en/newsletters/2026/12/18/' }],
    upstream_source: bitcoinOptechSource, publisher: bitcoinOptechPublisher, license: 'MIT',
    license_notice: bitcoinOptechNotice, source_retrieved_at: '2026-12-22T09:00:00.000Z',
    amount_usd: bitcoinOptechPrice, next: [],
  },
};

const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decodeTitle = (text) => text.replace(/&(#x[\da-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_, entity) =>
  entity.startsWith('#') ? String.fromCodePoint(entity[1] === 'x'
    ? parseInt(entity.slice(2), 16) : Number(entity.slice(1))) : entities[entity]).trim();

async function readNewsletters() {
  const response = await fetch(bitcoinOptechSource, { redirect: 'manual', signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error('upstream_http_error', { cause: { upstreamStatus: response.status } });
  const xml = await response.text();
  if (!/<feed\b[^>]*\bxmlns="http:\/\/www\.w3\.org\/2005\/Atom"[^>]*>/.test(xml) || !/<\/feed>\s*$/.test(xml)) {
    throw new Error('invalid_optech_feed');
  }
  const newsletters = new Map();
  for (const [, entry] of xml.matchAll(/<entry(?:\s[^>]*)?>([\s\S]*?)<\/entry>/g)) {
    const url = [...entry.matchAll(/<link\s+([^>]+)>/g)].filter(([, attrs]) => /\brel="alternate"/.test(attrs))
      .map(([, attrs]) => /\bhref="([^"]+)"/.exec(attrs)?.[1]).find((href) => bitcoinOptechNewsletterUrl.test(href ?? ''));
    if (!url) continue;
    const rawTitle = /<title(?:\s[^>]*)?>([^<]*)<\/title>/.exec(entry)?.[1];
    const title = rawTitle && decodeTitle(rawTitle);
    const published = /<published>([^<]+)<\/published>/.exec(entry)?.[1];
    const date = url.slice(-11, -1).replaceAll('/', '-');
    if (!title || !published || !Number.isFinite(Date.parse(published)) ||
        new Date(published).toISOString().slice(0, 10) !== date) throw new Error('invalid_optech_newsletter');
    newsletters.set(url, { title, date, url });
  }
  if (!newsletters.size) throw new Error('missing_optech_newsletters');
  return [...newsletters.values()].sort((a, b) => b.date.localeCompare(a.date)).slice(0, bitcoinOptechLimit);
}

const fail = (error, status, headers) => failure(error, status, null, headers, bitcoinOptechPublisher);

export async function handleBitcoinOptech(request, env) {
  if (request.method !== 'GET') {
    const response = fail('method_not_allowed', 405, { Allow: 'GET' });
    return request.method === 'HEAD' ? new Response(null, response) : response;
  }
  if (new URL(request.url).searchParams.size) return fail('invalid_query', 400);
  return chargeForResult(request, env, {
    amount: bitcoinOptechPrice, description: bitcoinOptechDescription, docsUrl: bitcoinOptechDocs,
    source: bitcoinOptechPublisher, discovery: bitcoinOptechDiscovery, scope: bitcoinOptechPath + ':latest',
    free: false, allowPrepaid: false, perPayment: true, deferLookup: true,
    checkLookup: async () => {
      if (isRouteHealthProbe(request) || !['Authorization', 'Payment-Signature', 'X-Payment'].some((header) => request.headers.has(header))) return;
      const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
      if (!(await env.UK_COMPANY_LOOKUPS.limit({ key: 'bitcoin-optech:' + ip })).success) {
        return fail('bitcoin_optech_rate_limited', 429, { 'Retry-After': '60' });
      }
    },
    result: async () => {
      try {
        return { newsletters: await readNewsletters(), upstream_source: bitcoinOptechSource, publisher: bitcoinOptechPublisher,
          license: 'MIT', license_notice: bitcoinOptechNotice, source_retrieved_at: new Date().toISOString(), amount_usd: bitcoinOptechPrice };
      } catch (error) {
        logRouteHealthFailure(request, new URL(bitcoinOptechSource).hostname, error);
        return fail({ message: 'source_unavailable', details: { charged: false, retry_after_seconds: 30 } },
          503, { 'Retry-After': '30' });
      }
    },
  });
}
