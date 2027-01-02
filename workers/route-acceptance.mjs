import offer from '../public/offer.json' with { type: 'json' };
import x402Manifest from '../public/.well-known/x402.json' with { type: 'json' };
import { listAuditBrief } from '../lib/payments/list-audit.mjs';
import { fxLatestDiscovery } from './fx-rate.mjs';
import { chainTipDiscovery, chainTipPrice, chainTipRpcUrl } from './chain-tip.mjs';
import { treasuryCurveDiscovery, treasuryCurvePrice, treasuryCurveSource } from './treasury-curve.mjs';
import { bitcoinOptechDiscovery, bitcoinOptechLimit, bitcoinOptechNewsletterUrl, bitcoinOptechNotice,
  bitcoinOptechPrice, bitcoinOptechPublisher, bitcoinOptechSource } from './bitcoin-optech.mjs';
import { csvCleanDiscovery } from './csv-clean.mjs';
import { fundedJobsDiscovery, fundedJobsPrice } from './funded-jobs.mjs';
import { venueAuditDiscovery, venueAuditPrice } from './venue-audit.mjs';
import { fundedJobVenues } from './funded-jobs-sources.mjs';
import { protectionPrice } from './listing-protection.mjs';
import { classifyPayer, payerConfidences } from './payer-classifications.mjs';
import { latestFxExample, paidExamples, retrievedAt } from './route-acceptance-examples.mjs';
import { routeRequestLink } from './route-requests.mjs';
import { defaultCompanyLimit, maxCompanyLimit } from './uk-company-query.mjs';
import { brRestaurantsDiscovery } from './br-restaurant-query.mjs';
import { businessReachabilityDiscovery, businessReachabilityPrice } from './business-reachability.mjs';
import { reachabilityVerdicts } from './business-reachability-sources.mjs';

export const routeAcceptancePath = '/api/health/acceptance';
const dialect = 'https://json-schema.org/draft/2020-12/schema';
const field = (schema, accepts) => ({ schema, accepts });
const literal = (value) => field({ const: value }, (candidate) => candidate === value);
const pattern = (regex) => field({ type: 'string', pattern: regex.source },
  (value) => typeof value === 'string' && regex.test(value));
const text = pattern(/\S/);
const address = pattern(/^0[xX][0-9a-fA-F]{40}$/);
const decimal = pattern(/^\d+(?:\.\d+)?$/);
const positiveDecimal = field({ ...decimal.schema, not: { pattern: '^0+(?:\\.0+)?$' } },
  (value) => decimal.accepts(value) && Number.isFinite(Number(value)) && Number(value) > 0);
const date = field({ type: 'string', anyOf: [{ format: 'date' }, { format: 'date-time' }] },
  (value) => text.accepts(value) && Number.isFinite(Date.parse(value)));
const bool = field({ type: 'boolean' }, (value) => typeof value === 'boolean');
const number = field({ type: 'number' }, Number.isFinite);
const positive = field({ type: 'number', exclusiveMinimum: 0 }, (value) => Number.isFinite(value) && value > 0);
const integer = field({ type: 'integer' }, Number.isInteger);
const positiveInteger = field({ type: 'integer', minimum: 1 }, (value) => Number.isInteger(value) && value > 0);
const oneOf = (...values) => field({ enum: values }, (value) => values.includes(value));
const nullableText = field({ anyOf: [text.schema, { type: 'null' }] }, (value) => value === null || text.accepts(value));
const object = (properties) => {
  const entries = Object.entries(properties);
  return field({
    type: 'object', required: Object.keys(properties), properties: Object.fromEntries(entries.map(([key, rule]) => [key, rule.schema])),
  }, (value) => value !== null && typeof value === 'object' && !Array.isArray(value) &&
    entries.every(([key, rule]) => Object.hasOwn(value, key) && rule.accepts(value[key])));
};
const list = (items, { minItems = 1, contains } = {}) => field({
  type: 'array', minItems, items: items.schema, ...(contains && { contains: contains.schema }),
}, (value) => Array.isArray(value) && value.length >= minItems && value.every(items.accepts) &&
  (!contains || value.some(contains.accepts)));
const evidenceLinks = list(object({ url: pattern(/^https?:\/\//), note: text }), { minItems: 0 });
const where = (rule, description, test) => ({ ...field(rule.schema, (value) => rule.accepts(value) && test(value)), rules: [description] });

const source = { source_retrieved_at: date };
const walletFields = { address, block_number: positive, eth_balance: text, usdc_balance: text, erc8004_registered: bool };
const matchFlag = object({ match: literal(true) });
const nonemptyMatches = object({ matches: field({ type: 'array', minItems: 1 }, (value) => Array.isArray(value) && value.length > 0) });
const emptyMatches = object({ matches: field({ type: 'array', maxItems: 0 }, (value) => Array.isArray(value) && value.length === 0) });
const sanctions = (extra = {}) => {
  const record = object({
    ...extra, match: bool, matches: field({ type: 'array' }, Array.isArray),
    list_dates: object({ ofac_sdn: date, uk_sanctions_list: date }),
  });
  return field({ ...record.schema, if: matchFlag.schema, then: nonemptyMatches.schema, else: emptyMatches.schema },
    (value) => record.accepts(value) && (matchFlag.accepts(value) ? nonemptyMatches : emptyMatches).accepts(value));
};
const rivalStatuses = ['baseline', 'changed', 'unchanged'];
const changedRow = object({ status: literal('changed') });
const changedRows = field({ type: 'array', contains: changedRow.schema }, (rows) => rows.some(changedRow.accepts));
const rivals = (free) => {
  const rows = list(object({ source_url: text, status: oneOf(...rivalStatuses, 'unavailable') }), {
    contains: object({ status: oneOf(...rivalStatuses), value: text }),
  });
  const rule = object({
    week: text, source_retrieved_at: date, changed_fields: free ? literal(0) : positiveInteger,
    ...(free && { amount_usd: literal('0.00') }),
    rows: field({ ...rows.schema, allOf: [free ? { not: changedRows.schema } : changedRows.schema] },
      (value) => rows.accepts(value) && changedRows.accepts(value) !== free),
  });
  return free ? rule : where(rule, 'changed_fields must equal the number of rows with status "changed".',
    (value) => value.changed_fields === value.rows.filter(changedRow.accepts).length);
};

const answer = (properties) => object({ ...source, ...properties });
const nonnegativeInteger = field({ type: 'integer', minimum: 0 }, (value) => Number.isSafeInteger(value) && value >= 0);
const nullableCount = field({ anyOf: [nonnegativeInteger.schema, { type: 'null' }] },
  (value) => value === null || nonnegativeInteger.accepts(value));
const https = pattern(/^https:\/\//);
const fundedJobRow = object({ marketplace: oneOf(...fundedJobVenues), as_of: date, source_url: https,
  status: oneOf('counted', 'unknown'), total_listings: nullableCount, funded_jobs: nullableCount, confirmed_funded_jobs: nullableCount });
const fundedJobsAnswer = answer({ as_of: date, data_source: literal('Public marketplace sources'),
  amount_usd: literal(fundedJobsPrice), markets: list(fundedJobRow, { minItems: fundedJobVenues.length }) });
const gasBand = object({ priority_fee_wei: decimal });
const latestRates = answer({ base: literal('EUR'), rate_date: date, rates: object(Object.fromEntries(
  fxLatestDiscovery.outputSchema.properties.rates.required.map((code) => [code, code === 'EUR' ? literal(1) : positive]),
)) });
const paid = {
  'funded-jobs': () => where(field(fundedJobsDiscovery.outputSchema, fundedJobsAnswer.accepts),
    'Exactly one row per tracked venue. Counted rows have matching funded and confirmed counts no greater than the listing total. Unknown rows have a null funded count, reason and evidence URL.',
    ({ markets }) => markets.length === fundedJobVenues.length && new Set(markets.map((row) => row.marketplace)).size === markets.length &&
      markets.some((row) => row.total_listings !== null) && markets.every((row) =>
        (row.total_listings === null || row.confirmed_funded_jobs === null || row.confirmed_funded_jobs <= row.total_listings) &&
        (row.status === 'unknown' ? row.funded_jobs === null && text.accepts(row.reason) && https.accepts(row.evidence_url)
          : row.total_listings !== null && row.funded_jobs !== null && row.funded_jobs === row.confirmed_funded_jobs))),
  'uk-new-companies': (query) => {
    const limit = query.get('sample') === 'true' ? Math.min(Number(query.get('limit') ?? defaultCompanyLimit), defaultCompanyLimit)
      : Number(query.get('limit') ?? defaultCompanyLimit);
    const rows = list(object({ name: text, company_number: pattern(/^[A-Z0-9]{8}$/) }));
    return where(answer({ companies: field({ ...rows.schema, maxItems: Math.min(limit, maxCompanyLimit) },
      (value) => rows.accepts(value) && value.length <= limit && value.length <= maxCompanyLimit) }),
    'Company numbers are unique; use company_number as the dedupe key.',
    (value) => new Set(value.companies.map(({ company_number }) => company_number)).size === value.companies.length);
  },
  'uk-company': (query) => answer({ company: object({ company_number: literal(query.get('number')), name: text, register_url: text }) }),
  'us-new-businesses': () => answer({ businesses: list(object({ name: text, filing_id: text, filed_on: date })) }),
  'br-new-restaurants': () => where(field(brRestaurantsDiscovery.outputSchema, (value) =>
    typeof value === 'object' && value !== null && value.snapshot_date === brRestaurantsDiscovery.outputExample.snapshot_date &&
    text.accepts(value.city) && pattern(/^[A-Z]{2}$/).accepts(value.state) && pattern(/^[0-9]{4}$/).accepts(value.municipality_code) &&
    positiveInteger.accepts(value.count) && list(object({ cnpj: pattern(/^[0-9]{14}$/), business_name: text,
      primary_cnae: oneOf('5611-2/01', '5611-2/03', '5620-1/04'), activity_start_date: date })).accepts(value.restaurants)),
  'count must equal the number of restaurants.', (value) => value.count === value.restaurants.length),
  'rival-changes': () => rivals(false),
  'buyer-map': () => answer({ account: object({ name: text }), buyer_roles: list(object({ evidence: text })),
    signals: list(object({ event_date: date })) }),
  'sec-filings': () => answer({ filings: list(object({ accession: text, url: text, filed_date: date })) }),
  'web-read': () => answer({ markdown: text, final_url: text }),
  'business-reachability': (query) => answer({
    query: object({ domain: literal(query.get('domain')) }),
    verdict: oneOf(...reachabilityVerdicts), website: nullableText, email: nullableText, phone: nullableText, whatsapp: nullableText,
    amount_usd: literal(businessReachabilityPrice), note: text,
    evidence: object({ verdict: evidenceLinks, website: evidenceLinks, email: evidenceLinks, phone: evidenceLinks, whatsapp: evidenceLinks }),
  }),
  'fx-rate': (query) => query.size ? answer({ rate: positive, converted_amount: positive, rate_date: date }) : latestRates,
  'ip-lookup': (query) => answer({ ip: literal(query.get('ip')), asn: positiveInteger, as_owner: text, country: pattern(/^[A-Z]{2}$/) }),
  weather: () => answer({ location: object({ lat: number, lon: number }), current: object({ temperature_c: number }),
    hourly: list(object({ time: date })) }),
  'wallet-check': () => answer(walletFields),
  'payer-check': (query) => {
    const address = query.get('address')?.toLowerCase();
    const match = classifyPayer(address);
    return answer({ address: literal(address), chain: literal('eip155:8453'), known: literal(match !== null),
      category: literal(match?.category ?? null), label: match ? text : literal(null),
      operator: match?.operator ? text : literal(null), confidence: match ? oneOf(...payerConfidences) : literal(null),
      evidence_links: match ? list(pattern(/^https:\/\//)) : field({ const: [] }, (value) => Array.isArray(value) && !value.length),
      amount_usd: literal('0.0015'), snapshot_date: date });
  },
  'wallet-watch': () => answer({ watch_id: text, watch_token: text, poll_url: text,
    baseline: object({ block_number: positive, eth_balance: text, usdc_balance: text }),
    check_interval_seconds: literal(3600), expires_at: date }),
  'token-check': () => answer({ is_contract: literal(true), name: text, symbol: text, decimals: integer, total_supply_raw: text }),
  'base-gas': () => answer({ block_number: positive, eth_usd: positiveDecimal, base_fee_wei: decimal,
    bands: object({ low: gasBand, standard: gasBand, high: gasBand }) }),
  'chain-tip': () => where(answer({
    chain: literal('eip155:1'), block_number: positiveInteger, block_hash: pattern(/^0x[0-9a-fA-F]{64}$/),
    block_timestamp: date, age_seconds: field({ type: 'integer', minimum: 0, maximum: 120 },
      (value) => Number.isInteger(value) && value >= 0 && value <= 120),
    base_fee_wei: pattern(/^\d+$/), upstream_source: literal(chainTipRpcUrl),
    fetched_at: date, amount_usd: literal(chainTipPrice),
  }), 'The age is measured at fetched_at, which equals source_retrieved_at.',
  (value) => value.fetched_at === value.source_retrieved_at &&
    value.age_seconds === Math.floor((Date.parse(value.fetched_at) - Date.parse(value.block_timestamp)) / 1000)),
  'treasury-curve': () => where(answer({
    curve_date: field({ type: 'string', format: 'date' }, (value) =>
      typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && date.accepts(value) &&
      new Date(value).toISOString().slice(0, 10) === value),
    yields_pct: object(Object.fromEntries(treasuryCurveDiscovery.outputSchema.properties.yields_pct.required
      .map((tenor) => [tenor, ['2y', '10y'].includes(tenor) ? number :
        field({ type: ['number', 'null'] }, (value) => value === null || Number.isFinite(value))]))),
    spread_10y_2y_bps: integer, upstream_source: literal(treasuryCurveSource), amount_usd: literal(treasuryCurvePrice),
  }), 'The 10-year minus 2-year spread is expressed in basis points.',
  ({ yields_pct: rates, spread_10y_2y_bps: spread }) => spread === Math.round((rates['10y'] - rates['2y']) * 100)),
  'bitcoin-optech': () => {
    const row = object({ title: text, date: field({ type: 'string', format: 'date' }, (value) =>
      date.accepts(value) && new Date(value).toISOString().slice(0, 10) === value),
    url: pattern(bitcoinOptechNewsletterUrl) });
    const rows = list(row);
    return where(answer({
      newsletters: field({ ...rows.schema, maxItems: bitcoinOptechLimit, items: { ...row.schema, additionalProperties: false } },
        (value) => rows.accepts(value) && value.length <= bitcoinOptechLimit &&
          value.every((entry) => Object.keys(entry).length === 3)),
      upstream_source: literal(bitcoinOptechSource), publisher: literal(bitcoinOptechPublisher),
      license: literal('MIT'), license_notice: literal(bitcoinOptechNotice), amount_usd: literal(bitcoinOptechPrice),
    }), 'Newsletters are newest first with unique dates that match their canonical URLs.',
    ({ newsletters }) => newsletters.every(({ date, url }, index) => url.endsWith('/' + date.replaceAll('-', '/') + '/') &&
      (index === 0 || newsletters[index - 1].date > date)));
  },
  'venue-audit': () => {
    const schema = venueAuditDiscovery.outputSchema;
    const rows = list(object({
      ...Object.fromEntries(schema.properties.venues.items.required.map((key) => [key, field({}, () => true)])),
      name: text, live_url: https, dead_url_warning: https, checked_at: date, purchase_tx: https, open_bounties: nonnegativeInteger,
      source_attribution: object({ name: text, handle: text, platform: text, url: https }), sources: list(https),
    }));
    const rule = object({ checked_at: date, amount_usd: literal(venueAuditPrice), venues: rows });
    return where(field(schema, rule.accepts), 'Each venue is dated no later than the snapshot.',
      ({ checked_at, venues }) => venues.every((venue) => Date.parse(venue.checked_at) <= Date.parse(checked_at)));
  },
  'email-check': () => answer({ syntax_valid: literal(true), domain_exists: literal(true), verdict: text,
    mx_records: list(object({ exchange: text })) }),
  'csv-clean': () => {
    const { properties, required } = csvCleanDiscovery.outputSchema;
    const reasons = properties.exceptions.items.properties.reason.enum;
    const counts = ['trimmed_count', 'blank_id_count', 'duplicate_sku_count', 'missing_required_count'];
    const cell = field({ type: 'string' }, (value) => typeof value === 'string');
    const rule = where(object({
      route: literal('csv-clean'), clean_csv: text, changes_csv: pattern(/^row,field,before,after,status,reason\r\n/),
      summary: object({ rows_in: positiveInteger, rows_out: positiveInteger, total_flags: nonnegativeInteger,
        ...Object.fromEntries(counts.map((key) => [key, nonnegativeInteger])) }),
      exceptions: list(object({
        row: positiveInteger, field: text, before: cell, after: cell, status: oneOf('changed', 'review'), reason: oneOf(...reasons),
      }), { minItems: 0 }),
    }), 'All data rows remain in order. Summary counts match the row-level exceptions.',
    ({ summary, exceptions }) => summary.rows_in === summary.rows_out && summary.total_flags === exceptions.length &&
      exceptions.every(({ row }) => row <= summary.rows_in) &&
      counts.every((key, index) => summary[key] === exceptions.filter(({ reason }) => reason === reasons[index]).length));
    return { ...rule, schema: { ...csvCleanDiscovery.outputSchema, required: required.filter((key) => key !== 'next') } };
  },
  'domain-check': () => answer({ created: date, registrar: text, nameservers: list(text) }),
  'company-card': (query) => {
    const result = answer({ domain: literal(query.get('domain')), website: object({ url: text }),
      rdap: object({ source_url: text }), dns: object({ nameservers: list(text) }),
      company: object({ registry: literal('SEC EDGAR'), id: literal('0000320193'), name: text, source_url: text }),
      sanctions: sanctions({ screened_name: text }), amount_usd: literal('0.005') });
    return where(result, 'The sanctions result must screen the same name returned by the registry.',
      (value) => value.company.name === value.sanctions.screened_name);
  },
  'package-check': () => answer({ vulnerable: literal(true), latest_version: text, advisories: list(object({ id: text })) }),
  'name-lookup': () => answer({ resolved: literal(true), address, chains: list(object({ block_number: positive })) }),
  'sanctions-check': () => sanctions(source),
  'counterparty-check': () => answer({ summary: object({ address }), wallet_check: object(walletFields), sanctions_check: sanctions(),
    name_lookup: object({ resolved: bool, query: text }) }),
  'capybara-body': () => answer({ rental_id: text, rental_token: text, sense_url: text, rental_seconds: literal(600),
    drug: object({ name: literal('Prism'), trip_seconds: literal(180) }) }),
  'capybara-exit': () => answer({ rental_id: text, trip_id: text, exited: literal(true) }),
  'capybara-tip': () => answer({ rental_id: text, trip_id: text, tipped: literal(true), amount_usd: positiveDecimal }),
  'listing-check': () => answer({ url: text, fix_offer_url: text,
    checks: list(object({ id: text, detail: text }), { contains: object({ id: literal('bare_path_402'), pass: literal(true) }) }) }),
  'listing-protection': (query) => answer({ url: literal(query.get('url')), wallet: literal(query.get('wallet')),
    rail: literal(query.get('rail') ?? 'x402'), watch_id: text, watch_token: text, poll_url: text,
    amount_usd: literal(protectionPrice), check_interval_seconds: literal(21600), expires_at: date, retain_until: date }),
};

export function exampleAcceptance({ id, example_url }, url = example_url) {
  if (!Object.hasOwn(paid, id)) return null;
  const query = new URL(url).searchParams;
  return { paid: paid[id](query), free: id === 'rival-changes' ? rivals(true) : undefined };
}

const schema = (rule) => ({ $schema: dialect, ...rule.schema });
const delivery = (rule, example_response, http_status = 200) => ({
  http_status, response_schema: schema(rule), ...(rule.rules && { rules: rule.rules }),
  ...(example_response && { example_response }),
});
const jsonHeaders = { Accept: 'application/json' };
const mppHeaders = { 'WWW-Authenticate': { pattern: '^Payment\\s' } };
const paymentProblem = { status: literal(402), type: literal('https://paymentauth.org/problems/payment-required'), challengeId: text };
const record = field({ type: 'object' }, (value) => value !== null && typeof value === 'object' && !Array.isArray(value));
const requestWithJson = (request) => ({ ...request, headers: { ...jsonHeaders, ...request.headers } });

function challenge(request, rule, options) {
  return { request: requestWithJson(request), http_status: 402, content_type: 'application/problem+json',
    headers: mppHeaders, response_schema: schema(rule), ...options };
}

function payPerCallChallenge(request, amount, { discoveryOnly = false, omitExampleUrl = false, allowPrepaid = true, ...options } = {}) {
  return challenge(request, object({
    ...paymentProblem, amount_usd: amount ? literal(amount) : positiveDecimal, docs_url: text,
    delivery_record_url: literal(x402Manifest.delivery_record_url), hint: text,
    payment_options: object({ prepaid: allowPrepaid ? record : literal(null), mpp: record }),
    request_a_route: object({ url: literal(routeRequestLink.url), method: literal(routeRequestLink.method), free: literal(true) }),
    ...(discoveryOnly && { discovery_only: literal(true), input_schema: record, example_input: record,
      ...(!omitExampleUrl && { example_url: https }) }),
  }), { ...options, optional_headers: { 'Payment-Required': { contentEncoding: 'base64' } } });
}

const tripRequirements = {
  'capybara-exit': 'For a payable request, replace the example rental ID and token with those returned by capybara-body, then start a locked Prism trip. The published placeholder only illustrates the URL.',
  'capybara-tip': 'For a payable request, replace the example rental ID and token with those returned by capybara-body, then wait for the Prism trip to end. The published placeholder only illustrates the URL.',
};
const freeConditions = {
  'uk-new-companies': 'An empty Companies House result returns 200 without payment. A poll with no new companies also returns 200 without payment.',
  'us-new-businesses': 'An empty business filings result returns 200 without payment.',
  'br-new-restaurants': 'An empty municipality or filter result returns 200 without payment.',
  'buyer-map': 'A result with no matching account returns 200 without payment.',
  'sec-filings': 'An empty SEC filings result returns 200 without payment.',
  'name-lookup': 'An unresolved name returns 200 without payment.',
  'rival-changes': 'Only a report with changed fields returns 402. A baseline or unchanged week returns 200 without payment.',
};

function paidExample(route) {
  if (route.id === 'business-reachability') return businessReachabilityDiscovery.outputExample;
  if (route.id === 'funded-jobs') return fundedJobsDiscovery.outputExample;
  if (route.id === 'chain-tip') return chainTipDiscovery.outputExample;
  if (route.id === 'treasury-curve') return treasuryCurveDiscovery.outputExample;
  if (route.id === 'bitcoin-optech') return bitcoinOptechDiscovery.outputExample;
  if (route.id === 'venue-audit') return venueAuditDiscovery.outputExample;
  if (route.id === 'csv-clean') return csvCleanDiscovery.outputExample;
  if (route.id === 'br-new-restaurants') return paidExamples[route.id];
  if (route.id !== 'payer-check') return { source_retrieved_at: retrievedAt, ...paidExamples[route.id] };
  const address = new URL(route.example_url).searchParams.get('address').toLowerCase();
  const match = classifyPayer(address);
  return { source_retrieved_at: retrievedAt, snapshot_date: retrievedAt.slice(0, 10), amount_usd: route.payment.amount,
    address, chain: 'eip155:8453', known: match !== null,
    ...(match ?? { category: null, label: null, operator: null, confidence: null, evidence_links: [] }) };
}

function publicAcceptance(route) {
  const { paid, free } = exampleAcceptance(route);
  const request = { method: route.method, url: route.example_url, ...(route.method === 'POST' && {
    headers: { 'Content-Type': 'application/json' }, body: route.example_json_body,
  }) };
  const bareRequest = { method: route.discovery_method ?? route.method, url: route.url };
  const requirement = tripRequirements[route.id];
  return {
    id: route.id,
    request,
    docs_example_request: { ...request, url: route.docs_example_url },
    challenge: requirement
      ? payPerCallChallenge(bareRequest, route.payment.amount, { discoveryOnly: true, omitExampleUrl: true })
      : payPerCallChallenge(request, route.price_unit === 'company_returned' ? undefined : route.payment.amount, { allowPrepaid: !!route.prepaid,
        ...(freeConditions[route.id] && { condition: freeConditions[route.id] }) }),
    paid: delivery(paid, paidExample(route)),
    ...((route.id === 'br-new-restaurants' || route.discovery_method) && {
      discovery: payPerCallChallenge(bareRequest, route.payment.amount, { discoveryOnly: true }),
    }),
    ...(route.id === 'business-reachability' && {
      discovery: payPerCallChallenge(bareRequest, route.payment.amount, { discoveryOnly: true, allowPrepaid: false }),
    }),
    ...(route.change_check && {
      change_check: {
        request: { ...requestWithJson(request), query: { since: '<next_since from the results>' } },
        instructions: route.change_check.instructions,
        no_change: delivery(answer({ changed: literal(false), next_since: text, filter: record,
          snapshot_date: date, data_source: text })),
      },
    }),
    ...(requirement && {
      prerequisites: [requirement],
      payable_challenge: payPerCallChallenge(request, new URL(request.url).searchParams.get('amount') ?? route.payment.amount,
        { condition: requirement }),
    }),
    ...(free && { free: delivery(free) }),
    ...(route.bare_example && route.url !== route.example_url && {
      bare_example: { request: bareRequest, challenge: payPerCallChallenge(bareRequest, route.payment.amount),
        paid: delivery(exampleAcceptance(route, route.url).paid, { source_retrieved_at: retrievedAt, ...latestFxExample }) },
    }),
  };
}

const routeRequestOffer = offer.free_tools.find(({ id }) => id === 'request-a-route');
const fixedOffers = offer.fixed_price_services.services;
const listingOffer = fixedOffers.find(({ id }) => id === 'x402-listing');
const listAuditOffer = fixedOffers.find(({ id }) => id === 'list-audit');
const tempoOffer = fixedOffers.find(({ id }) => id === 'agent-bill-audit');
const prepaidTopUp = offer.standing_order.mpp_top_up;
const requestId = '00000000-0000-4000-8000-000000000000';

export const additionalAcceptanceRoutes = [
  { id: listingOffer.id, name: listingOffer.name, url: listingOffer.pay_url, docs_url: listingOffer.page_url,
    acceptance_test: listingOffer.acceptance_test },
  { id: listAuditOffer.id, name: listAuditOffer.name, url: listAuditOffer.alternative_payment.url, docs_url: listAuditOffer.page_url,
    acceptance_test: listAuditOffer.acceptance_test },
  { id: 'tempo-mpp-payment', name: 'Fixed-price Tempo MPP payment', url: tempoOffer.pay_url,
    docs_url: offer.fixed_price_services.url, acceptance_test: offer.fixed_price_services.acceptance_test },
  { id: 'prepaid-mpp-top-up', name: 'Tempo MPP prepaid top-up', url: prepaidTopUp.url,
    docs_url: prepaidTopUp.docs_url, acceptance_test: prepaidTopUp.acceptance_test },
  { id: 'weekly-cap-mpp-approval', name: 'Tempo MPP weekly-cap approval',
    url: 'https://phantompipe.com/api/prepaid/weekly-cap/approval/mpp',
    docs_url: 'https://phantompipe.com/docs/#weekly-cap',
    acceptance_test: 'https://phantompipe.com/api/health/acceptance?route=weekly-cap-mpp-approval' },
  routeRequestOffer,
];

function additionalAcceptance(route) {
  if (route.id === 'weekly-cap-mpp-approval') {
    const request = { method: 'POST', url: route.url, headers: { Authorization: 'Bearer <approval token>' } };
    return {
      id: route.id, request,
      prerequisites: ['Create a weekly-cap key first. Pass its approval token in Authorization and the signed Tempo credential in Payment-Authorization on the paid retry.'],
      challenge: challenge(request, object({ error: literal('payment_required'), amount_ousd: decimal,
        network: literal(prepaidTopUp.network), currency: literal(prepaidTopUp.currency) }),
        { content_type: 'application/json', request }),
      paid: { ...delivery(object({ route: text, weekly_cap_usdc: decimal, daily_cap_usdc: decimal, approved: literal(true), balance_usdc: decimal }),
        { route: '/api/mpp/csv-clean', weekly_cap_usdc: '0.010500', daily_cap_usdc: '0.001500', approved: true, balance_usdc: '0.010500' }),
        headers: { 'Payment-Receipt': { contentEncoding: 'base64' } } },
    };
  }
  if (route.id === 'prepaid-mpp-top-up') {
    const request = { method: 'POST', url: route.url + '?amount=' + prepaidTopUp.min_amount,
      headers: { Authorization: 'Bearer <prepaid key>' } };
    return {
      id: route.id, request,
      prerequisites: ['Create a prepaid key first. Keep its Bearer authorization and add the signed Tempo credential in Payment-Authorization on the paid retry.'],
      challenge: challenge(request, object({ error: literal('payment_required'), amount_ousd: literal(prepaidTopUp.min_amount),
        network: literal(prepaidTopUp.network), currency: literal(prepaidTopUp.currency) }),
        { content_type: 'application/json', request }),
      paid: { ...delivery(object({ balance: decimal, credited_usdc: literal(prepaidTopUp.min_amount), tx_hash: text,
        network: literal(prepaidTopUp.network), currency_paid: literal(prepaidTopUp.currency), funding_wallet: address }),
        { balance: prepaidTopUp.min_amount, credited_usdc: prepaidTopUp.min_amount, tx_hash: '0x' + '1'.repeat(64),
          network: prepaidTopUp.network, currency_paid: prepaidTopUp.currency, funding_wallet: '0x' + '2'.repeat(40) }),
        headers: { 'Payment-Receipt': { contentEncoding: 'base64' } } },
    };
  }
  if (route.id === listAuditOffer.id) {
    const request = { method: 'GET', url: route.url };
    const receipt = { service_slug: route.id, offer_url: route.docs_url, brief: listAuditBrief, status: 'paid', channel: 'x402' };
    return { id: route.id, request,
      challenge: challenge(request, object({ error: literal('payment_required'), x402Version: literal(2), docs_url: literal(route.docs_url) }),
        { content_type: 'application/json', headers: { 'Payment-Required': { contentEncoding: 'base64' } } }),
      paid: delivery(object({ service_slug: literal(receipt.service_slug), offer_url: literal(receipt.offer_url), brief: literal(receipt.brief),
        status: literal(receipt.status), channel: literal(receipt.channel), payment_id: pattern(/^0x[0-9a-fA-F]{64}$/) }),
      { ...receipt, payment_id: '0x' + '1'.repeat(64) }) };
  }
  if (route.id === listingOffer.id) {
    const request = { method: 'GET', url: route.url, redirect: 'follow' };
    const amount = listingOffer.prepaid.amount;
    return { id: route.id, request, challenge: payPerCallChallenge(request, amount),
      prerequisites: ['Follow the initial 303 to a unique order URL; retry that final URL with the payment credential.'],
      paid: delivery(answer({ order_id: text, amount_usd: literal(amount), offer_url: text,
        delivery_hours_from_brief: literal(listingOffer.delivery_hours_from_brief), brief: text }),
      { order_id: requestId, amount_usd: amount, offer_url: route.docs_url,
        delivery_hours_from_brief: listingOffer.delivery_hours_from_brief,
        brief: 'Email up to five public route URLs, example requests, and your order ID and payment reference to dane@phantompipe.com.',
        source_retrieved_at: retrievedAt }) };
  }
  if (route.id === 'tempo-mpp-payment') {
    const request = { method: 'GET', url: route.url, redirect: 'follow' };
    return { id: route.id, request, challenge: challenge(request, object(paymentProblem)),
      prerequisites: [
        'This example starts a fixed-price Agent Bill Audit purchase. It does not test an already-issued quote.',
        'Follow the initial 303 and retry the final signed quote URL with Authorization: Payment.',
      ],
      paid: delivery(object({ quote_id: text, payment_id: text, channel: literal('mpp'), status: literal('paid'), paid_at: date }),
        { quote_id: requestId, payment_id: '0x' + '1'.repeat(64), channel: 'mpp', status: 'paid', paid_at: retrievedAt }) };
  }
  const request = { method: 'GET', url: route.url };
  return { id: route.id, request: requestWithJson(request), challenge: null,
    free: delivery(object({ endpoint: literal(route.url), method: literal(route.method),
      content_type: literal(route.content_type), free: literal(true), fields: record, example: record }),
    { endpoint: route.url, method: route.method, content_type: route.content_type, free: true,
      fields: { want: 'What you would pay for', expected_price: 'How much you would pay' }, example: route.example_json_body }),
    submission: {
      request: { method: route.method, url: route.url, headers: { 'Content-Type': route.content_type }, body: route.example_json_body },
      side_effect: 'Creates a real request. Run only for an actual route suggestion, using your own details.',
      free: delivery(object({ request_id: text, received_at: date, status: literal('received'), docs_url: literal(route.docs_url) }),
        { request_id: requestId, received_at: retrievedAt, ...route.example_json_body, status: 'received', docs_url: route.docs_url }, 201),
    },
  };
}

export function readRouteAcceptance(request) {
  if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
  const response = (body, status = 200) => {
    const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' };
    return new Response(request.method === 'HEAD' ? null : JSON.stringify(body), { status, headers });
  };
  const id = new URL(request.url).searchParams.get('route');
  if (id !== null) {
    const route = offer.pay_per_call.find((candidate) => candidate.id === id);
    if (route) return response(publicAcceptance(route));
    const extra = additionalAcceptanceRoutes.find((candidate) => candidate.id === id);
    return extra ? response(additionalAcceptance(extra)) : response({ error: 'route_not_found' }, 404);
  }
  return response({ routes: offer.pay_per_call.map(publicAcceptance), additional_routes: additionalAcceptanceRoutes.map(additionalAcceptance) });
}
