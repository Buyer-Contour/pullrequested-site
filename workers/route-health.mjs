import { Buffer } from 'node:buffer';
import { Challenge } from 'mppx';
import offer from '../public/offer.json' with { type: 'json' };
import { probePaidRoute, routeHealthStoragePath } from './pay-per-call.mjs';
import { baseNetwork, basePayTo, baseUsdc } from './pay-per-call-x402.mjs';

export const routeHealthPath = '/api/health/routes';
const storageUrl = 'https://results.internal' + routeHealthStoragePath;
const hasText = (value) => typeof value === 'string' && value.trim().length > 0;
const hasDate = (value) => hasText(value) && Number.isFinite(Date.parse(value));
const positive = (value) => Number.isFinite(value) && value > 0;
const decimal = (value) => typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value);
const address = (value) => typeof value === 'string' && /^0x[0-9a-f]{40}$/i.test(value);
const arrayOf = (value, predicate) => Array.isArray(value) && value.length > 0 && value.every(predicate);
const wallet = (r) => address(r?.address) && positive(r.block_number) && hasText(r.eth_balance) &&
  hasText(r.usdc_balance) && typeof r.erc8004_registered === 'boolean';
const sanctions = (r) => typeof r?.match === 'boolean' && Array.isArray(r.matches) &&
  r.match === (r.matches.length > 0) && hasDate(r.list_dates?.ofac_sdn) && hasDate(r.list_dates?.uk_sanctions_list);
const rivalReport = (r) => hasText(r.week) && arrayOf(r.rows, (row) => hasText(row?.source_url) &&
  ['baseline', 'changed', 'unchanged', 'unavailable'].includes(row.status)) &&
  r.rows.some((row) => row.status !== 'unavailable' && hasText(row.value)) &&
  r.changed_fields === r.rows.filter((row) => row.status === 'changed').length;

const content = {
  'uk-new-companies': (r) => arrayOf(r.companies, (row) => hasText(row?.name) && hasText(row.company_number)),
  'uk-company': (r, query) => r.company?.company_number === query.get('number') &&
    hasText(r.company?.name) && hasText(r.company.register_url),
  'us-new-businesses': (r) => arrayOf(r.businesses, (row) => hasText(row?.name) && hasText(row.filing_id) && hasDate(row.filed_on)),
  'rival-changes': rivalReport,
  'buyer-map': (r) => hasText(r.account?.name) && arrayOf(r.buyer_roles, (role) => hasText(role?.evidence)) &&
    arrayOf(r.signals, (signal) => hasDate(signal?.event_date)),
  'sec-filings': (r) => arrayOf(r.filings, (item) => hasText(item?.accession) && hasText(item.url) && hasDate(item.filed_date)),
  'web-read': (r) => hasText(r.markdown) && hasText(r.final_url),
  'fx-rate': (r) => positive(r.rate) && positive(r.converted_amount) && hasDate(r.rate_date),
  'ip-lookup': (r, query) => r.ip === query.get('ip') && Number.isInteger(r.asn) && r.asn > 0 &&
    hasText(r.as_owner) && typeof r.country === 'string' && /^[A-Z]{2}$/.test(r.country),
  weather: (r) => Number.isFinite(r.location?.lat) && Number.isFinite(r.location?.lon) &&
    Number.isFinite(r.current?.temperature_c) && arrayOf(r.hourly, (hour) => hasDate(hour?.time)),
  'wallet-check': wallet,
  'wallet-watch': (r) => hasText(r.watch_id) && hasText(r.watch_token) && hasText(r.poll_url) &&
    positive(r.baseline?.block_number) && hasText(r.baseline.eth_balance) && hasText(r.baseline.usdc_balance) &&
    r.check_interval_seconds === 3600 && hasDate(r.expires_at),
  'token-check': (r) => r.is_contract === true && hasText(r.name) && hasText(r.symbol) &&
    Number.isInteger(r.decimals) && hasText(r.total_supply_raw),
  'base-gas': (r) => positive(r.block_number) && decimal(r.eth_usd) && positive(Number(r.eth_usd)) &&
    decimal(r.base_fee_wei) && ['low', 'standard', 'high'].every((band) => decimal(r.bands?.[band]?.priority_fee_wei)),
  'email-check': (r) => r.syntax_valid === true && r.domain_exists === true && hasText(r.verdict) &&
    arrayOf(r.mx_records, (record) => hasText(record?.exchange)),
  'domain-check': (r) => hasDate(r.created) && hasText(r.registrar) && arrayOf(r.nameservers, hasText),
  'package-check': (r) => r.vulnerable === true && hasText(r.latest_version) && arrayOf(r.advisories, (a) => hasText(a?.id)),
  'name-lookup': (r) => r.resolved === true && address(r.address) && arrayOf(r.chains, (chain) => positive(chain?.block_number)),
  'sanctions-check': sanctions,
  'counterparty-check': (r) => address(r.summary?.address) && wallet(r.wallet_check) && sanctions(r.sanctions_check) &&
    typeof r.name_lookup?.resolved === 'boolean' && hasText(r.name_lookup.query),
  'listing-check': (r) => hasText(r.url) && hasText(r.fix_offer_url) &&
    arrayOf(r.checks, (check) => hasText(check?.id) && hasText(check.detail)) &&
    r.checks.some((check) => check.id === 'bare_path_402' && check.pass === true),
};

function checkChallenge(response, url) {
  let mpp = false;
  let x402 = false;
  if (response.status === 402) {
    let amount;
    try {
      const challenge = Challenge.fromResponse(response);
      amount = challenge.request.amount;
      mpp = challenge.method === 'tempo' && challenge.intent === 'charge' &&
        hasText(challenge.id) && typeof amount === 'string' && /^[1-9]\d*$/.test(amount) &&
        Date.parse(challenge.expires) > Date.now();
    } catch {}
    try {
      const payment = JSON.parse(Buffer.from(response.headers.get('Payment-Required'), 'base64').toString('utf8'));
      x402 = payment.x402Version === 2 && payment.resource?.url === url &&
        payment.accepts?.some((term) => term?.scheme === 'exact' && term.network === baseNetwork &&
          term.asset === baseUsdc && term.payTo === basePayTo && typeof term.amount === 'string' &&
          /^[1-9]\d*$/.test(term.amount) && (!mpp || term.amount === amount) && positive(term.maxTimeoutSeconds)) === true;
    } catch {}
  }
  return { http_status: response.status, mpp, x402 };
}

async function checkBare(fetcher, route) {
  try {
    const { response } = await probePaidRoute(fetcher, route.url, route.method);
    return checkChallenge(response, new URL(route.url).href);
  } catch { return { http_status: null, mpp: false, x402: false }; }
}

async function checkExample(fetcher, route) {
  try {
    const url = new URL(route.example_url);
    const { response, result } = await probePaidRoute(fetcher, url, route.method);
    const { http_status, mpp, x402 } = checkChallenge(response, url.href);
    const prepared = result ?? (response.ok ? await response.json() : null);
    if (route.id === 'rival-changes' && http_status === 200 && prepared?.changed_fields === 0 &&
        prepared.amount_usd === '0.00' && rivalReport(prepared)) {
      return { status: 'ok_free', http_status, note: 'No changed fields in this week; the report is free.' };
    }
    if (http_status !== 402) return { status: 'broken', http_status, note: 'Expected a payable example.' };
    if (!mpp || !x402) return { status: 'broken', http_status, note: 'Invalid or missing payment challenges.' };
    if (!Object.hasOwn(content, route.id)) return { status: 'broken', http_status, note: 'No content check for this route.' };
    if (!prepared || !hasDate(prepared.source_retrieved_at) || !content[route.id](prepared, url.searchParams)) {
      return { status: 'broken', http_status, note: 'Prepared answer is missing expected content.' };
    }
    return { status: 'ok', http_status };
  } catch { return { status: 'broken', http_status: null, note: 'Example check could not complete.' }; }
}

export async function runRouteHealth(fetcher, routes = offer.pay_per_call) {
  const results = [];
  for (const route of routes) {
    const bare = await checkBare(fetcher, route);
    const example = await checkExample(fetcher, route);
    const status = bare.mpp && bare.x402 ? example.status : 'broken';
    results.push({ id: route.id, status, bare, example });
  }
  return { checked_at: new Date().toISOString(), status: results.some(({ status }) => status === 'broken') ? 'broken' : 'ok', routes: results };
}

export async function saveRouteHealth(fetcher, env) {
  const report = await runRouteHealth(fetcher);
  const store = env.PAY_PER_CALL_STATE.getByName('route-health');
  const saved = await store.fetch(storageUrl, { method: 'PUT', body: JSON.stringify(report) });
  if (!saved.ok) throw new Error('Could not save route health');
}

export async function readRouteHealth(request, env) {
  if (request.method !== 'GET') return new Response(null, { status: 405, headers: { Allow: 'GET' } });
  try {
    return await env.PAY_PER_CALL_STATE.getByName('route-health').fetch(storageUrl);
  } catch {
    return Response.json({ status: 'unavailable', routes: [] }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
}
