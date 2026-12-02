import { Receipt } from 'mppx';
import { Attribution, Proof } from 'mppx/tempo';
import { createPublicClient, http, parseAbi, parseEventLogs, TransactionReceiptNotFoundError } from 'viem';
import { tempo, tempoModerato } from 'viem/chains';
import { Addresses } from 'viem/tempo';
import { tempoOusd } from '../lib/payments/mpp.mjs';

const transfers = parseAbi(['event TransferWithMemo(address indexed from, address indexed to, uint256 amount, bytes32 indexed memo)']);
const hashPattern = /^0x[\da-f]{64}$/i;
const zonePortalPrefix = Addresses.zonePortal(0).slice(0, -16).toLowerCase();
const legacyZonePortals = [6, 7].map((id) => Addresses.zonePortal(id).toLowerCase());

export async function confirmedCompanyPayment({ challenge, source }, hash, { recipient, testnet }) {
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
  if (receipt.status !== 'success' || receipt.transactionHash.toLowerCase() !== hash.toLowerCase()) return null;
  const payer = source ? Proof.parsePkhSource(source) : { address: receipt.from, chainId: chain.id };
  const sender = payer?.address.toLowerCase();
  if (payer?.chainId !== chain.id || sender.startsWith(zonePortalPrefix) || legacyZonePortals.includes(sender)
    || !parseEventLogs({ abi: transfers, logs: receipt.logs }).some(({ address, args }) =>
      address.toLowerCase() === tempoOusd && args.from.toLowerCase() === sender &&
      args.to.toLowerCase() === recipient.toLowerCase() && args.amount === BigInt(challenge.request.amount) &&
      Attribution.verifyServer(args.memo, challenge.realm) && Attribution.verifyChallengeBinding(args.memo, challenge.id))) return null;
  const block = await client.getBlock({ blockHash: receipt.blockHash });
  if (block.timestampMillis == null) throw new Error('Cannot determine Tempo settlement time');
  const timestamp = Number(BigInt(block.timestampMillis));
  if (timestamp > deadline) return null;
  return Receipt.serialize({
    method: 'tempo', status: 'success', reference: receipt.transactionHash, timestamp: new Date(timestamp).toISOString(),
  });
}
