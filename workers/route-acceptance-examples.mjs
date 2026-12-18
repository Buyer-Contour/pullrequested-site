import { fxLatestDiscovery } from './fx-rate.mjs';
import { protectionDiscovery } from './listing-protection.mjs';
import { brRestaurantsDiscovery } from './br-restaurant-query.mjs';

const date = '2026-12-08';
export const retrievedAt = date + 'T12:00:00Z';
const address = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const rentalId = '00000000-0000-4000-8000-000000000000';
const wallet = { address, block_number: 39000000, eth_balance: '0', usdc_balance: '0', erc8004_registered: false };
const sanctions = { match: false, matches: [], list_dates: { ofac_sdn: date, uk_sanctions_list: date } };
const gasBand = (priority_fee_wei) => ({ priority_fee_wei });

export const paidExamples = {
  'uk-new-companies': { companies: [{ name: 'Example Software Ltd', company_number: '12345678' }] },
  'uk-company': { company: { company_number: '00445790', name: 'Example Company Ltd',
    register_url: 'https://find-and-update.company-information.service.gov.uk/company/00445790' } },
  'us-new-businesses': { businesses: [{ name: 'Example Studio LLC', filing_id: '20268000001', filed_on: date }] },
  'br-new-restaurants': brRestaurantsDiscovery.outputExample,
  'rival-changes': { week: '2026-W50', changed_fields: 1, amount_usd: '0.01',
    rows: [{ source_url: 'https://milo.bot/', status: 'changed', value: 'Updated pricing' }] },
  'buyer-map': { account: { name: 'Cloudflare' }, buyer_roles: [{ evidence: 'Public engineering team page' }],
    signals: [{ event_date: date }] },
  'sec-filings': { filings: [{ accession: '0000320193-26-000001', filed_date: date,
    url: 'https://www.sec.gov/Archives/edgar/data/320193/000032019326000001/0000320193-26-000001-index.htm' }] },
  'web-read': { markdown: '# Example Domain\n\nThis domain is for use in documentation examples.',
    final_url: 'https://example.com/' },
  'fx-rate': { base: 'EUR', quote: 'USD', amount: '100', rate: 1.0298, converted_amount: 102.98, rate_date: '2025-01-03' },
  'ip-lookup': { ip: '8.8.8.8', asn: 15169, as_owner: 'Google LLC', country: 'US' },
  weather: { location: { lat: 59.91, lon: 10.75 }, current: { temperature_c: -1 },
    hourly: [{ time: date + 'T13:00:00Z' }] },
  'wallet-check': wallet,
  'wallet-watch': { watch_id: 'example-watch', watch_token: 'example-token',
    poll_url: 'https://phantompipe.com/api/mpp/wallet-watch/example-watch', baseline: wallet,
    check_interval_seconds: 3600, expires_at: '2026-12-15T12:00:00Z' },
  'token-check': { is_contract: true, name: 'USD Coin', symbol: 'USDC', decimals: 6, total_supply_raw: '1000000000000' },
  'base-gas': { block_number: wallet.block_number, eth_usd: '3500.00', base_fee_wei: '100000',
    bands: { low: gasBand('1000'), standard: gasBand('2000'), high: gasBand('3000') } },
  'email-check': { syntax_valid: true, domain_exists: true, verdict: 'deliverable',
    mx_records: [{ exchange: 'gmail-smtp-in.l.google.com' }] },
  'domain-check': { created: '1995-08-14', registrar: 'Example Registrar', nameservers: ['a.iana-servers.net'] },
  'company-card': { domain: 'apple.com', website: { url: 'https://www.apple.com/' },
    rdap: { source_url: 'https://rdap.verisign.com/com/v1/domain/apple.com' },
    dns: { nameservers: ['a.ns.apple.com'] },
    company: { registry: 'SEC EDGAR', id: '0000320193', name: 'Apple Inc.',
      source_url: 'https://data.sec.gov/submissions/CIK0000320193.json' },
    sanctions: { ...sanctions, screened_name: 'Apple Inc.' }, amount_usd: '0.005' },
  'package-check': { vulnerable: true, latest_version: '4.17.21', advisories: [{ id: 'GHSA-35jh-r3h4-6jhm' }] },
  'name-lookup': { resolved: true, address, chains: [{ block_number: wallet.block_number }] },
  'sanctions-check': sanctions,
  'counterparty-check': { summary: { address }, wallet_check: wallet, sanctions_check: sanctions,
    name_lookup: { resolved: false, query: address } },
  'listing-check': { url: 'https://phantompipe.com/api/mpp/uk-new-companies?sic=62012',
    fix_offer_url: 'https://phantompipe.com/listing/',
    checks: [{ id: 'bare_path_402', pass: true, detail: 'Bare GET returned HTTP 402.' }] },
  'listing-protection': protectionDiscovery.outputExample,
  'capybara-body': { rental_id: rentalId, rental_token: 'A'.repeat(43),
    sense_url: 'https://phantompipe.com/api/prism-bar/bodies/' + rentalId, rental_seconds: 600,
    drug: { name: 'Prism', trip_seconds: 180 } },
  'capybara-exit': { rental_id: rentalId, trip_id: 'example-trip', exited: true, amount_usd: '0.001505' },
  'capybara-tip': { rental_id: rentalId, trip_id: 'example-trip', tipped: true, amount_usd: '0.01' },
};

const sampleFxRates = { AUD: 1.55, BRL: 6.1, CAD: 1.49, CHF: 0.94, CNY: 7.5, CZK: 25, DKK: 7.46,
  EUR: 1, GBP: 0.84, HKD: 8, HUF: 410, IDR: 16600, ILS: 3.75, INR: 88, ISK: 144, JPY: 162,
  KRW: 1510, MXN: 21, MYR: 4.6, NOK: 11.7, NZD: 1.72, PHP: 60, PLN: 4.25, RON: 4.97, SEK: 11.5,
  SGD: 1.41, THB: 35, TRY: 36, USD: 1.03, ZAR: 19 };
export const latestFxExample = { base: 'EUR', rate_date: '2025-01-03',
  rates: Object.fromEntries(fxLatestDiscovery.outputSchema.properties.rates.required.map((code) => [code, sampleFxRates[code]])) };
