const coinbase = '0x4b5c71082d027d16d2a146465d66f9eec11634f6';
const bybit = '0x6fa5b6d93e2539caea358518d3fe8f75418e5a1d';
const auditFunder = '0xbf2f1213f47e76f1c1d9b7a536f2cb8b347d59b4';
const exchangeWallets = new Map([
  [coinbase, 'Coinbase Deposit'],
  [bybit, 'Bybit: Hot Wallet 14'],
  ['0xbaed383ede0e5d9d72430661f3285daa77e9439f', 'Bybit: Hot Wallet 6'],
]);

// First inbound Base USDC transfers, keyed by payer, with the evidence transaction.
const verifiedFunding = new Map([
  ['0x171d8021b98c53dcbb3c9c30cbbbeb1b01850fca', ['0x0a2854fbbd9b3ef66f17d47284e7f899b9509330', '0x67bf50fcf04cef7fbcbc1ef843b31f8c7a593749d7300e5fe82fcb2a3ba67501']],
  ['0x35fe83e85f949b7235595a76782296c6c9c3c030', [coinbase, '0xcf890fd81476d7c756a9bd6938497c0eb2e7198eebd615351fc4031d420d4c13']],
  ['0x7145819f05409771913718247126b6bafacea582', ['0x6777e11fb0a7917b8110b7dab9188aa3f6d23986', '0x7ed759a1518ceff102cff97e56dbc746a0a971670b3736ff6651d2698badf857']],
  ['0x73cc9400bd9f086d7427d3421d79195a68bb1ea4', [auditFunder, '0xba783a87e90952029d1fd7bfb2c623b89bc6588383e7708d2e20d6809628c920']],
  ['0x8ec901f7e2710163387d70950f680f1ea2269d15', [auditFunder, '0x246d6da0696203cfc1524dd5923b03d5986d32247a50238a1f5614b31bc3c9ea']],
  ['0x9d42eba8868cfd38a50ba615ee0cf903f1bbece9', [coinbase, '0x36588ec044176cc4d33a9bea210f91efcbffd2664f2b5de28b5a533eb0b742dd']],
  ['0xa1d1c0cf717402ff3651aa4873ccf96410b01978', [coinbase, '0x76499f28eecc60c74b94bdc4afdc0302606f216e25240a8eb7fa7fe02f24e1e7']],
  ['0xaa34bd941511cc82a19878e2efbe0bd7077e1db3', [auditFunder, '0x012be39ec73f602c825389ad2472246fb18a232274b0332c1698b785fcfea3fb']],
  ['0xeda6e1203f26d0e68a0d57c10317ae03a093d776', [bybit, '0x324f506104713d556b952d4808f123b23d15908d7134e8a350e9fad9e0155ed5']],
]);

export function operatorForPayer(payer) {
  const funding_wallet = verifiedFunding.get(payer)?.[0] ?? null;
  const exchange_label = exchangeWallets.get(funding_wallet);
  if (exchange_label) return { operator_id: payer, funding_wallet, funding_source: 'exchange', exchange_label };
  return { operator_id: funding_wallet ?? 'wallet:' + payer, funding_wallet };
}
