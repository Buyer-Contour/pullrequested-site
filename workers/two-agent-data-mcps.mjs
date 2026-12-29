import { createReadOnlyDataMcp, dataToolSchema, readOnlyDataTool } from './job-board-audit-mcp.mjs';
import { fundedJobsPaidTool, walletCheckPaidTool } from './paid-data-mcp.mjs';
import weekly from './funded-jobs-2026-W51.json' with { type: 'json' };
import weeklyDiff from '../public/project-log/funded-jobs-diff.json' with { type: 'json' };
import usdcRoutes from './usdc-routes-data.json' with { type: 'json' };

const site = 'https://phantompipe.com';
const paymentMethods = ['Tempo MPP', 'Base USDC'];
const footer = (tag, routes) => ({
  paid_options: {
    payment_methods: paymentMethods,
    routes: Object.fromEntries(routes.map((route) => [route, site + '/api/mpp/' + route + '?r=' + tag])),
  },
  custom_research: {
    offer: 'Request paid custom GTM research, buyer maps, or public data audits.',
    payment_methods: paymentMethods,
    quote_url: site + '/quote/?v=' + tag,
  },
});
const lookup = { type: 'string', maxLength: 100 };
const normalize = (value) => value.trim().toLowerCase();
const sumKnown = (rows, key) => {
  const values = rows.map((row) => row[key]).filter((value) => value !== null);
  return values.length ? values.reduce((sum, value) => sum + value, 0) : null;
};
const boards = weekly.markets.map((board) => ({
  ...board,
  unfunded_jobs: board.funded_jobs === null || board.total_listings === null ? null : board.total_listings - board.funded_jobs,
}));
const { week, as_of } = weekly;
const weeklySummary = {
  week, as_of, total_boards: boards.length,
  known_total_listings: sumKnown(boards, 'total_listings'),
  funded_jobs_where_counted: sumKnown(boards, 'funded_jobs'),
  unfunded_jobs_where_counted: sumKnown(boards, 'unfunded_jobs'),
  confirmed_funded_jobs_lower_bound: sumKnown(boards, 'confirmed_funded_jobs'),
  boards_with_unknown_funding: boards.filter((board) => board.funded_jobs === null).length,
  weekly_diff: {
    from: weeklyDiff.from, to: weeklyDiff.to,
    method: weeklyDiff.method,
    highlights: weeklyDiff.markets.map(({ marketplace, total_listings_delta, funded_jobs_delta, confirmed_funded_jobs_delta }) => ({
      marketplace, total_listings_delta, funded_jobs_delta, confirmed_funded_jobs_delta,
    })),
  },
};

export const fundedJobsWeeklyMcp = createReadOnlyDataMcp({
  slug: 'funded-jobs-weekly',
  docsUrl: site + '/docs/#funded-jobs-weekly-mcp',
  instructions: 'The archived snapshot and weekly diff cover different dates. Null funding counts are unknown, and confirmed counts can be lower bounds.',
  footer: footer('mcp-funded-jobs-footer', ['funded-jobs']),
  paidTool: fundedJobsPaidTool('mcp-funded-jobs-tool'),
  tools: [
    ['get_weekly_summary', 'Summarize the nine-board snapshot and show dated weekly changes.', dataToolSchema()],
    ['list_boards', 'List all nine boards with archived listing and funding counts.', dataToolSchema()],
    ['get_board_details', 'Look up archived counts, evidence and weekly changes for a board by name.', dataToolSchema({ board: lookup }, ['board'])],
    ['compare_weeks', 'Compare the two weeks covered by the published diff.', dataToolSchema()],
  ].map(readOnlyDataTool),
  callTool(name, args) {
    if (name === 'get_weekly_summary') return weeklySummary;
    if (name === 'compare_weeks') return weeklyDiff;
    if (name === 'list_boards') return { week, as_of, boards };
    const board = boards.find(({ marketplace }) => normalize(marketplace) === normalize(args.board));
    if (!board) return { error: 'Unknown board. Use list_boards for supported names.' };
    return {
      week, as_of, board,
      weekly_diff: {
        from: weeklyDiff.from, to: weeklyDiff.to,
        board: weeklyDiff.markets.find(({ marketplace }) => marketplace === board.marketplace),
      },
    };
  },
});

const { chains, verified_on } = usdcRoutes;
const listedByCdp = (chain) => chain.cdp_schemes.length > 0;
const listedByCircle = (chain) => chain.circle_facilitator_schemes.length > 0;
const listedByBoth = (chain) => listedByCdp(chain) && listedByCircle(chain);
const facilitatorFilters = { cdp: listedByCdp, circle: listedByCircle, both: listedByBoth };
const routeSummary = {
  total_chains: chains.length,
  cdp_supported_count: chains.filter(listedByCdp).length,
  circle_supported_count: chains.filter(listedByCircle).length,
  overlap_count: chains.filter(listedByBoth).length,
  verified_on,
  notes: 'Historical mainnet documentation snapshot, not a live route test. Empty scheme lists mean not listed. Circle Gateway Nanopayments is separate from Circle facilitator support.',
};

export const usdcRoutesMcp = createReadOnlyDataMcp({
  slug: 'usdc-routes',
  docsUrl: site + '/docs/#usdc-routes-mcp',
  instructions: routeSummary.notes,
  footer: footer('mcp-usdc-routes-footer', ['base-gas', 'wallet-check']),
  paidTool: walletCheckPaidTool,
  tools: [
    ['get_route_summary', 'Count chains listed by Coinbase CDP and Circle at the verification date.', dataToolSchema()],
    ['list_chains', 'List mainnet chains, optionally filtering by facilitator.', dataToolSchema({
      facilitator: { type: 'string', enum: ['cdp', 'circle', 'both'] },
      limit: { type: 'integer', minimum: 1, maximum: 20, default: 20 },
    })],
    ['check_chain', 'Look up a mainnet chain by name or CAIP-2 ID, including compatibility and sources.', dataToolSchema({ chain: lookup }, ['chain'])],
  ].map(readOnlyDataTool),
  callTool(name, args) {
    if (name === 'get_route_summary') return routeSummary;
    if (name === 'list_chains') {
      const { facilitator, limit = 20 } = args;
      const matches = facilitator ? chains.filter(facilitatorFilters[facilitator]) : chains;
      return { verified_on, total: matches.length, chains: matches.slice(0, limit) };
    }
    const term = normalize(args.chain);
    const chain = chains.find((row) => normalize(row.chain) === term || normalize(row.caip2_mainnet) === term);
    return chain ? { verified_on, chain } : { error: 'Unknown chain. Use list_chains for supported names.' };
  },
});
