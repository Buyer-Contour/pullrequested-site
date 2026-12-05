const headerEnd = '\r\n\r\n';
const decoder = new TextDecoder('latin1');

export async function fetchSanctionsTls(url, { headers, signal }, openSocket) {
  signal.throwIfAborted();
  openSocket ??= (await import('cloudflare:sockets')).connect;
  signal.throwIfAborted();
  const { hostname, pathname, search } = new URL(url);
  const socket = openSocket({ hostname, port: 443 }, { secureTransport: 'on' });
  socket.closed.catch(() => {});
  const close = () => socket.close().catch(() => {});
  signal.addEventListener('abort', close, { once: true });
  const finish = () => {
    signal.removeEventListener('abort', close);
    return close();
  };
  const reader = socket.readable.getReader();
  try {
    await socket.opened;
    const writer = socket.writable.getWriter();
    try {
      await writer.write(new TextEncoder().encode(`GET ${pathname}${search} HTTP/1.1\r\nHost: ${hostname}\r\nUser-Agent: ${headers['User-Agent']}\r\nAccept-Encoding: identity\r\nConnection: close\r\n\r\n`));
    } finally {
      writer.releaseLock();
    }
    let header = '', first;
    while (true) {
      const { done, value } = await reader.read();
      if (done) throw new Error('Incomplete OFAC TLS response headers');
      const previous = header.length;
      header += decoder.decode(value);
      const end = header.indexOf(headerEnd, Math.max(0, previous - 3));
      if (end > 32_768 || (end < 0 && header.length > 32_768)) throw new Error('OFAC TLS response headers too large');
      if (end >= 0) {
        first = value.subarray(end + headerEnd.length - previous);
        header = header.slice(0, end);
        break;
      }
    }
    const [statusLine, ...lines] = header.split('\r\n');
    const status = Number(/^HTTP\/1\.[01] ([2-5]\d\d)(?: |$)/.exec(statusLine)?.[1]);
    if (!status) throw new Error('Invalid OFAC TLS response status');
    const responseHeaders = new Headers();
    for (const line of lines) {
      const colon = line.indexOf(':');
      if (colon > 0) responseHeaders.append(line.slice(0, colon), line.slice(colon + 1).trim());
    }
    if (status !== 200) {
      await finish();
      return new Response(null, { status, headers: responseHeaders });
    }
    const encoding = responseHeaders.get('Content-Encoding');
    const size = responseHeaders.get('Content-Length');
    if (responseHeaders.has('Transfer-Encoding') || (encoding && encoding !== 'identity') || !/^\d+$/.test(size ?? '')) {
      throw new Error('Unsupported OFAC TLS response framing');
    }
    let remaining = Number(size);
    return new Response(new ReadableStream({
      async pull(controller) {
        try {
          if (remaining) {
            const value = first ?? (await reader.read()).value;
            first = undefined;
            if (!value || value.byteLength > remaining) throw new Error('Incorrect OFAC TLS response length');
            remaining -= value.byteLength;
            if (value.byteLength) controller.enqueue(value);
          }
          if (!remaining) {
            controller.close();
            await finish();
          }
        } catch (error) {
          controller.error(error);
          await finish();
        }
      },
      cancel: finish,
    }), { status, headers: responseHeaders });
  } catch (error) {
    await finish();
    throw error;
  }
}
