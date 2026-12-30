import { isIP } from 'node:net';
import { readBoundedJson } from '../lib/x402-probe.mjs';
import { disposableDomains, disposableListDate, disposableListUrl } from './disposable-email-domains.mjs';
import { chargeForResult, failure } from './pay-per-call.mjs';
import { nextLinksSchema } from './next-routes.mjs';

export const emailCheckPath = '/api/mpp/email-check';
export const emailCheckDocs = 'https://phantompipe.com/docs/#email-check';
export const emailCheckPrice = '0.0015';
export const emailCheckExample = 'user@gmail.com';
const source = 'Public DNS and the CC0 disposable-email-domains blocklist';
const resolvers = [
  { name: 'Cloudflare Public DNS', url: 'https://cloudflare-dns.com/dns-query' },
  { name: 'Google Public DNS', url: 'https://dns.google/resolve' },
].map((resolver) => ({ ...resolver, licence: 'Public DNS facts' }));
const blocklist = { name: 'disposable-email-domains', url: disposableListUrl, licence: 'CC0-1.0', snapshot_date: disposableListDate };
const heuristics = { name: 'Phantom Pipe role and free-provider heuristics', url: emailCheckDocs, licence: 'Original Phantom Pipe classifications' };
const gaps = [
  'DNS does not verify that a mailbox exists, accepts messages, or will deliver them; no SMTP probing is performed.',
  'Disposable, role and free-provider lists are not exhaustive.',
];
const retryAfter = '30';
const roleAccounts = new Set(['abuse', 'admin', 'billing', 'careers', 'contact', 'hello', 'help', 'hr', 'info',
  'legal', 'marketing', 'noreply', 'no-reply', 'office', 'postmaster', 'privacy', 'sales', 'security', 'support', 'webmaster']);
const freeProviders = new Set(['aol.com', 'gmail.com', 'gmx.com', 'googlemail.com', 'hotmail.com',
  'icloud.com', 'live.com', 'mail.com', 'me.com', 'msn.com', 'outlook.com', 'pm.me', 'proton.me',
  'protonmail.com', 'tuta.com', 'yahoo.com', 'ymail.com', 'zoho.com']);
const atom = "[A-Za-z0-9!#$%&'*+/=?^_`{}|~-]+";
const label = '[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?';
const hostname = '(?:' + label + '\\.)+[A-Za-z](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?';
const addressPattern = '^' + atom + '(?:\\.' + atom + ')*@' + hostname + '$';
const emailPattern = new RegExp(addressPattern);
const hostPattern = new RegExp('^' + hostname + '$');
const inputSchema = {
  type: 'object', required: ['email'], additionalProperties: false,
  properties: { email: { type: 'string', maxLength: 254, pattern: addressPattern, not: { pattern: '^[^@]{65}|\\s' },
    description: 'One ASCII dot-atom email address with a dotted DNS hostname (punycode allowed); local part at most 64 characters.' } },
};
const properties = {
  gaps: { type: 'array', items: { type: 'string' } },
  email: inputSchema.properties.email,
  syntax_valid: { const: true },
  domain: { type: 'string' },
  domain_exists: { type: 'boolean' },
  mx_status: { enum: ['explicit', 'implicit', 'null', 'none'] },
  mx_records: { type: 'array', items: { type: 'object', required: ['preference', 'exchange'],
    properties: { preference: { type: 'integer', minimum: 0, maximum: 65535 }, exchange: { type: 'string' } } } },
  disposable: { type: 'boolean' },
  role_account: { type: 'boolean' },
  free_provider: { type: 'boolean' },
  verdict: { enum: ['likely', 'unknown', 'no'] },
  source_date: { type: 'string', format: 'date-time' },
  source_retrieved_at: { type: 'string', format: 'date-time' },
  snapshot_date: { type: 'string', format: 'date' },
  data_source: { const: source },
  sources: { type: 'array', items: { type: 'object', required: ['name', 'url', 'licence'],
    properties: { name: { type: 'string' }, url: { type: 'string', format: 'uri' },
      licence: { type: 'string' }, snapshot_date: { type: 'string', format: 'date' } } } },
  amount_usd: { const: emailCheckPrice },
};
export const emailCheckDiscovery = {
  queryParams: { email: emailCheckExample },
  querySchema: inputSchema,
  outputSchema: { type: 'object', required: Object.keys(properties), properties: { ...properties, next: nextLinksSchema } },
  outputExample: {
    gaps, email: emailCheckExample, syntax_valid: true, domain: 'gmail.com', domain_exists: true,
    mx_status: 'explicit', mx_records: [{ preference: 5, exchange: 'gmail-smtp-in.l.google.com' }],
    disposable: false, role_account: false, free_provider: true, verdict: 'likely',
    source_date: '2026-12-05T12:00:00.000Z', source_retrieved_at: '2026-12-05T12:00:00.000Z', snapshot_date: '2026-12-05',
    data_source: source, sources: [resolvers[0], blocklist, heuristics], amount_usd: emailCheckPrice,
  },
};

export function normalizeEmail(email) {
  if (typeof email !== 'string' || email.length > 254 || email.indexOf('@') > 64 ||
      email.trim() !== email || !emailPattern.test(email)) throw new Error('invalid_email');
  return email.toLowerCase();
}

async function readEmail(request) {
  const params = new URL(request.url).searchParams;
  if (params.size && (params.size !== 1 || !params.has('email') || request.body)) throw new Error('invalid_query');
  if (params.size) return normalizeEmail(params.get('email'));
  if (!request.body) return null;
  let body;
  try { body = await readBoundedJson(request.body, 2048); } catch { throw new Error('invalid_body'); }
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).some((key) => key !== 'email')) throw new Error('invalid_body');
  return Object.hasOwn(body, 'email') ? normalizeEmail(body.email) : null;
}

const dnsName = (name) => name.toLowerCase().replace(/\.$/, '');

async function lookup(resolver, domain, type) {
  const url = resolver.url + '?' + new URLSearchParams({ name: domain, type });
  const response = await fetch(url, { redirect: 'manual', headers: { Accept: 'application/dns-json' },
    signal: AbortSignal.timeout(2500) });
  if (!response.ok) throw new Error('dns_http_error');
  const dns = await readBoundedJson(response.body, 64 * 1024);
  const question = dns?.Question?.[0];
  if (![0, 3].includes(dns?.Status) || dns.TC !== false || question?.type !== type ||
      typeof question.name !== 'string' || dnsName(question.name) !== domain ||
      (Object.hasOwn(dns, 'Answer') && !Array.isArray(dns.Answer))) throw new Error('invalid_dns_response');
  const answers = dns.Answer ?? [];
  if (answers.some((answer) => typeof answer?.name !== 'string' ||
      typeof answer?.data !== 'string' || !Number.isInteger(answer?.type))) throw new Error('invalid_dns_answer');
  const visited = new Set();
  let name = domain;
  while (!visited.has(name)) {
    visited.add(name);
    const records = answers.filter((answer) => dnsName(answer.name) === name);
    const alias = records.find((answer) => answer.type === 5);
    if (!alias) return { nxdomain: dns.Status === 3, alias: name !== domain,
      records: records.filter((record) => record.type === type).map((record) => record.data) };
    name = dnsName(alias.data);
  }
  throw new Error('dns_alias_loop');
}

async function readMailDns(resolver, domain) {
  const mx = await lookup(resolver, domain, 15);
  if (mx.nxdomain) return { domain_exists: mx.alias, mx_status: 'none', mx_records: [] };
  const mxRecords = mx.records.map((record) => {
    const match = /^(\d{1,5})\s+(\S+)$/.exec(record);
    const preference = Number(match?.[1]);
    const exchange = match?.[2] === '.' ? '.' : dnsName(match?.[2] ?? '');
    if (!match || preference > 65535 || (exchange === '.' ? preference !== 0 : !hostPattern.test(exchange))) {
      throw new Error('invalid_mx_record');
    }
    return { preference, exchange };
  }).sort((a, b) => a.preference - b.preference || a.exchange.localeCompare(b.exchange));
  if (mxRecords.length) {
    const hosts = mxRecords.filter(({ exchange }) => exchange !== '.');
    return { domain_exists: true, mx_status: hosts.length ? 'explicit' : 'null', mx_records: hosts.length ? hosts : mxRecords };
  }
  const addresses = await Promise.all([lookup(resolver, domain, 1), lookup(resolver, domain, 28)]);
  if (addresses.some(({ nxdomain }) => nxdomain)) throw new Error('inconsistent_dns_response');
  if (addresses.some(({ records }, index) => records.some((record) => isIP(record) !== (index === 0 ? 4 : 6)))) {
    throw new Error('invalid_dns_address');
  }
  const implicit = addresses.some(({ records }) => records.length);
  return { domain_exists: true, mx_status: implicit ? 'implicit' : 'none', mx_records: [] };
}

function isDisposable(domain) {
  for (let suffix = domain; suffix.includes('.'); suffix = suffix.slice(suffix.indexOf('.') + 1)) {
    if (disposableDomains.has(suffix)) return true;
  }
  return false;
}

function emailResult(email, mailDns, resolver) {
  const [local, domain] = email.split('@');
  const disposable = isDisposable(domain);
  const date = new Date().toISOString();
  const { mx_status: mxStatus } = mailDns;
  const verdict = mxStatus === 'none' || mxStatus === 'null' ? 'no' :
    mxStatus === 'explicit' && !disposable ? 'likely' : 'unknown';
  return {
    gaps, email, syntax_valid: true, domain, ...mailDns, disposable,
    role_account: roleAccounts.has(local.split('+', 1)[0]), free_provider: freeProviders.has(domain), verdict,
    source_date: date, source_retrieved_at: date, snapshot_date: date.slice(0, 10),
    data_source: source, sources: [resolver, blocklist, heuristics], amount_usd: emailCheckPrice,
  };
}

const attribution = [blocklist, heuristics];
const fail = (error, status, headers, details) => failure({
  message: error, details: { source_date: null, sources: attribution, ...details },
}, status, null, headers, source);
const terms = { amount: emailCheckPrice, description: 'Email syntax, domain MX and disposable or role-account check', docsUrl: emailCheckDocs,
  source, discovery: emailCheckDiscovery };

async function charge(request, env, options) {
  const response = await chargeForResult(request, env, { ...terms, ...options });
  if (response.ok) return response;
  const body = await response.json();
  const headers = new Headers(response.headers);
  headers.delete('Content-Length');
  return new Response(JSON.stringify({ ...body, source_date: body.source_retrieved_at ?? null,
    sources: body.sources ?? attribution }), { status: response.status, headers });
}

export async function handleEmailCheck(request, env) {
  if (request.method !== 'GET' && request.method !== 'POST') {
    const response = fail('method_not_allowed', 405, { Allow: 'GET, POST' });
    return request.method === 'HEAD' ? new Response(null, response) : response;
  }
  let email;
  try { email = await readEmail(request); }
  catch (error) {
    return fail(error.message, 400, undefined,
      error.message === 'invalid_email' ? { syntax_valid: false, verdict: 'no' } : undefined);
  }
  if (email === null) {
    return charge(request, env, {
      scope: emailCheckPath + ':discovery',
      discoveryOnly: { error: 'email_required', hint: 'Discovery only. Supply an email without credentials to get a payable challenge.' },
    });
  }
  const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
  const scopeHash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(email));
  const scope = emailCheckPath + ':' + Buffer.from(scopeHash).toString('hex');
  const domain = email.split('@')[1];
  return charge(request, env, {
    scope, free: false,
    checkLookup: async () => {
      try {
        if (!(await env.UK_COMPANY_LOOKUPS.limit({ key: 'email-check:' + ip })).success) {
          return fail('email_check_rate_limited', 429, { 'Retry-After': '60' });
        }
      } catch {
        return fail('source_unavailable', 503, { 'Retry-After': retryAfter },
          { charged: false, retry_after_seconds: Number(retryAfter) });
      }
    },
    result: async () => {
      for (const resolver of resolvers) {
        try { return emailResult(email, await readMailDns(resolver, domain), resolver); }
        catch { continue; }
      }
      return fail('source_unavailable', 503, { 'Retry-After': retryAfter },
        { charged: false, retry_after_seconds: Number(retryAfter) });
    },
  });
}
