export async function checkX402Parity(response, route) {
  if (response.status !== 402) throw new Error(`${route}: expected HTTP 402, got ${response.status}.`);
  const encoded = response.headers.get('Payment-Required');
  if (!encoded) throw new Error(`${route}: missing PAYMENT-REQUIRED header.`);
  let header;
  try {
    header = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(atob(encoded), (byte) => byte.charCodeAt(0))));
  } catch {
    throw new Error(`${route}: PAYMENT-REQUIRED is not base64-encoded JSON.`);
  }
  let body;
  try {
    body = await response.json();
  } catch {
    throw new Error(`${route}: missing or unreadable JSON 402 body.`);
  }
  if (header?.x402Version !== 2 || body?.x402Version !== 2) {
    throw new Error(`${route}: expected x402Version 2 in header and body (got ${JSON.stringify(header?.x402Version)} and ${JSON.stringify(body?.x402Version)}).`);
  }
}
