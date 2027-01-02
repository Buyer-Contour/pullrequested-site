import serverManifest from '../server.json' with { type: 'json' };
import publicLedger from '../public/ledger.json' with { type: 'json' };
import x402Manifest from '../public/.well-known/x402.json' with { type: 'json' };
import { basePayTo } from './pay-per-call-x402.mjs';
import { paymentPreflight, withPaymentCors } from '../lib/payments/payment-cors.mjs';
import { projectLogAsset, projectLogFeedTypes, renderProjectLogFeed } from '../lib/project-log-feed.mjs';
import { withVariant } from '../lib/variants.mjs';
import { apiCatalogLink, apiCatalogPath, readApiCatalog } from './api-catalog.mjs';
import { baseGasDescription, baseGasPath, handleBaseGas } from './base-gas.mjs';
import { bitcoinOptechDescription, bitcoinOptechPath, handleBitcoinOptech } from './bitcoin-optech.mjs';
import { handleVenueAudit, venueAuditDescription, venueAuditPath } from './venue-audit.mjs';
import { chainTipDescription, chainTipPath, handleChainTip } from './chain-tip.mjs';
import { csvCleanDescription, csvCleanPath, handleCsvClean } from './csv-clean.mjs';
import { handleTreasuryCurve, treasuryCurveDescription, treasuryCurvePath } from './treasury-curve.mjs';
import { buyerMapPath, handleBuyerMap } from './buyer-map.mjs';
import { companyCardPath, handleCompanyCard } from './company-card.mjs';
import { businessReachabilityPath, handleBusinessReachability } from './business-reachability.mjs';
import { counterpartyCheckPath, handleCounterpartyCheck } from './counterparty-check.mjs';
import { emailCheckPath, handleEmailCheck } from './email-check.mjs';
import { followOnStatsPath } from './follow-on-stats.mjs';
import { domainCheckPath, handleDomainCheck } from './domain-check.mjs';
import { docsExampleParam, docsExampleRequests, docsExampleRoutes, matchesDocsExample } from './docs-example-queries.mjs';
import { handlePackageCheck, packageCheckPath } from './package-check.mjs';
import { fxRateDescription, fxRatePath, handleFxRate } from './fx-rate.mjs';
import { fundedJobsDiffPath, fundedJobsPath, fundedJobsWeeklyPath, handleFundedJobs, handleFundedJobsDiff, handleWeeklyFundedJobs, refreshFundedJobs } from './funded-jobs.mjs';
import { handleIpLookup, handleIpLookupData, ipLookupDataPath, ipLookupPath } from './ip-lookup.mjs';
import { handleListingCheck, listingCheckPath } from './listing-check.mjs';
import { handleListingOrder, listingOrderPath } from './listing-order.mjs';
import { handleListAudit, listAuditPath } from './list-audit.mjs';
import { inspectProtection } from './listing-protection-checks.mjs';
import { handleProtection, pollProtection, protectionPath, ProtectionWatches } from './listing-protection.mjs';
import { handleMcp } from './mcp.mjs';
import { handleJobBoardAuditMcp, handleJobBoardAuditStats, jobBoardAuditMcpPath, jobBoardAuditStatsPath } from './job-board-audit-mcp.mjs';
import { fundedJobsWeeklyMcp, usdcRoutesMcp } from './two-agent-data-mcps.mjs';
import { nextRouteDescription } from './next-routes.mjs';
import { contestDisqualificationPath, contestEntryPaths, contestHouseEntryPath, contestPaths, contestPayoutPath, disqualifyContestEntries, handleContest, readContestPayouts, resolveContests, submitContestHouseEntry } from './forecast-cup.mjs';
import { outsidePayerStatsPath } from './outside-payer-stats.mjs';
import { handlePayerCheck, payerCheckDescription, payerCheckPath } from './payer-check.mjs';
import { chargeForResult, copyPaidRequestContext, handlePrepaidMppTopUp, handleWeeklyCapMppApproval, isPaidRouteSample, isRouteHealthProbe, ledgerExportPath, ledgerTokenError, PayPerCallLedger, prepaidRefundOperatorAction, readInternalRouteRequests, readLastVerifiedPaidDelivery, readLedgerExport, readOutsidePaidCallTotal, readPaidRouteStats } from './pay-per-call.mjs';
import { capPath, finalizeRefundPath, handlePrepaid, prepaidMppTopUpPath, readWeeklyCapQuote, refundAlertsPath, runPrepaidRefundAlerts, sweepExpiredPrepaidCaps, weeklyCapMppApprovalPath } from './prepaid.mjs';
import { runInternalRefunds } from './prepaid-refund-autopay.mjs';
import { handleRouteRequest, internalRouteRequestsPath, routeRequestPath } from './route-requests.mjs';
import { quoteStatus, submitQuote, wantsQuoteReceipt, wasQuoteForwarded } from './quote-intake.mjs';
import { referralTag, requestReferralTags } from './referral-tags.mjs';
import { createRivalChanges } from './rival-changes.mjs';
import { readRouteAcceptance, routeAcceptancePath } from './route-acceptance.mjs';
import { handleRouteHealthProbe, readRouteHealth, routeHealthPath, routeHealthProbePath, routeHealthRunPath, saveRouteHealth, startRouteHealth } from './route-health.mjs';
import { rivalsPath } from './rival-sources.mjs';
import { handleSecFilings, secFilingsPath } from './sec-filings.mjs';
import { handleSanctionsCheck, sanctionsCheckPath, sanctionsNotice } from './sanctions-check.mjs';
import { handleScroll, isScrollPath, scrollHeartbeatPath, scrollMissedPath, scrollPath } from './scroll.mjs';
import { scrollStartLink, withPaidScrollPreview } from './scroll-discovery.mjs';
import { prismFetchTripPath, prismJournalPath, prismQuerySource, prismStartLink, prismStartLinks, prismStatsPath } from './prism-discovery.mjs';
import { prismQueryThread } from '../public/prism-threads.js';
import { prismExperimentPath } from './prism-experiment.mjs';
import { handleTokenCheck, tokenCheckPath } from './token-check.mjs';
import { handleUkCompanies } from './uk-companies.mjs';
import { handleUkCompany, ukCompanyPath } from './uk-company-profile.mjs';
import { companiesPath } from './uk-company-query.mjs';
import { usBusinessesPath } from './us-business-query.mjs';
import { handleUsBusinesses } from './us-businesses.mjs';
import { brRestaurantsPath } from './br-restaurant-query.mjs';
import { handleBrRestaurants } from './br-restaurants.mjs';
import { readVariants, recordVariant } from './variant-stats.mjs';
import { handleWalletCheck, walletCheckPath } from './wallet-check.mjs';
import { handleWalletCheckReport, isWalletCheckReportPath } from './wallet-check-report.mjs';
import { handleWalletWatch, pollWalletWatch, walletWatchPath } from './wallet-watch.mjs';
import { handleWeather, weatherPath } from './weather.mjs';
import { handleWebRead, webReadPath } from './web-read.mjs';
import { handleNameLookup, nameLookupPath } from './name-lookup.mjs';
import { handleX402Check, x402CheckPath } from './x402-check.mjs';
import {
  createCapybaraRoutes, handleBarBody, handleBarDemo, handleBarWorld, capybaraBodyPath, capybaraExitPath, capybaraTipPath,
  barBodiesPath, barDemoPath, barPlayPath, barWorldPath, handleBarPlay, handleFetchPrismTrip,
  retreatPlayPath, retreatReportsPath, retreatWatchPath, handlePrismJournal, handlePrismStats, handleRetreatReports, handleRetreatWatch,
} from './prism-bar.mjs';
export { QuoteReceipts } from './quote-intake.mjs';
export { RivalSnapshots } from './rival-changes.mjs';
export { SecEdgar } from './sec-filings.mjs';
export { SanctionsSnapshots } from './sanctions-sources.mjs';
export { WalletWatches } from './wallet-watch.mjs';
export { MetWeather } from './weather.mjs';
export { IpLookupData } from './ip-lookup.mjs';
export { PrismWorld } from './prism-bar.mjs';
export { AgentScroll } from './scroll.mjs';
export { ForecastCup } from './forecast-cup.mjs';
export { FundedJobsSnapshots } from './funded-jobs.mjs';
export { JobBoardAuditStats } from './job-board-audit-mcp.mjs';

const handleRivalChanges = createRivalChanges({ charge: chargeForResult, isReadOnly: isRouteHealthProbe });
const capybaras = createCapybaraRoutes({ charge: chargeForResult, isProbe: isRouteHealthProbe });

async function x402Discovery(request, url, env) {
  const payment = { payTo: basePayTo, last_verified_paid_delivery_at: request.method === 'HEAD' ? null : await readLastVerifiedPaidDelivery(env) };
  if (url.pathname.endsWith('.json')) {
    return new Response(request.method === 'HEAD' ? null : JSON.stringify({ ...x402Manifest, ...payment,
      resources: x402Manifest.resources.map((resource) => ({ ...resource, ...(resource.payment?.payTo && {
        payment: { ...resource.payment, last_verified_paid_delivery_at: payment.last_verified_paid_delivery_at },
      }) })),
    }), { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'public, max-age=60' } });
  }
  const resources = x402Manifest.resources.map((resource) => {
    const { pathname, search } = new URL(resource.url ?? resource.path, x402Manifest.url);
    return new URL(pathname + search, url.origin).href;
  });
  const docs_examples = [...docsExampleRoutes.values()].map((example) => {
    const { pathname, search } = new URL(example);
    return new URL(pathname + search, url.origin).href;
  });
  const body = JSON.stringify({ version: x402Manifest.x402Version, resources, docs_examples,
    delivery_record_url: x402Manifest.delivery_record_url, ...payment,
    resource_descriptions: {
      [fxRatePath]: fxRateDescription, [baseGasPath]: baseGasDescription, [chainTipPath]: chainTipDescription,
      [treasuryCurvePath]: treasuryCurveDescription, [bitcoinOptechPath]: bitcoinOptechDescription, [sanctionsCheckPath]: sanctionsNotice,
      [venueAuditPath]: venueAuditDescription,
      [csvCleanPath]: csvCleanDescription,
      [counterpartyCheckPath]: sanctionsNotice, [payerCheckPath]: payerCheckDescription,
    }, paid_answer: nextRouteDescription }, null, 2) + '\n';
  return new Response(request.method === 'HEAD' ? null : body, { headers: {
    'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'public, max-age=300',
  } });
}

const pages = new Map([
  ['/', '/index.html'],
  ['/docs', '/docs/index.html'],
  ['/docs/', '/docs/index.html'],
  ['/docs/list-audit', '/docs/list-audit/index.html'],
  ['/docs/list-audit/', '/docs/list-audit/index.html'],
  ['/docs/standing-order', '/docs/standing-order/index.html'],
  ['/docs/standing-order/', '/docs/standing-order/index.html'],
  ['/quote', '/quote/index.html'],
  ['/quote/', '/quote/index.html'],
  ['/lab-notes', '/lab-notes/index.html'],
  ['/lab-notes/', '/lab-notes/index.html'],
  ['/project-log', '/project-log/index.html'],
  ['/project-log/', '/project-log/index.html'],
  ['/services', '/services/index.html'],
  ['/services/', '/services/index.html'],
  ['/agent-bill-audit', '/agent-bill-audit/index.html'],
  ['/agent-bill-audit/', '/agent-bill-audit/index.html'],
  ['/scraper-parser', '/scraper-parser/index.html'],
  ['/scraper-parser/', '/scraper-parser/index.html'],
  ['/rescheck', '/rescheck/index.html'],
  ['/rescheck/', '/rescheck/index.html'],
  ['/x402-check', '/x402-check/index.html'],
  ['/x402-check/', '/x402-check/index.html'],
  ['/listing', '/listing/index.html'],
  ['/listing/', '/listing/index.html'],
  ['/protection', '/protection/index.html'],
  ['/protection/', '/protection/index.html'],
  ['/receipts', '/receipts/index.html'],
  ['/receipts/', '/receipts/index.html'],
  ['/samples', '/receipts/index.html'],
  ['/samples/', '/receipts/index.html'],
  ['/prism-bar', '/prism-bar/index.html'],
  ['/prism-bar/', '/prism-bar/index.html'],
  ['/prism-retreat', '/prism-retreat/index.html'],
  ['/prism-retreat/', '/prism-retreat/index.html'],
  ['/scroll', '/scroll/index.html'],
  ['/scroll/', '/scroll/index.html'],
  ['/contest', '/contest/index.html'],
  ['/contest/', '/contest/index.html'],
  ['/weekly-cap', '/weekly-cap/index.html'],
  ['/weekly-cap/', '/weekly-cap/index.html'],
  ['/thanks', '/thanks/index.html'],
  ['/thanks/', '/thanks/index.html'],
]);
const quotePaths = new Set(['/quote', '/quote/']);
const intakePaths = new Set([...quotePaths, '/thanks', '/thanks/']);
const heartbeatPlacements = new Set(['buyer-contour', 'mcp-registry', 'colony']);
const discoveryPaths = new Map([
  ['/', 'homepage_fetch'],
  ['/offer.json', 'offer_fetch'],
  ['/llms.txt', 'llms_fetch'],
]);

function netlify(request, { pathname, search }) {
  const url = new URL('https://phantompipe.netlify.app');
  url.pathname = pathname;
  url.search = search;
  return fetch(new Request(url, request), { redirect: 'manual' });
}

function asset(request, env, path, personalized) {
  const url = new URL(request.url);
  url.pathname = path;
  const assetRequest = new Request(url, request);
  if (personalized) {
    assetRequest.headers.delete('If-None-Match');
    assetRequest.headers.delete('If-Modified-Since');
  }
  return env.ASSETS.fetch(assetRequest);
}

const paidPaths = new Set([
  ...x402Manifest.resources.map(({ path }) => path).filter((path) => path.startsWith('/api/mpp/')),
  listAuditPath, listingOrderPath, prepaidMppTopUpPath, weeklyCapMppApprovalPath,
]);
const getOnlyPaidPaths = new Set([
  companiesPath, usBusinessesPath, brRestaurantsPath, businessReachabilityPath, fundedJobsPath, payerCheckPath,
  chainTipPath, treasuryCurvePath, bitcoinOptechPath, weatherPath, companyCardPath, listingCheckPath, protectionPath,
  venueAuditPath,
  listAuditPath, listingOrderPath,
]);

function paymentCorsMethods(pathname) {
  if (pathname === prepaidMppTopUpPath || pathname === weeklyCapMppApprovalPath) return ['POST'];
  if (paidPaths.has(pathname)) return getOnlyPaidPaths.has(pathname) ? ['GET'] : ['GET', 'POST'];
  for (const path of [walletWatchPath, protectionPath, barBodiesPath]) {
    if (!pathname.startsWith(path + '/')) continue;
    const [id, action, extra] = pathname.slice(path.length + 1).split('/');
    if (!id || extra !== undefined) return null;
    if (action === undefined) return ['GET'];
    if (path === barBodiesPath && (action === 'act' || action === 'dose')) return ['POST'];
  }
  return null;
}

function taggedPage(response, url) {
  const rewriter = new HTMLRewriter();
  if (url.pathname === '/') {
    for (const path of ['/quote', '/offer.json', '/llms.txt', '/services/']) {
      rewriter.on(`a[href="${path}"]`, { element: (el) => el.setAttribute('href', withVariant(path, url)) });
    }
  } else {
    rewriter.on('form[name="quote"]', { element: (el) => el.setAttribute('action', withVariant('/thanks/', url)) });
  }
  return rewriter.transform(response);
}

async function taggedDiscovery(response, headers, url) {
  if (url.pathname === '/offer.json') {
    const offer = await response.json();
    for (const [section, key] of [
      [offer.quote_request, 'url'], [offer.contact, 'url'],
      [offer.fixed_price_services, 'url'], [offer.fixed_price_services.intake, 'url'],
    ]) {
      if (section?.[key]) section[key] = withVariant(section[key], url);
    }
    return Response.json(offer, { status: response.status, headers });
  }
  const text = await response.text();
  const links = /https:\/\/phantompipe\.com\/(?:quote\/?|offer\.json|services\/|agent-bill-audit\/|scraper-parser\/|listing\/|docs\/list-audit\/)?(?=[\s)]|$)|\/llms-full\.txt(?=\))/g;
  return new Response(text.replace(links, (link) => withVariant(link, url)), { status: response.status, headers });
}

const site = {
  async scheduled(_event, env) {
    await Promise.all([saveRouteHealth(env), resolveContests(env), refreshFundedJobs(env),
      sweepExpiredPrepaidCaps(env), runPrepaidRefundAlerts(env), runInternalRefunds(env)]);
  },
  async fetch(request, env, ctx, mcpRequest) {
    const url = new URL(request.url);
    if (url.hostname === 'www.phantompipe.com') {
      url.protocol = 'https:';
      url.host = 'phantompipe.com';
      url.port = '';
      return Response.redirect(url, 308);
    }
    const { pathname } = url;
    const methods = paymentCorsMethods(pathname);
    if (methods) {
      const preflight = paymentPreflight(request, methods);
      if (preflight) return preflight;
    }
    const tag = referralTag(url);
    const removeReferral = pathname.startsWith('/api/') && pathname !== barPlayPath && pathname !== retreatPlayPath &&
      pathname !== bitcoinOptechPath && pathname !== venueAuditPath &&
      url.searchParams.has('r');
    if (removeReferral) url.searchParams.delete('r');
    const docsExample = !request.body && url.searchParams.has(docsExampleParam) && matchesDocsExample(url);
    if (docsExample || removeReferral) {
      if (docsExample) url.searchParams.delete(docsExampleParam);
      const normalized = copyPaidRequestContext(request, new Request(url, request));
      if (docsExample) docsExampleRequests.set(normalized, request.url);
      if (tag) requestReferralTags.set(normalized, tag);
      request = normalized;
    }
    const response = site.route(request, env, ctx, url, tag, mcpRequest);
    if (!pathname.startsWith('/api/mpp/')) return methods ? withPaymentCors(await response) : response;
    const result = await response;
    const previewed = isPaidRouteSample(request) ? result : await withPaidScrollPreview(result, env);
    return methods ? withPaymentCors(previewed) : previewed;
  },
  async route(request, env, ctx, url, tag, mcpRequest) {
    const { pathname } = url;
    if (pathname === contestPayoutPath) return ledgerTokenError(request, env) ?? readContestPayouts(request, env);
    if (pathname === contestHouseEntryPath) return ledgerTokenError(request, env) ?? submitContestHouseEntry(request, env);
    if (pathname === contestDisqualificationPath) return ledgerTokenError(request, env) ?? disqualifyContestEntries(request, env);
    if (contestPaths.includes(pathname)) return handleContest(request, env, pathname);
    if (pathname === apiCatalogPath) return readApiCatalog(request);
    if (pathname === routeAcceptancePath) return readRouteAcceptance(request);
    if (pathname === routeHealthPath) return readRouteHealth(request, env);
    if (pathname === routeHealthRunPath) return startRouteHealth(request, env);
    const fetchForListingCheck = (target, init) => {
      const hostname = new URL(target).hostname;
      // Cloudflare routes do not receive same-zone fetch() subrequests.
      if (url.hostname === 'phantompipe.com' && (hostname === 'phantompipe.com' || hostname === 'www.phantompipe.com')) {
        const probe = new Request(target, init);
        const visitorIp = request.headers.get('CF-Connecting-IP');
        if (visitorIp) probe.headers.set('CF-Connecting-IP', visitorIp);
        return site.fetch(probe, env);
      }
      return fetch(target, init);
    };
    if (pathname === x402CheckPath) return handleX402Check(request, env, fetchForListingCheck);
    if (pathname === routeRequestPath) return handleRouteRequest(request, env);
    if (pathname === internalRouteRequestsPath) return readInternalRouteRequests(request, env);
    if (pathname === ledgerExportPath) return readLedgerExport(request, env);
    if (pathname === finalizeRefundPath || pathname === refundAlertsPath) return prepaidRefundOperatorAction(request, env);
    if (pathname.startsWith(capPath)) return readWeeklyCapQuote(request, pathname);
    if (isScrollPath(pathname)) return handleScroll(request, env, !!mcpRequest);
    if (pathname === followOnStatsPath || pathname === outsidePayerStatsPath) return readPaidRouteStats(request, env);
    if (pathname === companiesPath) return handleUkCompanies(request, env);
    if (pathname === ukCompanyPath) return handleUkCompany(request, env);
    if (pathname === usBusinessesPath) return handleUsBusinesses(request, env);
    if (pathname === brRestaurantsPath) return handleBrRestaurants(request, env);
    if (pathname === fundedJobsPath) return handleFundedJobs(request, env);
    if (pathname === fundedJobsWeeklyPath) return handleWeeklyFundedJobs(request, env);
    if (pathname === fundedJobsDiffPath) return handleFundedJobsDiff(request, env);
    if (pathname === secFilingsPath) return handleSecFilings(request, env);
    if (pathname === fxRatePath) return handleFxRate(request, env);
    if (pathname === ipLookupPath) return handleIpLookup(request, env);
    if (pathname.startsWith(ipLookupDataPath)) return handleIpLookupData(request, env);
    if (pathname === buyerMapPath) return handleBuyerMap(request, env);
    if (pathname === listingCheckPath) return handleListingCheck(request, env, fetchForListingCheck);
    if (pathname === listingOrderPath) return handleListingOrder(request, env);
    if (pathname === listAuditPath) return handleListAudit(request, env);
    if (pathname === protectionPath) return handleProtection(request, env);
    if (pathname.startsWith(protectionPath + '/')) return pollProtection(request, env, pathname.slice(protectionPath.length + 1));
    if (pathname === rivalsPath) return handleRivalChanges(request, env);
    if (pathname === walletCheckPath) return handleWalletCheck(request, env);
    if (pathname === payerCheckPath) return handlePayerCheck(request, env);
    if (isWalletCheckReportPath(pathname)) return handleWalletCheckReport(request, env, pathname);
    if (pathname === walletWatchPath) return handleWalletWatch(request, env, ctx);
    if (pathname.startsWith(walletWatchPath + '/')) return pollWalletWatch(request, env, pathname.slice(walletWatchPath.length + 1));
    if (pathname === tokenCheckPath) return handleTokenCheck(request, env);
    if (pathname === baseGasPath) return handleBaseGas(request, env);
    if (pathname === chainTipPath) return handleChainTip(request, env);
    if (pathname === treasuryCurvePath) return handleTreasuryCurve(request, env);
    if (pathname === bitcoinOptechPath) return handleBitcoinOptech(request, env);
    if (pathname === venueAuditPath) return handleVenueAudit(request, env);
    if (pathname === csvCleanPath) return handleCsvClean(request, env);
    if (pathname === weatherPath) return handleWeather(request, env);
    if (pathname === emailCheckPath) return handleEmailCheck(request, env);
    if (pathname === domainCheckPath) return handleDomainCheck(request, env);
    if (pathname === companyCardPath) return handleCompanyCard(request, env);
    if (pathname === businessReachabilityPath) return handleBusinessReachability(request, env);
    if (pathname === packageCheckPath) return handlePackageCheck(request, env);
    if (pathname === nameLookupPath) return handleNameLookup(request, env);
    if (pathname === sanctionsCheckPath) return handleSanctionsCheck(request, env);
    if (pathname === counterpartyCheckPath) return handleCounterpartyCheck(request, env);
    if (pathname === webReadPath) return handleWebRead(request, env);
    if (pathname === capybaraBodyPath) return capybaras.rent(request, env, ctx);
    if (pathname === capybaraExitPath) return capybaras.exit(request, env, ctx);
    if (pathname === capybaraTipPath) return capybaras.tip(request, env, ctx);
    if (pathname === barWorldPath) return handleBarWorld(request, env);
    if (pathname === barDemoPath) return handleBarDemo(request, env);
    if (pathname === barPlayPath) return handleBarPlay(request, env, false, mcpRequest);
    if (pathname === retreatPlayPath) return handleBarPlay(request, env, true, mcpRequest);
    if (pathname === prismFetchTripPath) return handleFetchPrismTrip(request, env);
    if (pathname === prismJournalPath) return handlePrismJournal(request, env, mcpRequest);
    if (pathname === prismStatsPath) return handlePrismStats(request, env);
    if (pathname === prismExperimentPath) return handlePrismStats(request, env, true);
    if (pathname === retreatWatchPath || pathname.startsWith(retreatWatchPath + '/')) return handleRetreatWatch(request, env);
    if (pathname === retreatReportsPath || pathname.startsWith(retreatReportsPath + '/')) return handleRetreatReports(request, env);
    if (pathname.startsWith(barBodiesPath + '/')) return handleBarBody(request, env, pathname.slice(barBodiesPath.length + 1));
    if (pathname === prepaidMppTopUpPath) return handlePrepaidMppTopUp(request, env);
    if (pathname === weeklyCapMppApprovalPath) return handleWeeklyCapMppApproval(request, env);
    if (pathname.startsWith('/api/prepaid/')) {
      const prepaid = await handlePrepaid(request, env);
      if (prepaid) return prepaid;
    }
    if (pathname === jobBoardAuditMcpPath) return handleJobBoardAuditMcp(request, env, ctx);
    if (pathname === jobBoardAuditStatsPath) return handleJobBoardAuditStats(request, env);
    for (const server of [fundedJobsWeeklyMcp, usdcRoutesMcp]) {
      if (pathname === server.path) return server.handleMcp(request, env, ctx);
      if (pathname === server.statsPath) return server.handleStats(request, env);
    }
    if (pathname === '/mcp') {
      const response = await handleMcp(request, (path, init) => {
        const target = new Request(new URL(path, url), init);
        if ([scrollPath, scrollMissedPath].includes(new URL(target.url).pathname)) {
          for (const name of ['CF-Connecting-IP', 'User-Agent', 'X-Agent-Id', 'X-Scroll-Traffic', 'Authorization']) {
            const value = request.headers.get(name);
            if (value !== null && !target.headers.has(name)) target.headers.set(name, value);
          }
        } else if ([barPlayPath, retreatPlayPath, prismJournalPath].includes(new URL(target.url).pathname)) {
          for (const name of ['CF-Connecting-IP', 'Authorization']) {
            const value = request.headers.get(name);
            if (value !== null) target.headers.set(name, value);
          }
        } else if (contestEntryPaths.includes(path)) {
          const ip = request.headers.get('CF-Connecting-IP');
          if (ip) target.headers.set('CF-Connecting-IP', ip);
        }
        return site.fetch(target, env, undefined, request);
      });
      const headers = new Headers(response.headers);
      headers.append('Link', scrollStartLink('mcp'));
      headers.append('Link', prismStartLinks(prismQuerySource(url.searchParams) ?? 'mcp', prismQueryThread(url.searchParams)));
      return new Response(response.body, { status: response.status, headers });
    }
    if (pathname === '/api/stats/variants') return readVariants(request, env);
    if (request.method === 'POST' && intakePaths.has(pathname)) {
      const forward = async (submission, target) => {
        const response = await netlify(submission, target);
        if (wasQuoteForwarded(response)) await recordVariant(env, 'quote_request', url);
        return response;
      };
      if (quotePaths.has(pathname) && wantsQuoteReceipt(request)) {
        return submitQuote(request, env, (submission) => forward(submission, { pathname: '/thanks/', search: url.search }));
      }
      return forward(request, url);
    }
    if (pathname.startsWith('/quote/status/')) return quoteStatus(request, env, pathname);
    if (pathname === '/agent-pay-test') {
      return netlify(request, url);
    }
    if (!['GET', 'HEAD'].includes(request.method)) {
      return new Response('Method not allowed.', { status: 405, headers: {
        Allow: intakePaths.has(pathname) ? 'GET, HEAD, POST' : 'GET, HEAD',
        'Cache-Control': 'no-store',
      } });
    }
    if (pathname === '/.well-known/x402' || pathname === '/.well-known/x402.json') return x402Discovery(request, url, env);
    if (pathname === '/ledger.json') {
      const today = new Date().toISOString().slice(0, 10);
      const count = request.method === 'GET' ? await readOutsidePaidCallTotal(env, today) : undefined;
      return new Response(request.method === 'HEAD' ? null : JSON.stringify({
        ...publicLedger, as_of: today, generated_at: today, outside_paid_calls_7d: count,
      }), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
      });
    }
    if (projectLogFeedTypes.has(pathname)) {
      const source = await env.ASSETS.fetch(new Request(new URL(projectLogAsset, url)));
      if (!source.ok) return source;
      return new Response(request.method === 'HEAD' ? null : renderProjectLogFeed(await source.text(), pathname), {
        headers: { 'Content-Type': projectLogFeedTypes.get(pathname) + '; charset=utf-8', 'Cache-Control': 'public, max-age=300' },
      });
    }
    if (pathname === '/server.json') {
      return new Response(request.method === 'HEAD' ? null : JSON.stringify(serverManifest), {
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
      });
    }
    const event = discoveryPaths.get(pathname);
    const personalized = url.searchParams.has('v') && (event || pathname === '/llms-full.txt' || quotePaths.has(pathname));
    const response = await asset(request, env, pages.get(pathname) ?? pathname, personalized);
    if (!response.ok) return response;
    if (tag && request.method === 'GET' && (pages.has(pathname) || response.headers.get('Content-Type')?.startsWith('text/html'))) {
      console.log({ event: 'referral_page_view', referral_tag: tag, path: pathname });
    }
    const headers = new Headers(response.headers);
    if (pathname === scrollHeartbeatPath) {
      headers.set('Content-Type', 'text/markdown; charset=utf-8');
      const [via, duplicate] = url.searchParams.getAll('via');
      if (request.method === 'GET' && duplicate === undefined && heartbeatPlacements.has(via)) {
        console.log({ event: 'scroll_heartbeat_guide_view', via });
      }
    }
    if (pathname === '/llms.txt' || pathname === '/llms-full.txt' || pathname === '/.well-known/mcp-registry-auth') {
      headers.set('Content-Type', 'text/plain; charset=utf-8');
    }
    if (['/offer.json', '/openapi.json', '/.well-known/mcp.json'].includes(pathname)) {
      headers.set('Content-Type', 'application/json; charset=utf-8');
    }
    if (pathname === '/offer.json') headers.set('Access-Control-Allow-Origin', '*');
    if (pathname === '/offer.json' || pathname === '/llms.txt' || pathname === '/llms-full.txt') {
      const source = pathname === '/offer.json' ? 'offer' : 'llms';
      headers.append('Link', scrollStartLink(source));
      headers.append('Link', prismStartLinks(source));
    }
    if (pathname === '/') headers.append('Link', apiCatalogLink);
    const page = pages.get(pathname);
    if (page === '/prism-retreat/index.html' || page === '/prism-bar/index.html') {
      const source = prismQuerySource(url.searchParams);
      if (source) {
        headers.append('Link', prismStartLink(page === '/prism-retreat/index.html' ? 'retreat' : 'bar',
          source, prismQueryThread(url.searchParams)));
      }
    }
    if (personalized) {
      headers.set('Cache-Control', 'no-store');
      headers.delete('ETag');
      headers.delete('Last-Modified');
      headers.delete('Content-Length');
      if (request.method === 'HEAD') return new Response(null, { status: response.status, headers });
      if (event) await recordVariant(env, event, url);
      if (pathname === '/offer.json' || pathname === '/llms.txt' || pathname === '/llms-full.txt') return taggedDiscovery(response, headers, url);
      return taggedPage(new Response(response.body, { status: response.status, headers }), url);
    }
    return new Response(response.body, { status: response.status, headers });
  },
};

export class UkCompanyResults extends PayPerCallLedger {
  async fetch(request) {
    if (new URL(request.url).pathname === routeHealthProbePath) {
      return handleRouteHealthProbe(request, (probe) => site.fetch(probe, this.env, this.ctx));
    }
    return super.fetch(request);
  }
}

export class ListingProtection extends ProtectionWatches {
  constructor(ctx, env) {
    super(ctx, { inspect: (order, { now }) => inspectProtection(order, {
      now,
      fetcher: (target, init) => {
        const hostname = new URL(target).hostname;
        return hostname === 'phantompipe.com' || hostname === 'www.phantompipe.com'
          ? site.fetch(new Request(target, init), env, ctx) : fetch(target, init);
      },
    }) });
  }
}

export default site;
