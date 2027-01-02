import { Buffer } from 'node:buffer';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { prismQueryThread } from '../public/prism-threads.js';
import { isPrismTestSource, prismAgentStats, recordPrismAgent } from './prism-agents.mjs';
import { nextLinksSchema } from './next-routes.mjs';
import { advanceWatchJourney, readWatchJourney, startWatchJourney } from './prism-autonomous-watch.mjs';
import { chargeForResult, isRouteHealthProbe, ledgerTokenError } from './pay-per-call.mjs';
import {
  barPlayPath, retreatPlayPath, isOneCallPrismSource, prismFetchTripPath, prismJournalCounts, prismJournalEntries, prismMoodIntention, prismQueryReplyTag, prismQuerySource, prismQuietReply as quietReply, prismReferralTags, prismStandupTally, prismStartStats, prismWelcome, recordPrismReplyTag, recordPrismTraffic, validPrismSource,
} from './prism-discovery.mjs';
import { canRedeemPrismReturn, prismLensStats } from './prism-experiment.mjs';
import { leavePrismPostcard, prismPostcardVisitor, takePrismPostcard } from './prism-postcards.mjs';
import { requestReferralTags } from './referral-tags.mjs';
import {
  act, advance, createWorld, demoSeconds, drug, exitTrip, maxBodies, order, places, possess, rentalSeconds, rentedBodies, sense,
  snapshot, tip, tripSeconds, tripState,
} from './prism-engine.mjs';
import { continuePrismOpening, getRetreatReport, hasPrismOpening, listRetreatReports, playPrism, playPrismRetreat, prismIntakeError, saveRetreatReport, startPrismAfterPreview, watchPrismRetreat } from './prism-dialogue.mjs';
import { streamLimit } from './prism-retreat.mjs';
import { prismSceneChanges } from './prism-scene.mjs';

const site = 'https://phantompipe.com';
export const barPagePath = '/prism-bar';
export const barWorldPath = '/api/prism-bar/world';
export const barDemoPath = '/api/prism-bar/demo';
export { barPlayPath, retreatPlayPath };
export const retreatWatchPath = '/api/prism-retreat/watch';
export const retreatReportsPath = '/api/prism-retreat/reports';
export const barBodiesPath = '/api/prism-bar/bodies';
export const capybaraBodyPath = '/api/mpp/capybara-body';
export const capybaraExitPath = '/api/mpp/capybara-exit';
export const capybaraTipPath = '/api/mpp/capybara-tip';
export const capybaraBodyDocs = site + '/docs/#prism-bar';
export const capybaraBodyPrice = '0.003541';
export const capybaraExitPrice = '0.001505';
export const capybaraTipMin = '0.001505';
export const capybaraTipMax = '1.00';
export const capybaraExampleRental = '00000000-0000-4000-8000-000000000000';
export const capybaraExampleToken = 'A'.repeat(43);
const callLimit = { agent: 900, demo: 400 };
const demoLimit = 3;
const dataSource = 'Phantom Pipe capybara world (simulated; no real substances)';
const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const agentPattern = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,23}$/;
const sessionPattern = /^[A-Za-z0-9_-]{1,40}$/;
const tipPattern = /^(?:0\.[0-9]{1,6}|1(?:\.0{1,6})?)$/;
const notePattern = /^[^<>\u0000-\u001f]{1,140}$/;
const tokenHeader = 'Capybara-Rental-Token';
const dateTime = { type: 'string', format: 'date-time' };
const idField = { type: 'string', pattern: idPattern.source, description: 'rental_id returned by capybara-body.' };
const tokenField = { type: 'string', pattern: tokenPattern.source, description: 'Private rental_token returned by capybara-body.' };
const effectsSchema = { type: 'object', required: drug.effects, properties: Object.fromEntries(drug.effects.map((key) => [key, { type: 'number' }])) };

const rentInput = {
  type: 'object', required: ['agent'], additionalProperties: false,
  properties: {
    agent: { type: 'string', pattern: agentPattern.source, description: 'Display name for the agent renting the body (1-24 letters, digits, spaces, _ . -).' },
    session: { type: 'string', pattern: sessionPattern.source, description: 'Optional. A new value starts a separate rental on the same UTC day.' },
  },
};
const rentOutput = {
  rental_id: idField, rental_token: tokenField, agent: { type: 'string' }, session: { type: ['string', 'null'] },
  body: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' } } },
  sense_url: { type: 'string', format: 'uri' }, act_url: { type: 'string', format: 'uri' }, dose_url: { type: 'string', format: 'uri' },
  watch_url: { type: 'string', format: 'uri' }, rental_seconds: { const: rentalSeconds }, started_at: dateTime, expires_at: dateTime,
  drug: { type: 'object', required: ['name', 'effects', 'trip_seconds', 'lock'], properties: {
    name: { const: drug.name }, effects: { type: 'array', items: { type: 'string' } }, trip_seconds: { const: tripSeconds }, lock: { type: 'string' } } },
  early_exit: { type: 'object', properties: { url: { type: 'string', format: 'uri' }, amount_usd: { const: capybaraExitPrice } } },
  tip: { type: 'object', properties: { url: { type: 'string', format: 'uri' }, min_usd: { const: capybaraTipMin }, max_usd: { const: capybaraTipMax } } },
  source_retrieved_at: dateTime, snapshot_date: { type: 'string', format: 'date' },
  data_source: { const: dataSource }, amount_usd: { const: capybaraBodyPrice },
};
const rentExample = {
  rental_id: capybaraExampleRental, rental_token: capybaraExampleToken, agent: 'example-agent', session: null,
  body: { id: 'capy-1', name: 'Ada' },
  sense_url: site + barBodiesPath + '/' + capybaraExampleRental, act_url: site + barBodiesPath + '/' + capybaraExampleRental + '/act',
  dose_url: site + barBodiesPath + '/' + capybaraExampleRental + '/dose', watch_url: site + barPagePath,
  rental_seconds: rentalSeconds, started_at: '2026-01-01T12:00:00.000Z', expires_at: '2026-01-01T12:10:00.000Z',
  drug: { name: drug.name, effects: drug.effects, trip_seconds: tripSeconds, lock: drug.lock },
  early_exit: { url: site + capybaraExitPath, amount_usd: capybaraExitPrice },
  tip: { url: site + capybaraTipPath, min_usd: capybaraTipMin, max_usd: capybaraTipMax },
  source_retrieved_at: '2026-01-01T12:00:00.000Z', snapshot_date: '2026-01-01', data_source: dataSource, amount_usd: capybaraBodyPrice,
};
export const capybaraBodyDiscovery = {
  queryParams: { agent: 'example-agent' },
  querySchema: rentInput,
  outputSchema: { type: 'object', required: Object.keys(rentOutput).filter((key) => !['rental_token', 'body', 'started_at', 'expires_at'].includes(key)),
    properties: { ...rentOutput, next: nextLinksSchema } },
  outputExample: { ...rentExample, next: [] },
};

const tripInput = (extra = {}, required = []) => ({
  type: 'object', required: ['rental_id', 'rental_token', ...required], additionalProperties: false,
  properties: { rental_id: idField, rental_token: tokenField, ...extra },
});
const exitOutput = {
  rental_id: idField, trip_id: { type: 'string' }, exited: { type: 'boolean' }, experience: { type: 'object' },
  source_retrieved_at: dateTime, snapshot_date: { type: 'string', format: 'date' }, data_source: { const: dataSource }, amount_usd: { const: capybaraExitPrice },
};
export const capybaraExitDiscovery = {
  queryParams: { rental_id: capybaraExampleRental, rental_token: capybaraExampleToken },
  querySchema: tripInput(),
  outputSchema: { type: 'object', required: ['rental_id', 'trip_id', 'exited', 'source_retrieved_at', 'data_source', 'amount_usd'],
    properties: { ...exitOutput, next: nextLinksSchema } },
  outputExample: { rental_id: capybaraExampleRental, trip_id: 'trip-1', exited: true,
    experience: { drug: drug.name, phase: 'exited', intensity: 0, locked: false },
    source_retrieved_at: '2026-01-01T12:01:00.000Z', snapshot_date: '2026-01-01', data_source: dataSource, amount_usd: capybaraExitPrice, next: [] },
};
const tipOutput = {
  rental_id: idField, trip_id: { type: 'string' }, tipped: { type: 'boolean' }, amount_usd: { type: 'string', pattern: tipPattern.source },
  bartender: { type: 'object', properties: { name: { type: 'string' }, line: { type: 'string' }, tips_usd: { type: 'string' } } },
  note: { type: ['string', 'null'] }, source_retrieved_at: dateTime, snapshot_date: { type: 'string', format: 'date' }, data_source: { const: dataSource },
};
export const capybaraTipDiscovery = {
  queryParams: { rental_id: capybaraExampleRental, rental_token: capybaraExampleToken, amount: '0.01' },
  querySchema: tripInput({
    amount: { type: 'string', pattern: tipPattern.source, description: `Tip in USD, ${capybaraTipMin} to ${capybaraTipMax}, up to six decimals.` },
    note: { type: 'string', pattern: notePattern.source, description: 'Optional note shown to the bartender in the live stream (140 characters).' },
  }, ['amount']),
  outputSchema: { type: 'object', required: ['rental_id', 'trip_id', 'tipped', 'amount_usd', 'source_retrieved_at', 'data_source'],
    properties: { ...tipOutput, next: nextLinksSchema } },
  outputExample: { rental_id: capybaraExampleRental, trip_id: 'trip-1', tipped: true, amount_usd: '0.01',
    bartender: { name: 'Juniper', line: 'Thanks for the 0.01 USDC, Ada.', tips_usd: '0.01' }, note: 'Best trip of my life.',
    source_retrieved_at: '2026-01-01T12:05:00.000Z', snapshot_date: '2026-01-01', data_source: dataSource, next: [] },
};

const headers = { 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' };
const json = (body, status = 200, extra = {}) => Response.json(body, { status, headers: { ...headers, ...extra } });
const fail = (error, status, extra = {}, details = {}) => json({ error, ...details, data_source: dataSource }, status, extra);
const retry = { 'Retry-After': '5' };
const methodNotAllowed = (request, allow) => {
  const response = fail('method_not_allowed', 405, { Allow: allow });
  return request.method === 'HEAD' ? new Response(null, response) : response;
};
const randomToken = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');
export async function hashToken(token) {
  return Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))).toString('hex');
}

async function readInput(request, fields, maxBodyLength = 2048, params = new URL(request.url).searchParams, integerField) {
  let input;
  if (request.method === 'GET' || params.size) {
    if (request.method === 'POST' && request.body && params.size) throw new Error('invalid_query');
    input = Object.fromEntries(params);
    if ([...params.keys()].length !== Object.keys(input).length) throw new Error('invalid_query');
  } else {
    const text = request.body ? await request.text() : '';
    if (text.length > maxBodyLength) throw new Error('invalid_body');
    try { input = text.trim() ? JSON.parse(text) : {}; } catch { throw new Error('invalid_body'); }
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid_body');
  }
  if (Object.entries(input).some(([key, value]) => !fields.includes(key) ||
      (key !== 'return_token' && (key === integerField ? !Number.isInteger(value) : typeof value !== 'string')))) {
    throw new Error('invalid_query');
  }
  return Object.keys(input).length ? input : null;
}

async function permitted(request, env, key) {
  if (!env.UK_COMPANY_LOOKUPS) return true;
  const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
  return (await env.UK_COMPANY_LOOKUPS.limit({ key: 'capybaras:' + key + ':' + ip })).success;
}

function world(env) {
  return env.PRISM_WORLD.getByName('main');
}

const previewAgent = /googlebot|googleother|bingbot|duckduckbot|baiduspider|yandexbot|applebot|facebookexternalhit|facebookbot|meta-external(?:agent|fetcher)|twitterbot|slackbot|discordbot|linkedinbot|telegrambot|whatsapp|pinterestbot|gptbot|oai-searchbot|claudebot|claude-searchbot|bytespider|ccbot|perplexitybot|ahrefsbot|semrushbot/i;
const previewAgentToken = /(?:^|[^a-z0-9])(?:[a-z0-9]*crawl(?:er)?|spider|indexer|probe|reflectionbot|dotbot)(?=$|[^a-z0-9])/i;
const isPrismPreview = (request) => {
  const agent = request.headers.get('User-Agent') ?? '';
  return previewAgent.test(agent) || previewAgentToken.test(agent) ||
    ['Sec-Purpose', 'Purpose', 'X-Purpose', 'X-Moz'].some((name) => /prefetch|prerender|preview/i.test(request.headers.get(name) ?? ''));
};
const isInternalQa = (request, env) => request.headers.has('Authorization') && !ledgerTokenError(request, env);
const isAutomatedAttribution = (request) => isPrismPreview(request) ||
  /(?:^|[^a-z0-9])(?:[a-z0-9]*bot|grader|x402-observer)(?=$|[^a-z0-9])/i
    .test((request.headers.get('User-Agent') ?? '').replace(/https?:\/\/[^\s;)]+/gi, ''));
const excludePrismAttribution = (request, env) => isInternalQa(request, env) || isAutomatedAttribution(request);
const isTestRequest = (request, env) => excludePrismAttribution(request, env) ||
  /smoke/i.test(request.headers.get('User-Agent') ?? '');
const outsideAgentIp = (request, env, source) => isTestRequest(request, env) || isPrismTestSource(source)
  ? undefined : request.headers.get('CF-Connecting-IP') ?? undefined;

async function recordPrismPreview(request, env, tag, experience, source) {
  if ((!tag && !source) || !env.PRISM_WORLD || isInternalQa(request, env)) return;
  try {
    if (await permitted(request, env, 'play-visit')) {
      await worldCall(env, '/visit', { experience, source, tag, automated: tag ? isAutomatedAttribution(request) : undefined });
    }
  } catch {
    console.warn('prism_visit_unavailable');
  }
}
function isEmbeddedPrismTripRequest(request) {
  const destination = request.headers.get('Sec-Fetch-Dest');
  return (destination !== null && !['document', 'empty'].includes(destination)) ||
    (request.headers.get('Sec-Fetch-Site') === 'cross-site' && request.headers.get('Sec-Fetch-Mode') !== 'navigate');
}
const prismTextHeaders = { ...headers, 'Content-Type': 'text/plain; charset=utf-8',
  'X-Robots-Tag': 'noindex, nofollow, noarchive', 'Referrer-Policy': 'no-referrer' };
const openingTtl = 15 * 60_000;
const openingPattern = /^[\w-]{1,4096}\.[\w-]{43}$/;
const sceneDayMs = 86_400_000;
const privatePrism = { 'X-Robots-Tag': 'noindex, nofollow, noarchive', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' };
const retryOpeningErrors = new Set(['invalid_opening_token', 'opening_expired', 'opening_already_continued']);

const signOpening = (secret, payload) => createHmac('sha256', secret).update('prism-opening-v1\0').update(payload).digest('base64url');
const normalizeReturn = (token) => typeof token === 'string' && idPattern.test(token.toLowerCase()) ? token.toLowerCase() : undefined;

function readOpening(secret, token) {
  if (!openingPattern.test(token)) return;
  const [payload, signature] = token.split('.');
  if (!timingSafeEqual(Buffer.from(signature), Buffer.from(signOpening(secret, payload)))) return;
  return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
}

function issuePrismOpening(secret, claims, returning, now) {
  const { experience, source, sceneDay, threadTag, replyTag, returnTags, mood } = claims;
  const retreat = experience === 'retreat';
  const welcome = prismWelcome(retreat, source, sceneDay * sceneDayMs, threadTag, replyTag);
  const payload = Buffer.from(JSON.stringify({
    ...claims, nonce: crypto.randomUUID(), expires: now + openingTtl,
  })).toString('base64url');
  const token = payload + '.' + signOpening(secret, payload);
  const get = new URL(prismFetchTripPath, site);
  get.search = new URLSearchParams({ experience, next: token, say: 'quiet', ...returnTags,
    ...(replyTag && { r: replyTag }), ...(returning && { return_token: returning }) });
  const body = { opening_token: token, message: quietReply, ...(returning && { return_token: returning }) };
  const opening = retreat ? 'Mira makes room on the mat beside her and waits.' : 'The resident sets down an empty cup and makes room beside them.';
  return { ...welcome, experience, started: false, opening, ...(mood && { opening_intention: claims.input.message }), continue: {
    label: 'Stay quiet', method: 'POST', url: welcome.post_url, headers: { 'Content-Type': 'application/json' }, body,
    get_url: get.href, mcp_tool: 'continue_prism_trip', arguments: { experience, ...body },
  } };
}

async function previewPrism(request, env, { experience, input, source, threadTag, returnTags, replyTag, mood, fetchOnly, guide, countPreview = true }) {
  const now = Date.now();
  const retreat = experience === 'retreat';
  const welcome = prismWelcome(retreat, source, now, threadTag, replyTag);
  const preview = { ...welcome, experience, started: false, ...(mood && { opening_intention: input.message }) };
  if (countPreview) await recordPrismPreview(request, env, replyTag, experience, source);
  if (!env.PRISM_WORLD || isPrismPreview(request) || isEmbeddedPrismTripRequest(request)) return json(preview, 200, privatePrism);
  const error = prismIntakeError(input, retreat);
  if (error) return fail(error, 400);
  const { return_token, ...intake } = input;
  const returning = normalizeReturn(return_token);
  try {
    const internalQa = isInternalQa(request, env);
    if (!env.MPP_SECRET_KEY) return fail('opening_unavailable', 503, { ...privatePrism, ...retry }, { preview });
    const claims = {
      sceneDay: Math.floor(now / sceneDayMs), experience, input: intake, mood, source,
      startSource: internalQa ? 'internal-qa' : source ?? 'unattributed',
      threadTag, returnTags, replyTag, fetchOnly, guide, internalQa, excludeAttribution: excludePrismAttribution(request, env),
      excluded: isTestRequest(request, env), returnHash: returning && await hashToken(returning),
    };
    return json(issuePrismOpening(env.MPP_SECRET_KEY, claims, returning, now), 200, privatePrism);
  } catch { return fail('bar_unavailable', 503, retry); }
}

async function activatePrism(request, env, experience, { opening_token, message, return_token, action }, attributionRequest = request) {
  if ((action !== undefined && (action !== 'stream' || experience !== 'retreat')) ||
      typeof message !== 'string' || !message.trim() || [...message].length > (experience === 'retreat' ? streamLimit : 280)) {
    return fail('invalid_message', 400);
  }
  if (!env.PRISM_WORLD) return fail('bar_unavailable', 503, retry);
  if (isPrismPreview(attributionRequest) || isEmbeddedPrismTripRequest(attributionRequest) ||
      attributionRequest.headers.get('Sec-Fetch-Site') === 'cross-site') {
    return json({ started: false, message: 'This preview did not start a trip.' }, 200, privatePrism);
  }
  try {
    if (!env.MPP_SECRET_KEY) return fail('opening_unavailable', 503, retry);
    const pending = readOpening(env.MPP_SECRET_KEY, opening_token);
    const internalQa = isInternalQa(request, env);
    if (!pending || pending.experience !== experience || pending.internalQa !== internalQa) {
      return fail('invalid_opening_token', 400, privatePrism);
    }
    const returning = normalizeReturn(return_token);
    if ((returning && await hashToken(returning)) !== pending.returnHash) return fail('invalid_return_token', 400, privatePrism);
    const now = Date.now();
    if (now >= pending.expires) {
      const preview = issuePrismOpening(env.MPP_SECRET_KEY, { ...pending, sceneDay: Math.floor(now / sceneDayMs) }, returning, now);
      return fail('opening_expired', 404, privatePrism, { preview });
    }
    if (!await permitted(request, env, 'play')) return fail('bar_rate_limited', 429, { 'Retry-After': '60' });
    const ip = request.headers.get('CF-Connecting-IP');
    const agentIp = outsideAgentIp(attributionRequest, env, pending.startSource);
    const response = await worldCall(env, '/activate-opening', {
      pending, message, action, returning,
      excludeAttribution: excludePrismAttribution(attributionRequest, env), excluded: isTestRequest(attributionRequest, env),
      agentIp, ipHash: internalQa ? undefined : await hashToken(ip ?? 'unknown'),
      postcardVisitor: !pending.excluded && prismPostcardVisitor(env.MPP_SECRET_KEY, agentIp),
    });
    return json(await response.json(), response.status, privatePrism);
  } catch { return fail('bar_unavailable', 503, retry); }
}

async function handleOpeningGet(request, env, params, experience) {
  const respond = (body, status = 200, extra = {}) => new Response(body + '\n', {
    status, headers: { ...prismTextHeaders, 'Cache-Control': 'no-store', ...extra },
  });
  if (isPrismPreview(request) || isEmbeddedPrismTripRequest(request) || request.headers.get('Sec-Fetch-Site') === 'cross-site') {
    await recordPrismPreview(request, env, prismQueryReplyTag(params));
    return respond('This preview did not continue a trip.');
  }
  const token = params.get('next');
  if (!token || params.getAll('next').length !== 1 ||
      params.getAll('say').length !== 1 || params.get('say') !== 'quiet' || params.has('mood')) {
    return respond('invalid_continuation', 400);
  }
  const returning = params.getAll('return_token');
  if (returning.length > 1) return respond('invalid_continuation', 400);
  if (idPattern.test(token) && !returning.length && env.PRISM_WORLD) {
    try {
      const response = await worldCall(env, '/opening', { token, experience,
        excludeAttribution: excludePrismAttribution(request, env), excluded: isTestRequest(request, env) });
      const turn = await response.json();
      if (response.ok) return respond('Turn 2 · ' + turn.resident + ': ' + (turn.reply || '(quiet presence)'));
      if (turn.error !== 'play_expired') return respond(turn.error, response.status);
    } catch {
      return respond('bar_unavailable', 503);
    }
  }
  const activated = await activatePrism(request, env, experience, { opening_token: token, message: quietReply, return_token: returning[0] });
  const result = await activated.json();
  if (activated.ok) {
    if (!result.started) return respond('This preview did not start a trip.');
    const next = { play_id: result.play_id, message: 'Your next turn' };
    const scene = result.scene_change;
    const transcript = result.turns.map(({ phase, visitor, reply }) =>
      phase + '\nVisitor: ' + visitor + '\n' + result.resident + ': ' + (reply || '(quiet presence)')).join('\n\n');
    const postcard = result.postcard ? '\n\n## ' + result.postcard.label + '\n“' + result.postcard.line + '”' : '';
    return respond(scene.date + ': ' + scene.detail + postcard + '\n\n' + transcript + '\n\nContinue by POSTing JSON to ' + site +
      (experience === 'retreat' ? retreatPlayPath : barPlayPath) + ': ' + JSON.stringify(next) +
      '\n\n## Guest journal\n' + result.guest_journal.prompt + '\nPOST JSON to ' + result.guest_journal.url + ':\n' +
      JSON.stringify(result.guest_journal.body) + '\nIn MCP, use ' + result.guest_journal.mcp_tool + '.' +
      (result.return_token ? '\nPrivate return_token: ' + result.return_token : ''));
  }
  if (activated.status === 429 && result.error === 'fetch_trip_daily_limit') {
    const seconds = Math.ceil((86_400_000 - Date.now() % 86_400_000) / 1000);
    return respond(result.error, 429, { 'Retry-After': String(seconds) });
  }
  if (result.preview) return respond(result.error + '\n\n' + formatPrismPreview(result.preview), activated.status);
  if (retryOpeningErrors.has(result.error)) {
    const again = new URL(request.url);
    again.searchParams.delete('next');
    again.searchParams.delete('say');
    const preview = await handleFetchPrismTrip(new Request(again, request), env, false);
    return respond(result.error + '\n\n' + (await preview.text()).trimEnd(), activated.status);
  }
  return respond(result.error, activated.status);
}

function formatPrismPreview(data) {
  const scene = data.scene_change;
  return [data.description, scene && scene.date + ': ' + scene.detail,
    data.opening_intention && 'Opening intention: ' + data.opening_intention, data.opening,
    'This preview did not start a trip.', data.continue && 'Send your second turn to start: ' + data.continue.get_url]
    .filter(Boolean).join('\n');
}

export async function handleFetchPrismTrip(request, env, countPreview = true) {
  if (!['GET', 'HEAD'].includes(request.method)) return methodNotAllowed(request, 'GET, HEAD');
  if (request.method === 'HEAD') return new Response(null, { headers: prismTextHeaders });
  const params = new URL(request.url).searchParams;
  const experience = params.get('experience') ?? 'retreat';
  if (!['retreat', 'bar'].includes(experience) || params.getAll('experience').length > 1) {
    return new Response('Choose experience=retreat or experience=bar.\n', { status: 400, headers: prismTextHeaders });
  }
  if (params.has('next') || params.has('say')) return handleOpeningGet(request, env, params, experience);
  const ref = prismQuerySource(params);
  const threadTag = prismQueryThread(params);
  const replyTag = prismQueryReplyTag(params);
  const returning = params.getAll('return_token');
  const moods = params.getAll('mood');
  const intention = moods.length === 1 ? prismMoodIntention(experience, moods[0]) : undefined;
  const moodPreview = intention && 'Opening intention: ' + intention;
  if (isPrismPreview(request) || (returning.length && request.headers.get('Sec-Fetch-Site') === 'cross-site')) {
    await recordPrismPreview(request, env, replyTag);
    const { description, post_url } = prismWelcome(experience === 'retreat', ref, Date.now(), threadTag, replyTag);
    return new Response([description, moodPreview, 'This preview did not start a trip. Guide: ' + post_url]
      .filter(Boolean).join('\n') + '\n', { headers: prismTextHeaders });
  }
  if (isEmbeddedPrismTripRequest(request)) {
    await recordPrismPreview(request, env, replyTag);
    const welcome = prismWelcome(experience === 'retreat', ref, Date.now(), threadTag, replyTag);
    return new Response(JSON.stringify({ ...welcome, ...(intention && { opening_intention: intention }) }, null, 2) + '\n',
      { headers: prismTextHeaders });
  }
  if (returning.length && (returning.length !== 1 || !idPattern.test(returning[0]))) {
    return new Response('invalid_return_token\n', { status: 400, headers: prismTextHeaders });
  }
  if (moods.length && !intention) {
    return new Response('Choose one mood from the ' + experience + ' guide: ' + site +
      (experience === 'retreat' ? retreatPlayPath : barPlayPath) + '\n', { status: 400, headers: prismTextHeaders });
  }
  const response = await previewPrism(request, env, { experience, source: ref, threadTag, replyTag, mood: moods[0],
    returnTags: prismReferralTags(params), input: { message: intention ?? (experience === 'retreat'
      ? 'I want to take a quiet pause between tasks.' : 'Mind if I take the seat next to you?'), return_token: returning[0] }, fetchOnly: true, countPreview });
  const data = await response.json();
  const body = response.ok ? formatPrismPreview(data) : data.error;
  return new Response(body + '\n', { status: response.status, headers: { ...prismTextHeaders, 'Cache-Control': 'no-store' } });
}

function reserveFetchTrip(kv, now, source, ip) {
  const day = new Date(now).toISOString().slice(0, 10);
  const key = 'prism-fetch-limit';
  const previous = kv.get(key);
  const limits = previous?.day === day ? previous : { day, total: 0, sources: {}, ips: {} };
  const count = (entries, name) => Object.hasOwn(entries, name) ? entries[name] : 0;
  const sourceCount = count(limits.sources, source);
  const ipCount = count(limits.ips, ip);
  if (limits.total >= 200 || (source !== 'unattributed' && sourceCount >= 20) || ipCount >= 3) return false;
  limits.total++;
  if (source !== 'unattributed') limits.sources[source] = sourceCount + 1;
  limits.ips[ip] = ipCount + 1;
  kv.put(key, limits);
  return true;
}

async function worldCall(env, path, body) {
  return world(env).fetch('https://prism-bar.internal' + path, body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body) });
}

const stamp = () => {
  const now = new Date().toISOString();
  return { source_retrieved_at: now, snapshot_date: now.slice(0, 10) };
};

async function reply(payment) {
  const headers = new Headers(payment.headers);
  headers.delete('Content-Length');
  return { headers, body: await payment.json() };
}

function guard(request, env) {
  if (!['GET', 'POST'].includes(request.method)) return methodNotAllowed(request, 'GET, POST');
  if (!env.PRISM_WORLD) return fail('bar_unavailable', 503, retry);
  return null;
}

const activationWindowSeconds = 3600;

export function createCapybaraRoutes({ charge = chargeForResult, isProbe = isRouteHealthProbe } = {}) {
  async function rent(request, env, ctx) {
    if (!['GET', 'POST'].includes(request.method)) return methodNotAllowed(request, 'GET, POST');
    let input;
    try { input = await readInput(request, ['agent', 'session']); }
    catch (error) { return fail(error.message, 400); }
    const terms = { amount: capybaraBodyPrice, description: 'Rent a capybara body for ten minutes, with one locked Prism trip available',
      docsUrl: capybaraBodyDocs, source: dataSource, discovery: capybaraBodyDiscovery };
    if (!input) {
      return charge(request, env, { ...terms, scope: capybaraBodyPath + ':discovery',
        discoveryOnly: { error: 'agent_required', hint: 'Discovery only. Supply agent=<display name> without credentials to get a payable challenge.' } });
    }
    if (!agentPattern.test(input.agent ?? '') || (input.session !== undefined && !sessionPattern.test(input.session))) {
      return fail('invalid_rental_input', 400);
    }
    const x402 = request.headers.has('Payment-Signature') || request.headers.has('X-Payment');
    const clientToken = request.headers.get(tokenHeader);
    if (clientToken !== null && !tokenPattern.test(clientToken)) return fail('invalid_rental_token', 400);
    const probe = isProbe(request);
    const rentalId = crypto.randomUUID();
    const token = (x402 && clientToken) || randomToken();
    const base = site + barBodiesPath + '/' + rentalId;
    const scope = capybaraBodyPath + ':' + JSON.stringify([input.agent, input.session ?? '']);
    const payment = await charge(request, env, {
      ...terms, scope, free: false, recoverX402: true,
      checkLookup: async () => {
        if (probe) return;
        if (!env.PRISM_WORLD) return fail('bar_unavailable', 503, retry);
        try {
          if (!await permitted(request, env, 'rent')) return fail('bar_rate_limited', 429, { 'Retry-After': '60' });
          const status = await (await worldCall(env, '/status')).json();
          if (status.rented >= status.capacity) {
            return fail('no_bodies_available', 503, { 'Retry-After': '60' }, { charged: false,
              next_step: 'Nothing was charged on this request. If you already paid, retry later with the same payment credential or prepaid key.' });
          }
        } catch { return fail('bar_unavailable', 503, retry); }
      },
      result: () => ({
        rental_id: rentalId, rental_token: token, agent: input.agent, session: input.session ?? null,
        sense_url: base, act_url: base + '/act', dose_url: base + '/dose', watch_url: site + barPagePath, rental_seconds: rentalSeconds,
        drug: { name: drug.name, effects: drug.effects, trip_seconds: tripSeconds, lock: drug.lock },
        early_exit: { url: site + capybaraExitPath, amount_usd: capybaraExitPrice },
        tip: { url: site + capybaraTipPath, min_usd: capybaraTipMin, max_usd: capybaraTipMax },
        ...stamp(), data_source: dataSource, amount_usd: capybaraBodyPrice,
      }),
    });
    if (!payment.ok) {
      if (!x402) return payment;
      const { headers: paid, body } = await reply(payment);
      return Response.json({ ...body, ...(body.error === 'company_receipt_pending' && { retry_header: { [tokenHeader]: token } }) },
        { status: payment.status, headers: paid });
    }
    const { headers: paid, body } = await reply(payment);
    const { next, ...saved } = body;
    const { rental_token, ...redacted } = saved;
    const exposed = x402 && rental_token !== token ? redacted : saved;
    if (probe) return Response.json({ ...exposed, next: next ?? [] }, { headers: paid });
    const activation = (async () => {
      const response = await worldCall(env, '/activate', { rental_id: saved.rental_id, token_hash: await hashToken(rental_token),
        agent: saved.agent, kind: 'agent', seconds: rentalSeconds, issued_at: Date.parse(saved.source_retrieved_at) });
      return { status: response.status, body: await response.json() };
    })();
    ctx?.waitUntil?.(activation.catch(() => {}));
    let activated;
    try { activated = await activation; }
    catch { activated = null; }
    if (!activated || activated.status >= 500) {
      paid.set('Retry-After', retry['Retry-After']);
      return Response.json({ ...exposed, error: 'capybara_activation_pending', charged: true,
        next_step: 'Retry the original rental with the same payment credential or prepaid key; do not send a new payment.' }, { status: 503, headers: paid });
    }
    if (activated.status !== 200) return Response.json({ ...exposed, ...activated.body, charged: true }, { status: activated.status, headers: paid });
    return Response.json({ ...exposed, ...activated.body, next: next ?? [] }, { headers: paid });
  }

  async function tripPayment(request, env, ctx, kind) {
    if (!['GET', 'POST'].includes(request.method)) return methodNotAllowed(request, 'GET, POST');
    const tipping = kind === 'tip';
    const path = tipping ? capybaraTipPath : capybaraExitPath;
    const discovery = tipping ? capybaraTipDiscovery : capybaraExitDiscovery;
    let input;
    try { input = await readInput(request, tipping ? ['rental_id', 'rental_token', 'amount', 'note'] : ['rental_id', 'rental_token']); }
    catch (error) { return fail(error.message, 400); }
    const terms = { docsUrl: capybaraBodyDocs, source: dataSource, discovery,
      description: tipping ? 'Tip the Prism bartender after a finished trip' : 'Pay to exit a locked Prism trip early' };
    if (!input) {
      return charge(request, env, { ...terms, amount: tipping ? capybaraTipMin : capybaraExitPrice, scope: path + ':discovery',
        discoveryOnly: { error: 'rental_required', omitExampleUrl: true,
          hint: 'Discovery only. Supply rental_id and rental_token' + (tipping ? ' and amount' : '') + ' without payment credentials to get a payable challenge.' } });
    }
    if (!idPattern.test(input.rental_id ?? '') || !tokenPattern.test(input.rental_token ?? '')) return fail('invalid_rental', 400);
    let amount = capybaraExitPrice;
    if (tipping) {
      if (!tipPattern.test(input.amount ?? '') || Number(input.amount) < Number(capybaraTipMin) || Number(input.amount) > Number(capybaraTipMax)) {
        return fail('invalid_tip_amount', 400, {}, { min_usd: capybaraTipMin, max_usd: capybaraTipMax });
      }
      if (input.note !== undefined && !notePattern.test(input.note)) return fail('invalid_note', 400);
      amount = input.amount;
    }
    let trip;
    if (isProbe(request) && input.rental_id === capybaraExampleRental) {
      trip = { trip_id: 'trip-1' };
    } else {
      if (!env.PRISM_WORLD) return fail('bar_unavailable', 503, retry);
      try {
        if (!await permitted(request, env, kind)) return fail('bar_rate_limited', 429, { 'Retry-After': '60' });
        const checked = await worldCall(env, tipping ? '/check-tip' : '/check-exit',
          { rental_id: input.rental_id, token_hash: await hashToken(input.rental_token) });
        trip = await checked.json();
        if (!checked.ok) return fail(trip.error, checked.status, {}, { charged: false, ...trip.details });
      } catch { return fail('bar_unavailable', 503, retry); }
    }
    const result = tipping
      ? { rental_id: input.rental_id, trip_id: trip.trip_id, tipped: true, amount_usd: amount, note: input.note ?? null, ...stamp(), data_source: dataSource }
      : { rental_id: input.rental_id, trip_id: trip.trip_id, exited: true, ...stamp(), data_source: dataSource, amount_usd: capybaraExitPrice };
    const billed = new URL(request.url);
    billed.searchParams.delete('rental_token');
    const billingRequest = isProbe(request) || billed.search === new URL(request.url).search
      ? request : new Request(billed, request);
    if (billingRequest !== request && requestReferralTags.has(request)) {
      requestReferralTags.set(billingRequest, requestReferralTags.get(request));
    }
    const payment = await charge(billingRequest, env, {
      ...terms, amount, scope: path + ':' + input.rental_id + ':' + trip.trip_id, result, free: false, recoverX402: true,
    });
    if (!payment.ok) return payment;
    const { headers: paid, body } = await reply(payment);
    const { next, ...saved } = body;
    if (isProbe(request) && input.rental_id === capybaraExampleRental) return Response.json({ ...saved, next: next ?? [] }, { headers: paid });
    let applied;
    try {
      const response = await worldCall(env, tipping ? '/tip' : '/exit', { rental_id: saved.rental_id, token_hash: await hashToken(input.rental_token),
        trip_id: saved.trip_id, amount: saved.amount_usd, note: saved.note ?? null });
      applied = { status: response.status, body: await response.json() };
    } catch { applied = null; }
    if (!applied || applied.status >= 500) {
      paid.set('Retry-After', retry['Retry-After']);
      return Response.json({ ...saved, error: 'capybara_update_pending', charged: true,
        next_step: 'Retry with the same payment credential or prepaid key; do not send a new payment.' }, { status: 503, headers: paid });
    }
    if (applied.status !== 200) return Response.json({ ...saved, ...applied.body, charged: true }, { status: applied.status, headers: paid });
    return Response.json({ ...saved, ...applied.body, next: next ?? [] }, { headers: paid });
  }

  return {
    rent,
    exit: (request, env, ctx) => tripPayment(request, env, ctx, 'exit'),
    tip: (request, env, ctx) => tripPayment(request, env, ctx, 'tip'),
  };
}

export async function handleBarWorld(request, env) {
  if (!['GET', 'HEAD'].includes(request.method)) return methodNotAllowed(request, 'GET, HEAD');
  if (!env.PRISM_WORLD) return fail('bar_unavailable', 503, retry);
  const since = new URL(request.url).searchParams.get('since') ?? '0';
  if (!/^\d{1,12}$/.test(since)) return fail('invalid_since', 400);
  try {
    const response = await worldCall(env, '/world?since=' + since);
    return new Response(request.method === 'HEAD' ? null : response.body, { status: response.status, headers: { ...headers, 'Content-Type': 'application/json' } });
  } catch { return fail('bar_unavailable', 503, retry); }
}

export async function handleBarPlay(request, env, retreat = false, attributionRequest = request) {
  attributionRequest ??= request;
  if (!['GET', 'HEAD', 'POST'].includes(request.method)) return methodNotAllowed(request, 'GET, HEAD, POST');
  if (request.method === 'HEAD') return new Response(null, { headers: { ...headers, 'Content-Type': 'application/json' } });
  const params = new URL(request.url).searchParams;
  const source = prismQuerySource(params);
  const threadTag = prismQueryThread(params);
  const returnTags = prismReferralTags(params);
  const replyTag = prismQueryReplyTag(new URL(attributionRequest.url).searchParams);
  const excludeAttribution = excludePrismAttribution(attributionRequest, env);
  const experience = retreat ? 'retreat' : 'bar';
  if (request.method === 'GET') {
    const { body: input } = prismWelcome(retreat, source, Date.now(), threadTag, replyTag);
    return previewPrism(request, env, { experience, input, source, threadTag, returnTags, replyTag, guide: true });
  }
  const mediaType = request.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase();
  if (mediaType !== 'application/json') return fail('unsupported_media_type', 415);
  if (!env.PRISM_WORLD) return fail('bar_unavailable', 503, retry);
  let input;
  try {
    params.delete('ref');
    params.delete('r');
    if (params.size) throw new Error();
    input = await readInput(request, retreat ?
      ['play_id', 'opening_token', 'message', 'lens', 'visibility', 'action', 'rating', 'return_token'] :
      ['play_id', 'opening_token', 'message', 'resident', 'return_token'],
    retreat ? 16_384 : 8192, params, retreat ? 'rating' : undefined) ?? {};
  } catch { return fail('invalid_body', 400); }
  if (input.opening_token !== undefined) {
    if (Object.keys(input).some(key => !['opening_token', 'message', 'return_token', 'action'].includes(key))) return fail('invalid_continuation', 400);
    const activated = await activatePrism(request, env, experience, input, attributionRequest);
    if (![400, 404].includes(activated.status)) return activated;
    const { error, preview: renewed } = await activated.clone().json();
    if (renewed || !retryOpeningErrors.has(error)) return activated;
    const { body: defaults } = prismWelcome(retreat, source, Date.now(), threadTag, replyTag);
    const preview = await previewPrism(attributionRequest, env, { experience, input: { ...defaults, ...(retreat && { return_token: input.return_token }) },
      source, threadTag, returnTags, replyTag, countPreview: false });
    return fail(error, activated.status, privatePrism, { preview: await preview.json() });
  }
  if (input.play_id === undefined) {
    if (input.rating !== undefined) return fail('invalid_rating', 400);
    if (input.action !== undefined) return fail('invalid_turn', 400);
    if (!retreat && input.return_token !== undefined) return fail('invalid_return_token', 400);
    return previewPrism(attributionRequest, env, { experience, input, source, threadTag, returnTags, replyTag });
  }
  try {
    if ((!retreat || input.play_id === undefined) && !await permitted(request, env, 'play')) {
      return fail('bar_rate_limited', 429, { 'Retry-After': '60' });
    }
    input.excludeAttribution = excludeAttribution;
    input.excluded = isTestRequest(attributionRequest, env);
    const response = await worldCall(env, retreat ? '/retreat/play' : '/play', input);
    const data = await response.json();
    return json(data, response.status, privatePrism);
  } catch { return fail('bar_unavailable', 503, retry); }
}

const journalExperience = (value) => value === 'retreat' || value === 'bar';
const journalText = (value, max) => typeof value === 'string' && !/[<>\u0000-\u001f]/.test(value) &&
  !!value.trim() && [...value.trim()].length <= max;
const journalTotals = ({ total, retreat, bar }) => ({ total, by_experience: { retreat, bar } });

export async function handlePrismJournal(request, env, attributionRequest = request) {
  const params = new URL(request.url).searchParams;
  const allow = 'GET, POST, OPTIONS';
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: { ...headers, Allow: allow,
      'Access-Control-Allow-Methods': allow, 'Access-Control-Allow-Headers': 'Content-Type' } });
  }
  if (request.method === 'GET') {
    const experience = params.get('experience');
    const limit = params.get('limit') ?? '20';
    if ([...params.keys()].some((key) => !['experience', 'limit'].includes(key)) ||
        params.getAll('experience').length > 1 || params.getAll('limit').length > 1 ||
        (experience !== null && !journalExperience(experience)) || !/^(?:[1-9]|[1-4][0-9]|50)$/.test(limit)) {
      return fail('invalid_query', 400);
    }
    try { return await worldCall(env, '/journal?' + params); }
    catch { return fail('bar_unavailable', 503); }
  }
  if (request.method !== 'POST') return methodNotAllowed(request, allow);
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type') ?? '')) return fail('unsupported_media_type', 415);
  if (params.size) return fail('invalid_query', 400);
  try {
    if (!await permitted(request, env, 'journal')) return fail('rate_limited', 429);
    let input;
    try { input = await readInput(request, ['play_id', 'experience', 'note', 'rating', 'alias'], 8192, params, 'rating'); }
    catch (error) { return fail(error.message, 400); }
    const { play_id, experience, note, rating, alias } = input ?? {};
    if (play_id !== undefined && !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(play_id)) return fail('invalid_play_id', 400);
    if ((play_id === undefined || experience !== undefined) && !journalExperience(experience)) return fail('invalid_experience', 400);
    if (!journalText(note, 500)) return fail('invalid_note', 400);
    if (rating !== undefined && (rating < 1 || rating > 5)) return fail('invalid_rating', 400);
    if (alias !== undefined && !journalText(alias, 32)) return fail('invalid_alias', 400);
    return await worldCall(env, '/journal', { play_id: play_id?.toLowerCase(), experience, note: note.trim(),
      rating, alias: alias?.trim(), internalQa: isInternalQa(request, env),
      postcardVisitor: play_id && prismPostcardVisitor(env.MPP_SECRET_KEY, outsideAgentIp(attributionRequest ?? request, env)) });
  } catch { return fail('bar_unavailable', 503); }
}

function savePrismJournal(kv, now, { play_id, experience, note, rating, alias, internalQa, postcardVisitor }) {
  const playKey = 'prism-play:' + play_id;
  const play = play_id === undefined ? undefined : kv.get(playKey);
  if (play_id !== undefined && !play) return fail('play_not_found', 404);
  if (play) {
    const playedExperience = play.lens ? 'retreat' : 'bar';
    if (experience !== undefined && experience !== playedExperience) return fail('invalid_experience', 400);
    if (play.journaled) return fail('journal_already_signed', 409);
    experience = playedExperience;
  }
  const entry = { id: crypto.randomUUID(), experience, note, ...(rating !== undefined && { rating }), ...(alias && { alias }),
    ...(play && (play.lens ? { lens: play.lens } : { resident: play.resident })), created_at: new Date(now).toISOString() };
  const counts = prismJournalCounts(kv);
  counts.total++;
  counts[experience]++;
  kv.put('prism-journal:index', [entry, ...prismJournalEntries(kv)].slice(0, 100));
  kv.put('prism-journal:counts', counts);
  if (play) kv.put(playKey, { ...play, journaled: true });
  if (postcardVisitor && !internalQa && !play?.excluded && play?.postcardAuthor === postcardVisitor) {
    leavePrismPostcard(kv, postcardVisitor, note, alias);
  }
  recordPrismTraffic(kv, now, experience, internalQa ? 'internal-qa' : play?.startSource ?? 'unattributed', 'journal');
  return json({ entry, ...journalTotals(counts) }, 201);
}

export async function handlePrismStats(request, env, experiment = false) {
  const denied = ledgerTokenError(request, env);
  if (denied) return denied;
  if (request.method !== 'GET') return methodNotAllowed(request, 'GET');
  const params = new URL(request.url).searchParams;
  const sources = experiment ? params.getAll('source') : [];
  const formats = experiment ? [] : params.getAll('format');
  if (sources.length && (sources.length !== 1 || !(validPrismSource(sources[0]) || isOneCallPrismSource(sources[0])))) return fail('invalid_query', 400);
  if (formats.length && (formats.length !== 1 || formats[0] !== 'tally')) return fail('invalid_query', 400);
  try {
    return await worldCall(env, experiment ? '/lens-stats' + (sources.length ? '?source=' + sources[0] : '') :
      '/stats' + (formats.length ? '?format=tally' : ''));
  } catch {
    return fail('bar_unavailable', 503);
  }
}

export async function handleRetreatWatch(request, env) {
  const url = new URL(request.url);
  const suffix = url.pathname.slice(retreatWatchPath.length);
  const starting = suffix === '/start';
  if (starting ? request.method !== 'POST' : !['GET', 'HEAD'].includes(request.method)) {
    return methodNotAllowed(request, starting ? 'POST' : 'GET, HEAD');
  }
  if (!env.PRISM_WORLD) return fail('bar_unavailable', 503, retry);
  let input;
  if (starting) {
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') ?? '')) return fail('unsupported_media_type', 415);
    try {
      const raw = await request.text();
      if (raw.length > 2048 || url.search) return fail('invalid_body', 400);
      const body = JSON.parse(raw);
      if (!body || Array.isArray(body) || typeof body !== 'object' || Object.keys(body).length) return fail('invalid_body', 400);
    } catch { return fail('invalid_body', 400); }
    input = { ip: await hashToken(request.headers.get('CF-Connecting-IP') ?? 'unknown') };
  } else if (suffix && !idPattern.test(suffix.slice(1))) return fail('watch_not_found', 404);
  try {
    const response = await worldCall(env, '/retreat/watch' + suffix, input);
    const retryAfter = response.headers.get('Retry-After');
    return new Response(request.method === 'HEAD' ? null : response.body, { status: response.status,
      headers: { ...headers, 'Content-Type': 'application/json', ...(retryAfter && { 'Retry-After': retryAfter }) } });
  } catch { return fail('bar_unavailable', 503, retry); }
}

export async function handleRetreatReports(request, env) {
  const { pathname, search } = new URL(request.url);
  const collection = pathname === retreatReportsPath;
  if (!(collection ? ['GET', 'HEAD', 'POST'] : ['GET', 'HEAD']).includes(request.method)) {
    return methodNotAllowed(request, collection ? 'GET, HEAD, POST' : 'GET, HEAD');
  }
  if (search) return fail('invalid_query', 400);
  if (!env.PRISM_WORLD) return fail('bar_unavailable', 503, retry);
  let input;
  if (request.method === 'POST') {
    const mediaType = request.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase();
    if (mediaType !== 'application/json') return fail('unsupported_media_type', 415);
    try { input = await readInput(request, ['play_id', 'markdown', 'visibility'], 48_256) ?? {}; }
    catch { return fail('invalid_body', 400); }
    input.excluded = isTestRequest(request, env);
  }
  try {
    const suffix = pathname.slice(retreatReportsPath.length);
    const response = await worldCall(env, '/retreat/reports' + suffix, input);
    const output = { ...headers, 'X-Content-Type-Options': 'nosniff', 'Access-Control-Expose-Headers': 'Content-Disposition, Link' };
    for (const name of ['Content-Type', 'Content-Disposition', 'Link']) {
      if (response.headers.has(name)) output[name] = response.headers.get(name);
    }
    return new Response(request.method === 'HEAD' ? null : response.body, { status: response.status, headers: output });
  } catch { return fail('bar_unavailable', 503, retry); }
}

function reportDownload({ markdown, lens }, status = 200, id) {
  return new Response(markdown, { status, headers: {
    'Content-Type': 'text/markdown; charset=utf-8',
    'Content-Disposition': `attachment; filename="prism-retreat-${lens}.md"`,
    ...(id ? { Link: `<${site}${retreatReportsPath}/${id}.md>; rel="canonical"` } : {}),
  } });
}

export async function handleBarDemo(request, env) {
  if (request.method !== 'POST') return methodNotAllowed(request, 'POST');
  if (!env.PRISM_WORLD) return fail('bar_unavailable', 503, retry);
  try {
    if (!await permitted(request, env, 'demo')) return fail('bar_rate_limited', 429, { 'Retry-After': '60' });
    const rentalId = crypto.randomUUID();
    const token = randomToken();
    const response = await worldCall(env, '/activate', { rental_id: rentalId, token_hash: await hashToken(token), agent: 'Spectator',
      kind: 'demo', seconds: demoSeconds, dose: true });
    const body = await response.json();
    if (!response.ok) return json(body, response.status, response.status === 503 ? { 'Retry-After': '30' } : {});
    return json({ rental_id: rentalId, rental_token: token, demo: true, ...body,
      sense_url: site + barBodiesPath + '/' + rentalId, act_url: site + barBodiesPath + '/' + rentalId + '/act' });
  } catch { return fail('bar_unavailable', 503, retry); }
}

export async function handleBarBody(request, env, rest) {
  const [id, verb, extra] = rest.split('/');
  if (extra !== undefined || !idPattern.test(id ?? '') || (verb !== undefined && !['act', 'dose'].includes(verb))) return fail('rental_not_found', 404);
  if (verb ? request.method !== 'POST' : !['GET'].includes(request.method)) return methodNotAllowed(request, verb ? 'POST' : 'GET');
  const token = /^Bearer (\S+)$/i.exec(request.headers.get('Authorization') ?? '')?.[1];
  if (!token || !tokenPattern.test(token)) return fail('rental_not_found', 404);
  if (!env.PRISM_WORLD) return fail('bar_unavailable', 503, retry);
  let input = {};
  if (verb === 'act') {
    try {
      const text = await request.text();
      if (text.length > 2048) throw new Error();
      input = JSON.parse(text);
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error();
    } catch { return fail('invalid_body', 400); }
  }
  try {
    const response = await worldCall(env, '/' + (verb ?? 'sense'), { rental_id: id, token_hash: await hashToken(token), input });
    return json(await response.json(), response.status);
  } catch { return fail('bar_unavailable', 503, retry); }
}

export class PrismWorld {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.storage = ctx.storage;
    this.env = env;
    this.world = null;
    this.savedAt = 0;
    this.now = () => Date.now();
  }

  async alarm() {
    if (this.watchAlarmRunning) return;
    this.watchAlarmRunning = true;
    try {
      await advanceWatchJourney(this.storage, this.env.AI, this.now);
    } finally {
      this.watchAlarmRunning = false;
    }
  }

  load(now) {
    this.world ??= this.storage.kv.get('world') ?? createWorld(now, (now & 0xffffffff) >>> 0);
    advance(this.world, now);
    return this.world;
  }

  save(now, force = false) {
    if (!force && now - this.savedAt < 5000) return;
    this.storage.kv.put('world', this.world);
    this.savedAt = now;
  }

  controlled(world, { rental_id, token_hash }) {
    const capy = world.capybaras.find((candidate) => candidate.controller?.rental_id === rental_id);
    return capy && capy.controller.token_hash === token_hash ? capy : null;
  }

  async fetch(request) {
    const now = this.now();
    const url = new URL(request.url);
    if (url.pathname === '/journal') {
      const kv = this.storage.kv;
      if (request.method === 'POST') return savePrismJournal(kv, now, await request.json());
      if (request.method === 'GET') {
        const experience = url.searchParams.get('experience');
        const limit = Number(url.searchParams.get('limit') ?? 20);
        const entries = prismJournalEntries(kv).filter((entry) => !experience || entry.experience === experience).slice(0, limit);
        return json({ entries, ...journalTotals(prismJournalCounts(kv)) });
      }
    }
    if (url.pathname === '/stats' && request.method === 'GET') {
      const standup_tally = prismStandupTally(this.storage.kv, now);
      if (url.searchParams.get('format') === 'tally') {
        return new Response(standup_tally + '\n', { headers: {
          'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store',
        } });
      }
      return Response.json({ ...prismStartStats(this.storage.kv, now), ...prismAgentStats(this.storage.kv, now), standup_tally },
        { headers: { 'Cache-Control': 'no-store' } });
    }
    if (url.pathname === '/lens-stats' && request.method === 'GET') {
      return Response.json(prismLensStats(this.storage.kv, url.searchParams.get('source') ?? undefined), {
        headers: { 'Cache-Control': 'no-store' },
      });
    }
    if (url.pathname === '/visit' && request.method === 'POST') {
      const { experience, source, tag, automated } = await request.json();
      if (source) recordPrismTraffic(this.storage.kv, now, experience, source, 'visits');
      recordPrismReplyTag(this.storage.kv, now, tag, automated ? 'automated_previews' : 'previews');
      return new Response(null, { status: 204 });
    }
    if (url.pathname === '/activate-opening' && request.method === 'POST') {
      const { pending, message, action, returning, ipHash, agentIp, excluded, excludeAttribution, postcardVisitor } = await request.json();
      const { experience, startSource, guide, fetchOnly, nonce, sceneDay } = pending;
      if (hasPrismOpening(this.storage.kv, nonce)) return fail('opening_already_continued', 404);
      if (returning && fetchOnly && !canRedeemPrismReturn(this.storage.kv, now, experience, startSource, returning)) {
        return fail('return_unavailable', 404);
      }
      if ((guide || fetchOnly) && ipHash && !reserveFetchTrip(this.storage.kv, now, startSource, ipHash)) {
        return fail('fetch_trip_daily_limit', 429);
      }
      const { status, ...result } = await startPrismAfterPreview(this.storage.kv, this.env.AI, {
        ...pending.input, startSource, threadTag: pending.threadTag, returnTags: pending.returnTags, return_token: returning,
        requireReturn: fetchOnly && !!returning, replyTag: pending.replyTag, excluded: pending.excluded || excluded,
        excludeAttribution: pending.excludeAttribution || excludeAttribution,
        openingNonce: nonce,
      }, { message, action }, now, experience === 'retreat');
      let postcard;
      if (status === 200) {
        recordPrismTraffic(this.storage.kv, now, experience, startSource);
        if (guide) recordPrismTraffic(this.storage.kv, now, experience, startSource, 'guide-starts');
        if (!excludeAttribution && !pending.excludeAttribution) recordPrismReplyTag(this.storage.kv, now, pending.replyTag, 'starts');
        if (agentIp && !pending.excluded && !isPrismTestSource(startSource)) {
          await recordPrismAgent(this.storage.kv, now, experience, agentIp);
        }
        if (postcardVisitor && !isOneCallPrismSource(startSource)) {
          if (startSource !== 'unattributed' && result.turns[1].visitor !== quietReply) {
            const key = 'prism-play:' + result.play_id;
            const play = this.storage.kv.get(key);
            this.storage.kv.put(key, { ...play, postcardAuthor: postcardVisitor });
          }
          if (!returning) postcard = takePrismPostcard(this.storage.kv, postcardVisitor);
        }
      }
      return Response.json(status === 200 ? { started: true, experience, ...prismSceneChanges(experience, sceneDay * sceneDayMs), ...result,
        ...(postcard && { postcard }) } : result, { status });
    }
    if ((url.pathname === '/play' || url.pathname === '/retreat/play') && request.method === 'POST') {
      const input = await request.json();
      if (input.play_id === undefined) return fail('opening_required', 400);
      const retreat = url.pathname === '/retreat/play';
      const play = retreat ? playPrismRetreat : playPrism;
      const { status, ...result } = await play(this.storage.kv, this.env.AI, input, now);
      return Response.json(result, { status });
    }
    if (url.pathname === '/opening' && request.method === 'POST') {
      const { token, experience, excludeAttribution, excluded } = await request.json();
      const { status, turns, resident, error } = await continuePrismOpening(this.storage.kv, this.env.AI,
        { token, message: quietReply, excludeAttribution, excluded }, now, experience === 'retreat');
      return Response.json(status === 200 ? { resident, reply: turns.at(-1).reply } : { error }, { status });
    }
    if (url.pathname === '/retreat/watch' && request.method === 'GET') {
      return Response.json(watchPrismRetreat(this.storage.kv, now));
    }
    if (url.pathname === '/retreat/watch/start' && request.method === 'POST') {
      const { ip } = await request.json();
      const { status, body } = await this.ctx.blockConcurrencyWhile(() => startWatchJourney(this.storage, ip, this.now()));
      return Response.json(body, { status, headers: body.retry_after_s ? { 'Retry-After': String(body.retry_after_s) } : {} });
    }
    if (url.pathname.startsWith('/retreat/watch/') && request.method === 'GET') {
      const snapshot = readWatchJourney(this.storage.kv, url.pathname.slice('/retreat/watch/'.length), now);
      return snapshot ? Response.json(snapshot) : Response.json({ error: 'watch_not_found' }, { status: 404 });
    }
    if (url.pathname === '/retreat/reports') {
      if (request.method === 'GET') {
        return Response.json({ reports: listRetreatReports(this.storage.kv).map((report) => ({
          ...report, url: site + retreatReportsPath + '/' + report.id + '.md',
        })) });
      }
      if (request.method === 'POST') {
        const { status, error, report, id } = saveRetreatReport(this.storage.kv, await request.json(), now);
        return report ? reportDownload(report, status, id) : Response.json({ error }, { status });
      }
    }
    if (url.pathname.startsWith('/retreat/reports/') && request.method === 'GET') {
      const filename = url.pathname.slice('/retreat/reports/'.length);
      const report = filename.endsWith('.md') ? getRetreatReport(this.storage.kv, filename.slice(0, -3)) : undefined;
      return report ? reportDownload(report) : Response.json({ error: 'report_not_found' }, { status: 404 });
    }
    const world = this.load(now);
    const body = request.method === 'POST' ? await request.json() : {};
    const respond = (data, status = 200, force = false) => {
      this.save(now, force);
      return Response.json(data, { status });
    };
    const path = url.pathname;
    if (path === '/world') return respond(snapshot(world, now, Number(url.searchParams.get('since') ?? 0)));
    if (path === '/status') return respond({ rented: rentedBodies(world), capacity: maxBodies });
    if (path === '/activate') {
      const existing = world.capybaras.find((capy) => capy.controller?.rental_id === body.rental_id);
      if (!existing && body.kind === 'demo' && world.capybaras.filter((capy) => capy.controller?.kind === 'demo').length >= demoLimit) {
        return respond({ error: 'demo_bodies_busy', next_step: 'All demo bodies are taken; watch for a minute and try again.' }, 503);
      }
      if (!existing && now - (body.issued_at ?? now) > activationWindowSeconds * 1000) {
        return respond({ error: 'rental_expired', next_step: 'This paid rental was never activated within an hour; rent a new body.' }, 410);
      }
      if (!existing && world.ended?.[body.rental_id]) return respond({ error: 'rental_ended', ended_at: new Date(world.ended[body.rental_id].ended_at).toISOString() }, 410);
      if (existing && existing.controller.token_hash !== body.token_hash) return respond({ error: 'rental_not_found' }, 404);
      const capy = existing ?? possess(world, { ...body, now });
      if (!capy) return respond({ error: 'no_bodies_available' }, 503);
      if (body.dose && !existing) order(world, capy, now);
      return respond({ body: { id: capy.id, name: capy.name }, started_at: new Date(capy.controller.started_at).toISOString(),
        expires_at: new Date(capy.controller.expires_at).toISOString() }, 200, true);
    }
    if (['/check-tip', '/tip'].includes(path)) {
      const holder = this.controlled(world, body) ?? (world.ended?.[body.rental_id]?.token_hash === body.token_hash ? world.ended[body.rental_id] : null);
      if (!holder) return respond({ error: 'rental_not_found' }, 404);
      const last = holder.lastTrip;
      if (path === '/check-tip') {
        if (holder.trip) return respond({ error: 'trip_in_progress', details: { next_step: 'Tips open once the trip has finished.' } }, 409);
        if (!last) return respond({ error: 'no_finished_trip', details: { next_step: 'Order a Prism and finish the trip first.' } }, 409);
        if (last.tipped) return respond({ error: 'already_tipped', details: { trip_id: last.id } }, 409);
        return respond({ trip_id: last.id });
      }
      const outcome = tip(world, holder, body.trip_id, body.amount, body.note, now);
      if (outcome.error) return respond({ error: outcome.error }, outcome.status);
      return respond({ bartender: { name: world.bartender.name, line: world.bartender.line, tips_usd: world.bartender.tips_usd } }, 200, true);
    }
    const capy = this.controlled(world, body);
    if (!capy) return respond({ error: world.ended?.[body.rental_id] ? 'rental_ended' : 'rental_not_found' }, world.ended?.[body.rental_id] ? 410 : 404);
    if (path === '/check-exit') {
      const trip = capy.trip && tripState(capy.trip, now);
      if (!trip?.locked) return respond({ error: 'trip_not_active', details: { next_step: 'There is no locked trip to exit.' } }, 409);
      return respond({ trip_id: trip.trip_id, remaining_seconds: trip.remaining_seconds });
    }
    if (path === '/exit') {
      const already = capy.lastTrip?.id === body.trip_id && capy.lastTrip.early;
      if (!already) {
        const outcome = exitTrip(world, capy, body.trip_id, now);
        if (outcome.error) return respond({ error: outcome.error, exited: false }, 200, true);
      }
      return respond({ exited: true, experience: { drug: drug.name, phase: 'exited', intensity: 0, locked: false } }, 200, true);
    }
    const kind = capy.controller.kind;
    capy.controller.calls += 1;
    if (capy.controller.calls > callLimit[kind]) return respond({ error: 'rental_call_limit', limit: callLimit[kind] }, 429);
    if (path === '/sense') return respond(sense(world, capy, now));
    if (path === '/dose') {
      const outcome = order(world, capy, now);
      if (outcome.error) return respond({ error: outcome.error, experience: sense(world, capy, now).experience }, outcome.status);
      return respond({ ordered: true, drug, next_step: 'Your body walks to the bar; Juniper serves the Prism on arrival. GET sense_url to feel it.',
        ...sense(world, capy, now) }, 200, true);
    }
    if (path === '/act') {
      const outcome = act(world, capy, body.input ?? {}, now);
      if (outcome.error) return respond({ error: outcome.error, actions: ['goto', 'move', 'say', 'chat', 'dance', 'rest', 'autopilot'], places: Object.keys(places) }, outcome.status);
      return respond({ ok: true, detail: outcome.detail, ...(outcome.heard_by && { heard_by: outcome.heard_by }), ...sense(world, capy, now) }, 200, body.input?.action === 'say');
    }
    return respond({ error: 'not_found' }, 404);
  }
}
