import { baseTestPayer, internalPaymentPayers } from '../lib/payments/internal-payers.mjs';

const tx = (hash) => 'https://basescan.org/tx/' + hash;
const wallet = (address) => 'https://basescan.org/address/' + address;
const probeSource = 'https://github.com/sarmadahsan/x402-audit/blob/main/src/probe/identities.ts';
const entry = (category, label, operator, confidence, evidence_links) => ({ category, label, operator, confidence, evidence_links });
export const payerCategories = ['grader', 'canary', 'points_farmer', 'self_traffic'];
export const payerConfidences = ['high', 'medium', 'low'];
export const payerCheckExample = '0xa1d1c0cf717402ff3651aa4873ccf96410b01978';
const paidfor = (hash, confidence = 'medium') => entry('grader', 'x402-audit grader', 'paidfor.dev (likely)', confidence,
  [tx(hash), probeSource]);
const ama = (label, hash, operator = null) => entry('points_farmer', label, operator, 'medium',
  [tx(hash), 'https://amahub.ama.one/api/quests?rankings=1']);
const wallets = new Map([
  [payerCheckExample, entry('canary', 'SettledScout', 'Settled', 'high', [
    'https://settled.tools/bot', tx('0xeff8b7993cc9ff7a70ec73080c0577b70c87d7b1b9b44fe055087730b3b7cfba')])],
  ['0xeda6e1203f26d0e68a0d57c10317ae03a093d776', entry('grader', 'AgenticRouter grader', 'AgenticRouter (likely)', 'medium', [
    'https://agenticrouter.io/', tx('0x05a6cd51dac9bfe5fd78525d7539aeaa3a49a5e57da9c2d1fc49ee564e500e4d')])],
  ['0x7145819f05409771913718247126b6bafacea582', entry('canary', 'Scheduled canary (likely)', null, 'low', [
    'https://roundhouseai.io/agents/0x7145819f05409771913718247126b6bafacea582', tx('0x81987a83ca51068632cf28b3029ffdbb3be9e9fa8d7ebca644cdc3a7c52d43e9')])],
  ['0x73cc9400bd9f086d7427d3421d79195a68bb1ea4', paidfor('0x82d722e3785a2215d1dbd944d429bd85a8243d4f5e2759ef968f8ddf73a111e2')],
  ['0xaa34bd941511cc82a19878e2efbe0bd7077e1db3', paidfor('0xd63738cad3ea61df6b6fab3fab6017f479171507ba5936f7390b57005fea682f')],
  ['0x8ec901f7e2710163387d70950f680f1ea2269d15', paidfor('0x55b84952ab575c2cd7dc59215c25f8fe4ec8e6dc8919d9e7f235dd2aace98914', 'low')],
  ['0x35fe83e85f949b7235595a76782296c6c9c3c030', paidfor('0xbf7369bb4de3512386cba66df129ee50af835d6cc5b95813382f90d0a2be9a98')],
  ['0x171d8021b98c53dcbb3c9c30cbbbeb1b01850fca', entry('grader', 'x402 route sweeper', null, 'medium', [
    tx('0xc717cd0d3f1a4a8b40e4e9cee31c4794051b59aa74650883ce30ca5f6f5902a1'),
    tx('0x5b17776c4e45577098066b349d9add22930dafac54a163d1d8add4f1b71c7641'),
    tx('0xbdedb1662c114557a7c2a1ac890f24ccc28add7b72b6860185feb0d47b337289')])],
  ['0x542ff59e96891f519980dde3eac24e2e853ddeae', ama('AMA Hub cluster funder', '0xd4508e2e1e0c871f42d031c65cab0cf79cbb75fcac96af91211299bb0660295f', '@quinlee')],
  ['0x200bb36b5439d46adb0f72d9ab42f633fb23d61d', ama('AMA Hub cluster poller', '0xd4508e2e1e0c871f42d031c65cab0cf79cbb75fcac96af91211299bb0660295f')],
  ['0xf499d49eb47f99e4ef6cd0f7a071334c6f143643', ama('AMA Hub cluster funder', '0x6347ba4674976067ef605adf590e2e58567cc5ba8baf8467f46f470c4aa807b1')],
  ['0xba4b1c7535b67e77e9f07c60969340b11918bcd1', ama('AMA Hub cluster poller', '0x84c482ba4e240a54e213aa21949897ba4073bc59481f8e871ef35f5b004bb749')],
  ['0xeadfa5e67a946798b31dc279f5c75fa736d19a91', ama('AMA Hub cluster poller and funder', '0x39205151953cc13f2f4e1396ee0fd0f11d646bc0a535f10d07b32f56ee0cf001')],
  ['0xc4fa13abd72e205b5dcaa606eac2d59d6ebe6a3c', entry('self_traffic', 'Pocket self-funded traffic funder', 'Pocket Network (linked)', 'medium', [
    wallet('0xc4fa13abd72e205b5dcaa606eac2d59d6ebe6a3c'), 'https://agent.pocket.network/'])],
  [baseTestPayer, entry('self_traffic', 'Phantom Pipe test payer', 'Phantom Pipe', 'high', [wallet(baseTestPayer)])],
]);

const userAgents = new Map([
  ['settledscout/0.1', wallets.get(payerCheckExample)],
  ['agentic-router/0.1 (+https://agenticrouter.io)', wallets.get('0xeda6e1203f26d0e68a0d57c10317ae03a093d776')],
  ['x402-audit/0.1 (research probe; +https://github.com/sarmadahsan/x402-audit)',
    entry('grader', 'Self-identified x402-audit research probe', 'paidfor.dev', 'high', [probeSource])],
  ['node', entry(null, 'Generic x402-audit comparison identity; shared by ordinary Node clients', null, null, [probeSource])],
]);

export function classifyPayer(address) {
  address = address?.toLowerCase();
  return wallets.get(address) ?? (internalPaymentPayers().has(address)
    ? entry('self_traffic', 'Phantom Pipe internal wallet', 'Phantom Pipe', 'high', [wallet(address)]) : null);
}

export function classifyPayerUserAgent(normalizedUa) {
  return userAgents.get(normalizedUa) ?? null;
}
