import { Buffer } from 'node:buffer';
import { Challenge } from 'mppx';
import offer from '../public/offer.json' with { type: 'json' };
import { probePaidRoute, routeHealthStoragePath } from './pay-per-call.mjs';
import { baseNetwork, basePayTo, baseUsdc } from './pay-per-call-x402.mjs';
import { exampleAcceptance } from './route-acceptance.mjs';

export const routeHealthPath = '/api/health/routes';
const storageUrl = 'https://results.internal' + routeHealthStoragePath;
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
  try {
    const { response } = await probePaidRoute(fetcher, route.url, route.method);
    return checkChallenge(response, new URL(route.url).href);
  } catch { return { http_status: null, mpp: false, x402: false }; }
}

async function checkExample(fetcher, route) {
  try {
    const url = new URL(route.example_url);
    const { response, result } = await probePaidRoute(fetcher, url, route.method);
    const { http_status, mpp, x402 } = checkChallenge(response, url.href);
    const prepared = result ?? (response.ok ? await response.json() : null);
    const contract = exampleAcceptance(route);
    if (http_status === 200 && contract?.free?.accepts(prepared)) {
      return { status: 'ok_free', http_status, note: 'No changed fields in this week; the report is free.' };
    }
    if (http_status !== 402) return { status: 'broken', http_status, note: 'Expected a payable example.' };
    if (!mpp || !x402) return { status: 'broken', http_status, note: 'Invalid or missing payment challenges.' };
    if (!contract) return { status: 'broken', http_status, note: 'No content check for this route.' };
    if (!contract.paid.accepts(prepared)) {
      return { status: 'broken', http_status, note: 'Prepared answer is missing expected content.' };
    }
    return { status: 'ok', http_status };
  } catch { return { status: 'broken', http_status: null, note: 'Example check could not complete.' }; }
}

export async function runRouteHealth(fetcher, routes = offer.pay_per_call) {
  const results = [];
  for (const route of routes) {
    const bare = await checkBare(fetcher, route);
    const example = await checkExample(fetcher, route);
    results.push({ route, bare, example });
  }
  for (const row of results) {
    if (row.example.http_status === 503) row.example = await checkExample(fetcher, row.route);
  }
  const report = results.map(({ route, bare, example }) => ({
    id: route.id, status: bare.mpp && bare.x402 ? example.status : 'broken', bare, example,
  }));
  return { checked_at: new Date().toISOString(), status: report.some(({ status }) => status === 'broken') ? 'broken' : 'ok', routes: report };
}

export async function saveRouteHealth(fetcher, env) {
  const report = await runRouteHealth(fetcher);
  const store = env.PAY_PER_CALL_STATE.getByName('route-health');
  const saved = await store.fetch(storageUrl, { method: 'PUT', body: JSON.stringify(report) });
  if (!saved.ok) throw new Error('Could not save route health');
}

export async function readRouteHealth(request, env) {
  if (request.method !== 'GET') return new Response(null, { status: 405, headers: { Allow: 'GET' } });
  try {
    return await env.PAY_PER_CALL_STATE.getByName('route-health').fetch(storageUrl);
  } catch {
    return Response.json({ status: 'unavailable', routes: [] }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
}
