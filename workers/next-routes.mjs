import { getAddress } from 'viem';
import offer from '../public/offer.json' with { type: 'json' };
import { companySicCodes } from './uk-company-sic.mjs';

export const nextRouteDescription = 'Paid answers include next: related GET links prefilled with available answer data. Each entry gives the route, URL, price in USD, and why to call it. Links with a nonzero price are separate purchases.';
export const nextLinksSchema = {
  type: 'array',
  description: 'Present on paid answers; empty if no related route can be prefilled.',
  items: {
    type: 'object', required: ['route', 'url', 'price', 'why'], additionalProperties: false,
    properties: { route: { type: 'string' }, url: { type: 'string', format: 'uri' },
      price: { type: 'string', description: 'Advertised decimal USD price.' }, why: { type: 'string' } },
  },
};

const hostname = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const domain = (value) => {
  const name = typeof value === 'string' ? value.toLowerCase().replace(/\.$/, '') : '';
  return name.length <= 253 && hostname.test(name) ? name : undefined;
};
const registrationDomain = (value) => {
  const name = domain(value);
  if (name && /\.(?:com|net)$/.test(name)) return name.split('.').slice(-2).join('.');
};
const webHost = (value) => {
  if (typeof value !== 'string' || !value) return;
  try {
    const url = new URL(value.includes('://') ? value : 'https://' + value);
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return domain(url.hostname);
  } catch {}
};
const evm = (value) => {
  if (/^0x[\da-f]{40}$/i.test(value ?? '') && !/^0x0+$/i.test(value)) return getAddress(value.toLowerCase());
};
const companyNumber = (value) => /^(?:[0-9]{8}|[A-Z]{2}[0-9]{6})$/.test(value ?? '') ? value : undefined;
const name = (value) => {
  if (typeof value !== 'string') return;
  const trimmed = value.trim();
  const letters = trimmed.normalize('NFKD').replace(/\p{M}/gu, '');
  if (trimmed.length <= 200 && /[\p{L}\p{N}]/u.test(letters) && letters.length <= 200) return trimmed;
};
const sic = (codes) => codes?.find((code) => companySicCodes.has(code));
const wallet = (result) => evm(result.address);
const domainAnswer = (result) => domain(result.domain ?? result.filter?.domain);
const companyDomain = (record) => domain(record?.domain) ?? webHost(record?.website);
const spec = (route, key, value, why) => ({ route, key, value, why });
const sanctionsAddress = (value) => spec('sanctions-check', 'address', value, 'Check the address for an informational sanctions-list match.');
const sanctionsName = (value) => spec('sanctions-check', 'name', value, 'Check the name for an informational sanctions-list match; verify any match independently.');
const checkDomain = (value) => spec('domain-check', 'domain', registrationDomain(value), 'Check registration and email DNS for this domain.');
const buyerMap = (value) => spec('buyer-map', 'domain', value, 'Get source-backed account context and buyer-role hypotheses for this domain.');

export const nextRouteMap = {
  'base-gas': () => [],
  'chain-tip': () => [],
  'treasury-curve': () => [],
  'bitcoin-optech': () => [],
  'venue-audit': () => [],
  'csv-clean': () => [],
  'business-reachability': () => [],
  'funded-jobs': () => [],
  'package-check': () => [],
  'wallet-watch': (result) => [
    spec('wallet-check', 'address', wallet(result), 'Inspect current Base contract status and balances at the watched address.'),
  ],
  'fx-rate': () => [],
  'ip-lookup': () => [],
  'weather': () => [],
  'wallet-check': (result) => [
    spec('name-lookup', 'address', wallet(result), 'Find the wallet’s verified Basename or ENS primary name.'),
    spec('token-check', 'address', wallet(result), 'If this is a token contract, inspect its ERC-20 metadata.'),
    sanctionsAddress(wallet(result)),
  ],
  'payer-check': () => [],
  'token-check': (result) => [
    spec('wallet-check', 'address', wallet(result), 'Inspect Base contract status and balances at this address.'),
    spec('name-lookup', 'address', wallet(result), 'Check whether the address has a verified Basename or ENS primary name.'),
    sanctionsAddress(wallet(result)),
  ],
  'name-lookup': (result) => [
    spec('wallet-check', 'address', wallet(result), 'Inspect the resolved address on Base.'),
    spec('token-check', 'address', wallet(result), 'If the resolved address is a token contract, inspect its metadata.'),
    sanctionsAddress(wallet(result)),
  ],
  'sanctions-check': (result) => [
    spec('wallet-check', 'address', evm(result.query?.address), 'Inspect the queried address on Base.'),
    spec('name-lookup', 'address', evm(result.query?.address), 'Check the queried address for a verified Basename or ENS primary name.'),
  ],
  'counterparty-check': (result) => [
    spec('token-check', 'address', wallet(result), 'If this is a token contract, inspect its ERC-20 metadata.'),
  ],
  'uk-new-companies': (result) => (result.companies ?? []).slice(0, 3).map((company) =>
    spec('uk-company', 'number', companyNumber(company.company_number), 'Read the Companies House profile for ' + company.name + '.')),
  'uk-company': (result) => [
    checkDomain(companyDomain(result.company) ?? companyDomain(result)),
    sanctionsName(name(result.company?.name)),
    spec('uk-new-companies', 'sic', sic(result.company?.sic_codes), 'Find recent UK incorporations in the same SIC category.'),
  ],
  'sec-filings': (result) => [
    checkDomain(companyDomain(result)),
    buyerMap(companyDomain(result)),
    sanctionsName(name(result.name)),
  ],
  'us-new-businesses': (result) => (result.businesses ?? []).slice(0, 3).map((business) => sanctionsName(name(business.name))),
  'br-new-restaurants': (result) => (result.restaurants ?? []).slice(0, 3).map((business) => sanctionsName(name(business.business_name))),
  'buyer-map': (result) => [
    checkDomain(domainAnswer(result)), sanctionsName(name(result.account?.name)),
  ],
  'domain-check': (result) => [buyerMap(domainAnswer(result))],
  'company-card': (result) => [
    spec('sec-filings', 'cik', result.company?.registry === 'SEC EDGAR' ? result.company.id : undefined, 'Read SEC filings for the matched issuer.'),
    spec('uk-company', 'number', companyNumber(result.company?.registry === 'Companies House public register' ? result.company.id : undefined),
      'Read the matched Companies House profile.'),
  ],
  'email-check': (result) => [checkDomain(domainAnswer(result)), buyerMap(domainAnswer(result))],
  'rival-changes': (result) => (result.rows ?? []).filter((row) => row.status === 'changed').flatMap((row) => [
    checkDomain(webHost(row.source_url)), buyerMap(webHost(row.source_url)),
  ]),
  'listing-check': (result) => [checkDomain(webHost(result.url)), buyerMap(webHost(result.url))],
  'web-read': (result) => [checkDomain(webHost(result.final_url ?? result.url)), buyerMap(webHost(result.final_url ?? result.url))],
  'listing-order': () => [],
  'listing-protection': () => [],
  'capybara-body': () => [],
  'capybara-exit': () => [],
  'capybara-tip': () => [],
};

const paidOffers = new Map(offer.pay_per_call.map((entry) => [entry.id, entry]));
export function paidRouteId(scope) {
  const path = scope?.split(':', 1)[0];
  const route = path?.split('/').at(-1);
  return path === '/api/mpp/' + route && Object.hasOwn(nextRouteMap, route) ? route : undefined;
}

export function paidNext(route, result, scope, catalog = paidOffers) {
  if (!Object.hasOwn(nextRouteMap, route)) return [];
  if (route === 'sanctions-check' && scope) {
    try { result = { ...result, query: JSON.parse(scope.slice(scope.indexOf(':') + 1)) }; } catch {}
  }
  const links = new Map();
  for (const candidate of nextRouteMap[route](result)) {
    const target = catalog.get(candidate.route);
    if (!target || !candidate.value || !target.prepaid?.amount) continue;
    const url = new URL(target.url);
    url.searchParams.set(candidate.key, candidate.value);
    links.set(url.href, { route: candidate.route, url: url.href, price: target.prepaid.amount, why: candidate.why });
  }
  return [...links.values()].slice(0, 5);
}
