import offer from '../public/offer.json' with { type: 'json' };
import { runRouteHealth } from '../workers/route-health.mjs';
import site from '../workers/site.mjs';

export default {
  async fetch(request) {
    const route = offer.pay_per_call.find(({ id }) => id === new URL(request.url).pathname.slice(1));
    if (!route) return new Response(null, { status: 404 });
    const env = {
      MPP_NETWORK: 'tempo',
      MPP_PAY_TO: '0x0000000000000000000000000000000000000001',
      MPP_SECRET_KEY: 'test-only-unpaid-preview-challenge-key',
      BASE_SETTLER_PRIVATE_KEY: 'unused-test-only-probe',
      PAYMENTS_STATE: { getByName: () => ({}) },
    };
    const report = await runRouteHealth((probe) => site.fetch(probe, env, {}), [route]);
    return Response.json(report, { status: report.status === 'ok' ? 200 : 503 });
  },
};
