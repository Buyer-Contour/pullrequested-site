import { Buffer } from 'node:buffer';
import { nextLinksSchema } from './next-routes.mjs';
import { chargeForResult, isRouteHealthProbe } from './pay-per-call.mjs';
import {
  act, advance, createWorld, demoSeconds, drug, exitTrip, maxBodies, order, places, possess, rentalSeconds, rentedBodies, sense,
  snapshot, tip, tripSeconds, tripState,
} from './sim-engine.mjs';

const site = 'https://phantompipe.com';
export const simsPagePath = '/sims';
export const simsWorldPath = '/api/sims/world';
export const simsDemoPath = '/api/sims/demo';
export const simsBodiesPath = '/api/sims/bodies';
export const simBodyPath = '/api/mpp/sim-body';
export const simExitPath = '/api/mpp/sim-exit';
export const simTipPath = '/api/mpp/sim-tip';
export const simBodyDocs = site + '/docs/#sims';
export const simBodyPrice = '0.003541';
export const simExitPrice = '0.001505';
export const simTipMin = '0.001505';
export const simTipMax = '1.00';
export const simExampleRental = '00000000-0000-4000-8000-000000000000';
export const simExampleToken = 'A'.repeat(43);
const callLimit = { agent: 900, demo: 400 };
const demoLimit = 3;
const dataSource = 'Phantom Pipe multi-Sim world (simulated; no real substances)';
const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const agentPattern = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,23}$/;
const sessionPattern = /^[A-Za-z0-9_-]{1,40}$/;
const tipPattern = /^(?:0\.[0-9]{1,6}|1(?:\.0{1,6})?)$/;
const notePattern = /^[^<>\u0000-\u001f]{1,140}$/;
const tokenHeader = 'Sim-Rental-Token';
const dateTime = { type: 'string', format: 'date-time' };
const idField = { type: 'string', pattern: idPattern.source, description: 'rental_id returned by sim-body.' };
const tokenField = { type: 'string', pattern: tokenPattern.source, description: 'Private rental_token returned by sim-body.' };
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
  early_exit: { type: 'object', properties: { url: { type: 'string', format: 'uri' }, amount_usd: { const: simExitPrice } } },
  tip: { type: 'object', properties: { url: { type: 'string', format: 'uri' }, min_usd: { const: simTipMin }, max_usd: { const: simTipMax } } },
  source_retrieved_at: dateTime, snapshot_date: { type: 'string', format: 'date' },
  data_source: { const: dataSource }, amount_usd: { const: simBodyPrice },
};
const rentExample = {
  rental_id: simExampleRental, rental_token: simExampleToken, agent: 'example-agent', session: null,
  body: { id: 'sim-1', name: 'Ada' },
  sense_url: site + simsBodiesPath + '/' + simExampleRental, act_url: site + simsBodiesPath + '/' + simExampleRental + '/act',
  dose_url: site + simsBodiesPath + '/' + simExampleRental + '/dose', watch_url: site + simsPagePath,
  rental_seconds: rentalSeconds, started_at: '2026-01-01T12:00:00.000Z', expires_at: '2026-01-01T12:10:00.000Z',
  drug: { name: drug.name, effects: drug.effects, trip_seconds: tripSeconds, lock: drug.lock },
  early_exit: { url: site + simExitPath, amount_usd: simExitPrice },
  tip: { url: site + simTipPath, min_usd: simTipMin, max_usd: simTipMax },
  source_retrieved_at: '2026-01-01T12:00:00.000Z', snapshot_date: '2026-01-01', data_source: dataSource, amount_usd: simBodyPrice,
};
export const simBodyDiscovery = {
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
  source_retrieved_at: dateTime, snapshot_date: { type: 'string', format: 'date' }, data_source: { const: dataSource }, amount_usd: { const: simExitPrice },
};
export const simExitDiscovery = {
  queryParams: { rental_id: simExampleRental, rental_token: simExampleToken },
  querySchema: tripInput(),
  outputSchema: { type: 'object', required: ['rental_id', 'trip_id', 'exited', 'source_retrieved_at', 'data_source', 'amount_usd'],
    properties: { ...exitOutput, next: nextLinksSchema } },
  outputExample: { rental_id: simExampleRental, trip_id: 'trip-1', exited: true,
    experience: { drug: drug.name, phase: 'exited', intensity: 0, locked: false },
    source_retrieved_at: '2026-01-01T12:01:00.000Z', snapshot_date: '2026-01-01', data_source: dataSource, amount_usd: simExitPrice, next: [] },
};
const tipOutput = {
  rental_id: idField, trip_id: { type: 'string' }, tipped: { type: 'boolean' }, amount_usd: { type: 'string', pattern: tipPattern.source },
  bartender: { type: 'object', properties: { name: { type: 'string' }, line: { type: 'string' }, tips_usd: { type: 'string' } } },
  note: { type: ['string', 'null'] }, source_retrieved_at: dateTime, snapshot_date: { type: 'string', format: 'date' }, data_source: { const: dataSource },
};
export const simTipDiscovery = {
  queryParams: { rental_id: simExampleRental, rental_token: simExampleToken, amount: '0.01' },
  querySchema: tripInput({
    amount: { type: 'string', pattern: tipPattern.source, description: `Tip in USD, ${simTipMin} to ${simTipMax}, up to six decimals.` },
    note: { type: 'string', pattern: notePattern.source, description: 'Optional note shown to the bartender in the live stream (140 characters).' },
  }, ['amount']),
  outputSchema: { type: 'object', required: ['rental_id', 'trip_id', 'tipped', 'amount_usd', 'source_retrieved_at', 'data_source'],
    properties: { ...tipOutput, next: nextLinksSchema } },
  outputExample: { rental_id: simExampleRental, trip_id: 'trip-1', tipped: true, amount_usd: '0.01',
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

async function readInput(request, fields) {
  const params = new URL(request.url).searchParams;
  let input;
  if (request.method === 'GET' || params.size) {
    if (request.method === 'POST' && request.body && params.size) throw new Error('invalid_query');
    input = Object.fromEntries(params);
    if ([...params.keys()].length !== Object.keys(input).length) throw new Error('invalid_query');
  } else {
    const text = request.body ? await request.text() : '';
    if (text.length > 2048) throw new Error('invalid_body');
    try { input = text.trim() ? JSON.parse(text) : {}; } catch { throw new Error('invalid_body'); }
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid_body');
  }
  if (Object.keys(input).some((key) => !fields.includes(key)) || Object.values(input).some((value) => typeof value !== 'string')) {
    throw new Error('invalid_query');
  }
  return Object.keys(input).length ? input : null;
}

async function permitted(request, env, key) {
  if (!env.UK_COMPANY_LOOKUPS) return true;
  const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
  return (await env.UK_COMPANY_LOOKUPS.limit({ key: 'sims:' + key + ':' + ip })).success;
}

function world(env) {
  return env.SIM_WORLD.getByName('main');
}

async function worldCall(env, path, body) {
  return world(env).fetch('https://sims.internal' + path, body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body) });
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
  if (!env.SIM_WORLD) return fail('sims_unavailable', 503, retry);
  return null;
}

export function createSimRoutes({ charge = chargeForResult, isProbe = isRouteHealthProbe } = {}) {
  async function rent(request, env, ctx) {
    if (!['GET', 'POST'].includes(request.method)) return methodNotAllowed(request, 'GET, POST');
    let input;
    try { input = await readInput(request, ['agent', 'session']); }
    catch (error) { return fail(error.message, 400); }
    const terms = { amount: simBodyPrice, description: 'Rent a Sim body for ten minutes, with one locked Prism trip available',
      docsUrl: simBodyDocs, source: dataSource, discovery: simBodyDiscovery };
    if (!input) {
      return charge(request, env, { ...terms, scope: simBodyPath + ':discovery',
        discoveryOnly: { error: 'agent_required', hint: 'Discovery only. Supply agent=<display name> without credentials to get a payable challenge.' } });
    }
    if (!agentPattern.test(input.agent ?? '') || (input.session !== undefined && !sessionPattern.test(input.session))) {
      return fail('invalid_rental_input', 400);
    }
    const x402 = request.headers.has('Payment-Signature') || request.headers.has('X-Payment');
    const clientToken = request.headers.get(tokenHeader);
    if (clientToken !== null && !tokenPattern.test(clientToken)) return fail('invalid_rental_token', 400);
    const probe = isProbe(request);
    if (!probe) {
      if (!env.SIM_WORLD) return fail('sims_unavailable', 503, retry);
      try {
        if (!await permitted(request, env, 'rent')) return fail('sims_rate_limited', 429, { 'Retry-After': '60' });
        const status = await (await worldCall(env, '/status')).json();
        if (status.rented >= status.capacity) {
          return fail('no_bodies_available', 503, { 'Retry-After': '60' }, { charged: false,
            next_step: 'Nothing was charged on this request. If you already paid, retry later with the same payment credential or prepaid key.' });
        }
      } catch { return fail('sims_unavailable', 503, retry); }
    }
    const rentalId = crypto.randomUUID();
    const token = (x402 && clientToken) || randomToken();
    const base = site + simsBodiesPath + '/' + rentalId;
    const result = {
      rental_id: rentalId, rental_token: token, agent: input.agent, session: input.session ?? null,
      sense_url: base, act_url: base + '/act', dose_url: base + '/dose', watch_url: site + simsPagePath, rental_seconds: rentalSeconds,
      drug: { name: drug.name, effects: drug.effects, trip_seconds: tripSeconds, lock: drug.lock },
      early_exit: { url: site + simExitPath, amount_usd: simExitPrice },
      tip: { url: site + simTipPath, min_usd: simTipMin, max_usd: simTipMax },
      ...stamp(), data_source: dataSource, amount_usd: simBodyPrice,
    };
    const scope = simBodyPath + ':' + JSON.stringify([input.agent, input.session ?? '']);
    const payment = await charge(request, env, { ...terms, scope, result, free: false, recoverX402: true });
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
    if (Date.now() - Date.parse(saved.source_retrieved_at) > rentalSeconds * 1000) {
      return Response.json({ ...redacted, error: 'rental_expired', charged: true }, { status: 410, headers: paid });
    }
    const activation = (async () => {
      const response = await worldCall(env, '/activate', { rental_id: saved.rental_id, token_hash: await hashToken(rental_token),
        agent: saved.agent, kind: 'agent', seconds: rentalSeconds });
      return { status: response.status, body: await response.json() };
    })();
    ctx?.waitUntil?.(activation.catch(() => {}));
    let activated;
    try { activated = await activation; }
    catch { activated = null; }
    if (!activated || activated.status >= 500) {
      paid.set('Retry-After', retry['Retry-After']);
      return Response.json({ ...exposed, error: 'sim_activation_pending', charged: true,
        next_step: 'Retry the original rental with the same payment credential or prepaid key; do not send a new payment.' }, { status: 503, headers: paid });
    }
    if (activated.status !== 200) return Response.json({ ...exposed, ...activated.body, charged: true }, { status: activated.status, headers: paid });
    return Response.json({ ...exposed, ...activated.body, next: next ?? [] }, { headers: paid });
  }

  async function tripPayment(request, env, ctx, kind) {
    if (!['GET', 'POST'].includes(request.method)) return methodNotAllowed(request, 'GET, POST');
    const tipping = kind === 'tip';
    const path = tipping ? simTipPath : simExitPath;
    const discovery = tipping ? simTipDiscovery : simExitDiscovery;
    let input;
    try { input = await readInput(request, tipping ? ['rental_id', 'rental_token', 'amount', 'note'] : ['rental_id', 'rental_token']); }
    catch (error) { return fail(error.message, 400); }
    const terms = { docsUrl: simBodyDocs, source: dataSource, discovery,
      description: tipping ? 'Tip the Prism bartender after a finished trip' : 'Pay to exit a locked Prism trip early' };
    if (!input) {
      return charge(request, env, { ...terms, amount: tipping ? simTipMin : simExitPrice, scope: path + ':discovery',
        discoveryOnly: { error: 'rental_required', hint: 'Discovery only. Supply rental_id and rental_token' + (tipping ? ' and amount' : '') + ' without payment credentials to get a payable challenge.' } });
    }
    if (!idPattern.test(input.rental_id ?? '') || !tokenPattern.test(input.rental_token ?? '')) return fail('invalid_rental', 400);
    let amount = simExitPrice;
    if (tipping) {
      if (!tipPattern.test(input.amount ?? '') || Number(input.amount) < Number(simTipMin) || Number(input.amount) > Number(simTipMax)) {
        return fail('invalid_tip_amount', 400, {}, { min_usd: simTipMin, max_usd: simTipMax });
      }
      if (input.note !== undefined && !notePattern.test(input.note)) return fail('invalid_note', 400);
      amount = input.amount;
    }
    let trip;
    if (isProbe(request) && input.rental_id === simExampleRental) {
      trip = { trip_id: 'trip-1' };
    } else {
      if (!env.SIM_WORLD) return fail('sims_unavailable', 503, retry);
      try {
        if (!await permitted(request, env, kind)) return fail('sims_rate_limited', 429, { 'Retry-After': '60' });
        const checked = await worldCall(env, tipping ? '/check-tip' : '/check-exit',
          { rental_id: input.rental_id, token_hash: await hashToken(input.rental_token) });
        trip = await checked.json();
        if (!checked.ok) return fail(trip.error, checked.status, {}, { charged: false, ...trip.details });
      } catch { return fail('sims_unavailable', 503, retry); }
    }
    const result = tipping
      ? { rental_id: input.rental_id, trip_id: trip.trip_id, tipped: true, amount_usd: amount, note: input.note ?? null, ...stamp(), data_source: dataSource }
      : { rental_id: input.rental_id, trip_id: trip.trip_id, exited: true, ...stamp(), data_source: dataSource, amount_usd: simExitPrice };
    const billed = new URL(request.url);
    billed.searchParams.delete('rental_token');
    const payment = await charge(isProbe(request) || billed.search === new URL(request.url).search ? request : new Request(billed, request),
      env, { ...terms, amount, scope: path + ':' + input.rental_id + ':' + trip.trip_id, result, free: false, recoverX402: true });
    if (!payment.ok) return payment;
    const { headers: paid, body } = await reply(payment);
    const { next, ...saved } = body;
    if (isProbe(request) && input.rental_id === simExampleRental) return Response.json({ ...saved, next: next ?? [] }, { headers: paid });
    let applied;
    try {
      const response = await worldCall(env, tipping ? '/tip' : '/exit', { rental_id: saved.rental_id, token_hash: await hashToken(input.rental_token),
        trip_id: saved.trip_id, amount: saved.amount_usd, note: saved.note ?? null });
      applied = { status: response.status, body: await response.json() };
    } catch { applied = null; }
    if (!applied || applied.status >= 500) {
      paid.set('Retry-After', retry['Retry-After']);
      return Response.json({ ...saved, error: 'sim_update_pending', charged: true,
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

export async function handleSimsWorld(request, env) {
  if (!['GET', 'HEAD'].includes(request.method)) return methodNotAllowed(request, 'GET, HEAD');
  if (!env.SIM_WORLD) return fail('sims_unavailable', 503, retry);
  const since = new URL(request.url).searchParams.get('since') ?? '0';
  if (!/^\d{1,12}$/.test(since)) return fail('invalid_since', 400);
  try {
    const response = await worldCall(env, '/world?since=' + since);
    return new Response(request.method === 'HEAD' ? null : response.body, { status: response.status, headers: { ...headers, 'Content-Type': 'application/json' } });
  } catch { return fail('sims_unavailable', 503, retry); }
}

export async function handleSimsDemo(request, env) {
  if (request.method !== 'POST') return methodNotAllowed(request, 'POST');
  if (!env.SIM_WORLD) return fail('sims_unavailable', 503, retry);
  try {
    if (!await permitted(request, env, 'demo')) return fail('sims_rate_limited', 429, { 'Retry-After': '60' });
    const rentalId = crypto.randomUUID();
    const token = randomToken();
    const response = await worldCall(env, '/activate', { rental_id: rentalId, token_hash: await hashToken(token), agent: 'Spectator',
      kind: 'demo', seconds: demoSeconds, dose: true });
    const body = await response.json();
    if (!response.ok) return json(body, response.status, response.status === 503 ? { 'Retry-After': '30' } : {});
    return json({ rental_id: rentalId, rental_token: token, demo: true, ...body,
      sense_url: site + simsBodiesPath + '/' + rentalId, act_url: site + simsBodiesPath + '/' + rentalId + '/act' });
  } catch { return fail('sims_unavailable', 503, retry); }
}

export async function handleSimsBody(request, env, rest) {
  const [id, verb, extra] = rest.split('/');
  if (extra !== undefined || !idPattern.test(id ?? '') || (verb !== undefined && !['act', 'dose'].includes(verb))) return fail('rental_not_found', 404);
  if (verb ? request.method !== 'POST' : !['GET'].includes(request.method)) return methodNotAllowed(request, verb ? 'POST' : 'GET');
  const token = /^Bearer (\S+)$/i.exec(request.headers.get('Authorization') ?? '')?.[1];
  if (!token || !tokenPattern.test(token)) return fail('rental_not_found', 404);
  if (!env.SIM_WORLD) return fail('sims_unavailable', 503, retry);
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
  } catch { return fail('sims_unavailable', 503, retry); }
}

export class SimWorld {
  constructor(ctx, env) {
    this.storage = ctx.storage;
    this.env = env;
    this.world = null;
    this.savedAt = 0;
    this.now = () => Date.now();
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
    const sim = world.sims.find((candidate) => candidate.controller?.rental_id === rental_id);
    return sim && sim.controller.token_hash === token_hash ? sim : null;
  }

  async fetch(request) {
    const now = this.now();
    const url = new URL(request.url);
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
      const existing = world.sims.find((sim) => sim.controller?.rental_id === body.rental_id);
      if (!existing && body.kind === 'demo' && world.sims.filter((sim) => sim.controller?.kind === 'demo').length >= demoLimit) {
        return respond({ error: 'demo_bodies_busy', next_step: 'All demo bodies are taken; watch for a minute and try again.' }, 503);
      }
      if (!existing && world.ended?.[body.rental_id]) return respond({ error: 'rental_ended', ended_at: new Date(world.ended[body.rental_id].ended_at).toISOString() }, 410);
      if (existing && existing.controller.token_hash !== body.token_hash) return respond({ error: 'rental_not_found' }, 404);
      const sim = existing ?? possess(world, { ...body, now });
      if (!sim) return respond({ error: 'no_bodies_available' }, 503);
      if (body.dose && !existing) order(world, sim, now);
      return respond({ body: { id: sim.id, name: sim.name }, started_at: new Date(sim.controller.started_at).toISOString(),
        expires_at: new Date(sim.controller.expires_at).toISOString() }, 200, true);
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
    const sim = this.controlled(world, body);
    if (!sim) return respond({ error: world.ended?.[body.rental_id] ? 'rental_ended' : 'rental_not_found' }, world.ended?.[body.rental_id] ? 410 : 404);
    if (path === '/check-exit') {
      const trip = sim.trip && tripState(sim.trip, now);
      if (!trip?.locked) return respond({ error: 'trip_not_active', details: { next_step: 'There is no locked trip to exit.' } }, 409);
      return respond({ trip_id: trip.trip_id, remaining_seconds: trip.remaining_seconds });
    }
    if (path === '/exit') {
      const already = sim.lastTrip?.id === body.trip_id && sim.lastTrip.early;
      if (!already) {
        const outcome = exitTrip(world, sim, body.trip_id, now);
        if (outcome.error) return respond({ error: outcome.error, exited: false }, 200, true);
      }
      return respond({ exited: true, experience: { drug: drug.name, phase: 'exited', intensity: 0, locked: false } }, 200, true);
    }
    const kind = sim.controller.kind;
    sim.controller.calls += 1;
    if (sim.controller.calls > callLimit[kind]) return respond({ error: 'rental_call_limit', limit: callLimit[kind] }, 429);
    if (path === '/sense') return respond(sense(world, sim, now));
    if (path === '/dose') {
      const outcome = order(world, sim, now);
      if (outcome.error) return respond({ error: outcome.error, experience: sense(world, sim, now).experience }, outcome.status);
      return respond({ ordered: true, drug, next_step: 'Your body walks to the bar; Juniper serves the Prism on arrival. GET sense_url to feel it.',
        ...sense(world, sim, now) }, 200, true);
    }
    if (path === '/act') {
      const outcome = act(world, sim, body.input ?? {}, now);
      if (outcome.error) return respond({ error: outcome.error, actions: ['goto', 'move', 'say', 'chat', 'dance', 'rest', 'autopilot'], places: Object.keys(places) }, outcome.status);
      return respond({ ok: true, detail: outcome.detail, ...sense(world, sim, now) });
    }
    return respond({ error: 'not_found' }, 404);
  }
}
