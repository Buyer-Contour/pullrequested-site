import { zeroAddress } from 'viem';
import { runNameLookup } from './name-lookup.mjs';
import { nextLinksSchema } from './next-routes.mjs';
import { chargeForResult, failure, logRouteHealthFailure } from './pay-per-call.mjs';
import { baseNetwork, basePayTo, baseUsdc } from './pay-per-call-x402.mjs';
import { runSanctionsCheck, sanctionsNotice } from './sanctions-check.mjs';
import { logSanctionsError, safeSanctionsSourceError, sanctionsSources } from './sanctions-sources.mjs';
import { readAddress, runWalletCheck } from './wallet-check.mjs';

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
const date = { type: 'string', format: 'date' };

function stripAmount({ amount_usd: _amount, ...rest }) {
  return rest;
}

const listDatesSchema = {
  type: 'object',
  required: Object.keys(sanctionsSources),
  properties: { ofac_sdn: date, uk_sanctions_list: date },
};

const summaryRequired = [
  'address', 'account_type', 'is_contract', 'has_activity', 'eth_balance', 'usdc_balance',
  'erc8004_registered', 'primary_name', 'ens_primary_name', 'basename_primary_name',
  'sanctions_list_match', 'sanctions_match_count', 'sanctions_list_dates', 'sanctions_notice',
];

const properties = {
  notice: { const: sanctionsNotice },
  gaps: { type: 'array', items: { type: 'string' } },
  address: { type: 'string' },
  chain: { const: baseNetwork },
  summary: { type: 'object', required: summaryRequired },
  wallet_check: { type: 'object', required: ['address', 'is_contract', 'eth_balance', 'usdc_balance', 'erc8004_registered'] },
  name_lookup: { type: 'object', required: ['query', 'resolved', 'ens_primary_name', 'basename_primary_name'] },
  sanctions_check: { type: 'object', required: ['notice', 'match', 'list_dates', 'matches'] },
  list_dates: listDatesSchema,
  sources: { type: 'object', required: Object.keys(counterpartySources) },
  data_source: { type: 'string' },
  source_date: { type: 'string', format: 'date-time' },
  source_retrieved_at: { type: 'string', format: 'date-time' },
  snapshot_date: date,
  amount_usd: { const: counterpartyCheckPrice },
};

const exampleListDates = { ofac_sdn: '2026-01-01', uk_sanctions_list: '2026-01-01' };
const exampleSources = {
  base_chain: 'Base mainnet public RPC',
  ens_and_basenames: 'Ethereum & Base ENS/Basename contracts',
  ofac_sdn: 'OFAC SDN (public domain)',
  uk_sanctions_list: 'FCDO UK Sanctions List (OGL v3.0)',
};

export const counterpartyCheckDiscovery = {
  queryParams: { address: counterpartyCheckExample },
  querySchema: inputSchema,
  outputSchema: { type: 'object', required: Object.keys(properties), properties: { ...properties, next: nextLinksSchema } },
  outputExample: {
    notice: sanctionsNotice,
    gaps: [gaps[0]],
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
      sanctions_list_dates: exampleListDates,
      sanctions_notice: sanctionsNotice,
    },
    wallet_check: {
      address: counterpartyCheckExample,
      is_contract: true,
      eth_balance: '0',
      usdc_balance: '0',
      erc8004_registered: false,
    },
    name_lookup: {
      query: counterpartyCheckExample,
      resolved: false,
      ens_primary_name: null,
      basename_primary_name: null,
    },
    sanctions_check: {
      notice: sanctionsNotice,
      match: false,
      list_dates: exampleListDates,
      matches: [],
    },
    list_dates: exampleListDates,
    sources: exampleSources,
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
    return chargeForResult(request, paymentEnv, {
      ...terms,
      scope: counterpartyCheckPath + ':' + address,
      free: false,
      checkLookup: async () => {
        try {
          if (!(await env.UK_COMPANY_LOOKUPS.limit({ key: 'counterparty-check:' + ip })).success) {
            return fail('counterparty_check_rate_limited', 429, { 'Retry-After': '60' });
          }
        } catch {
          return unavailable();
        }
      },
      result: async () => {
        try {
          const [[walletRaw, nameRaw], sanctionsRaw] = await Promise.all([
            (async () => {
              const wallet = await runWalletCheck(env, address,
                (error) => logRouteHealthFailure(request, 'counterparty-check:wallet-rpc', error));
              const name = await runNameLookup(env, { type: 'address', query: address });
              return [wallet, name];
            })(),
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
