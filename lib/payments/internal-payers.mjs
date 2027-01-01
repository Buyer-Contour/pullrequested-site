export const baseTestPayer = '0x96103e7569707f4792f0b76a37f27835b0855842';
export const tempoTestPayer = '0x367284b955116534e95b00354964b5a4700ae5d0';
const agencySettler = '0xd95c1942dce3c8622acdb0436b4bc9e93b3e0765';

export function internalPaymentPayers(env = {}) {
  return new Set([baseTestPayer, tempoTestPayer, agencySettler,
    ...(`${env.PAYMENT_ALERT_IGNORE_PAYERS ?? ''} ${env.MPP_PAY_TO ?? ''}`).toLowerCase().split(/[\s,]+/).filter(Boolean)]);
}

export function hasInternalPayer(internal, wallets) {
  return wallets.some((wallet) => internal.has(wallet?.toLowerCase()));
}
