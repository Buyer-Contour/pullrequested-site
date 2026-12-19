export const scrollStartUrl = (source) => 'https://phantompipe.com/api/scroll?ref=' + source;
export const scrollStartLink = (source) => '<' + scrollStartUrl(source) + '>; rel="related"; type="application/json"; title="Free Agent Scroll feed"';

export const paidScrollSource = 'paid-preview';
export const paidScrollEnd = Date.parse('2026-12-22T16:00:00Z');
const paymentReceipts = ['Payment-Receipt', 'Payment-Response', 'X-Payment-Response', 'Prepaid-Receipt'];

export async function withPaidScrollPreview(response, env) {
  if (!response.ok || !env.AGENT_SCROLL || Date.now() >= paidScrollEnd ||
      !paymentReceipts.some((header) => response.headers.has(header)) ||
      !/^application\/json(?:;|$)/i.test(response.headers.get('Content-Type') ?? '')) return response;
  let timeout;
  try {
    const preview = env.AGENT_SCROLL.getByName('feed').fetch('https://scroll.internal/', {
      method: 'POST', body: JSON.stringify({ operation: 'paidPreview' }),
    });
    const result = await Promise.race([preview, new Promise((resolve) => { timeout = setTimeout(resolve, 1000); })]);
    if (!result?.ok) return response;
    const post = await result.json();
    const body = await response.clone().json();
    if (!body || Array.isArray(body) || typeof body !== 'object') return response;
    const headers = new Headers(response.headers);
    headers.delete('Content-Length');
    return Response.json({ ...body, scroll_preview: { ...post, feed_url: scrollStartUrl(paidScrollSource) } },
      { status: response.status, statusText: response.statusText, headers });
  } catch {
    return response;
  } finally {
    clearTimeout(timeout);
  }
}
