import { parsePublicIp } from '../lib/ip-lookup-data.mjs';
import { normalizeDomain, readDomainFacts, readWebAddresses } from './domain-check.mjs';
import { nextLinksSchema } from './next-routes.mjs';
import { chargeForResult, failure } from './pay-per-call.mjs';
import { basePayTo } from './pay-per-call-x402.mjs';
import { parseSanctionsQuery, runSanctionsCheck, sanctionsCheckDiscovery, sanctionsNotice } from './sanctions-check.mjs';
import { registryNameKey } from './sec-filings.mjs';
import { companiesAttribution, companiesLicenceUrl, companiesRegisterUrl, companiesSource,
  fetchCompaniesHouse } from './uk-company-query.mjs';
import { decodeBoundedText, decodeEntities, parseAttributes, readBoundedBytes, validatePublicUrl } from './web-read.mjs';

export const companyCardPath = '/api/mpp/company-card';
export const companyCardDocs = 'https://phantompipe.com/docs/#company-card';
// Planning cost per call: $0 data fees + $0.00003 metered Worker/DO allowance + $0.00330 Base direct
// settlement fallback budget (0.00000165 ETH at $2,000/ETH, including L1 fees). $0.00333 × 1.5 rounds to $0.005.
export const companyCardPrice = '0.005';
export const companyCardExample = 'apple.com';
const source = 'Public website, registry RDAP, public DNS, SEC EDGAR or Companies House, OFAC SDN and UK Sanctions List';
const description = 'Company-by-domain card from public website metadata, RDAP/DNS, registries and informational sanctions lists.';

const str = { type: 'string' };
const uri = { type: 'string', format: 'uri' };
const date = { type: 'string', format: 'date-time' };
const nullable = (schema) => ({ anyOf: [schema, { type: 'null' }] });
const array = (items) => ({ type: 'array', items });
const object = (properties) => ({ type: 'object', required: Object.keys(properties), properties });
const domainInput = { type: 'string', maxLength: 254,
  pattern: '^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\\.)+[A-Za-z](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\\.?$',
  not: { anyOf: [{ pattern: '^.{253}[^.]$' }, { pattern: '\\s' }] } };
const { amount_usd: ignoredAmount, next: ignoredNext, ...sanctionsFields } = sanctionsCheckDiscovery.outputSchema.properties;
const output = object({
  gaps: array(str), domain: domainInput,
  website: nullable(object({ url: uri, title: nullable(str), description: nullable(str), site_name: nullable(str) })),
  rdap: nullable(object({ registrar: nullable(str), created: nullable(date), expires: nullable(date), source_url: uri, terms_url: uri })),
  dns: nullable(object({ nameservers: array(str), mx: array(object({ priority: { type: 'integer' }, host: str })),
    source: object({ name: str, url: uri, terms_url: uri }) })),
  company: nullable(object({ registry: str, id: str, name: str, source_url: uri, data_license: str,
    source_retrieved_at: date, match_basis: { enum: ['registry_website_and_name', 'unique_registry_name'] } })),
  sanctions: nullable(object({ screened_name: str, ...sanctionsFields })),
  notice: { const: sanctionsNotice }, data_source: { const: source }, source_retrieved_at: date,
  snapshot_date: { type: 'string', format: 'date' }, amount_usd: { const: companyCardPrice },
});
const exampleAt = '2026-12-02T12:00:00.000Z';
const { amount_usd: ignoredExampleAmount, ...sanctionsExample } = sanctionsCheckDiscovery.outputExample;
export const companyCardDiscovery = {
  queryParams: { domain: companyCardExample },
  querySchema: { ...object({ domain: domainInput }), additionalProperties: false },
  outputSchema: { ...output, properties: { ...output.properties, next: nextLinksSchema } },
  outputExample: {
    gaps: ['company_domain_link_unverified'], domain: companyCardExample,
    website: { url: 'https://www.apple.com/', title: 'Apple', description: null, site_name: 'Apple' },
    rdap: { registrar: 'CSC Corporate Domains, Inc.', created: '1987-02-19T05:00:00.000Z', expires: null,
      source_url: 'https://rdap.verisign.com/com/v1/domain/apple.com',
      terms_url: 'https://www.verisign.com/domain-names/registration-data-access-protocol/terms-service/index.xhtml' },
    dns: { nameservers: ['a.ns.apple.com'], mx: [], source: { name: 'Cloudflare 1.1.1.1', url: 'https://cloudflare-dns.com/dns-query',
      terms_url: 'https://developers.cloudflare.com/1.1.1.1/terms-of-use/' } },
    company: { registry: 'SEC EDGAR', id: '0000320193', name: 'Apple Inc.', source_url: 'https://data.sec.gov/submissions/CIK0000320193.json',
      data_license: 'US public domain (federal EDGAR metadata only)', source_retrieved_at: exampleAt, match_basis: 'unique_registry_name' },
    sanctions: { screened_name: 'Apple Inc.', ...sanctionsExample },
    notice: sanctionsNotice, data_source: source, source_retrieved_at: exampleAt, snapshot_date: exampleAt.slice(0, 10),
    amount_usd: companyCardPrice,
  },
};

export function normalizeCompanyCardDomain(value) {
  const domain = normalizeDomain(value);
  const host = new URL(validatePublicUrl('https://' + domain)).hostname;
  if (domain !== host) throw new Error('invalid_domain');
  return domain;
}

function text(value, max = 200) {
  if (typeof value !== 'string') return null;
  return value.replace(/[\s\p{Cc}]+/gu, ' ').trim().slice(0, max) || null;
}

function websiteMetadata(html, url, domain) {
  const head = html.split(/<\/head\s*>/i, 1)[0].replace(/<!--[\s\S]*?-->/g, '');
  const safeHead = head.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '');
  const title = text(decodeEntities(safeHead.match(/<title\b[^>]*>([^<]*)<\/title\s*>/i)?.[1] ?? ''));
  const meta = new Map();
  for (const [, attrs] of safeHead.matchAll(/<meta\s+((?:[^>"']|"[^"]*"|'[^']*')*)>/gi)) {
    const fields = parseAttributes(attrs);
    const key = (fields.property ?? fields.name)?.toLowerCase();
    if (key && !meta.has(key)) meta.set(key, fields.content);
  }
  const site_name = text(meta.get('og:site_name'));
  const organization = new Set();
  for (const [, attrs, raw] of head.matchAll(/<script\s+([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    if (parseAttributes(attrs).type?.toLowerCase() !== 'application/ld+json') continue;
    let parsed;
    try { parsed = JSON.parse(raw); } catch { continue; }
    for (const node of [parsed].flat().flatMap((value) => [value, ...[value?.['@graph'] ?? []].flat()])) {
      if (![node?.['@type']].flat().some((type) => /^(?:Organization|Corporation)$/i.test(type))) continue;
      const name = text(node.legalName ?? node.name);
      if (name) organization.add(name);
    }
  }
  const keys = new Set([...organization].map(registryNameKey).filter(Boolean));
  const brand = domain.replace(/^www\./, '').split('.')[0].replace(/-/g, '');
  const brandName = [site_name, title].find((value) => value && registryNameKey(value).replace(/ /g, '') === brand);
  const name = keys.size === 1 ? [...organization].find((value) => registryNameKey(value)) : keys.size ? null : brandName;
  const description = text(meta.get('description') ?? meta.get('og:description'), 400);
  return name || title || site_name || description ? { website: { url, title, site_name, description }, name } : null;
}

async function readWebsite(domain) {
  const signal = AbortSignal.timeout(5000);
  const root = domain.replace(/^www\./, '');
  const hosts = new Set([root, 'www.' + root]);
  let url = new URL('https://' + domain);
  for (let hop = 0; hop <= 2; hop++) {
    const ips = await readWebAddresses(url.hostname, signal);
    if (!ips.length || ips.some((ip) => !parsePublicIp(ip))) return null;
    const response = await fetch(url.href, { redirect: 'manual', signal, headers: {
      Accept: 'text/html, application/xhtml+xml', 'User-Agent': 'Phantom Pipe dane@phantompipe.com',
    } });
    const contentType = response.headers.get('Content-Type');
    if (response.ok && /^(?:text\/html|application\/xhtml\+xml)(?:\s*;|$)/i.test(contentType ?? '')) {
      const { bytes } = await readBoundedBytes(response.body, 96 * 1024);
      return websiteMetadata(decodeBoundedText(bytes, contentType), url.href, domain);
    }
    void response.body?.cancel().catch(() => {});
    const location = response.headers.get('Location');
    if (response.status < 300 || response.status >= 400 || !location) return null;
    const next = new URL(location, url);
    if (next.protocol !== 'https:' || next.port || next.username || next.password || !hosts.has(next.hostname)) return null;
    next.hash = '';
    if (next.href === url.href) return null;
    url = next;
  }
  return null;
}

async function matchEdgar(env, domain, name) {
  const response = await env.SEC_EDGAR.getByName('sec-edgar').fetch('https://edgar.internal/company-by-name?' +
    new URLSearchParams({ name: registryNameKey(name) }));
  if (!response.ok) throw new Error('edgar_unavailable');
  const { status, company } = await response.json();
  if (status !== 'matched') return { status };
  const { website, ...candidate } = company;
  if (!website) return { status, company: { ...candidate, match_basis: 'unique_registry_name' } };
  let host;
  try { host = new URL(website.includes('://') ? website : 'https://' + website).hostname.replace(/^www\./, ''); } catch {}
  const root = domain.replace(/^www\./, '');
  if (host !== root && !host?.endsWith('.' + root)) return { status: 'domain_mismatch' };
  return { status, company: { ...candidate, match_basis: 'registry_website_and_name' } };
}

async function matchCompaniesHouse(env, name) {
  if (!env.COMPANIES_HOUSE_API_KEY) throw new Error('companies_house_unavailable');
  const quota = env.PAY_PER_CALL_STATE.getByName('companies-house-quota');
  const limit = 20;
  const response = await fetchCompaniesHouse('/search/companies?' + new URLSearchParams({ q: name, items_per_page: String(limit) }),
    env.COMPANIES_HOUSE_API_KEY, async () => (await quota.fetch('https://results.internal/quota', { method: 'POST' })).ok);
  if (!response.ok) throw new Error('companies_house_unavailable');
  const { items, total_results: total } = await response.json();
  if (!Number.isSafeInteger(total) || total < 0 || (total && !Array.isArray(items))) throw new Error('invalid_companies_house_search');
  if (total > limit) return { status: 'ambiguous' };
  if ((items?.length ?? 0) !== total) throw new Error('invalid_companies_house_search');
  const exactName = (value) => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const matches = (items ?? []).filter((item) => typeof item?.title === 'string' && exactName(item.title) === exactName(name));
  if (matches.length !== 1) return { status: matches.length ? 'ambiguous' : 'not_found' };
  const { title, company_number: id } = matches[0];
  if (typeof id !== 'string' || !/^(?:[0-9]{8}|[A-Z]{2}[0-9]{6})$/.test(id)) throw new Error('invalid_companies_house_id');
  return { status: 'matched', company: { registry: companiesSource, id, name: title, source_url: companiesRegisterUrl + id,
    data_license: companiesAttribution + ' ' + companiesLicenceUrl, source_retrieved_at: new Date().toISOString(),
    match_basis: 'unique_registry_name' } };
}

async function companyAndSanctions(env, domain, name, gaps) {
  if (!name || !registryNameKey(name)) {
    gaps.push('company_name_not_found', 'sanctions_not_run');
    return {};
  }
  const uk = /\.uk$/.test(domain) || /\b(?:ltd\.?|limited|plc)$/i.test(name);
  let match;
  try { match = await (uk ? matchCompaniesHouse(env, name) : matchEdgar(env, domain, name)); }
  catch { match = { status: 'unavailable' }; }
  if (!match.company) {
    gaps.push('registry_' + match.status, 'sanctions_not_run');
    return {};
  }
  const { company } = match;
  if (company.match_basis === 'unique_registry_name') gaps.push('company_domain_link_unverified');
  try {
    const { amount_usd, ...screening } = await runSanctionsCheck(env, parseSanctionsQuery({ name: company.name }));
    return { company, sanctions: { screened_name: company.name, ...screening } };
  } catch {
    gaps.push('sanctions_unavailable');
    return { company };
  }
}

const fail = (error, status, headers) => failure(error, status, null, headers, source);
const terms = { amount: companyCardPrice, description, docsUrl: companyCardDocs, source, discovery: companyCardDiscovery,
  exposeInputSchema: true };

async function buildCard(request, env, domain) {
  const limiter = env.UK_COMPANY_LOOKUPS;
  const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
  if (!(await limiter.limit({ key: 'company-card:' + ip })).success ||
      (/\.(?:com|net)$/.test(domain) && !(await limiter.limit({ key: 'domain-check:verisign' })).success)) {
    return fail('company_card_rate_limited', 429, { 'Retry-After': '60' });
  }
  const [{ rdap, dns, gaps }, page] = await Promise.all([
    readDomainFacts(domain), readWebsite(domain).catch(() => null),
  ]);
  if (!page) gaps.push('website_unavailable');
  if (!page && !rdap && !dns?.nameservers.length && !dns?.mx.length) {
    if (gaps.includes('rdap_not_found') || gaps.includes('dns_nxdomain')) return fail('domain_not_found', 404);
    return fail({ message: 'source_unavailable', details: { charged: false, retry_after_seconds: 30 } },
      503, { 'Retry-After': '30' });
  }
  const { company = null, sanctions = null } = await companyAndSanctions(env, domain, page?.name, gaps);
  const observedAt = new Date().toISOString();
  return { gaps, domain, website: page?.website ?? null, rdap, dns, company, sanctions, notice: sanctionsNotice,
    data_source: source, source_retrieved_at: observedAt, snapshot_date: observedAt.slice(0, 10), amount_usd: companyCardPrice };
}

export async function handleCompanyCard(request, env) {
  if (request.method !== 'GET') {
    const response = fail('method_not_allowed', 405, { Allow: 'GET' });
    return request.method === 'HEAD' ? new Response(null, response) : response;
  }
  const params = new URL(request.url).searchParams;
  const paymentEnv = { ...env, MPP_PAY_TO: basePayTo };
  if (!params.size) return chargeForResult(request, paymentEnv, { ...terms, scope: companyCardPath + ':discovery',
    discoveryOnly: { error: 'domain_required', hint: 'Discovery only. Supply one company domain without credentials for a payable challenge.' },
  });
  if (params.size !== 1 || !params.has('domain')) return fail('invalid_query', 400);
  let domain;
  try { domain = normalizeCompanyCardDomain(params.get('domain')); }
  catch { return fail('invalid_domain', 400); }
  return chargeForResult(request, paymentEnv, { ...terms, scope: companyCardPath + ':' + domain,
    result: () => buildCard(request, env, domain), free: false });
}
