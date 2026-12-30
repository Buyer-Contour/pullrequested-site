import { nextLinksSchema } from './next-routes.mjs';
import { chargeForResult, failure } from './pay-per-call.mjs';
import { basePayTo } from './pay-per-call-x402.mjs';

export const domainCheckPath = '/api/mpp/domain-check';
export const domainCheckDocs = 'https://phantompipe.com/docs/#domain-check';
export const domainCheckPrice = '0.0015';
export const domainCheckExample = 'example.com';
const source = 'IANA RDAP bootstrap, Verisign registry RDAP and public DNS over HTTPS';
const bootstrap = 'https://data.iana.org/rdap/dns.json';
const registryTerms = 'https://www.verisign.com/domain-names/registration-data-access-protocol/terms-service/index.xhtml';
const registryBases = new Map(['com', 'net'].map((tld) => [tld, 'https://rdap.verisign.com/' + tld + '/v1/']));
const resolvers = [
  ['Cloudflare 1.1.1.1', 'https://cloudflare-dns.com/dns-query', 'https://developers.cloudflare.com/1.1.1.1/terms-of-use/'],
  ['Google Public DNS', 'https://dns.google/resolve', 'https://developers.google.com/speed/public-dns/terms'],
];
const domainPattern = /^(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.?$/;
const numericSuffix = /\.[0-9]+\.?$/;
const tooLong = /^.{253}[^.]$/;
const inputDomain = { type: 'string', maxLength: 254,
  pattern: /^(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+(?:[cC][oO][mM]|[nN][eE][tT])\.?$/.source,
  not: { anyOf: [tooLong, /\s/].map(({ source }) => ({ pattern: source })) },
  description: 'One registered .com or .net domain in ASCII (Punycode for IDNs), not a URL or IP address.' };
const querySchema = { type: 'object', required: ['domain'], additionalProperties: false, properties: { domain: inputDomain } };
const strings = { type: 'array', items: { type: 'string' } };
const dateTime = { type: 'string', format: 'date-time' };
const nullableDate = { type: ['string', 'null'], format: 'date-time' };
const uri = { type: 'string', format: 'uri' };
const nullableString = { type: ['string', 'null'] };
const attribution = {
  type: 'object', required: ['name', 'url', 'terms_url'],
  properties: { name: { type: 'string' }, url: uri, terms_url: uri },
};
const mxProperties = { priority: { type: 'integer', minimum: 0, maximum: 65535 }, host: { type: 'string' } };
const properties = {
  gaps: strings, domain: inputDomain, registrar: nullableString, created: nullableDate, expires: nullableDate,
  age_days: { type: ['integer', 'null'], minimum: 0 }, status: strings, nameservers: strings,
  mx: { type: 'array', items: { type: 'object', required: Object.keys(mxProperties), properties: mxProperties } },
  mail_provider: nullableString, spf: strings, dmarc: strings,
  source_date: dateTime, source_retrieved_at: dateTime, snapshot_date: { type: 'string', format: 'date' },
  data_source: { const: source }, sources: { type: 'array', items: attribution }, amount_usd: { const: domainCheckPrice },
};
const ianaSource = { name: 'IANA RDAP bootstrap (CC0 1.0)', url: bootstrap,
  terms_url: 'https://www.iana.org/help/licensing-terms' };

export const domainCheckDiscovery = {
  queryParams: { domain: domainCheckExample }, querySchema,
  outputSchema: { type: 'object', required: Object.keys(properties), properties: { ...properties, next: nextLinksSchema } },
  outputExample: {
    gaps: [], domain: domainCheckExample, registrar: 'RESERVED-Internet Assigned Numbers Authority',
    created: '1995-08-14T04:00:00.000Z', expires: '2027-08-13T04:00:00.000Z', age_days: 11437,
    status: ['client delete prohibited', 'client transfer prohibited', 'client update prohibited'],
    nameservers: ['elliott.ns.cloudflare.com', 'hera.ns.cloudflare.com'], mx: [{ priority: 0, host: '.' }],
    mail_provider: null, spf: ['v=spf1 -all'], dmarc: ['v=DMARC1;p=reject;sp=reject;adkim=s;aspf=s'],
    source_date: '2026-12-06T12:00:00.000Z', source_retrieved_at: '2026-12-06T12:00:00.000Z', snapshot_date: '2026-12-06',
    data_source: source, sources: [ianaSource,
      { name: 'Verisign registry RDAP', url: registryBases.get('com') + 'domain/example.com', terms_url: registryTerms },
      { name: resolvers[0][0], url: resolvers[0][1], terms_url: resolvers[0][2] }],
    amount_usd: domainCheckPrice,
  },
};

export function normalizeDomain(domain) {
  if (typeof domain !== 'string' || domain.length > inputDomain.maxLength || !domainPattern.test(domain) ||
      numericSuffix.test(domain) || tooLong.test(domain) || /\s/.test(domain)) throw new Error('invalid_domain');
  return domain.toLowerCase().replace(/\.$/, '');
}

export function normalizeDomainCheckInput(input) {
  const domain = normalizeDomain(input);
  if (!registryBases.has(domain.split('.').at(-1))) throw new Error('unsupported_registry');
  return domain;
}

async function readDomain(request) {
  const params = new URL(request.url).searchParams;
  if (params.size) {
    if (params.size !== 1 || !params.has('domain') || request.body) throw new Error('invalid_query');
    return normalizeDomainCheckInput(params.get('domain'));
  }
  if (!request.body) return null;
  const reader = request.body.getReader();
  const bytes = new Uint8Array(2048);
  let length = 0;
  let body;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (length + value.byteLength > bytes.length) {
        void reader.cancel().catch(() => {});
        throw new Error();
      }
      bytes.set(value, length);
      length += value.byteLength;
    }
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length));
    body = text.trim() ? JSON.parse(text) : {};
  } catch {
    throw new Error('invalid_body');
  } finally {
    reader.releaseLock();
  }
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).some((key) => key !== 'domain')) throw new Error('invalid_body');
  return Object.hasOwn(body, 'domain') ? normalizeDomainCheckInput(body.domain) : null;
}

function get(url, accept, signal) {
  return fetch(url, { redirect: 'manual', headers: { Accept: accept }, signal });
}

async function readRdap(domain, tld) {
  const signal = AbortSignal.timeout(4000);
  const index = await get(bootstrap, 'application/json', signal);
  if (!index.ok) throw new Error();
  const { services } = await index.json();
  const base = registryBases.get(tld);
  if (!services.some(([suffixes, bases]) => suffixes.includes(tld) && bases.includes(base))) throw new Error();
  const url = base + 'domain/' + encodeURIComponent(domain);
  const response = await get(url, 'application/rdap+json', signal);
  if (response.status === 404 && (await response.json())?.errorCode === 404) return null;
  if (!response.ok) throw new Error();
  const record = await response.json();
  if (record?.objectClassName !== 'domain' || record.ldhName?.toLowerCase() !== domain) throw new Error();
  return { record, url };
}

const dnsTypes = { A: 1, NS: 2, MX: 15, TXT: 16, AAAA: 28 };

async function dnsQuery(base, name, type, signal) {
  const url = base + '?' + new URLSearchParams({ name, type });
  const response = await get(url, 'application/dns-json', signal);
  if (!response.ok) throw new Error();
  const data = await response.json();
  if (data?.TC || ![0, 3].includes(data?.Status) || (data.Answer !== undefined && !Array.isArray(data.Answer))) {
    throw new Error();
  }
  if (data.Status === 3) return { records: [], nxdomain: !data.Answer?.length };
  const records = (data.Answer ?? []).filter((item) => item.type === dnsTypes[type]).map(({ data }) => {
    if (typeof data !== 'string') throw new Error();
    return data;
  });
  return { records, nxdomain: false };
}

function txtRecord(value) {
  if (!value.startsWith('"')) return value;
  const chunks = value.match(/"(?:[^"\\]|\\.)*"/g);
  if (!chunks || value.replace(/"(?:[^"\\]|\\.)*"/g, '').trim()) throw new Error();
  return chunks.map((chunk) => chunk.slice(1, -1).replace(/\\(\d{3}|.)/g,
    (_, escape) => /^\d{3}$/.test(escape) ? String.fromCharCode(Number(escape)) : escape)).join('');
}

function mxRecord(text) {
  const match = /^(\d{1,5})\s+(\S+)$/.exec(text);
  if (!match || Number(match[1]) > 65535 || (match[2] === '.' && Number(match[1]) !== 0)) throw new Error();
  return { priority: Number(match[1]), host: match[2] === '.' ? '.' : normalizeDomain(match[2]) };
}

async function readDns(domain, includeMailPolicy = true) {
  for (const [name, url, terms_url] of resolvers) {
    const signal = AbortSignal.timeout(2500);
    try {
      const [ns, mx, txt, dmarc] = await Promise.all([
        dnsQuery(url, domain, 'NS', signal), dnsQuery(url, domain, 'MX', signal),
        ...(includeMailPolicy ? [dnsQuery(url, domain, 'TXT', signal), dnsQuery(url, '_dmarc.' + domain, 'TXT', signal)] : []),
      ]);
      return {
        nxdomain: ns.nxdomain && mx.nxdomain,
        nameservers: [...new Set(ns.records.map(normalizeDomain))].sort(),
        mx: mx.records.map(mxRecord).sort((a, b) => a.priority - b.priority || a.host.localeCompare(b.host)),
        spf: (txt?.records ?? []).map(txtRecord).filter((text) => /^v=spf1(?:\s|$)/i.test(text)),
        dmarc: (dmarc?.records ?? []).map(txtRecord).filter((text) => /^v=DMARC1\s*(?:;|$)/i.test(text)),
        source: { name, url, terms_url },
      };
    } catch { continue; }
  }
  throw new Error();
}

export async function readDomainFacts(domain) {
  const tld = domain.split('.').at(-1);
  const [rdap, dns] = await Promise.allSettled([
    registryBases.has(tld) ? readRdap(domain, tld) : undefined,
    readDns(domain, false),
  ]);
  const registration = rdap.value;
  const { record, url } = registration ?? {};
  const registrantOrganizations = (record?.entities ?? []).filter((entity) => entity?.roles?.includes('registrant'))
    .flatMap((entity) => Array.isArray(entity.vcardArray?.[1]) ? entity.vcardArray[1] : [])
    .filter((entry) => Array.isArray(entry) && entry[0] === 'org')
    .map((entry) => entry[3]).filter((name) => typeof name === 'string');
  return {
    rdap: record ? { ...registrationDates(record), source_url: url, terms_url: registryTerms } : null,
    registrantOrganizations,
    dns: dns.value ? { nameservers: dns.value.nameservers, mx: dns.value.mx, source: dns.value.source } : null,
    gaps: [
      ...(rdap.status === 'rejected' ? ['rdap_unavailable'] : registration === undefined ? ['rdap_registry_unsupported'] :
        registration === null ? ['rdap_not_found'] : []),
      ...(dns.status === 'rejected' ? ['dns_unavailable'] : dns.value.nxdomain ? ['dns_nxdomain'] : []),
    ],
  };
}

export async function readWebAddresses(domain, signal) {
  const [, url] = resolvers[0];
  return (await Promise.all(['A', 'AAAA'].map((type) => dnsQuery(url, domain, type, signal)))).flatMap(({ records }) => records);
}

const providers = [
  ['Google Workspace', ['aspmx.l.google.com', 'googlemail.com', 'smtp.google.com']],
  ['Microsoft 365', ['mail.protection.outlook.com']],
  ['Zoho Mail', ['zoho.com', 'zoho.eu', 'zoho.in', 'zoho.com.au', 'zohocloud.ca', 'zoho.jp']],
  ['Proton Mail', ['protonmail.ch']],
  ['Fastmail', ['messagingengine.com']],
  ['Apple iCloud Mail', ['mail.icloud.com']],
  ['Cloudflare Email Routing', ['mx.cloudflare.net']],
];

function inferMailProvider(mx) {
  const primary = mx.filter(({ priority }) => priority === mx[0]?.priority);
  const guesses = primary.map(({ host }) => providers.find(([, suffixes]) =>
    suffixes.some((suffix) => host === suffix || host.endsWith('.' + suffix)))?.[0]);
  return guesses.every((guess) => guess === guesses[0]) ? guesses[0] ?? null : null;
}

function eventDate(events, action) {
  const date = Date.parse(events?.find((event) => event.eventAction === action)?.eventDate);
  return Number.isFinite(date) ? new Date(date).toISOString() : null;
}

function registrationDates(record) {
  const registrar = record.entities?.find((entity) => entity.roles?.includes('registrar'));
  const name = registrar?.vcardArray?.[1]?.find((entry) => entry[0] === 'fn')?.[3];
  return { registrar: typeof name === 'string' && name ? name : null,
    created: eventDate(record.events, 'registration'), expires: eventDate(record.events, 'expiration') };
}

function snapshot(domain, { record, url }, dns, observedAt) {
  const { nameservers, mx, spf, dmarc, source: dnsSource } = dns;
  const { registrar, created, expires } = registrationDates(record);
  const age_days = created && Date.parse(created) <= Date.parse(observedAt)
    ? Math.floor((Date.parse(observedAt) - Date.parse(created)) / 86_400_000) : null;
  const mail_provider = inferMailProvider(mx);
  const rdapNs = [...new Set((record.nameservers ?? []).map(({ ldhName }) => normalizeDomain(ldhName)))].sort();
  return {
    gaps: [
      ...(!nameservers.length && rdapNs.length ? ['No DNS NS records returned; nameservers are from registry RDAP.'] : []),
      ...(mx.some(({ host }) => host !== '.') && !mail_provider ? ['Mail provider cannot be inferred from the primary MX hosts.'] : []),
    ],
    domain, registrar, created, expires, age_days,
    status: Array.isArray(record.status) && record.status.every((status) => typeof status === 'string') ? record.status : [],
    nameservers: nameservers.length ? nameservers : rdapNs, mx, mail_provider, spf, dmarc,
    source_date: observedAt, source_retrieved_at: observedAt, snapshot_date: observedAt.slice(0, 10),
    data_source: source, sources: [ianaSource, { name: 'Verisign registry RDAP', url, terms_url: registryTerms }, dnsSource],
    amount_usd: domainCheckPrice,
  };
}

const fail = (error, status, headers) => failure(error, status, null, headers, source);
const terms = { amount: domainCheckPrice, description: 'Domain registration and email DNS check',
  docsUrl: domainCheckDocs, source, discovery: domainCheckDiscovery };

export async function handleDomainCheck(request, env) {
  if (request.method !== 'GET' && request.method !== 'POST') {
    const response = fail('method_not_allowed', 405, { Allow: 'GET, POST' });
    return request.method === 'HEAD' ? new Response(null, response) : response;
  }
  let domain;
  try { domain = await readDomain(request); }
  catch (error) { return fail(error.message, 400); }
  const paymentEnv = { ...env, MPP_PAY_TO: basePayTo };
  if (domain === null) {
    return chargeForResult(request, paymentEnv, {
      ...terms, scope: domainCheckPath + ':discovery',
      discoveryOnly: { error: 'domain_required', hint: 'Discovery only. Supply a domain without credentials to get a payable challenge.' },
    });
  }
  const tld = domain.split('.').at(-1);
  const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
  return chargeForResult(request, paymentEnv, {
    ...terms, scope: domainCheckPath + ':' + domain, free: false,
    checkLookup: async () => {
      try {
        const limiter = env.UK_COMPANY_LOOKUPS;
        if (!(await limiter.limit({ key: 'domain-check:' + ip })).success ||
            !(await limiter.limit({ key: 'domain-check:verisign' })).success) {
          return fail('domain_check_rate_limited', 429, { 'Retry-After': '60' });
        }
      } catch {
        return fail({ message: 'source_unavailable', details: { charged: false, retry_after_seconds: 30 } },
          503, { 'Retry-After': '30' });
      }
    },
    result: async () => {
      try {
        const rdap = await readRdap(domain, tld);
        if (!rdap) return fail('domain_not_found', 404);
        const dns = await readDns(domain);
        return snapshot(domain, rdap, dns, new Date().toISOString());
      } catch {
        return fail({ message: 'source_unavailable', details: { charged: false, retry_after_seconds: 30 } },
          503, { 'Retry-After': '30' });
      }
    },
  });
}
