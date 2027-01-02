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
const status = { enum: ['found', 'checked_not_found', 'not_checked'] };
const fieldStatusSchema = { ...object({
  website: status, 'website.url': status, 'website.title': status, 'website.description': status, 'website.site_name': status,
  rdap: status, 'rdap.registrar': status, 'rdap.created': status, 'rdap.expires': status,
  dns: status, 'dns.nameservers': status, 'dns.mx': status,
  company: status, sanctions: status, 'sanctions.matches': status,
  'sanctions.matches[]': array(object({ program: status, listed_date: status })),
}), additionalProperties: false };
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
    source_retrieved_at: date, match_basis: { enum: ['registry_website_and_name', 'unique_registry_name',
      'domain_label_registry_name', 'inferred_uk_legal_name'] }, match_confidence: { enum: ['high', 'medium', 'low'] } })),
  screened_name: str, screened_name_source: { enum: ['registry', 'website', 'rdap', 'domain_label'] },
  sanctions: nullable(object({ screened_name: str, ...sanctionsFields })),
  field_status: fieldStatusSchema,
  notice: { const: sanctionsNotice }, data_source: { const: source }, source_retrieved_at: date,
  snapshot_date: { type: 'string', format: 'date' }, amount_usd: { const: companyCardPrice },
});
const exampleAt = '2026-12-02T12:00:00.000Z';
const { amount_usd: ignoredExampleAmount, ...sanctionsExample } = sanctionsCheckDiscovery.outputExample;
const exampleCard = {
  gaps: ['company_domain_link_unverified'], domain: companyCardExample,
  website: { url: 'https://www.apple.com/', title: 'Apple', description: null, site_name: 'Apple' },
  rdap: { registrar: 'CSC Corporate Domains, Inc.', created: '1987-02-19T05:00:00.000Z', expires: null,
    source_url: 'https://rdap.verisign.com/com/v1/domain/apple.com',
    terms_url: 'https://www.verisign.com/domain-names/registration-data-access-protocol/terms-service/index.xhtml' },
  dns: { nameservers: ['a.ns.apple.com'], mx: [], source: { name: 'Cloudflare 1.1.1.1', url: 'https://cloudflare-dns.com/dns-query',
    terms_url: 'https://developers.cloudflare.com/1.1.1.1/terms-of-use/' } },
  company: { registry: 'SEC EDGAR', id: '0000320193', name: 'Apple Inc.', source_url: 'https://data.sec.gov/submissions/CIK0000320193.json',
    data_license: 'US public domain (federal EDGAR metadata only)', source_retrieved_at: exampleAt, match_basis: 'unique_registry_name',
    match_confidence: 'medium' },
  screened_name: 'Apple Inc.', screened_name_source: 'registry',
  sanctions: { screened_name: 'Apple Inc.', ...sanctionsExample },
  notice: sanctionsNotice, data_source: source, source_retrieved_at: exampleAt, snapshot_date: exampleAt.slice(0, 10),
  amount_usd: companyCardPrice,
};
export const companyCardDiscovery = {
  queryParams: { domain: companyCardExample },
  querySchema: { ...object({ domain: domainInput }), additionalProperties: false },
  outputSchema: { ...output, properties: { ...output.properties, next: nextLinksSchema } },
  outputExample: { ...exampleCard, field_status: fieldStatus(exampleCard, { websiteChecked: true }) },
};

function fieldStatus({ website, rdap, dns, company, sanctions, gaps },
  { websiteChecked = false, registryChecked = gaps.includes('registry_not_found') } = {}) {
  const observed = (value, checked) => (Array.isArray(value) ? value.length > 0 : Boolean(value))
    ? 'found' : checked ? 'checked_not_found' : 'not_checked';
  const rdapChecked = Boolean(rdap) || gaps.includes('rdap_not_found');
  return {
    website: observed(website, websiteChecked),
    'website.url': observed(website?.url, websiteChecked),
    'website.title': observed(website?.title, websiteChecked),
    'website.description': observed(website?.description, websiteChecked),
    'website.site_name': observed(website?.site_name, websiteChecked),
    rdap: observed(rdap, rdapChecked),
    'rdap.registrar': observed(rdap?.registrar, rdapChecked),
    'rdap.created': observed(rdap?.created, rdapChecked),
    'rdap.expires': observed(rdap?.expires, rdapChecked),
    dns: observed(dns, false),
    'dns.nameservers': observed(dns?.nameservers, Boolean(dns)),
    'dns.mx': observed(dns?.mx, Boolean(dns)),
    company: observed(company, registryChecked),
    sanctions: observed(sanctions, false),
    'sanctions.matches': observed(sanctions?.matches, Boolean(sanctions)),
    'sanctions.matches[]': (sanctions?.matches ?? []).map(({ program, listed_date }) =>
      ({ program: observed(program, true), listed_date: observed(listed_date, true) })),
  };
}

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

function domainLabel(domain) {
  const labels = domain.split('.');
  const offset = labels.length > 2 && labels.at(-1).length === 2 &&
    /^(?:ac|co|com|gov|net|org|sch)$/.test(labels.at(-2)) ? 3 : 2;
  return labels.at(-offset).replace(/-/g, ' ').trim() || labels.at(-offset);
}

const compactName = (name) => registryNameKey(name).replace(/ /g, '');
const ukLegalName = (name) => /\b(?:ltd\.?|limited|plc)$/i.test(name);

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
  const brand = compactName(domainLabel(domain));
  const names = [...organization].filter((name) => registryNameKey(name));
  const brandName = [site_name, title].filter(Boolean).flatMap((value) => [
    value, value.split(/\s+[-–—|]\s+|:\s+/, 1)[0],
  ]).find((value) => compactName(value) === brand);
  const uniqueOrganization = new Set(names.map(registryNameKey)).size === 1 ? names[0] : null;
  const legalOrganization = uniqueOrganization && /\b(?:inc(?:orporated)?|corp(?:oration)?|ltd|limited|plc|llc)\.?$/i
    .test(uniqueOrganization) ? uniqueOrganization : null;
  const name = names.find((value) => compactName(value) === brand) ?? legalOrganization ?? brandName ?? uniqueOrganization;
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
      const { bytes, truncated } = await readBoundedBytes(response.body, 96 * 1024);
      const html = decodeBoundedText(bytes, contentType);
      return { page: websiteMetadata(html, url.href, domain), checked: !truncated || /<\/head\s*>/i.test(html) };
    }
    void response.body?.cancel().catch(() => {});
    if (response.status === 404 || response.status === 410) return { page: null, checked: true };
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

async function matchEdgar(env, domain, { name, source }) {
  const response = await env.SEC_EDGAR.getByName('sec-edgar').fetch('https://edgar.internal/company-by-name?' +
    new URLSearchParams({ name: registryNameKey(name) }));
  if (!response.ok) throw new Error('edgar_unavailable');
  const { status, company } = await response.json();
  if (status !== 'matched') return { status };
  const { website, ...candidate } = company;
  if (!website) return { status, company: { ...candidate,
    match_basis: source === 'domain_label' ? 'domain_label_registry_name' : 'unique_registry_name',
    match_confidence: source === 'domain_label' ? 'low' : 'medium' } };
  let host;
  try { host = new URL(website.includes('://') ? website : 'https://' + website).hostname.replace(/^www\./, ''); } catch {}
  const root = domain.replace(/^www\./, '');
  if (host !== root && !host?.endsWith('.' + root)) return { status: 'domain_mismatch' };
  return { status, company: { ...candidate, match_basis: 'registry_website_and_name', match_confidence: 'high' } };
}

async function findCompaniesHouse(env, name) {
  if (!env.COMPANIES_HOUSE_API_KEY) throw new Error('companies_house_unavailable');
  const quota = env.PAY_PER_CALL_STATE.getByName('companies-house-quota');
  const limit = 20;
  const response = await fetchCompaniesHouse('/search/companies?' + new URLSearchParams({ q: name, items_per_page: String(limit) }),
    env.COMPANIES_HOUSE_API_KEY, async () => (await quota.fetch('https://results.internal/quota', { method: 'POST' })).ok);
  if (!response.ok) throw new Error('companies_house_unavailable');
  const { items, total_results: total } = await response.json();
  if (!Number.isSafeInteger(total) || total < 0 || (total && !Array.isArray(items))) throw new Error('invalid_companies_house_search');
  if ((items?.length ?? 0) !== Math.min(total, limit)) throw new Error('invalid_companies_house_search');
  const exactName = (value) => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const matches = (items ?? []).filter((item) => typeof item?.title === 'string' && exactName(item.title) === exactName(name) &&
    (item.company_status === 'active' || (!item.company_status && total <= limit)));
  if (matches.length !== 1) return { status: matches.length || total > limit ? 'ambiguous' : 'not_found',
    truncated: !matches.length && total > limit };
  const { title, company_number: id } = matches[0];
  if (typeof id !== 'string' || !/^(?:[0-9]{8}|[A-Z]{2}[0-9]{6})$/.test(id)) throw new Error('invalid_companies_house_id');
  return { status: 'matched', company: { registry: companiesSource, id, name: title, source_url: companiesRegisterUrl + id,
    data_license: companiesAttribution + ' ' + companiesLicenceUrl, source_retrieved_at: new Date().toISOString() } };
}

async function matchCompaniesHouse(env, { name }) {
  const inferred = !ukLegalName(name);
  const queries = inferred ? [name + ' PLC', name + ' Group PLC'] : [name];
  let match;
  let truncated = false;
  for (const query of queries) {
    match = await findCompaniesHouse(env, query);
    if (match.company) return { ...match, company: { ...match.company,
      match_basis: inferred ? 'inferred_uk_legal_name' : 'unique_registry_name',
      match_confidence: inferred ? 'low' : 'medium' } };
    truncated ||= match.truncated;
  }
  return { ...match, truncated };
}

async function matchRegistry(env, domain, candidates) {
  const uk = /\.uk$/.test(domain) || ukLegalName(candidates[0].name);
  const find = [matchCompaniesHouse, (env, candidate) => matchEdgar(env, domain, candidate)];
  if (!uk) find.reverse();
  let status = 'not_found';
  let checked = false;
  let incomplete = false;
  for (const search of find) {
    const seen = new Set();
    for (const candidate of candidates) {
      const key = registryNameKey(candidate.name);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      try {
        const match = await search(env, candidate);
        if (match.company) return match;
        checked = true;
        if (match.truncated) incomplete = true;
        if (match.status !== 'not_found') status = match.status;
        if (match.status === 'domain_mismatch' || match.status === 'ambiguous') break;
      } catch {
        incomplete = true;
        if (status === 'not_found') status = 'unavailable';
        break;
      }
    }
  }
  return { status, registryChecked: checked && !incomplete };
}

async function companyAndSanctions(env, domain, page, registrantOrganizations, gaps) {
  const label = domainLabel(domain);
  const orgNames = [...new Set(registrantOrganizations.map((name) => text(name))
    .filter((name) => name && compactName(name) === compactName(label)))];
  const candidates = [
    ...(page?.name ? [{ name: page.name, source: 'website' }] : []),
    ...(orgNames.length === 1 ? [{ name: orgNames[0], source: 'rdap' }] : []),
    { name: label, source: 'domain_label' },
  ];
  const { company = null, status, registryChecked } = await matchRegistry(env, domain, candidates);
  if (!company) gaps.push('registry_' + status);
  else if (company.match_basis !== 'registry_website_and_name') gaps.push('company_domain_link_unverified');
  const chosen = company ? { name: company.name, source: 'registry' } : candidates[0];
  const screened_name = chosen.name;
  let sanctions = null;
  try {
    const { amount_usd, ...screening } = await runSanctionsCheck(env, parseSanctionsQuery({ name: screened_name }));
    sanctions = { screened_name, ...screening };
  } catch {
    gaps.push('sanctions_unavailable');
  }
  return { registryChecked, company, sanctions, screened_name, screened_name_source: chosen.source };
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
  const [{ rdap, dns, registrantOrganizations, gaps }, websiteResult] = await Promise.all([
    readDomainFacts(domain), readWebsite(domain).catch(() => null),
  ]);
  const { page, checked: websiteChecked } = websiteResult ?? {};
  if (!page) gaps.push('website_unavailable');
  if (!page && !rdap && !dns?.nameservers.length && !dns?.mx.length) {
    if (gaps.includes('rdap_not_found') || gaps.includes('dns_nxdomain')) return fail('domain_not_found', 404);
    return fail({ message: 'source_unavailable', details: { charged: false, retry_after_seconds: 30 } },
      503, { 'Retry-After': '30' });
  }
  const { registryChecked, ...identity } = await companyAndSanctions(env, domain, page, registrantOrganizations, gaps);
  const observedAt = new Date().toISOString();
  const card = { gaps, domain, website: page?.website ?? null, rdap, dns, ...identity, notice: sanctionsNotice,
    data_source: source, source_retrieved_at: observedAt, snapshot_date: observedAt.slice(0, 10), amount_usd: companyCardPrice };
  return { ...card, field_status: fieldStatus(card, { websiteChecked, registryChecked }) };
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
  const response = await chargeForResult(request, paymentEnv, { ...terms, scope: companyCardPath + ':' + domain,
    result: () => buildCard(request, env, domain), free: false });
  if (!response.ok) return response;
  const card = await response.clone().json();
  if (card.field_status) return response;
  void response.body?.cancel().catch(() => {});
  const headers = new Headers(response.headers);
  headers.delete('Content-Length');
  return Response.json({ ...card, field_status: fieldStatus(card) }, { status: response.status, headers });
}
