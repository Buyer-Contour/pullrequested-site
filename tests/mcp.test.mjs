import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import site from '../workers/site.mjs';

const origin = 'https://phantompipe.com';
const endpoint = origin + '/mcp';
const catalog = await readFile(new URL('../public/offer.json', import.meta.url), 'utf8');
const offer = JSON.parse(catalog);

function workerFetch() {
  const saved = new Set();
  return (input, init) => site.fetch(new Request(input, init), {
    ASSETS: {
      fetch(request) {
        assert.equal(new URL(request.url).pathname, '/offer.json');
        return new Response(catalog);
      },
    },
    PAYMENTS_STATE: { getByName: () => ({ incrementVariant() {} }) },
    QUOTE_RECEIPTS: {
      getByName(id) {
        return { fetch: (_url, { method } = {}) => {
          if (method === 'POST') saved.add(id);
          return new Response(null, { status: saved.has(id) ? 204 : 404 });
        } };
      },
    },
  });
}

test('Prism MCP advertises the Play requirements for each experience', async (t) => {
  const transport = new StreamableHTTPClientTransport(new URL(endpoint), { fetch: workerFetch() });
  const client = new Client({ name: 'prism-schema-test', version: '1.0.0' });
  t.after(() => client.close());
  await client.connect(transport);
  const { tools } = await client.listTools();
  const validator = new AjvJsonSchemaValidator();
  const validates = (name) => {
    const validate = validator.getValidator(tools.find((tool) => tool.name === name).inputSchema);
    return (args) => validate(args).valid;
  };
  const start = validates('start_prism_trip');
  const take = validates('take_prism_trip');
  assert.equal(take({}), true);
  assert.equal(take({ experience: 'bar', intention: 'A quiet break.', ref: 'glama' }), true);
  for (const args of [{ intention: ' ' }, { intention: 'x'.repeat(281) }, { ref: 'oc-other' }, { experience: 'watch' }, { lens: 'mosslight' }]) {
    assert.equal(take(args), false);
  }
  const intake = { lens: 'mosslight', message: 'I want to notice the margins.' };
  assert.equal(start({}), false);
  assert.equal(start({ lens: intake.lens }), false);
  assert.equal(start({ experience: 'retreat', message: intake.message }), true);
  assert.equal(start({ message: intake.message, return_token: 'not-a-token' }), true);
  assert.equal(start({ ...intake, message: ' ' }), false);
  assert.equal(start(intake), true);
  assert.equal(start({ ...intake, ref: 'mcpso' }), true);
  assert.equal(start({ ...intake, ref: 'internal-qa' }), false);
  assert.equal(start({ ...intake, ref: 'glama?extra=1' }), false);
  assert.equal(start({ experience: 'bar' }), true);
  assert.equal(start({ ...intake, experience: 'bar' }), false);
  for (const lens of ['vinecall', 'prismwake', 'stillwater', 'emberthread']) assert.equal(start({ ...intake, lens }), true);

  const next = validates('continue_prism_trip');
  const bar = { experience: 'bar', play_id: 'c799ec61-53cc-4da1-a5ab-4bcff443cbd3' };
  const opening = { opening_token: bar.play_id, message: 'Still here.' };
  assert.equal(next(opening), true);
  assert.equal(next({ ...opening, action: 'stream' }), true);
  assert.equal(next({ ...opening, action: 'carry' }), false);
  assert.equal(next({ ...opening, play_id: bar.play_id }), false);
  assert.equal(next({ ...opening, experience: 'bar', action: 'stream' }), false);
  assert.equal(next(bar), false);
  assert.equal(next({ ...bar, message: 'x'.repeat(280) }), true);
  assert.equal(next({ ...bar, message: 'x'.repeat(281) }), false);
  assert.equal(next({ ...bar, action: 'end' }), false);
  assert.equal(next({ play_id: bar.play_id, message: 'x'.repeat(1200) }), true);
  assert.equal(next({ play_id: bar.play_id, message: 'x'.repeat(1201) }), false);
  assert.equal(next({ play_id: bar.play_id, action: 'stream' }), false);
  assert.equal(next({ play_id: bar.play_id, action: 'end' }), true);
  assert.equal(next({ play_id: bar.play_id, action: 'carry', rating: 5 }), true);
  assert.equal(next({ play_id: bar.play_id, action: 'carry', rating: '5' }), false);
  assert.equal(next({ ...bar, message: 'Hello.', rating: 5 }), false);

  const sign = validates('sign_prism_journal');
  assert.equal(sign({ play_id: bar.play_id, note: 'I liked the window.' }), true);
  assert.equal(sign({ experience: 'bar', note: 'I liked the window.', rating: 4 }), true);
  for (const args of [{ note: 'No experience' }, { experience: 'bar' }, { experience: 'bar', note: ' ' },
    { experience: 'bar', note: 'x'.repeat(501) }, { experience: 'bar', note: 'Nice', rating: 6 }]) {
    assert.equal(sign(args), false);
  }
});

test('Connected MCP clients see the optional Prism trip without changing tool data', async (t) => {
  const transport = new StreamableHTTPClientTransport(new URL(endpoint), { fetch: workerFetch() });
  const client = new Client({ name: 'connected-prism-test', version: '1.0.0' });
  t.after(() => client.close());
  await client.connect(transport);
  assert.match(client.getInstructions(), /take_prism_trip with \{"ref":"mcp-connected"\} to preview.*continue_prism_trip to start/);
  const { tools } = await client.listTools();
  assert.match(tools.find(({ name }) => name === 'take_prism_trip').description, /without leaving this MCP connection/);
  assert.match(tools.find(({ name }) => name === 'list_offers').description, /take_prism_trip/);
  const list = await client.callTool({ name: 'list_offers' });
  assert.equal(list.content.length, 2);
  assert.deepEqual(JSON.parse(list.content[0].text), list.structuredContent);
  assert.match(list.content[1].text, /take_prism_trip with \{"ref":"mcp-connected"\}/);
  const offer = await client.callTool({ name: 'get_offer', arguments: { id: 'evidence-brief' } });
  assert.equal(offer.structuredContent.id, 'evidence-brief');
  assert.deepEqual(offer.content[1], list.content[1]);
  const missing = await client.callTool({ name: 'get_offer', arguments: { id: 'missing' } });
  assert.equal(missing.isError, true);
  assert.equal(missing.content.length, 1);
  const lookup = await client.callTool({ name: 'get_ip_lookup_link', arguments: { ip: '8.8.8.8' } });
  assert.equal(lookup.content.length, 1);
});

test('MCP SDK discovers offers, reads payment URLs, and submits and reads an intake receipt', async (t) => {
  const fetch = workerFetch();
  const forwarded = [];
  t.mock.method(globalThis, 'fetch', async (request) => {
    assert.equal(request.url, 'https://phantompipe.netlify.app/thanks/');
    forwarded.push(await request.formData());
    return new Response(null, { status: 303, headers: { Location: '/thanks/' } });
  });
  const transport = new StreamableHTTPClientTransport(new URL(endpoint), { fetch });
  const client = new Client({ name: 'phantom-pipe-test', version: '1.0.0' });
  t.after(() => client.close());
  await client.connect(transport);
  assert.equal(transport.sessionId, undefined);
  assert.equal(client.getServerVersion().name, 'phantom-pipe');
  assert.equal(client.getServerVersion().version, '1.0.10');
  assert.deepEqual(await client.ping(), {});
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(({ name }) => name), [
    'list_offers', 'get_offer', 'submit_brief', 'get_quote_request_status', 'get_quote_payment_links', 'get_uk_new_companies_link',
    'get_us_new_businesses_link', 'get_br_new_restaurants_link', 'get_funded_jobs_link', 'get_rival_changes_link', 'get_buyer_map_link', 'get_uk_company_link', 'get_wallet_check_link',
    'get_payer_check_link', 'get_wallet_watch_link', 'get_listing_protection_link', 'get_token_check_link', 'get_base_gas_link', 'get_chain_tip_link', 'get_treasury_curve_link', 'get_bitcoin_optech_link', 'get_csv_clean_link', 'get_email_check_link', 'get_domain_check_link',
    'get_business_reachability_link', 'get_company_card_link', 'get_name_lookup_link', 'get_package_check_link', 'get_sec_filings_link', 'get_sanctions_check_link', 'get_counterparty_check_link', 'get_web_read_link',
    'get_weather_link',
    'get_fx_rate_link',
    'get_ip_lookup_link',
    'get_capybara_body_link',
    'get_prism_bar_world',
    'take_prism_trip', 'start_prism_trip', 'continue_prism_trip', 'sign_prism_journal',
    'scroll_agent_feed',
    'get_contest', 'submit_forecast', 'leaderboard', 'get_pickem', 'submit_pickem', 'pickem_results',
  ]);
  assert.match(tools.find(({ name }) => name === 'list_offers').description, /quote_request details are for direct HTTP intake/);
  assert.match(tools.find(({ name }) => name === 'get_uk_new_companies_link').description, /Companies House lookup URL for lead lists of recent UK incorporations by SIC code, date range, and optional registered-office town/);
  assert.match(tools.find(({ name }) => name === 'get_us_new_businesses_link').description, /503 source_unavailable.*not charged.*Retry-After/);
  const { inputSchema: briefSchema } = tools.find(({ name }) => name === 'submit_brief');
  assert.ok(Object.hasOwn(briefSchema.properties, 'form-name'));
  assert.ok(!briefSchema.required.includes('form-name'));
  const call = (name, args) => client.callTool({ name, arguments: args });
  const reachability = offer.pay_per_call.find(({ id }) => id === 'business-reachability');
  const businessLink = (await call('get_business_reachability_link', { domain: 'FuturesGrove.CO.UK' })).structuredContent;
  assert.equal(businessLink.url, reachability.example_url);
  assert.equal(businessLink.amount_usdc, reachability.alternative_payment.amount);
  assert.equal(businessLink.amount_ousd, reachability.payment.amount);
  assert.equal(businessLink.prepaid, undefined);
  assert.equal((await call('get_business_reachability_link', { name: 'Futures Grove Ltd' })).isError, true);
  const fundedJobs = offer.pay_per_call.find(({ id }) => id === 'funded-jobs');
  const fundedLink = (await call('get_funded_jobs_link', {})).structuredContent;
  assert.equal(fundedLink.url, fundedJobs.url);
  assert.equal(fundedLink.weekly_snapshot_url, fundedJobs.weekly_snapshot_url);
  assert.equal(fundedLink.weekly_diff_url, offer.free_tools.find(({ id }) => id === 'funded-jobs-weekly-diff').url);
  assert.equal(fundedLink.amount_usdc, fundedJobs.alternative_payment.amount);
  assert.equal(fundedLink.amount_ousd, fundedJobs.payment.amount);
  assert.equal(fundedLink.prepaid, undefined);
  const list = await call('list_offers');
  assert.match(list.structuredContent.paid_answer, /prefilled/);
  assert.deepEqual(list.structuredContent.fixed_price_services, offer.fixed_price_services.services);
  assert.deepEqual(list.structuredContent.pay_per_call, offer.pay_per_call);
  assert.deepEqual(list.structuredContent.free_tools, offer.free_tools);
  assert.deepEqual(list.structuredContent.standing_order, offer.standing_order);
  assert.deepEqual((await call('get_offer', { id: 'standing-order' })).structuredContent, offer.standing_order);
  assert.deepEqual((await call('get_offer', { id: 'x402-check' })).structuredContent, offer.free_tools[0]);
  assert.deepEqual(list.structuredContent.evidence_brief.price, offer.evidence_brief.price);
  for (const id of ['agent-bill-audit', 'scraper-parser']) {
    const service = list.structuredContent.fixed_price_services.find((item) => item.id === id);
    assert.ok(service?.forward_to_human);
    assert.equal(new URL(service.page_url).pathname, `/${id}/`);
    assert.equal(new URL(service.pay_url).pathname, '/api/mpp/pay');
    assert.equal(new URL(service.pay_url).searchParams.get('product'), id);
    assert.deepEqual((await call('get_offer', { id })).structuredContent, service);
  }
  const listing = (await call('get_offer', { id: 'x402-listing' })).structuredContent;
  assert.equal(new URL(listing.page_url).pathname, '/listing/');
  assert.equal(new URL(listing.pay_url).pathname, '/api/mpp/listing-order');
  assert.deepEqual(listing.price, { amount_minor: 150, currency: 'USD' });
  assert.equal(listing.delivery_hours_from_brief, 24);
  assert.deepEqual((await call('get_offer', { id: 'listing-check' })).structuredContent,
    offer.pay_per_call.find(({ id }) => id === 'listing-check'));
  assert.ok(!Object.hasOwn(list.structuredContent, 'marketplace_batch'));
  assert.deepEqual((await call('get_offer', { id: 'evidence-brief' })).structuredContent, {
    id: 'evidence-brief', ...offer.evidence_brief,
  });
  assert.equal((await call('get_offer', { id: 'evidence-brief-10' })).isError, true);
  assert.equal((await call('get_offer', { id: 'missing' })).isError, true);
  assert.deepEqual((await call('get_offer', { id: 'uk-new-companies' })).structuredContent, offer.pay_per_call[0]);
  const ukCompany = offer.pay_per_call.find(({ id }) => id === 'uk-company');
  assert.deepEqual((await call('get_offer', { id: ukCompany.id })).structuredContent, ukCompany);
  const profileLink = (await call('get_uk_company_link', { number: '445790' })).structuredContent;
  assert.equal(profileLink.url, ukCompany.example_url);
  assert.equal(profileLink.prepaid.recommended, true);
  assert.equal(profileLink.prepaid.amount, ukCompany.prepaid.amount);
  assert.equal(profileLink.amount_usdc, ukCompany.alternative_payment.amount);
  assert.equal(profileLink.amount_ousd, ukCompany.payment.amount);
  assert.deepEqual(profileLink.charge_once_per, ukCompany.charge_once_per);
  assert.equal((await call('get_uk_company_link', { number: 'SC-123' })).isError, true);
  const companyLink = (await call('get_uk_new_companies_link', {
    sic: '62012,62020,63110', town: 'London,Manchester,Birmingham',
  })).structuredContent;
  assert.equal(new URL(companyLink.url).pathname, '/api/mpp/uk-new-companies');
  assert.equal(new URL(companyLink.url).searchParams.get('town'), 'birmingham,london,manchester');
  assert.equal(companyLink.amount_ousd, '0.0015');
  assert.equal(companyLink.alternative_payment, 'Base USDC x402');
  assert.equal(companyLink.amount_usdc, '0.0015');
  assert.equal(companyLink.weekly_cap.create, '/api/prepaid/weekly-cap');
  assert.equal(companyLink.weekly_cap.minimum_cap_usdc, companyLink.amount_usdc);
  assert.equal(companyLink.weekly_cap.docs_url, offer.pay_per_call.find(({ id }) => id === 'uk-new-companies').weekly_cap.docs_url);
  assert.equal(companyLink.empty_results_free, true);
  assert.equal(companyLink.prepaid.sample_requires_top_up, true);
  assert.equal(companyLink.prepaid.max_deposit_usdc, '5.000000');
  assert.match(companyLink.prepaid.deposit_quote, /5 USDC top-up in one transfer, pass \?amount=5\.00/);
  assert.equal(companyLink.prepaid.balance_policy, 'Unused balance never expires and is refunded on request to the wallet that paid.');
  assert.equal(companyLink.prepaid.recommended, true);
  assert.equal(companyLink.prepaid.refund.request, 'POST /api/prepaid/refund');
  assert.deepEqual(companyLink.prepaid.sample_once_per, ['buyer_id', 'funding_wallet']);
  const fourCodeLink = (await call('get_uk_new_companies_link', { sic: '62012,62020,63110,63120' })).structuredContent;
  assert.equal(new URL(fourCodeLink.url).searchParams.get('sic'), '62012,62020,63110,63120');
  const daily = (await call('get_uk_new_companies_link', { sic: '62012,62020', date: '2026-12-10', limit: '500' })).structuredContent;
  assert.equal(daily.price_unit, 'company_returned');
  assert.equal(new URL(daily.url).searchParams.get('date'), '2026-12-10');
  assert.equal(new URL(daily.url).searchParams.get('limit'), '500');
  assert.equal(new URL(daily.url).searchParams.has('days'), false);
  const invalidSic = await call('get_uk_new_companies_link', { sic: '62012,63111' });
  assert.equal(invalidSic.isError, true);
  assert.equal(invalidSic.structuredContent.max_sic_codes, 10);
  assert.deepEqual(invalidSic.structuredContent.invalid_sic_codes, ['63111']);
  assert.equal((await call('get_uk_new_companies_link', { sic: '62012', days: '91' })).isError, true);
  await assert.rejects(call('get_uk_new_companies_link', { sic: '62012', sample: 'true' }), /Invalid tool arguments/);
  assert.deepEqual((await call('get_offer', { id: 'us-new-businesses' })).structuredContent,
    offer.pay_per_call.find(({ id }) => id === 'us-new-businesses'));
  const usLink = (await call('get_us_new_businesses_link', { state: 'co', keyword: "O'Brien" })).structuredContent;
  assert.equal(new URL(usLink.url).pathname, '/api/mpp/us-new-businesses');
  assert.deepEqual(Object.fromEntries(new URL(usLink.url).searchParams), { state: 'CO', days: '7', keyword: "o'brien" });
  assert.equal(usLink.amount_usdc, '0.0015');
  assert.equal(usLink.empty_results_free, true);
  assert.equal(usLink.pay_in_browser, usLink.url);
  const sampleLink = (await call('get_us_new_businesses_link', { state: 'CO', sample: 'true' })).structuredContent;
  assert.equal(new URL(sampleLink.url).searchParams.get('sample'), 'true');
  assert.ok(!Object.hasOwn(sampleLink, 'pay_in_browser'));
  assert.ok(!Object.hasOwn(sampleLink, 'alternative_payment'));
  assert.equal(sampleLink.payment, 'Prepaid Bearer key');
  assert.match(sampleLink.sample_requirement, /prepaid Bearer key with a credited Base USDC top-up/);
  assert.equal((await call('get_us_new_businesses_link', { state: 'AK' })).isError, true);
  await assert.rejects(call('get_us_new_businesses_link', { sample: 'false' }), /Invalid tool arguments/);
  const brLink = (await call('get_br_new_restaurants_link', { city: 'Cotia', state: 'sp' })).structuredContent;
  assert.equal(new URL(brLink.url).pathname, '/api/mpp/br-new-restaurants');
  assert.equal(new URL(brLink.url).searchParams.get('city'), '6361');
  assert.equal(brLink.amount_usdc, '0.75');
  const brSample = (await call('get_br_new_restaurants_link', { city: 'Cotia', sample: 'true' })).structuredContent;
  assert.equal(new URL(brSample.url).searchParams.get('sample'), 'true');
  assert.equal(brSample.payment, 'free');
  assert.equal((await call('get_br_new_restaurants_link', { city: 'Sao Paulo', state: 'SP', sample: 'true' })).isError, true);
  assert.equal((await call('get_br_new_restaurants_link', { city: 'Bom Jesus' })).isError, true);
  const rivalLink = (await call('get_rival_changes_link', { week: '2026-W49', rivals: 'infinite-objects,botto' }))
    .structuredContent;
  assert.equal(rivalLink.url, 'https://phantompipe.com/api/mpp/rival-changes?week=2026-W49&rivals=botto%2Cinfinite-objects');
  assert.equal(rivalLink.amount_per_changed_field, '0.01');
  assert.equal(rivalLink.prepaid.amount_per_changed_field, '0.01');
  assert.equal((await call('get_rival_changes_link', {})).structuredContent.url,
    'https://phantompipe.com/api/mpp/rival-changes?rivals=milo%2Cbotto%2Cinfinite-objects');
  assert.equal((await call('get_rival_changes_link', { rivals: 'acme' })).isError, true);
  assert.equal((await call('get_rival_changes_link', { week: '49' })).isError, true);
  const buyerMap = offer.pay_per_call.find(({ id }) => id === 'buyer-map');
  assert.deepEqual((await call('get_offer', { id: 'buyer-map' })).structuredContent, buyerMap);
  const buyerMapLink = (await call('get_buyer_map_link', { domain: 'WWW.Cloudflare.com.', sample: 'true' })).structuredContent;
  assert.equal(buyerMapLink.url, buyerMap.example_url + '&sample=true');
  assert.equal(buyerMapLink.amount_usdc, buyerMap.alternative_payment.amount);
  assert.deepEqual(buyerMapLink.prepaid.sample_once_per, ['buyer_id', 'funding_wallet']);
  assert.equal((await call('get_buyer_map_link', { domain: 'https://cloudflare.com' })).isError, true);
  assert.equal((await call('get_rival_changes_link', { week: '2025-W53' })).isError, true);
  const walletCheck = offer.pay_per_call.find(({ id }) => id === 'wallet-check');
  assert.deepEqual((await call('get_offer', { id: 'wallet-check' })).structuredContent, walletCheck);
  const walletLink = (await call('get_wallet_check_link', { address: walletCheck.example_json_body.address.toLowerCase() })).structuredContent;
  assert.equal(walletLink.url, walletCheck.example_url);
  assert.equal(walletLink.amount_usdc, walletCheck.alternative_payment.amount);
  assert.equal((await call('get_wallet_check_link', { address: 'example.eth' })).isError, true);
  assert.equal((await call('get_wallet_check_link', { address: '0x' + '0'.repeat(40) })).isError, true);
  const payerCheck = offer.pay_per_call.find(({ id }) => id === 'payer-check');
  const payerAddress = new URL(payerCheck.example_url).searchParams.get('address');
  const payerLink = (await call('get_payer_check_link', { address: payerAddress, ua: ' Node ' })).structuredContent;
  assert.equal(payerLink.url, payerCheck.example_url + '&ua=node');
  assert.equal(payerLink.amount_usdc, payerCheck.alternative_payment.amount);
  assert.equal(payerLink.amount_ousd, payerCheck.payment.amount);
  const walletWatch = offer.pay_per_call.find(({ id }) => id === 'wallet-watch');
  assert.deepEqual((await call('get_offer', { id: 'wallet-watch' })).structuredContent, walletWatch);
  const watchLink = (await call('get_wallet_watch_link', { address: walletWatch.example_json_body.address.toLowerCase() })).structuredContent;
  assert.equal(watchLink.url, walletWatch.example_url);
  assert.equal(watchLink.prepaid.amount, walletWatch.prepaid.amount);
  assert.equal(watchLink.amount_usdc, walletWatch.alternative_payment.amount);
  assert.equal(watchLink.amount_ousd, walletWatch.payment.amount);
  assert.equal(watchLink.delivery, 'poll');
  assert.equal((await call('get_wallet_watch_link', { address: 'example.eth' })).isError, true);
  const protection = offer.pay_per_call.find(({ id }) => id === 'listing-protection');
  const params = Object.fromEntries(new URL(protection.example_url).searchParams);
  const { structuredContent: protectionLink } = await call('get_listing_protection_link', params);
  assert.equal(protectionLink.url, protection.example_url);
  assert.equal(protectionLink.amount_ousd, protection.payment.amount);
  assert.equal(protectionLink.amount_usdc, protection.alternative_payment.amount);
  assert.equal(protectionLink.delivery, 'poll');
  assert.equal((await call('get_listing_protection_link', { ...params, url: 'https://127.0.0.1/api' })).isError, true);
  const tokenCheck = offer.pay_per_call.find(({ id }) => id === 'token-check');
  assert.deepEqual((await call('get_offer', { id: 'token-check' })).structuredContent, tokenCheck);
  const tokenLink = (await call('get_token_check_link', { address: tokenCheck.example_json_body.address.toLowerCase() })).structuredContent;
  assert.equal(tokenLink.url, tokenCheck.example_url);
  assert.equal(tokenLink.amount_usdc, tokenCheck.alternative_payment.amount);
  assert.equal(tokenLink.amount_ousd, tokenCheck.payment.amount);
  assert.equal(tokenLink.prepaid.recommended, true);
  assert.equal((await call('get_token_check_link', { address: '0x' + '0'.repeat(40) })).isError, true);
  const baseGas = offer.pay_per_call.find(({ id }) => id === 'base-gas');
  assert.deepEqual((await call('get_offer', { id: 'base-gas' })).structuredContent, baseGas);
  const gasLink = (await call('get_base_gas_link', {})).structuredContent;
  assert.equal(gasLink.url, baseGas.example_url);
  assert.equal(gasLink.docs_example_url, baseGas.docs_example_url);
  assert.deepEqual(gasLink.prepaid, baseGas.prepaid);
  assert.equal(gasLink.amount_usdc, baseGas.alternative_payment.amount);
  assert.equal(gasLink.amount_ousd, baseGas.payment.amount);
  assert.deepEqual(gasLink.charge_once_per, baseGas.charge_once_per);
  await assert.rejects(call('get_base_gas_link', { snapshot: 'latest' }), { code: -32602 });
  const chainTip = offer.pay_per_call.find(({ id }) => id === 'chain-tip');
  const tipLink = (await call('get_chain_tip_link', {})).structuredContent;
  assert.equal(tipLink.url, chainTip.url);
  assert.equal(tipLink.docs_example_url, chainTip.docs_example_url);
  assert.equal(tipLink.amount_usdc, chainTip.alternative_payment.amount);
  assert.equal(tipLink.amount_ousd, chainTip.payment.amount);
  const curve = offer.pay_per_call.find(({ id }) => id === 'treasury-curve');
  const curveLink = (await call('get_treasury_curve_link', {})).structuredContent;
  assert.equal(curveLink.url, curve.url);
  assert.equal(curveLink.docs_example_url, curve.docs_example_url);
  assert.equal(curveLink.amount_usdc, curve.alternative_payment.amount);
  assert.equal(curveLink.amount_ousd, curve.payment.amount);
  const optech = offer.pay_per_call.find(({ id }) => id === 'bitcoin-optech');
  const optechLink = (await call('get_bitcoin_optech_link', {})).structuredContent;
  assert.equal(optechLink.url, optech.url);
  assert.equal(optechLink.amount_usdc, optech.alternative_payment.amount);
  assert.equal(optechLink.amount_ousd, optech.payment.amount);
  assert.equal(optechLink.prepaid, undefined);
  await assert.rejects(call('get_bitcoin_optech_link', { limit: 2 }), { code: -32602 });
  const csvOffer = offer.pay_per_call.find(({ id }) => id === 'csv-clean');
  const csvLink = (await call('get_csv_clean_link', {})).structuredContent;
  assert.equal(csvLink.url, csvOffer.url);
  assert.equal(csvLink.method, csvOffer.method);
  assert.equal(csvLink.amount_usdc, csvOffer.alternative_payment.amount);
  assert.equal(csvLink.amount_ousd, csvOffer.payment.amount);
  assert.equal(csvLink.prepaid.amount, csvOffer.prepaid.amount);
  assert.deepEqual(csvLink.example_input, csvOffer.example_json_body);
  await assert.rejects(call('get_csv_clean_link', { csv: 'id\n1' }), { code: -32602 });
  assert.equal(tipLink.prepaid, undefined);
  await assert.rejects(call('get_chain_tip_link', { chain: 'base' }), { code: -32602 });
  const emailCheck = offer.pay_per_call.find(({ id }) => id === 'email-check');
  assert.deepEqual((await call('get_offer', { id: 'email-check' })).structuredContent, emailCheck);
  const emailLink = (await call('get_email_check_link', { email: emailCheck.example_json_body.email.toUpperCase() })).structuredContent;
  assert.equal(emailLink.url, emailCheck.example_url);
  assert.equal(emailLink.prepaid.amount, emailCheck.prepaid.amount);
  assert.equal(emailLink.amount_usdc, emailCheck.alternative_payment.amount);
  assert.equal(emailLink.amount_ousd, emailCheck.payment.amount);
  assert.deepEqual(emailLink.charge_once_per, emailCheck.charge_once_per);
  assert.equal((await call('get_email_check_link', { email: 'invalid' })).isError, true);
  const domainCheck = offer.pay_per_call.find(({ id }) => id === 'domain-check');
  assert.deepEqual((await call('get_offer', { id: 'domain-check' })).structuredContent, domainCheck);
  const domainLink = (await call('get_domain_check_link', { domain: 'EXAMPLE.COM.' })).structuredContent;
  assert.equal(domainLink.url, domainCheck.example_url);
  assert.equal(domainLink.amount_usdc, domainCheck.alternative_payment.amount);
  assert.equal(domainLink.amount_ousd, domainCheck.payment.amount);
  assert.equal(domainLink.prepaid.recommended, true);
  assert.deepEqual(domainLink.charge_once_per, domainCheck.charge_once_per);
  assert.equal((await call('get_domain_check_link', { domain: 'https://example.com' })).isError, true);
  const companyCard = offer.pay_per_call.find(({ id }) => id === 'company-card');
  const cardLink = (await call('get_company_card_link', { domain: 'APPLE.COM.' })).structuredContent;
  assert.equal(cardLink.url, companyCard.example_url);
  assert.equal(cardLink.amount_usdc, companyCard.alternative_payment.amount);
  assert.equal(cardLink.amount_ousd, companyCard.payment.amount);
  assert.equal((await call('get_company_card_link', { domain: '127.0.0.1' })).isError, true);
  const packageCheck = offer.pay_per_call.find(({ id }) => id === 'package-check');
  assert.deepEqual((await call('get_offer', { id: 'package-check' })).structuredContent, packageCheck);
  const packageLink = (await call('get_package_check_link', { ecosystem: 'NPM', name: ' lodash ', version: 'v4.17.20' })).structuredContent;
  assert.equal(packageLink.url, packageCheck.example_url);
  assert.equal(packageLink.amount_usdc, packageCheck.alternative_payment.amount);
  assert.equal(packageLink.amount_ousd, packageCheck.payment.amount);
  assert.deepEqual(packageLink.charge_once_per, packageCheck.charge_once_per);
  const legacyLink = (await call('get_package_check_link', { ecosystem: 'npm', name: ' JSONStream ', version: '1.3.5' })).structuredContent;
  assert.equal(new URL(legacyLink.url).searchParams.get('name'), 'JSONStream');
  assert.equal((await call('get_package_check_link', { ecosystem: 'npm', name: 'lodash', version: '^4.17.20' })).isError, true);
  const nameLookup = offer.pay_per_call.find(({ id }) => id === 'name-lookup');
  assert.deepEqual((await call('get_offer', { id: 'name-lookup' })).structuredContent, nameLookup);
  const nameLink = (await call('get_name_lookup_link', { name: 'Jesse.Base.eth' })).structuredContent;
  assert.equal(nameLink.url, nameLookup.example_url);
  assert.equal(nameLink.amount_usdc, nameLookup.alternative_payment.amount);
  assert.deepEqual(nameLink.charge_once_per, nameLookup.charge_once_per);
  const addressLink = (await call('get_name_lookup_link', { address: '0x2211d1d0020daea8039e46cf1367962070d77da9' })).structuredContent;
  assert.equal(addressLink.url, nameLookup.url + '?address=0x2211d1D0020DAEA8039E46Cf1367962070d77DA9');
  assert.equal((await call('get_name_lookup_link', { name: 'not a name' })).isError, true);
  assert.equal((await call('get_name_lookup_link', { name: 'vitalik.eth', address: '0x2211d1d0020daea8039e46cf1367962070d77da9' })).isError, true);
  const secFilings = offer.pay_per_call.find(({ id }) => id === 'sec-filings');
  assert.deepEqual((await call('get_offer', { id: 'sec-filings' })).structuredContent, secFilings);
  const secLink = (await call('get_sec_filings_link', { ticker: 'aapl' })).structuredContent;
  assert.equal(secLink.url, secFilings.example_url);
  assert.equal(secLink.prepaid.amount, secFilings.prepaid.amount);
  assert.deepEqual(secLink.charge_once_per, secFilings.charge_once_per);
  const filtered = (await call('get_sec_filings_link', { cik: '320193', forms: '8-k, 10-k, 8-K' })).structuredContent;
  assert.equal(filtered.url, secFilings.url + '?cik=0000320193&forms=10-K%2C8-K');
  assert.equal((await call('get_sec_filings_link', { ticker: 'AAPL', cik: '320193' })).isError, true);
  const sanctions = offer.pay_per_call.find(({ id }) => id === 'sanctions-check');
  assert.deepEqual((await call('get_offer', { id: sanctions.id })).structuredContent, sanctions);
  const sanctionsLink = (await call('get_sanctions_check_link', sanctions.example_json_body)).structuredContent;
  assert.equal(sanctionsLink.url, sanctions.example_url);
  assert.equal(sanctionsLink.prepaid.amount, sanctions.prepaid.amount);
  assert.match(sanctionsLink.notice, /publication date, not a compliance determination/);
  const namedSanctions = await call('get_sanctions_check_link', { name: 'Example Party' });
  assert.equal(new URL(namedSanctions.structuredContent.url).searchParams.get('name'), 'example party');
  assert.equal((await call('get_sanctions_check_link', { ...sanctions.example_json_body, name: 'Example Party' })).isError, true);
  const counterparty = offer.pay_per_call.find(({ id }) => id === 'counterparty-check');
  assert.deepEqual((await call('get_offer', { id: counterparty.id })).structuredContent, counterparty);
  const counterpartyLink = (await call('get_counterparty_check_link', counterparty.example_json_body)).structuredContent;
  assert.equal(counterpartyLink.url, counterparty.example_url);
  assert.equal(counterpartyLink.prepaid.amount, counterparty.prepaid.amount);
  assert.equal(counterpartyLink.amount_usdc, counterparty.alternative_payment.amount);
  assert.equal(counterpartyLink.amount_ousd, counterparty.payment.amount);
  assert.deepEqual(counterpartyLink.charge_once_per, counterparty.charge_once_per);
  assert.match(counterpartyLink.notice, /publication date, not a compliance determination/);
  assert.equal((await call('get_counterparty_check_link', { address: 'not-an-address' })).isError, true);
  assert.equal((await call('get_counterparty_check_link', { address: '0x0000000000000000000000000000000000000000' })).isError, true);
  const webRead = offer.pay_per_call.find(({ id }) => id === 'web-read');
  assert.deepEqual((await call('get_offer', { id: 'web-read' })).structuredContent, webRead);
  const webReadLink = (await call('get_web_read_link', { url: 'https://example.com' })).structuredContent;
  assert.equal(webReadLink.url, webRead.example_url);
  assert.equal(webReadLink.prepaid.amount, webRead.prepaid.amount);
  assert.deepEqual(webReadLink.charge_once_per, webRead.charge_once_per);
  assert.equal((await call('get_web_read_link', { url: 'http://127.0.0.1/secret' })).isError, true);
  assert.equal((await call('get_web_read_link', { url: 'file:///etc/passwd' })).isError, true);
  const fxRate = offer.pay_per_call.find(({ id }) => id === 'fx-rate');
  assert.deepEqual((await call('get_offer', { id: 'fx-rate' })).structuredContent, fxRate);
  const fxLink = (await call('get_fx_rate_link', { base: 'eur', quote: 'usd', amount: '100.00', date: '2025-01-05' })).structuredContent;
  assert.equal(fxLink.url, fxRate.example_url);
  assert.equal(fxLink.prepaid.amount, fxRate.prepaid.amount);
  assert.equal(fxLink.amount_usdc, fxRate.alternative_payment.amount);
  assert.equal(fxLink.amount_ousd, fxRate.payment.amount);
  assert.match(fxLink.paid_answer, /Paid answers include next:/);
  assert.deepEqual(fxLink.charge_once_per, fxRate.charge_once_per);
  const fxLatest = (await call('get_fx_rate_link', {})).structuredContent;
  assert.equal(fxLatest.url, fxRate.url);
  assert.equal(fxLatest.amount_usdc, fxLink.amount_usdc);
  assert.equal((await call('get_fx_rate_link', { base: 'BTC', quote: 'USD', amount: '100' })).isError, true);
  const ipLookup = offer.pay_per_call.find(({ id }) => id === 'ip-lookup');
  assert.deepEqual((await call('get_offer', { id: 'ip-lookup' })).structuredContent, ipLookup);
  const ipLink = (await call('get_ip_lookup_link', { ip: '::FFFF:8.8.8.8' })).structuredContent;
  assert.equal(ipLink.url, ipLookup.example_url);
  assert.equal(ipLink.amount_usdc, ipLookup.alternative_payment.amount);
  assert.equal(ipLink.amount_ousd, ipLookup.payment.amount);
  assert.deepEqual(ipLink.charge_once_per, ipLookup.charge_once_per);
  assert.match(ipLink.paid_answer, /Paid answers include next:/);
  assert.equal((await call('get_ip_lookup_link', { ip: '127.0.0.1' })).isError, true);

  const weather = offer.pay_per_call.find(({ id }) => id === 'weather');
  assert.deepEqual((await call('get_offer', { id: 'weather' })).structuredContent, weather);
  const weatherLink = (await call('get_weather_link', { city: 'Oslo', country: 'no' })).structuredContent;
  assert.equal(weatherLink.url, weather.example_url);
  assert.equal(weatherLink.amount_usdc, weather.alternative_payment.amount);
  assert.equal(weatherLink.amount_ousd, weather.payment.amount);
  assert.deepEqual(weatherLink.charge_once_per, weather.charge_once_per);
  assert.equal((await call('get_weather_link', { city: 'Oslo', lat: '59' })).isError, true);
  const links = (await call('get_quote_payment_links', { signed_quote_token: 'token+/=' })).structuredContent;
  assert.equal(links.card_url, origin + '/q/token%2B%2F%3D');
  assert.equal(new URL(links.mpp_url).searchParams.get('quote'), 'token+/=');
  assert.deepEqual(Object.keys(links).sort(), ['card_url', 'mpp_url']);
  assert.equal(forwarded.length, 0);

  const args = { name: 'Test Buyer', email: 'buyer@example.com', service: 'pipeline-research', brief: 'Please send the three free sample rows.' };
  const invalid = await call('submit_brief', { ...args, email: 'invalid' });
  assert.equal(invalid.isError, true);
  assert.equal(invalid.structuredContent.http_status, 400);
  const submitted = (await call('submit_brief', args)).structuredContent;
  assert.equal(submitted.status, 'received');
  assert.equal(forwarded.length, 1);
  assert.equal(forwarded[0].get('brief'), args.brief + '\n\nQuote request ID: ' + submitted.request_id);
  assert.deepEqual((await call('get_quote_request_status', { request_id: submitted.request_id })).structuredContent, submitted);
  const missing = await call('get_quote_request_status', { request_id: crypto.randomUUID() });
  assert.equal(missing.isError, true);
  assert.equal(missing.structuredContent.http_status, 404);

  const withFormName = await call('submit_brief', { ...args, 'form-name': 'not-the-intake-form' });
  assert.equal(withFormName.structuredContent.status, 'received');
  assert.equal(forwarded.length, 2);
  assert.deepEqual(forwarded[1].getAll('form-name'), ['quote']);
});

test('the public MCP quickstart discovers tools and reads an offer without submitting anything', async () => {
  const docs = await readFile(new URL('../public/docs/index.html', import.meta.url), 'utf8');
  const messages = [...docs.matchAll(/^(?: {2}-d|mcp_post) '(\{"jsonrpc":.*\})'/gm)]
    .map(([, body]) => JSON.parse(body));
  assert.deepEqual(messages.map(({ method }) => method), [
    'initialize', 'notifications/initialized', 'tools/list', 'tools/call', 'tools/call', 'tools/call',
  ]);
  assert.deepEqual(messages.slice(3).map(({ params }) => params.name), ['list_offers', 'get_offer', 'get_rival_changes_link']);

  const fetch = workerFetch();
  const post = (message, version) => fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...(version && { 'MCP-Protocol-Version': version }),
    },
    body: JSON.stringify(message),
  });
  const init = await (await post(messages[0])).json();
  const { protocolVersion } = init.result;
  assert.ok(docs.includes(`MCP_PROTOCOL_VERSION=${protocolVersion}`));
  assert.equal((await post(messages[1], protocolVersion)).status, 202);
  const tools = (await (await post(messages[2], protocolVersion)).json()).result.tools;
  assert.ok(tools.some(({ name }) => name === 'get_offer'));
  const catalogResult = (await (await post(messages[3], protocolVersion)).json()).result.structuredContent;
  const offerResult = (await (await post(messages[4], protocolVersion)).json()).result.structuredContent;
  assert.deepEqual(offerResult, catalogResult.pay_per_call.find(({ id }) => id === 'uk-new-companies'));
  const rivalLink = (await (await post(messages[5], protocolVersion)).json()).result.structuredContent;
  assert.equal(new URL(rivalLink.url).searchParams.get('rivals'), 'botto,infinite-objects');
});

test('MCP enforces transport and JSON-RPC rules without executing notifications', async () => {
  const fetch = workerFetch();
  const post = (body, headers) => fetch(endpoint, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers }, body,
  });
  const send = (method, params, id = 1) => post(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
  const get = await fetch(endpoint, { headers: { Accept: 'text/event-stream' } });
  assert.equal(get.status, 405);
  assert.equal(get.headers.get('Allow'), 'POST');
  assert.equal((await post('{}', { Origin: 'https://example.com' })).status, 403);
  assert.equal((await post('{}', { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await post('{}', { Accept: 'text/event-stream' })).status, 406);
  assert.equal((await post('{}', { 'MCP-Protocol-Version': '2030-01-01' })).status, 400);
  const malformed = await post('{');
  assert.equal(malformed.status, 400);
  assert.equal((await malformed.json()).error.code, -32700);
  assert.equal((await post('[' + ' '.repeat(65536) + ']')).status, 413);
  assert.equal((await (await post('[]')).json()).error.code, -32600);
  assert.equal((await (await send('unknown')).json()).error.code, -32601);
  assert.equal((await (await send('tools/call', { name: 'get_offer', arguments: { id: 'a', extra: 'b' } })).json()).error.code, -32602);

  const init = (protocolVersion) => send('initialize', { protocolVersion, capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  assert.equal((await (await init('2025-03-26')).json()).result.protocolVersion, '2025-03-26');
  assert.equal((await (await init('unknown')).json()).result.protocolVersion, '2025-11-25');
  const notice = await post(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }));
  assert.equal(notice.status, 202);
  assert.equal(await notice.text(), '');
  assert.equal((await post(JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} }))).status, 202);
});

test('MCP 2025-03-26 batches return only request responses and reject empty batches', async () => {
  const fetch = workerFetch();
  const notification = { jsonrpc: '2.0', method: 'notifications/initialized' };
  const request = { jsonrpc: '2.0', id: 1, method: 'ping' };
  const call = { jsonrpc: '2.0', id: 'offer', method: 'tools/call', params: { name: 'get_offer', arguments: { id: 'evidence-brief' } } };
  const post = (entries, version = '2025-03-26') => fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'MCP-Protocol-Version': version },
    body: JSON.stringify(entries),
  });
  const response = await post([notification, request, call, null]);
  assert.equal(response.status, 200);
  const [ping, offer, invalid, ...extra] = await response.json();
  assert.deepEqual(ping, { jsonrpc: '2.0', id: 1, result: {} });
  assert.equal(offer.id, 'offer');
  assert.equal(offer.result.structuredContent.id, 'evidence-brief');
  assert.equal(invalid.id, null);
  assert.equal(invalid.error.code, -32600);
  assert.deepEqual(extra, []);

  const onlyNotifications = await post([notification, notification]);
  assert.equal(onlyNotifications.status, 202);
  assert.equal(await onlyNotifications.text(), '');
  for (const [entries, version] of [[[], '2025-03-26'], [[request], '2025-06-18'], [[request], '2025-11-25']]) {
    const rejected = await post(entries, version);
    assert.equal(rejected.status, 400);
    assert.equal((await rejected.json()).error.code, -32600);
  }
});

test('MCP GET describes the endpoint to browsers and JSON clients but declines event streams', async () => {
  const fetch = workerFetch();
  const docs = '/docs/#mcp';
  const serverCard = '/.well-known/mcp.json';
  for (const accept of [undefined, 'application/json, text/event-stream;q=0']) {
    const response = await fetch(endpoint, accept ? { headers: { Accept: accept } } : undefined);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('Content-Type'), /^application\/json/);
    assert.equal(response.headers.get('Vary'), 'Accept');
    const body = await response.json();
    assert.equal(body.docs, docs);
    assert.equal(body.server_card, serverCard);
    assert.equal(body.server_manifest, '/server.json');
    assert.equal(body.version, '1.0.10');
    assert.match(body.description, /start_prism_trip.*free fictional Prism Retreat or Prism Bar/);
    assert.match(body.description, /take_prism_trip.*preview/);
  }
  const browser = await fetch(endpoint, { headers: { Accept: 'text/html,application/xhtml+xml,*/*;q=0.8' } });
  assert.equal(browser.status, 200);
  assert.match(browser.headers.get('Content-Type'), /^text\/html/);
  const html = await browser.text();
  for (const url of [docs, serverCard, '/server.json']) assert.ok(html.includes(`href="${url}"`));
  assert.match(html, /start_prism_trip.*free fictional Prism Retreat or Prism Bar/);

  const sse = await fetch(endpoint, { headers: { Accept: 'application/json, text/event-stream' } });
  assert.equal(sse.status, 405);
  assert.equal(sse.headers.get('Allow'), 'POST');
  assert.equal(sse.headers.get('Vary'), 'Accept');
});
