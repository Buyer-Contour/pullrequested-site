import {
  createPublicClient, createWalletClient, encodeFunctionData, http, isAddressEqual, keccak256, parseAbi,
  TransactionReceiptNotFoundError,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { base, tempo } from 'viem/chains';
import { estimateL1Fee } from 'viem/op-stack';
import { baseTestPayer, tempoTestPayer } from '../lib/payments/internal-payers.mjs';
import { tempoOusd } from '../lib/payments/mpp.mjs';
import { sendPaymentAlert } from './payment-alerts.mjs';
import { baseNetwork, basePayTo, baseUsdc, usdUnits } from './pay-per-call-x402.mjs';
import {
  autoRefundKey, cappedCreditRefund, completePrepaidRefund, prepaidMppNetwork, prepaidRefundPrefix, prepaidRequest, refundAlertKey,
} from './prepaid.mjs';

export const autoRefundPath = '/prepaid/auto-refunds';
const hourMs = 3_600_000;
const receiptPollIntervalMs = 2_000;
const receiptPollRetries = 5;
const sweepPollBudgetMs = 45_000;
const maxUnits = 10_000n;
const attodollarsPerOusdUnit = 10n ** 12n;
const abi = parseAbi([
  'function balanceOf(address owner) view returns (uint256)',
  'function transfer(address to, uint256 amount) returns (bool)',
]);
const rails = {
  [baseNetwork]: { chain: base, currency: 'USDC', amount: 'amount_usdc', payer: baseTestPayer, token: baseUsdc },
  [prepaidMppNetwork]: { chain: tempo, currency: 'OUSD', amount: 'amount_ousd', payer: tempoTestPayer, token: tempoOusd },
};

export function payoutEligibility(refund, env) {
  if (refund?.status !== 'queued' || refund.manual_review_required) return;
  const rail = rails[refund.network];
  if (!rail || refund.currency !== rail.currency || refund.refund_address?.toLowerCase() !== rail.payer) return;
  const ceiling = env.PREPAID_AUTO_REFUND_MAX ?? '0.01';
  try {
    const cap = BigInt(usdUnits(ceiling));
    const units = BigInt(usdUnits(refund[rail.amount]));
    if (cap <= maxUnits && units <= cap) return units;
  } catch {
    return;
  }
}

export function refundPayoutRail(env, network) {
  const rail = rails[network];
  if (!rail) return { enabled: false };
  const onBase = network === baseNetwork;
  const secret = onBase ? env.BASE_SETTLER_PRIVATE_KEY : env.MPP_NETWORK === 'tempo' && env.TEMPO_WALLET_PRIVATE_KEY;
  const transport = http(onBase ? env.BASE_RPC_URL?.trim() || undefined : undefined, { retryCount: 0, timeout: 5_000 });
  const rpc = createPublicClient({ chain: rail.chain, transport });
  return {
    enabled: !!secret,
    async prepare(recipient, amount) {
      const account = privateKeyToAccount(secret);
      const expected = onBase ? basePayTo : env.MPP_PAY_TO;
      if (!expected || !isAddressEqual(account.address, expected) || isAddressEqual(account.address, recipient) ||
          await rpc.getChainId() !== rail.chain.id) throw new Error('Invalid refund signer or chain');
      const [balance, native] = await Promise.all([
        rpc.readContract({ address: rail.token, abi, functionName: 'balanceOf', args: [account.address] }),
        onBase ? rpc.getBalance({ address: account.address }) : null,
      ]);
      if (onBase ? balance < amount || native === 0n : balance <= amount) return null;
      const data = encodeFunctionData({ abi, functionName: 'transfer', args: [recipient, amount] });
      const wallet = createWalletClient({ chain: rail.chain, account, transport });
      const prepared = await wallet.prepareTransactionRequest(onBase ? {
        account, to: rail.token, data,
        nonce: await rpc.getTransactionCount({ address: account.address, blockTag: 'pending' }),
      } : {
        account, calls: [{ to: rail.token, data }], feeToken: rail.token, nonceKey: 'expiring',
        validBefore: Math.floor(Date.now() / 1000) + 90,
      });
      const gas = onBase ? prepared.gas : prepared.gas + 5000n;
      const maxFee = gas * (prepared.maxFeePerGas ?? prepared.gasPrice);
      if (onBase) {
        const l1Fee = await estimateL1Fee(rpc, { account, to: rail.token, data, gas });
        if (native < maxFee + l1Fee) return null;
      } else {
        const feeUnits = (maxFee + attodollarsPerOusdUnit - 1n) / attodollarsPerOusdUnit;
        if (balance < amount + feeUnits) return null;
      }
      const serializedTransaction = await wallet.signTransaction({ ...prepared, gas });
      return {
        hash: keccak256(serializedTransaction),
        broadcast: () => wallet.sendRawTransaction({ serializedTransaction }),
      };
    },
    async observe(hash) {
      let receipt;
      try {
        receipt = await rpc.getTransactionReceipt({ hash });
      } catch (error) {
        if (error instanceof TransactionReceiptNotFoundError) return 'missing';
        throw error;
      }
      if (receipt.status !== 'success') return 'reverted';
      if (onBase && receipt.blockNumber > (await rpc.getBlock({ blockTag: 'finalized' })).number) return 'confirming';
      return 'ready';
    },
  };
}

async function alertForReview(kv, env, refund, key, state) {
  if (state.alerted_at || kv.get(prepaidRefundPrefix + refund.request_id)?.status !== 'queued') return;
  try {
    const requested = Date.parse(refund.requested_at);
    const due = requested + cappedCreditRefund.arrives_within_hours * hourMs;
    const sent = await sendPaymentAlert(env, {
      rail: 'prepaid_refund', scope: '/api/prepaid/refund', receipt: refund.request_id, transaction: state.payout_tx,
      funders: [refund.refund_address], units: usdUnits(refund[rails[refund.network].amount]),
      network: refund.network, currency: refund.currency, requestedAt: refund.requested_at, dueBy: new Date(due).toISOString(),
      keyIdentifier: kv.get(refundAlertKey(refund.request_id))?.keyIdentifier ?? 'buyer:' + refund.buyer_id.slice(0, 8),
      refundAlert: 'auto_payout_manual', payoutProblem: state.problem, hoursRemaining: Math.max(0, (due - Date.now()) / hourMs),
    });
    if (sent) kv.put(key, { ...state, alerted_at: new Date().toISOString() });
  } catch {
    console.warn('Automatic refund review alert failed', { request_id: refund.request_id });
  }
}

export async function sweepInternalRefunds(storage, env, makeRail, queuePayment) {
  const { kv } = storage;
  const pollUntil = Date.now() + sweepPollBudgetMs;
  async function observePayout(rail, hash, newlySubmitted) {
    let observed = await rail.observe(hash);
    for (let retry = 0; newlySubmitted && retry < receiptPollRetries &&
        (observed === 'missing' || observed === 'confirming') && Date.now() + receiptPollIntervalMs < pollUntil; retry++) {
      await new Promise((resolve) => setTimeout(resolve, receiptPollIntervalMs));
      if (Date.now() >= pollUntil) break;
      observed = await rail.observe(hash);
    }
    return observed;
  }
  async function handle(refund) {
    const id = refund.request_id;
    const key = autoRefundKey(id);
    const refundKey = prepaidRefundPrefix + id;
    let state = kv.get(key);
    let newlySubmitted = false;
    if (state?.status === 'manual_submitted') return;
    if (!state) {
      if (!payoutEligibility(refund, env)) return;
      const rail = makeRail(refund.network);
      if (!rail.enabled) return;
      state = await queuePayment(async () => {
        const claim = storage.transactionSync(() => {
          if (kv.get(key) || (refund.network === baseNetwork && kv.get('base-pending'))) return;
          const units = payoutEligibility(kv.get(refundKey), env);
          if (!units) return;
          const claimed = { status: 'in_flight', claimed_at: new Date().toISOString() };
          kv.put(key, claimed);
          return { units, claimed };
        });
        if (!claim) return;
        let pending = claim.claimed;
        try {
          const transfer = await rail.prepare(refund.refund_address, claim.units);
          if (!transfer) {
            pending = { ...pending, status: 'manual_review', problem: 'insufficient_payout_balance' };
          } else if (kv.get(refundKey)?.status !== 'queued') {
            return;
          } else {
            pending = { ...pending, payout_tx: transfer.hash };
            kv.put(key, pending);
            if (await transfer.broadcast() !== transfer.hash) throw new Error('Unexpected broadcast hash');
            pending = { ...pending, status: 'submitted', submitted_at: new Date().toISOString() };
          }
        } catch {
          pending = { ...pending, status: 'manual_review', problem: pending.payout_tx ? 'broadcast_uncertain' : 'payout_preparation_failed' };
        }
        kv.put(key, pending);
        return pending;
      });
      if (!state) return;
      newlySubmitted = state.status === 'submitted';
    }
    if (state.payout_tx) {
      const observationExpired = Date.now() >= Date.parse(state.submitted_at) + hourMs;
      try {
        const observed = await observePayout(makeRail(refund.network), state.payout_tx, newlySubmitted);
        if (observed === 'ready') {
          const completed = await completePrepaidRefund(storage, env, id, state.payout_tx);
          if (completed.ok) {
            kv.put(key, { ...state, status: 'refunded' });
            return;
          }
          if (completed.status !== 503 || state.status === 'in_flight' || observationExpired) {
            state = { ...state, status: 'manual_review', problem: 'payout_verification_failed' };
          }
        } else if (observed === 'reverted') {
          state = { ...state, status: 'manual_review', problem: 'payout_reverted' };
        } else if (state.status === 'in_flight' ||
            (observed === 'missing' && observationExpired)) {
          state = { ...state, status: 'manual_review', problem: 'receipt_unavailable' };
        }
      } catch {
        if (state.status === 'in_flight' || observationExpired) {
          state = { ...state, status: 'manual_review', problem: 'receipt_unavailable' };
        }
      }
    } else if (state.status === 'in_flight') {
      state = { ...state, status: 'manual_review', problem: 'payout_interrupted' };
    }
    if (state.status === 'manual_review') {
      kv.put(key, state);
      await alertForReview(kv, env, refund, key, state);
    }
  }
  let startAfter;
  for (;;) {
    const page = [...kv.list({ prefix: prepaidRefundPrefix, startAfter, limit: 100 })];
    for (const [, refund] of page) if (refund?.status === 'queued') await handle(refund);
    if (page.length < 100) break;
    startAfter = page.at(-1)[0];
  }
  return new Response(null, { status: 204 });
}

export async function runInternalRefunds(env) {
  if (!env.PAY_PER_CALL_STATE) return;
  const response = await prepaidRequest(env, autoRefundPath, {});
  if (!response.ok) throw new Error('Automatic refund payout check failed');
}
