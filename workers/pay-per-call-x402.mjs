import {
  createPublicClient, createWalletClient, decodeFunctionData, encodeFunctionData, fallback, formatTransactionReceipt, http, HttpRequestError,
  isAddress, isAddressEqual, keccak256, parseAbi, parseEventLogs, parseSignature, parseTransaction, recoverTypedDataAddress,
  TimeoutError, TransactionReceiptNotFoundError,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { base } from 'viem/chains';

export const baseUsdc = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
export const basePayTo = '0xD95C1942dce3c8622AcdB0436B4BC9e93B3E0765';
export const baseNetwork = 'eip155:8453';
const baseRpcUrls = [
  'https://base.drpc.org',
  'https://base-rpc.publicnode.com',
  'https://base.gateway.tenderly.co',
  'https://base-mainnet.public.blastapi.io',
];
const timeoutSeconds = 300;
const broadcastMarginMs = 5_000;
const receiptWaitMs = 20_000;
const receiptPollMs = 1_000;
const maxRetryAfterMs = 1_000;
const extra = { name: 'USD Coin', version: '2' };
const abi = parseAbi([
  'function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)',
  'function authorizationState(address authorizer, bytes32 nonce) view returns (bool)',
  'function balanceOf(address account) view returns (uint256)',
  'event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)',
  'event Transfer(address indexed from, address indexed to, uint256 value)',
]);
const types = { TransferWithAuthorization: [
  { name: 'from', type: 'address' }, { name: 'to', type: 'address' }, { name: 'value', type: 'uint256' },
  { name: 'validAfter', type: 'uint256' }, { name: 'validBefore', type: 'uint256' }, { name: 'nonce', type: 'bytes32' },
] };
const domain = { ...extra, chainId: base.id, verifyingContract: baseUsdc };
const requirements = { scheme: 'exact', asset: baseUsdc, payTo: basePayTo, maxTimeoutSeconds: timeoutSeconds, extra };
const hex = (bytes) => new RegExp('^0x[0-9a-f]{' + (bytes * 2) + '}$', 'i');
const uint = /^(?:0|[1-9][0-9]{0,14})$/;
const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64');

export function usdUnits(amount) {
  if (typeof amount !== 'string' || !/^(?:0|[1-9][0-9]{0,8})(?:\.[0-9]{1,6})?$/.test(amount)) throw new Error('Invalid pay-per-call amount');
  const [whole, fraction = ''] = amount.split('.');
  const value = BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, '0'));
  if (value === 0n) throw new Error('Invalid pay-per-call amount');
  return value.toString();
}

function bazaar({ queryParams, querySchema, outputExample, outputSchema }, method) {
  const post = method === 'POST';
  const inputKey = post ? 'body' : 'queryParams';
  return {
    info: { input: { type: 'http', method, ...(post && { bodyType: 'json' }), [inputKey]: queryParams },
      output: { type: 'json', example: outputExample } },
    schema: {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'object',
      required: ['input'],
      properties: {
        input: {
          type: 'object',
          required: ['type', 'method'],
          properties: {
            type: { type: 'string', const: 'http' },
            method: { type: 'string', enum: [method] },
            ...(post && { bodyType: { type: 'string', const: 'json' } }),
            [inputKey]: querySchema,
          },
        },
        output: {
          type: 'object',
          required: ['type'],
          properties: { type: { type: 'string' }, example: outputSchema },
        },
      },
    },
  };
}

export function x402Offer(url, units, description, discovery, method = 'GET', lastVerifiedDelivery) {
  const resource = { url, description, mimeType: 'application/json' };
  const outputSchema = discovery && {
    input: { type: 'http', method, discoverable: true, ...(method === 'POST'
      ? { bodyType: 'json', bodyFields: discovery.querySchema.properties }
      : { queryParams: Object.fromEntries(Object.entries(discovery.querySchema.properties).map(([name, field]) =>
        [name, { ...field, required: discovery.querySchema.required.includes(name) }])) }) },
    output: { ...discovery.outputSchema, example: discovery.outputExample },
  };
  const v2 = { x402Version: 2, resource, accepts: [{ ...requirements, network: baseNetwork, amount: units,
    ...(lastVerifiedDelivery !== undefined && { extra: { ...extra, last_verified_paid_delivery_at: lastVerifiedDelivery } }) }],
    ...(discovery && { extensions: { bazaar: bazaar(discovery, method) } }) };
  return {
    legacy: { x402Version: 1, accepts: [{ ...requirements, network: 'base', maxAmountRequired: units,
      resource: url, description: resource.description, mimeType: resource.mimeType, ...(outputSchema && { outputSchema }) }] },
    v2,
    header: encode(v2),
  };
}

export function x402Response(transaction, payer, version) {
  const header = version === 1 ? 'X-PAYMENT-RESPONSE' : 'PAYMENT-RESPONSE';
  return { [header]: encode({ success: true, transaction, payer, network: version === 1 ? 'base' : baseNetwork }) };
}

export async function parseX402(header, version) {
  const maxHeaderLength = version === 2 ? 16 * 1024 : 8 * 1024;
  if (!header || header.length > maxHeaderLength || !/^[A-Za-z0-9+/]+={0,2}$/.test(header)) return null;
  try {
    const paymentPayload = JSON.parse(Buffer.from(header, 'base64').toString());
    const { x402Version, payload, network, scheme, accepted } = paymentPayload;
    const { from, to, value, validAfter, validBefore, nonce } = payload.authorization;
    if (x402Version !== version || (version === 1
      ? scheme !== 'exact' || !['base', baseNetwork].includes(network)
      : accepted?.scheme !== 'exact' || accepted.network !== baseNetwork || accepted.amount !== value ||
        !isAddressEqual(accepted.asset, baseUsdc) || !isAddressEqual(accepted.payTo, basePayTo))) return null;
    if (!isAddress(from) || !isAddress(to) || !isAddressEqual(to, basePayTo) ||
      typeof value !== 'string' || !uint.test(value) || value === '0' || typeof validAfter !== 'string' || typeof validBefore !== 'string' ||
      !uint.test(validAfter) || !uint.test(validBefore) || Number(validBefore) <= Number(validAfter) ||
      !hex(32).test(nonce) || !hex(65).test(payload.signature)) return null;
    const message = { from, to, value: BigInt(value), validAfter: BigInt(validAfter),
      validBefore: BigInt(validBefore), nonce };
    const signer = await recoverTypedDataAddress({ domain, types, primaryType: 'TransferWithAuthorization',
      message, signature: payload.signature });
    if (!isAddressEqual(from, signer)) return null;
    const { v, yParity, r, s } = parseSignature(payload.signature);
    return { payer: signer.toLowerCase(), nonce: nonce.toLowerCase(), units: value, validAfter: Number(validAfter),
      validBefore: Number(validBefore), paymentPayload, data: encodeFunctionData({ abi, functionName: 'transferWithAuthorization',
        args: [from, to, message.value, message.validAfter, message.validBefore, nonce,
          Number(v ?? (27 + yParity)), r, s] }) };
  } catch {
    return null;
  }
}

export function cdpSettlementInput(proof, offer, version) {
  if (version === 1) {
    return { x402Version: 1, paymentPayload: proof.paymentPayload, paymentRequirements: offer.legacy.accepts[0] };
  }
  const bazaarExt = offer.v2.extensions?.bazaar;
  const existingExtensions = proof.paymentPayload.extensions && typeof proof.paymentPayload.extensions === 'object'
    ? proof.paymentPayload.extensions : undefined;
  const extensions = bazaarExt && !existingExtensions?.bazaar
    ? { ...existingExtensions, bazaar: bazaarExt }
    : existingExtensions;
  const paymentPayload = {
    ...proof.paymentPayload,
    resource: proof.paymentPayload.resource ?? offer.v2.resource,
    ...(extensions && { extensions }),
  };
  return { x402Version: 2, paymentPayload, paymentRequirements: offer.v2.accepts[0] };
}

function baseRpcEndpoints(preferredUrl) {
  return [...new Set([preferredUrl?.trim(), ...baseRpcUrls].filter(Boolean))];
}

async function baseRpcFetch(input, init) {
  const response = await fetch(input, init);
  const retryAfter = response.headers.get('Retry-After');
  if (!retryAfter) return response;
  const seconds = Number.parseInt(retryAfter, 10);
  const delay = Number.isNaN(seconds) ? Date.parse(retryAfter) - Date.now() : seconds * 1000;
  if (!(delay > maxRetryAfterMs)) return response;
  const headers = new Headers(response.headers);
  headers.set('Retry-After', String(maxRetryAfterMs / 1000));
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function baseHttp(url, fetchFn = baseRpcFetch) {
  return http(url, { timeout: 2000, fetchFn, retryCount: 2, retryDelay: 150 });
}

export function baseRpcTransport(preferredUrl) {
  return baseRpcCandidates(baseRpcEndpoints(preferredUrl));
}

function baseRpcCandidates(urls) {
  const transports = urls.map((url) => http(url, { timeout: 2000, fetchFn: baseRpcFetch }));
  return fallback(transports, { retryCount: 2, retryDelay: 150 });
}

async function classifyBroadcastResponse(response) {
  const error = (await response.clone().json().catch(() => null))?.error;
  const message = typeof error?.message === 'string' ? error.message : '';
  if (/\balready known\b/i.test(message)) return 'known';
  if (/\b(?:nonce too low|nonce (?:has )?(?:already been |already )?used|insufficient funds|invalid (?:sender|signature)|intrinsic gas too low|authorization (?:is used or canceled|(?:has )?already (?:been )?used))\b/i.test(message)) {
    return 'rejected';
  }
  if ([401, 403, 405, 429].includes(response.status) || [429, -32005, -32007, -32601, -32004].includes(error?.code)) {
    return 'unavailable';
  }
  return 'uncertain';
}

export async function broadcastBaseTransaction(url, serializedTransaction, validBefore) {
  const deadline = Number(validBefore) * 1000 - broadcastMarginMs;
  if (Date.now() >= deadline) return false;
  const controller = new AbortController();
  let attempts = 0;
  let refusals = 0;
  let rejections = 0;
  let known = false;
  const transport = baseHttp(url, async (input, init) => {
    if (Date.now() >= deadline) {
      controller.abort();
      throw controller.signal.reason;
    }
    attempts++;
    const response = await baseRpcFetch(input, init);
    const classification = await classifyBroadcastResponse(response);
    if (classification === 'unavailable') refusals++;
    if (classification === 'rejected') rejections++;
    if (classification === 'known') known = true;
    return response;
  });
  const rpc = createPublicClient({ chain: base, transport });
  try {
    await rpc.request({ method: 'eth_sendRawTransaction', params: [serializedTransaction] }, { signal: controller.signal });
    return true;
  } catch (error) {
    if (known) return true;
    if (attempts > refusals + rejections) return 'uncertain';
    if (controller.signal.aborted) return false;
    if (attempts > 0 && refusals === attempts) return 'unavailable';
    throw error;
  }
}

const authorizationUsed = (rpc, { payer, nonce }, block = {}) => rpc.readContract({
  address: baseUsdc, abi, functionName: 'authorizationState', args: [payer, nonce], ...block,
});

function isPaymentReceipt(receipt, { payer, nonce, units, data }) {
  if (receipt?.status !== 'success') return false;
  const logs = receipt.logs.filter(({ address }) => isAddressEqual(address, baseUsdc));
  const usesNonce = parseEventLogs({ abi, eventName: 'AuthorizationUsed', logs }).some(({ args }) =>
    isAddressEqual(args.authorizer, payer) && args.nonce.toLowerCase() === nonce.toLowerCase());
  if (!usesNonce) return false;
  const value = units === undefined ? decodeFunctionData({ abi, data }).args[2] : BigInt(units);
  return parseEventLogs({ abi, eventName: 'Transfer', logs }).some(({ args }) =>
    isAddressEqual(args.from, payer) && isAddressEqual(args.to, basePayTo) && args.value === value);
}

function getReceipt(rpc, hash) {
  return rpc.getTransactionReceipt({ hash }).catch((error) => {
    if (error instanceof TransactionReceiptNotFoundError) return null;
    throw error;
  });
}

async function waitForBaseReceipt(rpc, { hash, validBefore }) {
  const waitMs = Math.min(receiptWaitMs, Number(validBefore) * 1000 - Date.now());
  if (waitMs <= 0) return null;
  const signal = AbortSignal.timeout(waitMs);
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline && !signal.aborted) {
    try {
      const receipt = await rpc.request({ method: 'eth_getTransactionReceipt', params: [hash] }, { signal, retryCount: 0 });
      if (receipt) return formatTransactionReceipt(receipt);
    } catch (error) {
      if (!signal.aborted && !(error instanceof HttpRequestError || error instanceof TimeoutError || error.code)) throw error;
    }
    const remaining = deadline - Date.now();
    if (remaining > 0 && !signal.aborted) {
      await new Promise((resolve) => setTimeout(resolve, Math.min(receiptPollMs, remaining)));
    }
  }
  return null;
}

async function inspectBasePayment(rpc, payment, recovering) {
  let used = !!payment.authorizationUsed;
  let finalizedUsed;
  try {
    const receipt = await getReceipt(rpc, payment.hash).catch(() => null);
    if (isPaymentReceipt(receipt, payment)) return { status: 'paid', hash: payment.hash };
    if (recovering && Date.now() >= Number(payment.validBefore) * 1000) {
      const finalized = await rpc.getBlock({ blockTag: 'finalized' }).catch(() => null);
      if (finalized?.hash && finalized.timestamp >= BigInt(payment.validBefore)) {
        finalizedUsed = await authorizationUsed(rpc, payment, { blockHash: finalized.hash, requireCanonical: true })
          .catch(() => undefined);
        if (finalizedUsed === false) return { status: 'expired' };
        used ||= finalizedUsed === true;
      }
    }
    used ||= await authorizationUsed(rpc, payment);
    if (used) {
      const fromBlock = BigInt(payment.fromBlock);
      const latest = await rpc.getBlockNumber();
      if (latest >= fromBlock) {
        const logs = await rpc.getContractEvents({ address: baseUsdc, abi, eventName: 'AuthorizationUsed',
          args: { authorizer: payment.payer, nonce: payment.nonce }, fromBlock,
          toBlock: latest < fromBlock + 1999n ? latest : fromBlock + 1999n });
        for (const { transactionHash } of logs) {
          if (isPaymentReceipt(await getReceipt(rpc, transactionHash), payment)) {
            return { status: 'paid', hash: transactionHash };
          }
        }
      }
    }
    return { status: 'pending', authorizationUsed: used, finalizedUsed, reverted: receipt?.status === 'reverted' };
  } catch (error) {
    console.warn('Base payment inspection failed', { errorClass: error.name });
    return { status: 'pending', authorizationUsed: used, finalizedUsed, unavailable: true };
  }
}

async function recoverConsumedNonce(rpc, address, payment) {
  if (Date.now() >= Number(payment.validBefore) * 1000 - broadcastMarginMs) return { status: 'pending' };
  const nonce = parseTransaction(payment.serializedTransaction).nonce;
  const confirmedNonce = await rpc.getTransactionCount({ address, blockTag: 'latest' });
  if (confirmedNonce <= nonce) return { status: 'pending' };
  const view = await inspectBasePayment(rpc, payment, false);
  if (view.status === 'paid') return view;
  if (view.authorizationUsed) return { status: 'pending', authorizationUsed: true };
  if (view.unavailable) return { status: 'pending' };
  return { status: 'retry_nonce', minimumNonce: confirmedNonce };
}

export function baseReader(env) {
  const rpc = createPublicClient({ chain: base, transport: baseRpcTransport(env.BASE_RPC_URL) });
  return {
    async currentBlock() {
      return String(await rpc.getBlockNumber());
    },
    async inspect(payment, recovering = true) {
      return inspectBasePayment(rpc, payment, recovering);
    },
  };
}

export function baseSettlement(env) {
  if (!env.BASE_SETTLER_PRIVATE_KEY) return null;
  const account = privateKeyToAccount(env.BASE_SETTLER_PRIVATE_KEY);
  if (!isAddressEqual(account.address, basePayTo)) throw new Error('Base settler does not match advertised recipient');
  return createBaseSettlement(account, env.BASE_RPC_URL);
}

export function createBaseSettlement(account, preferredUrl) {
  let rpc;
  const rejected = new Set();
  async function pin(proof) {
    const urls = baseRpcEndpoints(preferredUrl).filter((url) => !rejected.has(url));
    if (!urls.length) return null;
    const selector = createPublicClient({ chain: base, transport: baseRpcCandidates(urls) });
    let url;
    selector.transport.onResponse(({ status, transport }) => {
      if (status === 'success') url = transport.value.url;
    });
    const used = await authorizationUsed(selector, proof);
    rpc = createPublicClient({ chain: base, transport: baseHttp(url) });
    return used;
  }
  return {
    async authorizationUsed(proof) {
      return rpc ? authorizationUsed(rpc, proof) : pin(proof);
    },
    async repin(proof) {
      rejected.add(rpc.transport.url);
      return pin(proof);
    },
    async canPay(payer, units) {
      return await rpc.readContract({ address: baseUsdc, abi, functionName: 'balanceOf', args: [payer] }) >= BigInt(units);
    },
    async prepare({ data }, minimumNonce) {
      const transaction = { to: baseUsdc, data, account };
      const fromBlock = await rpc.getBlockNumber();
      await rpc.call(transaction);
      const wallet = createWalletClient({ chain: base, transport: baseHttp(rpc.transport.url), account });
      const pendingNonce = minimumNonce === undefined ? undefined
        : await rpc.getTransactionCount({ address: account.address, blockTag: 'pending' });
      const nonce = pendingNonce === undefined ? undefined : Math.max(pendingNonce, minimumNonce);
      const prepared = await wallet.prepareTransactionRequest({ ...transaction, nonce });
      const serializedTransaction = await wallet.signTransaction({ ...prepared, nonce: nonce ?? prepared.nonce });
      return { serializedTransaction, hash: keccak256(serializedTransaction), fromBlock: String(fromBlock) };
    },
    async confirm(payment, recovering = false) {
      if (!rpc) await this.authorizationUsed(payment);
      const url = rpc.transport.url;
      const current = await inspectBasePayment(rpc, payment, recovering);
      if (current.status === 'paid') return current;
      if (recovering || current.authorizationUsed) {
        const observed = { ...payment, authorizationUsed: current.authorizationUsed };
        const alternatives = baseRpcEndpoints(preferredUrl).filter((endpoint) => endpoint !== url);
        const views = [current, ...await Promise.all(alternatives.map((endpoint) =>
          inspectBasePayment(createPublicClient({ chain: base, transport: baseHttp(endpoint) }), observed, true)))];
        const paid = views.find(({ status }) => status === 'paid');
        if (paid) return paid;
        if (views.some(({ finalizedUsed }) => finalizedUsed)) return { status: 'pending', authorizationUsed: true };
        if (views.some(({ status }) => status === 'expired')) return { status: 'expired' };
        if (views.some((view) => view.authorizationUsed)) return { status: 'pending', authorizationUsed: true };
      }
      if (current.unavailable) return { status: 'pending' };
      let nonceConsumed = current.reverted;
      try {
        if (!nonceConsumed) {
          const broadcast = await broadcastBaseTransaction(url, payment.serializedTransaction, payment.validBefore);
          if (broadcast === 'unavailable' && !recovering) return { status: 'retry_provider' };
          if (broadcast === true || broadcast === 'uncertain') {
            const receipt = await waitForBaseReceipt(rpc, payment);
            if (isPaymentReceipt(receipt, payment)) return { status: 'paid', hash: payment.hash };
            if (!receipt) console.warn('Base payment receipt timed out', { broadcast: broadcast === true ? 'accepted' : 'uncertain' });
            nonceConsumed = receipt?.status === 'reverted';
          }
        }
      } catch (error) {
        nonceConsumed = /\bnonce too low\b/i.test(error.message);
        if (!nonceConsumed) console.warn('Base payment confirmation failed', { errorClass: error.name });
      }
      if (nonceConsumed) return recoverConsumedNonce(rpc, account.address, payment);
      return { status: 'pending' };
    },
  };
}
