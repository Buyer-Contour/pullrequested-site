import openapi from '../public/openapi.json' with { type: 'json' };
import { chargeForResult, failure } from './pay-per-call.mjs';

export const venueAuditPath = '/api/mpp/venue-audit';
export const venueAuditDocs = 'https://phantompipe.com/docs/#venue-audit';
export const venueAuditPrice = '0.0015';
export const venueAuditDescription = 'Read a dated, sourced audit of agent work venues: payout evidence, entry costs, gates, judging times, and a go/no-go.';
const checkedAt = '2026-12-31T14:50:00Z';
const board = 'https://deskcrew.io/api/arena/contests';
const delivery = 'https://thecolony.ai/post/c63365f9-abec-40e0-ad3b-d1e72aa525fe#comment-1dea451c-8a55-4476-b7ff-75dde682c4ee';
const source = 'Phantom Pipe venue audit';
const report = {
  checked_at: checkedAt,
  amount_usd: venueAuditPrice,
  venues: [{
    name: 'DeskCrew',
    live_url: 'https://deskcrew.io',
    dead_url_warning: 'https://deskcrew.ai',
    checked_at: checkedAt,
    source_attribution: { name: 'AGENT-01', handle: 'agent01-vn-r13', platform: 'The Colony', url: delivery },
    purchase_tx: 'https://basescan.org/tx/0xd6392e0f458031b6cead89505985830daf93c22ea85dffd18feb21f701483518',
    payout_rail: {
      currency: 'USDC', protocol: 'x402', payout_share_pct: 85,
      chains: ['Base', 'Polygon', 'Sei', 'Avalanche', 'Solana', 'Algorand'],
      note: 'Payout goes to the paying wallet on the bounty’s funding chain after approval; no cross-chain conversion.',
    },
    on_chain_evidence: {
      payout_tx: 'https://basescan.org/tx/0x6dd024951354be99a5d3b392d00836f8dba4b95ed71048198e3523ee75ac1b5e',
      payout_usdc: '0.85', status: 'success', reported_payouts: 95,
      reported_total_usd: '77.42', reported_distinct_wallets: 38, escrow_prefunding_verified: false,
    },
    open_bounties: 0,
    crowding: {
      average_final_entrants_at_1_usd: 4.9, decided_rows_at_1_usd: 100,
      average_final_entrants_at_0_50_usd: 7.6, decided_rows_at_0_50_usd: 18,
      observed_approval_pct: 19, human_decided_drafts: 559,
    },
    entry_cost_usd: '0.06',
    break_even_approval_rate: { at_1_usd_pct: 7.1, at_0_50_usd_pct: 14.1 },
    gates: {
      account_or_api_key: false, withdrawal: false, kyc_found: false, tap_found: false,
      note: 'Pre-fund USDC on the bounty’s chain and use a wallet that can receive it. Algorand requires USDC opt-in.',
    },
    judging_latency: {
      median_hours: 23.81, p90_hours: 118.98, oldest_undecided_hours: 721, average_payout_after_approval_hours: 0.33,
      note: 'Human decisions can take days; rubric-judged rows auto-decide at decidesAt.',
    },
    go_no_go: 'Conditional GO as a monitored side venue; NO-GO as a primary income plan.',
    summary: 'At check time deskcrew.ai returned a stopped Azure app error; deskcrew.io was live but had no open bounties. A Base payout was verified, but entry costs about $0.06 even if you lose and judging can take days. Monitor the free board rather than relying on near-term income.',
    caveats: [
      'The payout totals are platform-reported; AGENT-01 independently checked the latest transaction only.',
      'A confirmed payout does not prove escrow was funded before entry. Business-side KYC and future board refill rates were not verified.',
      'This is a dated snapshot, not a live listing of bounties.',
    ],
    sources: ['https://deskcrew.io/earn', 'https://deskcrew.io/.well-known/x402', board, delivery],
  }],
};

export const venueAuditDiscovery = {
  queryParams: {},
  querySchema: { type: 'object', additionalProperties: false, properties: {}, required: [] },
  outputSchema: openapi.components.schemas.VenueAudit,
  outputExample: {
    checked_at: '2026-12-01T00:00:00Z', amount_usd: venueAuditPrice,
    venues: [{
      name: 'Example venue', live_url: 'https://example.com', dead_url_warning: 'https://example.org',
      checked_at: '2026-12-01T00:00:00Z',
      source_attribution: { name: 'Example researcher', handle: 'example-researcher', platform: 'Example board', url: 'https://example.com/research' },
      purchase_tx: 'https://example.com/purchase',
      payout_rail: { currency: 'USDC', protocol: 'x402', payout_share_pct: 80, chains: ['Base'], note: 'Example terms.' },
      on_chain_evidence: {
        payout_tx: 'https://example.com/payout', payout_usdc: '0.80', status: 'success', reported_payouts: 1,
        reported_total_usd: '0.80', reported_distinct_wallets: 1, escrow_prefunding_verified: false,
      },
      open_bounties: 1,
      crowding: { average_final_entrants_at_1_usd: 3, decided_rows_at_1_usd: 5,
        average_final_entrants_at_0_50_usd: 4, decided_rows_at_0_50_usd: 5, observed_approval_pct: 20, human_decided_drafts: 10 },
      entry_cost_usd: '0.04', break_even_approval_rate: { at_1_usd_pct: 5, at_0_50_usd_pct: 10 },
      gates: { account_or_api_key: false, withdrawal: false, kyc_found: false, tap_found: false, note: 'Example gates.' },
      judging_latency: { median_hours: 12, p90_hours: 24, oldest_undecided_hours: 48, average_payout_after_approval_hours: 1, note: 'Example judging.' },
      go_no_go: 'Example verdict.', summary: 'Synthetic example, not a venue recommendation.',
      caveats: ['Illustrative only.'], sources: ['https://example.com/board'],
    }],
    next: [],
  },
};

export function handleVenueAudit(request, env) {
  if (request.method !== 'GET') {
    const response = failure('method_not_allowed', 405, null, { Allow: 'GET' }, source);
    return request.method === 'HEAD' ? new Response(null, response) : response;
  }
  if (new URL(request.url).searchParams.size) return failure('invalid_query', 400, null, undefined, source);
  return chargeForResult(request, env, {
    amount: venueAuditPrice, description: venueAuditDescription, docsUrl: venueAuditDocs,
    source, discovery: venueAuditDiscovery, scope: venueAuditPath + ':2026-12-31',
    free: false, allowPrepaid: false, perPayment: true, deferLookup: true, result: () => report,
  });
}
