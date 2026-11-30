// Scans the latest blocks for contract creations and prints them. Shows what the node gives to
// the tracker without the bot and without the database.
//
//   pnpm scan            the latest 20 blocks
//   pnpm scan 200        the latest 200 blocks
//   TRACE=off pnpm scan  direct creations only
import { createFingerprint } from '#src/app/domain/bytecode.js';
import {
  detectTraceSupport,
  makeScanBlock,
} from '#src/infra/blockchain/creation-scan/scan-block.js';
import {
  createPublicClient,
  hashCode,
  makeGetHeadBlock,
} from '#src/infra/blockchain/public-client.js';
import readEnvOrThrow, { readEnv } from '#src/utils/env.js';

const CONCURRENCY = 4;

const blockCount = Number(process.argv[2] ?? 20);
if (!Number.isInteger(blockCount) || blockCount < 1) {
  console.error('Usage: pnpm scan [block count]');
  process.exit(1);
}

const client = createPublicClient(readEnvOrThrow('RPC_URL'));
const support = await detectTraceSupport(client);
const trace = support.supported && readEnv('TRACE', 'auto') !== 'off';
console.log(
  trace
    ? 'Trace API: on — direct and inner creations'
    : `Trace API: off — direct creations only${support.supported ? '' : ` (${support.reason})`}`,
);

const scanBlock = makeScanBlock({ client, trace });
const head = await makeGetHeadBlock(client)();
const from = head - blockCount + 1;
let total = 0;
const startedAt = Date.now();

for (let start = from; start <= head; start += CONCURRENCY) {
  const numbers = [];
  for (let n = start; n <= Math.min(head, start + CONCURRENCY - 1); n++) numbers.push(n);
  const scans = await Promise.all(numbers.map((it) => scanBlock(it, { kind: 'all' })));
  for (const { blockNumber, creations } of scans) {
    for (const creation of creations) {
      const hasRuntime = creation.code !== '0x';
      const code = hasRuntime ? creation.code : creation.initCode;
      const fingerprint = createFingerprint(code, hashCode(code));
      total++;
      console.log(
        [
          blockNumber,
          creation.kind.padEnd(7),
          creation.address,
          `by ${creation.creator}`,
          `from ${creation.txFrom}`,
          `${fingerprint.size} B${hasRuntime ? '' : ' (init)'}`,
          `skeleton ${fingerprint.skeletonHash.slice(0, 12)}`,
          fingerprint.proxyImpl ? `proxy of ${fingerprint.proxyImpl}` : '',
        ].join('  '),
      );
    }
  }
}

const seconds = (Date.now() - startedAt) / 1000;
console.log(
  `\n${total} creations in blocks ${from}–${head}: ` +
    `${blockCount} blocks in ${seconds.toFixed(1)} s (${((seconds * 1000) / blockCount).toFixed(0)} ms per block)`,
);
process.exit(0);
