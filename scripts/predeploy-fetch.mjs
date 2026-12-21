import { probeSourceFetch } from './predeploy-fixtures.mjs';

export function predeployFetch(fetch) {
  return async (input, init) => {
    const fixture = probeSourceFetch(input);
    if (fixture) return fixture;
    // Wrangler's outbound HTTP bridge loses redirect mode. Return the first
    // response so workerd can apply the original request's redirect policy.
    const response = await fetch(input, init?.url === input ? {
      method: init.method, headers: init.headers, body: init.body, duplex: init.duplex,
      signal: init.signal, redirect: 'manual',
    } : init);
    if (!response.headers.has('Content-Encoding')) return response;
    const headers = new Headers(response.headers);
    headers.delete('Content-Encoding');
    headers.delete('Content-Length');
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  };
}
