import offer from '../public/offer.json' with { type: 'json' };
import { fxLatestDiscovery } from './fx-rate.mjs';
import { classifyPayer, payerConfidences } from './payer-classifications.mjs';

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
const gasBand = object({ priority_fee_wei: decimal });
const latestRates = answer({ base: literal('EUR'), rate_date: date, rates: object(Object.fromEntries(
  fxLatestDiscovery.outputSchema.properties.rates.required.map((code) => [code, code === 'EUR' ? literal(1) : positive]),
)) });
const paid = {
  'uk-new-companies': () => answer({ companies: list(object({ name: text, company_number: text })) }),
  'uk-company': (query) => answer({ company: object({ company_number: literal(query.get('number')), name: text, register_url: text }) }),
  'us-new-businesses': () => answer({ businesses: list(object({ name: text, filing_id: text, filed_on: date })) }),
  'rival-changes': () => rivals(false),
  'buyer-map': () => answer({ account: object({ name: text }), buyer_roles: list(object({ evidence: text })),
    signals: list(object({ event_date: date })) }),
  'sec-filings': () => answer({ filings: list(object({ accession: text, url: text, filed_date: date })) }),
  'web-read': () => answer({ markdown: text, final_url: text }),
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
  'email-check': () => answer({ syntax_valid: literal(true), domain_exists: literal(true), verdict: text,
    mx_records: list(object({ exchange: text })) }),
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
};

export function exampleAcceptance({ id, example_url }, url = example_url) {
  if (!Object.hasOwn(paid, id)) return null;
  const query = new URL(url).searchParams;
  return { paid: paid[id](query), free: id === 'rival-changes' ? rivals(true) : undefined };
}

function publicAcceptance(route) {
  const { paid, free } = exampleAcceptance(route);
  const schema = (rule) => ({ $schema: dialect, ...rule.schema });
  const delivery = (rule) => ({ http_status: 200, response_schema: schema(rule), ...(rule.rules && { rules: rule.rules }) });
  return {
    id: route.id,
    request: { method: route.method, url: route.example_url },
    paid: delivery(paid),
    ...(free && { free: delivery(free) }),
    ...(route.bare_example && route.url !== route.example_url && {
      bare_example: { request: { method: route.method, url: route.url }, paid: delivery(exampleAcceptance(route, route.url).paid) },
    }),
  };
}

export function readRouteAcceptance(request) {
  if (request.method !== 'GET') return new Response(null, { status: 405, headers: { Allow: 'GET' } });
  const id = new URL(request.url).searchParams.get('route');
  if (id !== null) {
    const route = offer.pay_per_call.find((candidate) => candidate.id === id);
    return route ? Response.json(publicAcceptance(route)) : Response.json({ error: 'route_not_found' }, { status: 404 });
  }
  return Response.json({ routes: offer.pay_per_call.map(publicAcceptance) });
}
