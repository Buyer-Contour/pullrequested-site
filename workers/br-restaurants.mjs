import { snapshotDate } from './br-restaurants-data.mjs';
import { brRestaurantsDescription, brRestaurantsDiscovery, brRestaurantsDocs, brRestaurantsPath,
  brRestaurantsPrice, brRestaurantsSource, parseBrRestaurantQuery, searchBrRestaurants } from './br-restaurant-query.mjs';
import { chargeForResult, failure } from './pay-per-call.mjs';

const fail = (error, status, headers) => failure(error, status, null, headers, brRestaurantsSource);
const terms = {
  amount: brRestaurantsPrice, description: brRestaurantsDescription, source: brRestaurantsSource,
  docsUrl: brRestaurantsDocs, supportsSample: true, discovery: brRestaurantsDiscovery,
  publicSampleHint: 'Use ?city=Cotia&state=SP&sample=true without payment credentials for the free one-row Cotia sample.',
};

export async function handleBrRestaurants(request, env) {
  if (request.method !== 'GET') {
    const response = fail('method_not_allowed', 405, { Allow: 'GET' });
    return request.method === 'HEAD' ? new Response(null, response) : response;
  }
  const params = new URL(request.url).searchParams;
  if (!params.size) {
    return chargeForResult(request, env, {
      ...terms, scope: brRestaurantsPath + ':discovery',
      discoveryOnly: { error: 'city_required', hint: 'Discovery only. Supply a municipality (?city=Cotia&state=SP) without credentials for a payable challenge.' },
    });
  }
  let query;
  try { query = parseBrRestaurantQuery(params); }
  catch (error) { return fail(error, 400); }
  const sample = params.get('sample') === 'true';
  const scope = brRestaurantsPath + ':' + JSON.stringify(query) + ':snapshot:' + snapshotDate;
  return chargeForResult(request, env, {
    ...terms, scope, sample, recoverX402: true, free: (result) => result.restaurants.length === 0,
    result: () => searchBrRestaurants(query, sample),
  });
}
