import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scanTransfers } from '../scripts/check-outside-payments.mjs';

const internal = '0x96103e7569707F4792F0b76A37F27835B0855842';
const outside = '0x1234567890123456789012345678901234567890';
const recipient = '0xD95C1942dce3c8622AcdB0436B4BC9e93B3E0765';
const alternate = '0x1f31A5bFf4F43e6a7670D1125f52d8a845d9C85F';
const address = '0x20c0000000000000000000006a37da5c996874be';
const transaction = '0x' + '12'.repeat(32);
const network = { address, currency: 'OUSD', recipients: [recipient, alternate], chunkSize: 2n };

function fixture() {
  const queries = [];
  const logs = [
    { args: { from: outside, to: recipient, value: 2n }, blockNumber: 2n, transactionHash: transaction, logIndex: 0 },
    { args: { from: internal, to: recipient, value: 3n }, blockNumber: 3n, transactionHash: transaction, logIndex: 0 },
    { args: { from: outside, to: alternate, value: 5001n }, blockNumber: 5n, transactionHash: transaction, logIndex: 1 },
  ];
  return {
    queries,
    client: {
      getBlock: async ({ blockNumber: number = 5n }) => ({ number, timestamp: 100n, timestampMillis: 100000n + number }),
      getLogs: async ({ fromBlock, toBlock, ...filter }) => {
        queries.push([fromBlock, toBlock]);
        assert.equal(filter.address, address);
        assert.equal(filter.event.name, 'Transfer');
        assert.deepEqual(filter.args.to, [recipient, alternate]);
        return logs.filter(({ blockNumber }) => blockNumber >= fromBlock && blockNumber <= toBlock);
      },
    },
  };
}

test('scans an inclusive window in bounded chunks and excludes the internal transfer sender', async () => {
  const { queries, client } = fixture();
  const result = await scanTransfers(client, network, 100003);
  assert.deepEqual(queries, [[3n, 4n], [5n, 5n]]);
  assert.equal(result.throughBlock, '5');
  assert.equal(result.throughTime, '1970-01-01T00:01:40.005Z');
  assert.deepEqual(result.transfers, [{
    payer: outside, recipient: alternate, amount: '0.005001', transaction,
    logIndex: 1, internal: false, timestamp: '1970-01-01T00:01:40.005Z',
  }]);
  const all = await scanTransfers(client, network, 100003, true);
  assert.deepEqual(all.transfers.map(({ payer, internal }) => [payer, internal]), [[internal, true], [outside, false]]);
});

test('propagates an incomplete scan instead of returning an empty payment result', async () => {
  const { client } = fixture();
  client.getLogs = async () => { throw new Error('rate limited'); };
  await assert.rejects(scanTransfers(client, network, 100003), /rate limited/);
});

test('recognizes the Tempo test payer and shared receiving wallet when they send funds', async () => {
  const { client } = fixture();
  const tempoPayer = '0x367284b955116534e95b00354964B5A4700Ae5D0';
  client.getLogs = async () => [tempoPayer, recipient].map((from, index) => ({
    args: { from, to: recipient, value: 1n }, blockNumber: 5n, transactionHash: transaction, logIndex: index,
  }));
  assert.deepEqual((await scanTransfers(client, network, 100005)).transfers, []);
  assert.deepEqual((await scanTransfers(client, network, 100005, true)).transfers.map(({ internal }) => internal), [true, true]);
});

test('finds a recent window without reading pruned historical blocks', async () => {
  const { client, queries } = fixture();
  client.getBlock = async ({ blockNumber: number = 1000n }) => {
    if (number < 950n) throw new Error('historical block unavailable');
    return { number, timestamp: number };
  };
  const result = await scanTransfers(client, network, 995000);
  assert.equal(result.throughBlock, '1000');
  assert.deepEqual(queries, [[995n, 996n], [997n, 998n], [999n, 1000n]]);
});
