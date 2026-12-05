import { zeroAddress } from 'viem';
import { nameLookupDiscovery, runNameLookup } from './name-lookup.mjs';
import { nextLinksSchema } from './next-routes.mjs';
import { chargeForResult, failure } from './pay-per-call.mjs';
import { baseNetwork, basePayTo, baseUsdc } from './pay-per-call-x402.mjs';
import { runSanctionsCheck, sanctionsCheckDiscovery, sanctionsNotice } from './sanctions-check.mjs';
import { logSanctionsError, safeSanctionsSourceError, sanctionsSources } from './sanctions-sources.mjs';
import { readAddress, runWalletCheck, walletCheckDiscovery } from './wallet-check.mjs';

export const counterpartyCheckPath = '/api/mpp/counterparty-check';
export const counterpartyCheckDocs = 'https://phantompipe.com/docs/#counterparty-check';
export const counterpartyCheckPrice = '0.004';
export const counterpartyCheckExample = baseUsdc;

const source = 'Base mainnet public chain state, Ethereum and Base ENS/Basename contract state, OFAC SDN and FCDO UK Sanctions List';
const description = 'Base counterparty check bundle: wallet state, ERC-8004, Basename/ENS reverse lookup, and OFAC/UK sanctions check with one summary. ' + sanctionsNotice;
const retryAfter = '60';
const noListDates = { ofac_sdn: null, uk_sanctions_list: null };
const gaps = [
  'First funder, transaction history and wallet ownership verification are not included.',
  'ERC-8004 reports current agent NFT ownership, not agent reputation, safety or operating status.',
  'Only verified primary ENS and Basename reverse records are included; offchain (CCIP-Read) names are unresolved.',
  sanctionsNotice,
];
export const counterpartySources = {
  base_chain: { name: 'Base mainnet public chain state', license: 'Public onchain state' },
  ens_and_basenames: { name: 'Ethereum and Base mainnet public ENS and Basename contract state', license: 'Public onchain state' },
  ofac_sdn: sanctionsSources.ofac_sdn,
  uk_sanctions_list: sanctionsSources.uk_sanctions_list,
};

const addressPattern = /^0x[0-9a-fA-F]{40}$/;
const addressSchema = {
  type: 'string', pattern: addressPattern.source, not: { const: zeroAddress },
  description: 'A nonzero Base wallet or contract address.',
};
const inputSchema = {
  type: 'object', required: ['address'], additionalProperties: false,
  properties: { address: addressSchema },
};
const decimal = { type: 'string', pattern: '^[0-9]+(\\.[0-9]+)?$' };
const nullable = (schema) => ({ anyOf: [schema, { type: 'null' }] });
const date = { type: 'string', format: 'date' };

function subResultSchema(discovery) {
  const { amount_usd: _amount, next: _next, ...subProps } = discovery.outputSchema.properties;
  return {
    type: 'object',
    required: Object.keys(subProps),
    properties: subProps,
  };
}

function stripAmount({ amount_usd: _amount, ...rest }) {
  return rest;
}

const summaryProperties = {
  address: addressSchema,
  account_type: { type: 'string', enum: ['contract', 'eoa'] },
  is_contract: { type: 'boolean' },
  has_activity: { type: 'boolean' },
  eth_balance: decimal,
  usdc_balance: decimal,
  erc8004_registered: { type: 'boolean' },
  primary_name: nullable({ type: 'string' }),
  ens_primary_name: nullable({ type: 'string' }),
  basename_primary_name: nullable({ type: 'string' }),
  sanctions_list_match: { type: 'boolean' },
  sanctions_match_count: { type: 'integer', minimum: 0 },
  sanctions_list_dates: { type: 'object', required: Object.keys(sanctionsSources),
    properties: { ofac_sdn: date, uk_sanctions_list: date } },
  sanctions_notice: { const: sanctionsNotice },
};

const properties = {
  notice: { const: sanctionsNotice },
  gaps: { type: 'array', items: { type: 'string' } },
  address: addressSchema,
  chain: { const: baseNetwork },
  summary: { type: 'object', required: Object.keys(summaryProperties), properties: summaryProperties },
  wallet_check: subResultSchema(walletCheckDiscovery),
  name_lookup: subResultSchema(nameLookupDiscovery),
  sanctions_check: subResultSchema(sanctionsCheckDiscovery),
  list_dates: { type: 'object', required: Object.keys(sanctionsSources),
    properties: { ofac_sdn: date, uk_sanctions_list: date } },
  sources: {
    type: 'object',
    required: Object.keys(counterpartySources),
    properties: {
      base_chain: { const: counterpartySources.base_chain },
      ens_and_basenames: { const: counterpartySources.ens_and_basenames },
      ofac_sdn: { const: counterpartySources.ofac_sdn },
      uk_sanctions_list: { const: counterpartySources.uk_sanctions_list },
    },
  },
  data_source: { const: source },
  source_date: { type: 'string', format: 'date-time' },
  source_retrieved_at: { type: 'string', format: 'date-time' },
  snapshot_date: date,
  amount_usd: { const: counterpartyCheckPrice },
};

const exampleWallet = stripAmount(walletCheckDiscovery.outputExample);
const exampleName = {
  gaps: nameLookupDiscovery.outputExample.gaps,
  query_type: 'address',
  query: counterpartyCheckExample,
  resolved: false,
  unresolved_reason: 'no_verified_primary_name',
  address: counterpartyCheckExample,
  name_type: null,
  resolver: null,
  ens_primary_name: null,
  basename_primary_name: null,
  chains: [
    { chain: 'eip155:1', block_number: 21_000_000, source_date: '2026-01-01T12:00:00.000Z' },
    { chain: baseNetwork, block_number: 39_000_000, source_date: '2026-01-01T12:00:00.000Z' },
  ],
  source_date: '2026-01-01T12:00:00.000Z',
  source_retrieved_at: '2026-01-01T12:03:00.000Z',
  snapshot_date: '2026-01-01',
  data_source: nameLookupDiscovery.outputExample.data_source,
};
const exampleSanctions = stripAmount(sanctionsCheckDiscovery.outputExample);

export const counterpartyCheckDiscovery = {
  queryParams: { address: counterpartyCheckExample },
  querySchema: inputSchema,
  outputSchema: { type: 'object', required: Object.keys(properties), properties: { ...properties, next: nextLinksSchema } },
  outputExample: {
    notice: sanctionsNotice,
    gaps,
    address: counterpartyCheckExample,
    chain: baseNetwork,
    summary: {
      address: counterpartyCheckExample,
      account_type: 'contract',
      is_contract: true,
      has_activity: true,
      eth_balance: '0',
      usdc_balance: '0',
      erc8004_registered: false,
      primary_name: null,
      ens_primary_name: null,
      basename_primary_name: null,
      sanctions_list_match: false,
      sanctions_match_count: 0,
      sanctions_list_dates: exampleSanctions.list_dates,
      sanctions_notice: sanctionsNotice,
    },
    wallet_check: exampleWallet,
    name_lookup: exampleName,
    sanctions_check: exampleSanctions,
    list_dates: exampleSanctions.list_dates,
    sources: counterpartySources,
    data_source: source,
    source_date: '2026-01-01T12:00:00.000Z',
    source_retrieved_at: '2026-01-01T12:03:00.000Z',
    snapshot_date: '2026-01-01',
    amount_usd: counterpartyCheckPrice,
  },
};

const terms = {
  amount: counterpartyCheckPrice,
  description,
  docsUrl: counterpartyCheckDocs,
  source,
  discovery: counterpartyCheckDiscovery,
};
const fail = (error, status, headers) => failure(error, status, null, headers, source);
const unavailable = (sourceError) => fail({
  message: 'source_unavailable',
  details: { charged: false, retry_after_seconds: Number(retryAfter), ...(sourceError && { source_error: sourceError }) },
}, 503, { 'Retry-After': retryAfter });

async function labelResponse(response, listDates) {
  if (response.ok) return response;
  const body = await response.json();
  const headers = new Headers(response.headers);
  headers.delete('Content-Length');
  return new Response(JSON.stringify({ ...body, notice: sanctionsNotice, list_dates: listDates, sources: counterpartySources }), {
    status: response.status, headers,
  });
}

export async function handleCounterpartyCheck(request, env) {
  let listDates = noListDates;
  async function prepare() {
    if (!['GET', 'POST'].includes(request.method)) return fail('method_not_allowed', 405, { Allow: 'GET, POST' });
    let address;
    try { address = await readAddress(request, { allowPostQuery: true }); }
    catch (error) { return fail(error.message, 400); }
    const paymentEnv = { ...env, MPP_PAY_TO: basePayTo };
    if (address === null) {
      return chargeForResult(request, paymentEnv, {
        ...terms,
        scope: counterpartyCheckPath + ':discovery',
        discoveryOnly: {
          error: 'address_required',
          hint: 'Discovery only. Supply a Base address without credentials to get a payable challenge.',
        },
      });
    }
    const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
    try {
      if (!(await env.UK_COMPANY_LOOKUPS.limit({ key: 'counterparty-check:' + ip })).success) {
        return fail('counterparty_check_rate_limited', 429, { 'Retry-After': '60' });
      }
    } catch {
      return unavailable();
    }
    return chargeForResult(request, paymentEnv, {
      ...terms,
      scope: counterpartyCheckPath + ':' + address,
      free: false,
      result: async () => {
        try {
          const [walletRaw, nameRaw, sanctionsRaw] = await Promise.all([
            runWalletCheck(env, address),
            runNameLookup(env, { type: 'address', query: address }),
            runSanctionsCheck(env, { address: address.toLowerCase() }),
          ]);
          const walletCheck = stripAmount(walletRaw);
          const nameLookup = stripAmount(nameRaw);
          const sanctionsCheck = stripAmount(sanctionsRaw);
          listDates = sanctionsCheck.list_dates;
          const retrievedAt = new Date().toISOString();
          const sourceDate = [walletCheck.source_date, nameLookup.source_date].sort()[0];
          const primaryName = nameLookup.basename_primary_name ?? nameLookup.ens_primary_name ?? null;
          return {
            notice: sanctionsNotice,
            gaps,
            address,
            chain: baseNetwork,
            summary: {
              address,
              account_type: walletCheck.is_contract ? 'contract' : 'eoa',
              is_contract: walletCheck.is_contract,
              has_activity: walletCheck.nonce > 0 || walletCheck.eth_balance !== '0' || walletCheck.usdc_balance !== '0',
              eth_balance: walletCheck.eth_balance,
              usdc_balance: walletCheck.usdc_balance,
              erc8004_registered: walletCheck.erc8004_registered,
              primary_name: primaryName,
              ens_primary_name: nameLookup.ens_primary_name,
              basename_primary_name: nameLookup.basename_primary_name,
              sanctions_list_match: sanctionsCheck.match,
              sanctions_match_count: sanctionsCheck.matches.length,
              sanctions_list_dates: sanctionsCheck.list_dates,
              sanctions_notice: sanctionsNotice,
            },
            wallet_check: walletCheck,
            name_lookup: nameLookup,
            sanctions_check: sanctionsCheck,
            list_dates: sanctionsCheck.list_dates,
            sources: counterpartySources,
            data_source: source,
            source_date: sourceDate,
            source_retrieved_at: retrievedAt,
            snapshot_date: retrievedAt.slice(0, 10),
            amount_usd: counterpartyCheckPrice,
          };
        } catch (error) {
          if (error?.sourceError !== undefined) return unavailable(safeSanctionsSourceError(error.sourceError));
          logSanctionsError('counterparty_check_failed', error);
          return unavailable();
        }
      },
    });
  }
  const response = await prepare();
  if (request.method === 'HEAD') {
    const headers = new Headers(response.headers);
    headers.set('X-Sanctions-Notice', sanctionsNotice.replace('’', "'"));
    return new Response(null, { status: response.status, headers });
  }
  return labelResponse(response, listDates);
}
