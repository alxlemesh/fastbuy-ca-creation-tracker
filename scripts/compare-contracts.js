// Compares the runtime bytecode of two contracts with the metric of the tracker.
//
//   pnpm compare 0x… 0x…
import { compareFingerprints, createFingerprint } from '#src/app/domain/bytecode.js';
import { createPublicClient, hashCode, makeReadCode } from '#src/infra/blockchain/public-client.js';
import readEnvOrThrow from '#src/utils/env.js';
import { ADDRESS_RE, toAddress } from '#src/utils/to-address.js';

const [first, second] = process.argv.slice(2);
if (!first || !second || !ADDRESS_RE.test(first) || !ADDRESS_RE.test(second)) {
  console.error('Usage: pnpm compare 0x… 0x…');
  process.exit(1);
}

const readCode = makeReadCode(createPublicClient(readEnvOrThrow('RPC_URL')));

/** @param {string} address */
const readFingerprint = async (address) => {
  const code = await readCode(toAddress(address));
  if (code === '0x') {
    console.error(`${address} has no code`);
    process.exit(1);
  }
  return createFingerprint(code, hashCode(code));
};

const [a, b] = await Promise.all([readFingerprint(first), readFingerprint(second)]);
const similarity = compareFingerprints(a, b);

console.log(`A ${first}  ${a.size} bytes  ${a.selectors.length} selectors`);
console.log(`B ${second}  ${b.size} bytes  ${b.selectors.length} selectors`);
console.log(`Match:          ${(similarity.score * 100).toFixed(1)}%`);
console.log(`Identical code: ${similarity.identical ? 'yes' : 'no'}`);
console.log(`Same opcodes:   ${similarity.sameSkeleton ? 'yes' : 'no'}`);
console.log(`Selectors:      ${similarity.sharedSelectors}/${similarity.totalSelectors} in common`);
process.exit(0);
