import { Buffer } from 'node:buffer';
import { Challenge } from 'mppx';
import offer from '../public/offer.json' with { type: 'json' };
import { ledgerTokenError, probePaidRoute, routeHealthStoragePath } from './pay-per-call.mjs';
import { baseNetwork, basePayTo, baseUsdc } from './pay-per-call-x402.mjs';
import { exampleAcceptance } from './route-acceptance.mjs';

export const routeHealthPath = '/api/health/routes';
export const routeHealthRunPath = '/api/internal/route-health/run';
const storageUrl = 'https://results.internal' + routeHealthStoragePath;
export const routeHealthProbePath = routeHealthStoragePath + '/probe';
const hasText = (value) => typeof value === 'string' && value.trim().length > 0;
const positive = (value) => Number.isFinite(value) && value > 0;

function checkChallenge(response, url) {
  let mpp = false;
  let x402 = false;
  if (response.status === 402) {
    let amount;
    try {
      const challenge = Challenge.fromResponse(response);
      amount = challenge.request.amount;
      mpp = challenge.method === 'tempo' && challenge.intent === 'charge' &&
        hasText(challenge.id) && typeof amount === 'string' && /^[1-9]\d*$/.test(amount) &&
        Date.parse(challenge.expires) > Date.now();
    } catch {}
    try {
      const payment = JSON.parse(Buffer.from(response.headers.get('Payment-Required'), 'base64').toString('utf8'));
      x402 = payment.x402Version === 2 && payment.resource?.url === url &&
        payment.accepts?.some((term) => term?.scheme === 'exact' && term.network === baseNetwork &&
          term.asset === baseUsdc && term.payTo === basePayTo && typeof term.amount === 'string' &&
          /^[1-9]\d*$/.test(term.amount) && (!mpp || term.amount === amount) && positive(term.maxTimeoutSeconds)) === true;
    } catch {}
  }
  return { http_status: response.status, mpp, x402 };
}

async function checkBare(fetcher, route) {
  if (route.bare_example) {
    const { challenge, example } = await probeExample(fetcher, route, route.url);
    return { ...challenge, example };
  }
  try {
    const { response } = await probePaidRoute(fetcher, route.url, route.discovery_method ?? route.method);
    return checkChallenge(response, new URL(route.url).href);
  } catch { return { http_status: null, mpp: false, x402: false }; }
}

async function probeExample(fetcher, route, target) {
  let challenge = { http_status: null, mpp: false, x402: false };
  const resultFor = (status, note) => ({
    challenge, example: { status, http_status: challenge.http_status, ...(note && { note }) },
  });
  try {
    const url = new URL(target);
    const { response, result } = await probePaidRoute(fetcher, url, route.method,
      route.method === 'POST' ? route.example_json_body : undefined);
    challenge = checkChallenge(response, url.href);
    const { http_status, mpp, x402 } = challenge;
    const prepared = result ?? (response.ok ? await response.json() : null);
    const contract = exampleAcceptance(route, url);
    if (http_status === 200 && contract?.free?.accepts(prepared)) {
      return resultFor('ok_free', 'No changed fields in this week; the report is free.');
    }
    if (http_status !== 402) return resultFor('broken', 'Expected a payable example.');
    if (!mpp || !x402) return resultFor('broken', 'Invalid or missing payment challenges.');
    if (!contract) return resultFor('broken', 'No content check for this route.');
    if (!contract.paid.accepts(prepared)) {
      return resultFor('broken', 'Prepared answer is missing expected content.');
    }
    return resultFor('ok');
  } catch { return resultFor('broken', 'Example check could not complete.'); }
}

const sameRequest = (route) => route.url === route.example_url && (!route.discovery_method || route.discovery_method === route.method);

async function checkRoute(fetcher, route, parts) {
  const sharedRequest = sameRequest(route);
  const bare = parts.bare && !sharedRequest ? await checkBare(fetcher, route) : undefined;
  if (!parts.example) return { bare };
  const { challenge, example } = await probeExample(fetcher, route, route.example_url);
  return { bare: sharedRequest ? challenge : bare, example };
}

async function sweepRoutes(probe, routes) {
  const results = [];
  for (const route of routes) {
    results.push({ route, ...await probe(route, { bare: true, example: true }) });
  }
  for (const row of results) {
    const bare = !sameRequest(row.route) && row.bare.http_status === 503;
    const example = row.example.http_status === 503;
    if (!bare && !example) continue;
    const retry = await probe(row.route, { bare, example });
    row.bare = retry.bare ?? row.bare;
    row.example = retry.example ?? row.example;
  }
  const report = results.map(({ route, bare, example }) => ({
    id: route.id, status: bare.mpp && bare.x402 && (!bare.example || bare.example.status === 'ok') ? example.status : 'broken',
    bare, example,
  }));
  return { checked_at: new Date().toISOString(), status: report.some(({ status }) => status === 'broken') ? 'broken' : 'ok', routes: report };
}

export function runRouteHealth(fetcher, routes = offer.pay_per_call) {
  return sweepRoutes((route, parts) => checkRoute(fetcher, route, parts), routes);
}

export async function handleRouteHealthProbe(request, fetcher) {
  const url = new URL(request.url);
  if (request.method !== 'POST') return new Response(null, { status: 405 });
  const route = offer.pay_per_call.find(({ id }) => id === url.searchParams.get('route'));
  if (!route) return new Response(null, { status: 404 });
  const parts = { bare: url.searchParams.has('bare'), example: url.searchParams.has('example') };
  if (!parts.example && (!parts.bare || sameRequest(route))) return new Response(null, { status: 400 });
  return Response.json(await checkRoute(fetcher, route, parts));
}

export function runBoundRouteHealth(env, routes = offer.pay_per_call, signal) {
  const probe = env.PAY_PER_CALL_STATE.getByName('route-health-probe');
  return sweepRoutes(async (route, parts) => {
    const url = new URL(routeHealthProbePath, storageUrl);
    url.searchParams.set('route', route.id);
    if (parts.bare) url.searchParams.set('bare', '1');
    if (parts.example) url.searchParams.set('example', '1');
    const response = await probe.fetch(url.href, { method: 'POST', signal });
    if (!response.ok) throw new Error('Could not run route health probe');
    return response.json();
  }, routes);
}

export async function saveRouteHealth(env) {
  const report = await runBoundRouteHealth(env);
  const store = env.PAY_PER_CALL_STATE.getByName('route-health');
  const saved = await store.fetch(storageUrl, { method: 'PUT', body: JSON.stringify(report) });
  if (!saved.ok) throw new Error('Could not save route health');
  return report;
}

export async function startRouteHealth(request, env) {
  const denied = ledgerTokenError(request, env);
  if (denied) return denied;
  const headers = { 'Cache-Control': 'no-store' };
  if (request.method !== 'POST') {
    return Response.json({ error: 'method_not_allowed' }, { status: 405, headers: { ...headers, Allow: 'POST' } });
  }
  const colo = request.cf?.colo;
  console.info('route_health_manual_start', { colo: /^[A-Z]{3}$/.test(colo ?? '') ? colo : null });
  return Response.json(await saveRouteHealth(env), { headers });
}

export async function readRouteHealth(request, env) {
  if (request.method !== 'GET') return new Response(null, { status: 405, headers: { Allow: 'GET' } });
  try {
    return await env.PAY_PER_CALL_STATE.getByName('route-health').fetch(storageUrl);
  } catch {
    return Response.json({ status: 'unavailable', routes: [] }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
}
