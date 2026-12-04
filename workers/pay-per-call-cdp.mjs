import { createPrivateKey } from 'node:crypto';

export const cdpFacilitatorUrl = 'https://api.cdp.coinbase.com/platform/v2/x402';
const verifyTimeoutMs = 10_000;
const settleTimeoutMs = 25_000;
const txHash = /^0x[0-9a-f]{64}$/i;
const base64url = (value) => Buffer.from(value).toString('base64url');
const encodeJson = (value) => base64url(JSON.stringify(value));

function randomNonce() {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('hex');
}

async function importCdpKey(apiKeySecret) {
  const trimmed = apiKeySecret.trim();
  if (trimmed.includes('BEGIN ')) {
    const pem = trimmed.includes('\\n') ? trimmed.replace(/\\n/g, '\n') : trimmed;
    const der = createPrivateKey(pem).export({ type: 'pkcs8', format: 'der' });
    const key = await crypto.subtle.importKey('pkcs8', der, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
    return { alg: 'ES256', sign: (data) => crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, data) };
  }
  const decoded = Buffer.from(trimmed, 'base64');
  if (decoded.length !== 64) throw new Error('Invalid CDP API key secret');
  const key = await crypto.subtle.importKey('jwk', {
    kty: 'OKP', crv: 'Ed25519',
    d: base64url(decoded.subarray(0, 32)),
    x: base64url(decoded.subarray(32)),
  }, 'Ed25519', false, ['sign']);
  return { alg: 'EdDSA', sign: (data) => crypto.subtle.sign('Ed25519', key, data) };
}

export async function signCdpJwt({ apiKeyId, apiKeySecret, method, host, path, now = Math.floor(Date.now() / 1000), expiresIn = 120 }) {
  const { alg, sign } = await importCdpKey(apiKeySecret);
  const header = { alg, kid: apiKeyId, typ: 'JWT', nonce: randomNonce() };
  const payload = {
    sub: apiKeyId, iss: 'cdp', iat: now, nbf: now, exp: now + expiresIn,
    uris: [`${method.toUpperCase()} ${host}${path}`],
  };
  const signingInput = `${encodeJson(header)}.${encodeJson(payload)}`;
  const signature = await sign(new TextEncoder().encode(signingInput));
  return `${signingInput}.${base64url(new Uint8Array(signature))}`;
}

export function parseExtensionResponses(header) {
  if (!header) return null;
  try {
    const decoded = JSON.parse(Buffer.from(header, 'base64').toString('utf8'));
    return decoded && typeof decoded === 'object' ? decoded : null;
  } catch {
    return null;
  }
}

export function cdpFacilitator(env, { fetchFn = fetch } = {}) {
  const apiKeyId = env.CDP_API_KEY_ID?.trim();
  const apiKeySecret = env.CDP_API_KEY_SECRET?.trim();
  if (!apiKeyId || !apiKeySecret || env.X402_FACILITATOR === 'direct') return null;
  const baseUrl = (env.CDP_FACILITATOR_URL?.trim() || cdpFacilitatorUrl).replace(/\/$/, '');
  const parsed = new URL(baseUrl);
  const host = parsed.host;
  const basePath = parsed.pathname.replace(/\/$/, '');

  async function call(op, request) {
    const path = `${basePath}/${op}`;
    const jwt = await signCdpJwt({ apiKeyId, apiKeySecret, method: 'POST', host, path });
    const response = await fetchFn(`${baseUrl}/${op}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(op === 'verify' ? verifyTimeoutMs : settleTimeoutMs),
    });
    const data = await response.json().catch(() => null);
    const extensions = parseExtensionResponses(response.headers.get('EXTENSION-RESPONSES'));
    return { status: response.status, data, bazaar: extensions?.bazaar ?? null };
  }

  return {
    async verify(request) {
      try {
        const { status, data, bazaar } = await call('verify', request);
        if (status === 200 && data?.isValid === true) return { status: 'valid', payer: data.payer, bazaar };
        if ((status === 200 || status === 400) && data?.isValid === false) {
          const reason = data.invalidReason ?? 'verify_rejected';
          return { status: /insufficient/i.test(reason) ? 'insufficient_funds' : 'rejected', reason };
        }
        return { status: 'unavailable', httpStatus: status };
      } catch (error) {
        console.warn('CDP x402 verify failed', { errorClass: error.name });
        return { status: 'unavailable' };
      }
    },
    async settle(request) {
      try {
        const { status, data, bazaar } = await call('settle', request);
        if (status === 200 && data?.success === true && txHash.test(data.transaction ?? '')) {
          console.info('CDP x402 settlement complete', {
            bazaarStatus: bazaar?.status ?? null,
            ...(bazaar?.rejectedReason && { bazaarRejectedReason: bazaar.rejectedReason }),
          });
          return { status: 'paid', hash: data.transaction, payer: data.payer, bazaar };
        }
        if ([401, 402, 403, 429].includes(status)) return { status: 'unavailable', httpStatus: status };
        if (status >= 500) return { status: 'uncertain', httpStatus: status };
        if ((status === 200 || status === 400) && (data?.success === false || data?.errorReason)) {
          const reason = data.errorReason ?? 'settle_rejected';
          return { status: /insufficient/i.test(reason) ? 'insufficient_funds' : 'rejected', reason };
        }
        return { status: 'uncertain', httpStatus: status };
      } catch (error) {
        console.warn('CDP x402 settle uncertain', { errorClass: error.name });
        return { status: 'uncertain' };
      }
    },
  };
}
