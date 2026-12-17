import { Receipt } from 'mppx';
import { Attribution, Proof } from 'mppx/tempo';
import { SignatureEnvelope, TxEnvelopeTempo } from 'ox/tempo';
import { createPublicClient, decodeFunctionData, http, keccak256, parseAbi, parseEventLogs, TransactionReceiptNotFoundError } from 'viem';
import { tempo, tempoModerato } from 'viem/chains';
import { Addresses, Transaction } from 'viem/tempo';
import { tempoOusd } from '../lib/payments/mpp.mjs';

const transfers = parseAbi([
  'event TransferWithMemo(address indexed from, address indexed to, uint256 amount, bytes32 indexed memo)',
  'function transferWithMemo(address to, uint256 amount, bytes32 memo) returns (bool)',
]);
const hashPattern = /^0x[\da-f]{64}$/i;
const zonePortalPrefix = Addresses.zonePortal(0).slice(0, -16).toLowerCase();
const legacyZonePortals = [6, 7].map((id) => Addresses.zonePortal(id).toLowerCase());

function boundToChallenge(memo, challenge) {
  return Attribution.verifyServer(memo, challenge.realm) && Attribution.verifyChallengeBinding(memo, challenge.id);
}

export async function tempoPaymentHash({ challenge, payload }, { recipient }) {
  if (payload?.type === 'hash') {
    return typeof payload.hash === 'string' && hashPattern.test(payload.hash) ? payload.hash : null;
  }
  if (payload?.type !== 'transaction' || typeof payload.signature !== 'string') return null;
  try {
    const transaction = Transaction.deserialize(payload.signature);
    const bound = transaction.calls?.some(({ to, data }) => {
      if (to?.toLowerCase() !== tempoOusd || !data) return false;
      try {
        const { args: [payee, amount, memo] } = decodeFunctionData({ abi: transfers, data });
        return payee.toLowerCase() === recipient.toLowerCase() && amount === BigInt(challenge.request.amount) &&
          boundToChallenge(memo, challenge);
      } catch {
        return false;
      }
    });
    return bound ? keccak256(await Transaction.serialize(transaction)) : null;
  } catch {
    return null;
  }
}

export async function tempoPull(credential, config) {
  if (credential.payload?.type !== 'transaction') return null;
  try {
    const tx = Transaction.deserialize(credential.payload.signature);
    const chain = config.testnet ? tempoModerato : tempo;
    if (!tx.signature || !tx.from || tx.chainId !== chain.id ||
      !Number.isSafeInteger(tx.validBefore) || tx.feePayerSignature !== undefined) return null;
    const payer = tx.from.toLowerCase();
    if (credential.source) {
      const source = Proof.parsePkhSource(credential.source);
      if (source?.chainId !== chain.id || source.address.toLowerCase() !== payer) return null;
    }
    const hash = await tempoPaymentHash(credential, config);
    if (hash && tx.signature.type !== 'secp256k1') {
      if (tx.signature.type !== 'keychain' || tx.signature.version !== 'v2') return null;
      const envelope = TxEnvelopeTempo.deserialize(credential.payload.signature);
      const client = createPublicClient({ chain, transport: http() });
      if (!await client.verifyHash({ address: payer, hash: TxEnvelopeTempo.getSignPayload(envelope),
        signature: SignatureEnvelope.serialize(envelope.signature), mode: 'allowAccessKey' })) return null;
    }
    return hash ? { payer, hash, validBefore: tx.validBefore } : null;
  } catch {
    return null;
  }
}

export async function confirmedTempoPayment({ challenge, source }, hash, { recipient, testnet }) {
  return (await confirmedTempoPaymentDetails({ challenge, source }, hash, { recipient, testnet }))?.receipt ?? null;
}

export async function tempoReceiptStatusAfter(hash, cutoffMs, { testnet }) {
  const client = createPublicClient({ chain: testnet ? tempoModerato : tempo, transport: http() });
  const tip = await client.getBlock({ blockTag: 'latest' });
  if (tip.timestampMillis == null || BigInt(tip.timestampMillis) < BigInt(cutoffMs)) return null;
  try {
    const receipt = await client.getTransactionReceipt({ hash });
    return receipt.transactionHash.toLowerCase() === hash.toLowerCase() ? receipt.status : null;
  } catch (error) {
    if (error instanceof TransactionReceiptNotFoundError) return 'absent';
    throw error;
  }
}

export async function confirmedTempoPaymentDetails({ challenge, source }, hash, { recipient, testnet },
  { allowLateSettlement = false, reportRevert = false } = {}) {
  if (typeof hash !== 'string' || !hashPattern.test(hash)) return null;
  const deadline = Date.parse(challenge.expires);
  if (!Number.isFinite(deadline)) return null;
  const chain = testnet ? tempoModerato : tempo;
  const client = createPublicClient({ chain, transport: http() });
  let receipt;
  try {
    receipt = await client.getTransactionReceipt({ hash });
  } catch (error) {
    if (error instanceof TransactionReceiptNotFoundError) return null;
    throw error;
  }
  if (receipt.transactionHash.toLowerCase() !== hash.toLowerCase()) return null;
  if (reportRevert && receipt.status === 'reverted') return { reverted: true };
  if (receipt.status !== 'success') return null;
  const payer = source ? Proof.parsePkhSource(source) : { address: receipt.from, chainId: chain.id };
  const sender = payer?.address.toLowerCase();
  if (payer?.chainId !== chain.id || sender.startsWith(zonePortalPrefix) || legacyZonePortals.includes(sender)
    || !parseEventLogs({ abi: transfers, logs: receipt.logs }).some(({ address, args }) =>
      address.toLowerCase() === tempoOusd && args.from.toLowerCase() === sender &&
      args.to.toLowerCase() === recipient.toLowerCase() && args.amount === BigInt(challenge.request.amount) &&
      boundToChallenge(args.memo, challenge))) return null;
  const block = await client.getBlock({ blockHash: receipt.blockHash });
  if (block.timestampMillis == null) throw new Error('Cannot determine Tempo settlement time');
  const timestamp = Number(BigInt(block.timestampMillis));
  if (!allowLateSettlement && timestamp > deadline) return null;
  const header = Receipt.serialize({
    method: 'tempo', status: 'success', reference: receipt.transactionHash, timestamp: new Date(timestamp).toISOString(),
  });
  return { payer: sender, receipt: header };
}
