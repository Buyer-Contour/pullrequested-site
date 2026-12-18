import { createHash } from 'node:crypto';
import offer from '../public/offer.json' with { type: 'json' };
import { parseCompanyQuery } from './uk-company-query.mjs';
import { parseUsBusinessQuery } from './us-business-query.mjs';
import { isoWeek } from './rival-changes.mjs';

const hash = (value) => createHash('sha256').update(value).digest('hex');
const json = JSON.stringify;
export const docsExampleParam = 'docs_example';
export const docsExampleRoutes = new Map(offer.pay_per_call.map(({ url, docs_example_url }) => [new URL(url).pathname, docs_example_url]));
export const docsExampleRequests = new WeakMap();

export function matchesDocsExample(url) {
  const example = docsExampleRoutes.get(url.pathname);
  if (!example) return false;
  const canonical = new URL(example).searchParams;
  const actual = new URLSearchParams(url.search);
  canonical.sort();
  actual.sort();
  return actual.toString() === canonical.toString();
}

export function exampleDiscovery(discovery, url) {
  if (!discovery) return discovery;
  const marker = new URL(url).searchParams.get(docsExampleParam);
  return {
    ...discovery,
    queryParams: { ...discovery.queryParams, [docsExampleParam]: marker },
    querySchema: { ...discovery.querySchema, properties: {
      ...discovery.querySchema.properties, [docsExampleParam]: { type: 'string', const: marker },
    } },
  };
}
const baseUsdc = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
const vitalik = '0xd8da6bf26964af9d7eed9e03e53415d37aa96045';
const sampleScopes = {
  'uk-new-companies': [json(parseCompanyQuery(new URLSearchParams('sic=62012')))],
  'uk-company': ['00445790'],
  'us-new-businesses': ['', 'state=CO'].map((query) => json(parseUsBusinessQuery(new URLSearchParams(query)))),
  'br-new-restaurants': [],
  'buyer-map': ['cloudflare.com'],
  'sec-filings': ['0000320193:'],
  'web-read': [hash('https://example.com/')],
  'fx-rate': ['base=EUR&quote=USD&amount=100', 'base=EUR&quote=USD&amount=100&date=2025-01-05'],
  'ip-lookup': ['8.8.8.8'],
  weather: ['city=3143244', 'lat=51.5&lon=-0.12'],
  'wallet-check': [baseUsdc, vitalik],
  'wallet-watch': [baseUsdc],
  'token-check': [baseUsdc],
  'payer-check': ['0xa1d1c0cf717402ff3651aa4873ccf96410b01978'],
  'email-check': [hash('user@gmail.com')],
  'domain-check': ['example.com'],
  'company-card': ['apple.com'],
  'package-check': [json({ ecosystem: 'npm', name: 'lodash', version: '4.17.20' })],
  'name-lookup': ['name:jesse.base.eth', 'name:vitalik.eth'],
  'sanctions-check': [baseUsdc, vitalik],
  'counterparty-check': [baseUsdc],
  'listing-check': [hash('https://phantompipe.com/api/mpp/uk-new-companies')],
  'listing-protection': [hash(json({ url: 'https://phantompipe.com/api/mpp/counterparty-check',
    wallet: '0xd95c1942dce3c8622acdb0436b4bc9e93b3e0765', rail: 'both' }))],
  'capybara-body': [json(['example-agent', ''])],
};
const examples = new Map(Object.entries(sampleScopes).map(([route, scopes]) => [route, new Set(scopes.map(hash))]));
const allRivals = 'milo,botto,infinite-objects';

export function isDocsExample({ route, query_hash, ts, docs_example, change_poll }) {
  if (change_poll) return false;
  if (docs_example) return true;
  if (route === 'rival-changes') {
    return [isoWeek(ts), '2026-W50'].some((week) => query_hash === hash(week + ':' + allRivals));
  }
  return examples.get(route)?.has(query_hash) ?? false;
}
