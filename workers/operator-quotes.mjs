import offer from '../public/offer.json' with { type: 'json' };

const plans = {
  'uk-new-companies': ['about 110 for the measured two-SIC, three-town feed; varies by filter', 'company_number', 110, 7],
  'uk-company': ['0–1 company profiles', 'company_number', 1, 7],
  'us-new-businesses': ['0–10 filings per daily lookup', 'state + filing_id', 1, 7],
  'br-new-restaurants': ['one city snapshot/month; rows vary', 'municipality_code + snapshot_date + cnpj', 1, 1],
  'rival-changes': ['no daily feed; one weekly report, budgeted for 10 changed fields', 'week + rival + field', 10, 1],
  'buyer-map': ['0–1 company research bundles', 'input domain', 1, 7],
  'sec-filings': ['0–20 filings per daily lookup', 'accession', 1, 7],
  'web-read': ['0–1 page snapshots', 'requested URL + fetched_at', 1, 7],
  'fx-rate': ['one daily rate snapshot or conversion; weekends may reuse the prior observation', 'base + quote + amount + requested date + rate_date (latest table: rate_date)', 1, 7],
  'ip-lookup': ['0–1 address records', 'input IP address', 1, 7],
  weather: ['up to 25 hourly forecasts per daily location lookup', 'resolved city ID or coordinates + forecast timestamp', 1, 7],
  'wallet-check': ['one wallet snapshot per daily lookup', 'address + block_number', 1, 7],
  'payer-check': ['one classification result per daily lookup', 'address + optional normalized user-agent (ua)', 1, 7],
  'wallet-watch': ['up to 24 checks/day for seven days; change events only on free polling', 'watch ID + event id', 1, 1],
  'token-check': ['one token snapshot per daily lookup', 'address + block_number', 1, 7],
  'base-gas': ['one block snapshot per daily poll', 'block_number', 1, 7],
  'csv-clean': ['one cleaned file plus exception log per daily budget', 'normalized CSV and cleaning settings', 1, 7],
  'email-check': ['one DNS result per daily lookup', 'input email', 1, 7],
  'domain-check': ['0–1 domain records', 'input domain', 1, 7],
  'company-card': ['one company card per daily lookup', 'input domain', 1, 7],
  'package-check': ['one release report per daily lookup; advisory count varies', 'ecosystem + package + version (advisories: OSV ID)', 1, 7],
  'name-lookup': ['0–1 resolution reports', 'normalized input name or address', 1, 7],
  'sanctions-check': ['one screening result per daily lookup; matches vary', 'input type + normalized address or name + list dates', 1, 7],
  'counterparty-check': ['one counterparty report per daily lookup', 'input address + finalized block', 1, 7],
  'listing-check': ['one listing report per daily lookup', 'input route URL', 1, 7],
  'listing-protection': ['four checks/day for 30 days; no fixed number of alerts', 'watch_id', 1, 1],
  'listing-order': ['no daily rows; one report for up to five routes per order', 'order_id', 1, 1],
  'capybara-body': ['no daily rows; one rental per purchase', 'rental_id', 1, 1],
  'capybara-exit': ['no daily rows; one exit per trip', 'rental_id + trip_id', 1, 1],
  'capybara-tip': ['no daily rows; one minimum tip per week in this budget', 'rental_id + trip_id + amount + note', 1, 1],
};

const listing = offer.fixed_price_services.services.find(({ id }) => id === 'x402-listing');
const paidRoutes = [...offer.pay_per_call.filter(({ weekly_cap }) => weekly_cap !== null), {
  id: 'listing-order', url: listing.pay_url, payment: listing.alternative_payment,
}];
const decimal = (units) => (units / 1_000_000).toFixed(6).replace(/0+$/, '').replace(/\.$/, '');
export const operatorQuoteLine = ({ expected_rows_per_day, dedup_key, weekly_hard_cap_usdc, weekly_cap_url }) =>
  `Expected rows/day: ${expected_rows_per_day}; dedup: ${dedup_key}; weekly hard cap: ${weekly_hard_cap_usdc} USDC; ${weekly_cap_url}`;
const quotes = new Map(paidRoutes.map((entry) => {
  const route = new URL(entry.url).pathname;
  const [expected_rows_per_day, dedup_key, unitsPerDay, days] = plans[entry.id];
  const unitPrice = entry.prepaid?.amount_per_changed_field ?? entry.prepaid?.amount ?? entry.payment.amount;
  const unitMicros = Math.round(Number(unitPrice) * 1_000_000);
  const daily_cap_usdc = decimal(unitMicros * unitsPerDay);
  const weekly_hard_cap_usdc = decimal(unitMicros * unitsPerDay * days);
  const weekly_cap_url = 'https://phantompipe.com/cap/' + entry.id;
  const quote = { expected_rows_per_day, dedup_key, weekly_hard_cap_usdc, daily_cap_usdc, weekly_cap_url };
  return [route, { unitPrice, quote: { line: operatorQuoteLine(quote), ...quote } }];
}));

export const operatorQuote = (route) => quotes.get(route)?.quote;
export const minimumOperatorCap = (route) => quotes.get(route)?.unitPrice;
