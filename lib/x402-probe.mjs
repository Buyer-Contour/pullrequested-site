import { Challenge } from 'mppx';

const merchantIndex = 'https://api.cdp.coinbase.com/platform/v2/x402/discovery/merchant';
const publicUrlError = 'Enter a public HTTPS API URL without credentials or a custom port.';
const domain = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const specialDomain = /\.(?:localhost|local|localdomain|internal|intranet|lan|home|test|invalid|example|onion|alt|arpa)$/;
const maxUrlLength = 2048;
const maxOffers = 16;
const maxMerchants = 4;
const maxPages = 3;
const timeout = 5000;

export function parseBareUrl(value) {
  if (typeof value !== 'string' || value.length > maxUrlLength || !/^https:\/\//i.test(value.trim())) {
    return { reason: 'invalid-url' };
  }
  try {
    const url = new URL(value);
    if (url.username || url.password || url.port) return { reason: 'invalid-url' };
    if (url.hostname.length > 253 || !domain.test(url.hostname) || specialDomain.test(url.hostname)) {
      return { reason: 'unsafe-host' };
    }
    url.search = '';
    url.hash = '';
    return { url: url.href };
  } catch {
    return { reason: 'invalid-url' };
  }
}

export function bareUrl(value) {
  return parseBareUrl(value).url ?? null;
}

async function readText(body, limit) {
  if (!body) throw new Error('Missing body.');
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  let text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      size += value.byteLength;
      if (size > limit) throw new Error('Body too large.');
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
}

export async function readBoundedJson(body, limit) {
  return JSON.parse(await readText(body, limit));
}

const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value) => typeof value === 'string' && value.trim().length > 0;
const address = (value) => /^0x[a-f\d]{40}$/i.test(value);
const solanaAddress = (value) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value);

function decodeHeader(header) {
  if (header.length > 32 * 1024) throw new Error('Header too large.');
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(atob(header), (char) => char.charCodeAt(0))));
}

function validateOffer(payload, version, url, issues) {
  const versionLabel = 'x402 v' + version;
  if (!object(payload) || payload.x402Version !== version) {
    issues.push(versionLabel + ': x402Version must be ' + version + '.');
    return [];
  }
  if (!Array.isArray(payload.accepts) || !payload.accepts.length || payload.accepts.length > maxOffers) {
    issues.push(versionLabel + ': accepts must contain 1–' + maxOffers + ' payment options.');
    return [];
  }
  if (version === 2 && bareUrl(payload.resource?.url) !== url) {
    issues.push(versionLabel + ': resource.url must identify the tested bare path.');
    return [];
  }
  return payload.accepts.flatMap((offer, index) => {
    const label = versionLabel + ' accepts[' + index + ']';
    if (!object(offer)) {
      issues.push(label + ' must be a payment requirements object.');
      return [];
    }
    const amountKey = version === 1 ? 'maxAmountRequired' : 'amount';
    const invalid = ['scheme', 'network', 'payTo', 'asset'].filter((key) => !text(offer[key]));
    if (version === 2 && !invalid.includes('network') && !/^[-a-z0-9]{3,8}:[-a-zA-Z0-9]{1,32}$/.test(offer.network)) invalid.push('network (expected CAIP-2)');
    if (typeof offer[amountKey] !== 'string' || !/^\d+$/.test(offer[amountKey])) invalid.push(amountKey + ' (expected an integer string)');
    if (!Number.isSafeInteger(offer.maxTimeoutSeconds) || offer.maxTimeoutSeconds <= 0) invalid.push('maxTimeoutSeconds');
    if (offer.extra != null && !object(offer.extra)) invalid.push('extra');
    if (version === 1) {
      if (bareUrl(offer.resource) !== url) invalid.push('resource (must identify the tested bare path)');
      if (typeof offer.description !== 'string') invalid.push('description');
    }
    if (typeof offer.network === 'string' && (offer.network.startsWith('eip155:') || /^(base|avalanche|polygon|ethereum|sei)(-|$)/.test(offer.network))) {
      for (const key of ['payTo', 'asset']) {
        if (!invalid.includes(key) && !address(offer[key])) invalid.push(key + ' (expected an EVM address)');
      }
      if (offer.scheme === 'exact' && (offer.extra?.assetTransferMethod ?? 'eip3009') === 'eip3009') {
        for (const key of ['name', 'version']) {
          if (!text(offer.extra?.[key])) invalid.push('extra.' + key + ' (required for EIP-3009)');
        }
      }
    }
    if (typeof offer.network === 'string' && /^solana([-:]|$)/.test(offer.network)) {
      for (const key of ['payTo', 'asset']) {
        if (!invalid.includes(key) && !solanaAddress(offer[key])) invalid.push(key + ' (expected a Solana address)');
      }
    }
    if (invalid.length) {
      issues.push(label + ': missing or invalid ' + invalid.join(', ') + '.');
      return [];
    }
    return [{ version, scheme: offer.scheme, network: offer.network, amount: offer[amountKey],
      asset: offer.asset, pay_to: offer.payTo, max_timeout_seconds: offer.maxTimeoutSeconds }];
  });
}

async function parseOffers(response, url) {
  const offers = [];
  const issues = [];
  const header = response.headers.get('Payment-Required');
  if (header !== null) {
    try {
      offers.push(...validateOffer(decodeHeader(header), 2, url, issues));
    } catch {
      issues.push('x402 v2: PAYMENT-REQUIRED must contain base64-encoded UTF-8 JSON within 32 KiB.');
    }
  }
  try {
    const payload = await readBoundedJson(response.body, 64 * 1024);
    if (payload?.x402Version === 2) {
      if (Object.hasOwn(payload, 'x402_v1')) offers.push(...validateOffer(payload.x402_v1, 1, url, issues));
      if (header === null) issues.push('x402 v2: missing PAYMENT-REQUIRED header.');
    } else if (header === null || payload?.x402Version === 1 || Object.hasOwn(payload ?? {}, 'accepts')) {
      offers.push(...validateOffer(payload, 1, url, issues));
    }
  } catch {
    if (header === null) issues.push('No PAYMENT-REQUIRED header or readable x402 v1 JSON body within 64 KiB.');
  }
  return { status: offers.length ? 'valid' : 'invalid', offers, issues };
}

function unavailable(message) {
  return { status: 'unavailable', message };
}

async function lookUpMerchant(payTo, target, fetcher, signal) {
  let offset = 0;
  for (let page = 0; page < maxPages; page++) {
    const url = new URL(merchantIndex);
    url.search = new URLSearchParams({ payTo, limit: '20', offset: String(offset) });
    const response = await fetcher(url.href, { redirect: 'manual', signal, headers: { Accept: 'application/json' } });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw new Error('Coinbase returned an error.');
    }
    const { resources, pagination } = await readBoundedJson(response.body, 1024 * 1024);
    if (!Array.isArray(resources)) throw new Error('Unexpected Coinbase response.');
    const match = resources.find((item) => bareUrl(item?.resource) === target);
    if (match) return match;
    const { offset: returnedOffset, total } = pagination ?? {};
    if (returnedOffset !== offset || !Number.isSafeInteger(total) || total < 0) throw new Error('Unexpected Coinbase pagination.');
    offset += resources.length;
    if (offset >= total) return false;
    if (!resources.length) break;
  }
  throw new Error('Coinbase lookup incomplete.');
}

export async function findBazaarListing(payTo, target, { fetcher = fetch } = {}) {
  return lookUpMerchant(payTo, target, fetcher, AbortSignal.timeout(timeout));
}

export function bazaarCutoff(listing, now) {
  const called = Date.parse(listing?.quality?.lastCalledAt);
  if (!Number.isFinite(called) || called > now) return { last_called_at: null, estimated_drop_at: null, days_left: null };
  const day = 86_400_000;
  const drop = called + 30 * day;
  return { last_called_at: new Date(called).toISOString(), estimated_drop_at: new Date(drop).toISOString(),
    days_left: Math.max(0, Math.ceil((drop - now) / day)) };
}

async function checkDiscovery(offers, url, fetcher, now) {
  const merchants = new Set(offers.map(({ pay_to }) => address(pay_to) ? pay_to.toLowerCase() : pay_to));
  const recipients = [...merchants].filter((value) => address(value) || solanaAddress(value));
  if (!recipients.length) return { status: 'not_checked', message: 'No supported recipient address from a valid x402 offer.' };
  const signal = AbortSignal.timeout(timeout);
  const results = await Promise.allSettled(recipients.slice(0, maxMerchants).map((payTo) => lookUpMerchant(payTo, url, fetcher, signal)));
  const matches = results.flatMap(({ value }) => value ? [bazaarCutoff(value, now)] : []);
  if (matches.length) {
    const latest = matches.reduce((a, b) => (b.last_called_at ?? '') > (a.last_called_at ?? '') ? b : a);
    return { status: 'indexed', message: 'Coinbase lists this exact bare path.', ...latest };
  }
  if (recipients.length !== merchants.size || recipients.length > maxMerchants || results.some(({ status }) => status === 'rejected')) {
    return unavailable('The Coinbase lookup was incomplete. This does not mean the URL is unlisted.');
  }
  return { status: 'not_found', message: 'Coinbase did not list this bare path for the payment recipients checked.' };
}

export async function probeBarePath(input, { fetcher = fetch } = {}) {
  const url = bareUrl(input);
  if (!url) return { error: publicUrlError };
  const skipped = { status: 'not_checked', message: 'Requires a bare-path HTTP 402 with an x402 offer.' };
  let response;
  try {
    response = await fetcher(url, {
      method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(timeout),
      headers: { Accept: 'application/json' },
    });
  } catch {
    return { url, bare_path: unavailable('The endpoint could not be reached within the probe limits.'), requirements: skipped };
  }
  const paymentRequired = response.status === 402;
  const barePath = { status: paymentRequired ? 'payment_required' : 'not_402', http_status: response.status,
    message: paymentRequired ? 'The bare GET returned HTTP 402.' : response.status >= 300 && response.status < 400
      ? 'The bare GET did not return 402. Redirects are not followed.' : 'The bare GET did not return HTTP 402.' };
  if (!paymentRequired) {
    void response.body?.cancel().catch(() => {});
    return { url, bare_path: barePath, requirements: skipped };
  }
  const requirements = await parseOffers(response, url);
  return { url, bare_path: barePath, requirements, authenticate: response.headers.get('WWW-Authenticate') };
}

function result(id, pass, detail, fix) {
  return { id, pass, detail, fix: pass === true ? null : fix };
}

export function checkBarePath(probe) {
  const bare = probe.bare_path;
  const pass = !bare || bare.status === 'unavailable' ? null : bare.status === 'payment_required';
  return result('bare_path_402', pass, probe.error ?? bare?.message,
    'Serve an unauthenticated HTTP 402 on the exact public GET path, before query validation and without redirecting.');
}

export function checkX402Requirements(probe) {
  const requirements = probe.requirements;
  const pass = !requirements || requirements.status === 'not_checked' ? null : requirements.status === 'valid';
  const issues = requirements?.issues?.join(' ');
  const detail = pass
    ? 'Valid x402 ' + [...new Set(requirements.offers.map(({ version }) => 'v' + version))].join(' and ') +
      ' payment requirements found.' + (issues ? ' ' + issues : '')
    : issues || requirements?.message || probe.error;
  return result('x402_requirements', pass, detail,
    issues?.includes('(required for EIP-3009)')
      ? 'Set extra.name and extra.version to the asset’s EIP-712 domain name and version.'
      : 'Publish a v2 PAYMENT-REQUIRED header or a v1 JSON accepts array with matching resource, scheme, network, amount, asset, payTo, and timeout.');
}

export function checkMppChallenge(probe, { now = Date.now() } = {}) {
  const fix = 'Return a fresh WWW-Authenticate: Payment challenge on the bare 402, with a valid id, realm, method, intent, and encoded payment request.';
  if (probe.bare_path?.status !== 'payment_required') {
    return result('mpp_challenge', null, probe.error ?? 'An HTTP 402 is needed to check the MPP challenge.', fix);
  }
  if (!probe.authenticate) return result('mpp_challenge', false, 'No WWW-Authenticate header was present on the HTTP 402.', fix);
  try {
    if (probe.authenticate.length > 32 * 1024) throw new Error('Header too large.');
    const challenges = Challenge.deserializeList(probe.authenticate);
    if (challenges.some((challenge) => Challenge.Schema.safeParse(challenge).success &&
      text(challenge.realm) && text(challenge.method) && text(challenge.intent) &&
      Object.keys(challenge.request).length > 0 && (!challenge.expires || Date.parse(challenge.expires) > now))) {
      return result('mpp_challenge', true, 'Found a well-formed, unexpired MPP Payment challenge. The server’s signature and settlement were not verified.');
    }
  } catch {}
  return result('mpp_challenge', false, 'No well-formed, unexpired MPP Payment challenge could be parsed from WWW-Authenticate.', fix);
}

export async function checkDescriptors(input, { fetcher = fetch } = {}) {
  const target = bareUrl(input);
  const fix = 'Publish a valid /.well-known/x402 JSON manifest with a resources array, or a plain-text /llms.txt, and link the paid API there.';
  if (!target) return result('discovery_descriptor', null, publicUrlError, fix);
  const origin = new URL(target).origin;
  const signal = AbortSignal.timeout(timeout);
  const paths = ['/.well-known/x402', '/llms.txt'];
  const descriptors = await Promise.allSettled(paths.map(async (path) => {
    const response = await fetcher(origin + path, {
      redirect: 'manual', signal, headers: { Accept: path === '/llms.txt' ? 'text/plain' : 'application/json' },
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      if (response.status === 404 || response.status === 410) return null;
      throw new Error('Descriptor lookup incomplete.');
    }
    const body = await readText(response.body, 64 * 1024);
    if (path === '/llms.txt') return /^#\s+\S/m.test(body.trimStart()) && !/^\s*</.test(body) ? path : null;
    try {
      const descriptor = JSON.parse(body);
      return Array.isArray(descriptor?.resources) && descriptor.resources.some(bareUrl) ? path : null;
    } catch {
      return null;
    }
  }));
  const found = descriptors.flatMap(({ value }) => value ? [value] : []);
  if (found.length) return result('discovery_descriptor', true, 'Found ' + found.join(' and ') + ' on the API origin.');
  if (descriptors.some(({ status }) => status === 'rejected')) {
    return result('discovery_descriptor', null, 'The descriptor lookup was incomplete.', fix);
  }
  return result('discovery_descriptor', false, 'No valid /.well-known/x402 or /llms.txt descriptor was found on the API origin.', fix);
}

async function discoveryFor(probe, fetcher, now = Date.now()) {
  if (!probe.requirements?.offers?.length) {
    return { status: 'not_checked', message: 'Requires a bare-path HTTP 402 with a valid x402 offer.' };
  }
  return checkDiscovery(probe.requirements.offers, probe.url, fetcher, now);
}

function cdpResult(discovery) {
  const pass = discovery.status === 'indexed' ? true : discovery.status === 'not_found' ? false : null;
  return result('cdp_discovery', pass, discovery.message,
    'Add Coinbase Bazaar discovery metadata, settle a real payment through the CDP facilitator, then recheck the exact bare path.');
}

export async function checkCdpDiscovery(probe, { fetcher = fetch } = {}) {
  return cdpResult(await discoveryFor(probe, fetcher));
}

export function checkX402scan() {
  return result('x402scan', null, 'Unknown: the documented x402scan origin lookup requires an x402 payment.',
    'Look up the API manually on x402scan or query the origin lookup with an authorized payment credential.');
}

export function checkMppScan() {
  return result('mppscan', null, 'Unknown: the documented MPPScan service and resource lookups require wallet authentication.',
    'Look up the API manually on MPPScan or query its service and resource APIs with wallet authentication.');
}

export async function runX402Checks(input, { fetcher = fetch, extended = true, now = Date.now() } = {}) {
  const probe = await probeBarePath(input, { fetcher });
  if (probe.error) return probe;
  const [coinbase, descriptors] = await Promise.all([
    discoveryFor(probe, fetcher, now),
    extended ? checkDescriptors(probe.url, { fetcher }) : null,
  ]);
  const checks = [checkBarePath(probe), checkX402Requirements(probe)];
  if (extended) checks.push(checkMppChallenge(probe, { now }), descriptors);
  checks.push(cdpResult(coinbase));
  if (extended) checks.push(checkX402scan(), checkMppScan());
  return { url: probe.url, bare_path: probe.bare_path, requirements: probe.requirements, coinbase, checks };
}
