import { fundedJobsPath, fundedJobsPrice, handleFundedJobs } from './funded-jobs.mjs';
import { requestReferralTags, withReferralTag } from './referral-tags.mjs';
import { handleWalletCheck, walletCheckPath, walletCheckPrice } from './wallet-check.mjs';

const proofs = ['Payment-Signature', 'X-Payment', 'Authorization'];
export const hasPaidDataToolProof = (request) => proofs.some((header) => request.headers.has(header));
const challenges = ['Payment-Required', 'WWW-Authenticate', 'Retry-After'];
const receipts = ['Payment-Response', 'X-Payment-Response', 'Payment-Receipt'];
function retryHint(headers, url, batched) {
  const rails = [
    ['Payment-Required', 'Payment-Signature', 'Payment-Signature: $PAYMENT_SIGNATURE'],
    ['WWW-Authenticate', 'Authorization: Payment …', 'Authorization: Payment $MPP_CREDENTIAL'],
  ].filter(([challenge]) => Object.hasOwn(headers, challenge));
  const retry = batched ? 'Retry as a single (unbatched) tools/call' : 'Retry the same tools/call';
  return retry + ' with one HTTP header: ' + rails.map(([, header]) => header).join(' or ') +
    ". Can't set headers in MCP? GET " + url + ' for a fresh challenge, sign it with your payment client, then run one: ' +
    rails.map(([, , header]) => `curl -sS -H "${header}" '${url}'`).join(' or ') + '. Use only one path to pay.';
}

const contract = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const spec = (name, description, price, inputSchema, path, handle, tag) => ({
  path, handle, tag,
  tool: {
    name,
    description: description + ` Costs ${price} USDC via Base x402 v2 or ${price} OUSD via Tempo MPP. Call without payment for the challenge, then retry the same tool and arguments with one payment header.`,
    inputSchema,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
});

export const fundedJobsPaidTool = (tag) => spec('live_funded_jobs', 'Get the current nine-board funded-jobs snapshot.',
  fundedJobsPrice, contract({}), fundedJobsPath, handleFundedJobs, tag);

export const walletCheckPaidTool = spec('live_wallet_check', 'Check a public Base wallet balance and ERC-8004 registration.',
  walletCheckPrice, contract({ address: { type: 'string', maxLength: 42 } }, ['address']),
  walletCheckPath, handleWalletCheck, 'mcp-usdc-routes-tool');

export async function callPaidDataTool(spec, args, request, env, batched) {
  const proofHeaders = proofs.filter((key) => request.headers.has(key));
  if (proofHeaders.length > 1) return { data: { error: 'Send one payment credential.' }, isError: true };
  if (batched && proofHeaders.length) return { data: { error: 'Retry as a single tool call to submit payment.' }, isError: true };
  if (proofHeaders[0] === 'Authorization' && !/^Payment\s+\S/i.test(request.headers.get('Authorization'))) {
    return { data: { error: 'Use Authorization: Payment for Tempo MPP.' }, isError: true };
  }
  const url = new URL(spec.path, 'https://phantompipe.com');
  for (const [key, value] of Object.entries(args)) url.searchParams.set(key, value);
  const headers = new Headers({ Accept: 'application/json' });
  for (const name of ['CF-Connecting-IP', 'X-Request-Id', 'Idempotency-Key', ...proofHeaders]) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  const paidRequest = new Request(url, { headers });
  requestReferralTags.set(paidRequest, spec.tag);
  try {
    const response = await spec.handle(paidRequest, env);
    const result = await response.json();
    const responseHeaders = Object.fromEntries([...challenges, ...receipts]
      .filter((name) => response.headers.has(name)).map((name) => [name, response.headers.get(name)]));
    if (response.status === 402) {
      const { prepaid, payment_options: options, hint, ...challenge } = result;
      const offered = response.headers.has('Payment-Required') || response.headers.has('WWW-Authenticate');
      const httpUrl = offered && withReferralTag(url.href, spec.tag);
      return { data: {
        ...challenge, status: 402, payment_headers: responseHeaders,
        ...(options && { payment_options: { ...(options.x402 && { x402: options.x402 }), ...(options.mpp && { mpp: options.mpp }) } }),
        ...(offered && {
          retry_hint: retryHint(responseHeaders, httpUrl, batched),
          payment_retry: {
            method: 'tools/call', name: spec.tool.name, arguments: args,
            http_url: httpUrl,
            instruction: (batched ? 'Retry as a single (unbatched) tools/call' : 'Retry this MCP tool') +
              ' with the same arguments and one payment header. Alternatively, use the HTTP URL; do not pay both.',
          },
        }),
      }, isError: true, ...(offered && { event: 'paid_tool_challenges' }) };
    }
    if (!response.ok) return { data: { ...result, status: response.status, payment_headers: responseHeaders }, isError: true };
    const receipt = receipts.map((name) => responseHeaders[name]).find(Boolean);
    if (!receipt) return { data: { error: 'The paid route did not return a payment receipt.' }, isError: true };
    return { data: { ...result, payment_headers: responseHeaders }, event: 'paid_tool_payments', receipt };
  } catch {
    return { data: { error: 'The paid tool is temporarily unavailable.' }, isError: true };
  }
}
