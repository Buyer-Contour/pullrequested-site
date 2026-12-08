import offer from '../public/offer.json' with { type: 'json' };
import { additionalAcceptanceRoutes } from './route-acceptance.mjs';

const catalogUrl = offer.integrations.api_catalog_url;
export const apiCatalogPath = new URL(catalogUrl).pathname;
export const apiCatalogLink = `<${catalogUrl}>; rel="api-catalog"`;
const routes = [...offer.pay_per_call, ...additionalAcceptanceRoutes];
const linkset = [{
  anchor: catalogUrl,
  item: routes.map(({ url, name }) => ({ href: url, title: name })),
}, ...routes.map(({ url, docs_url, acceptance_test }) => {
  const path = new URL(url).pathname.replace(/~/g, '~0').replace(/\//g, '~1');
  return {
    anchor: url,
    'service-desc': [{ href: offer.integrations.openapi_url + '#/paths/' + path, type: 'application/json' }],
    'service-doc': [{ href: docs_url, type: 'text/html' }],
    describedby: [{ href: acceptance_test, type: 'application/json', title: 'Route acceptance test' }],
  };
})];
const body = JSON.stringify({ linkset }, null, 2) + '\n';

export function readApiCatalog(request) {
  if (!['GET', 'HEAD'].includes(request.method)) {
    return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
  }
  return new Response(request.method === 'HEAD' ? null : body, { headers: {
    'Content-Type': 'application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"',
    Link: apiCatalogLink,
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'public, max-age=300',
  } });
}
