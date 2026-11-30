import { CONTRACT_A, DEPLOYER, TX_HASH } from '#test/_support/fixtures/addresses.js';
import { createTestCode, hashTestCode } from './bytecode.js';

/**
 * @import { BlockCreations, Contract, RawCreation } from '#src/app/domain/types.ts'
 */

/**
 * @param {Partial<RawCreation>} [overrides]
 * @returns {RawCreation}
 */
export const createTestCreation = (overrides = {}) => ({
  address: CONTRACT_A,
  creator: DEPLOYER,
  txFrom: DEPLOYER,
  txTo: null,
  txHash: TX_HASH,
  kind: 'direct',
  code: createTestCode(),
  initCode: '0x6000',
  ...overrides,
});

/**
 * @param {RawCreation[]} creations
 * @param {Partial<BlockCreations>} [overrides]
 * @returns {BlockCreations}
 */
export const createTestScan = (creations, overrides = {}) => ({
  blockNumber: 100,
  blockTime: 1_700_000_000,
  creations,
  isPartial: false,
  ...overrides,
});

/**
 * @param {Partial<Contract>} [overrides]
 * @returns {Contract}
 */
export const createTestContract = (overrides = {}) => {
  const code = createTestCode();
  return {
    address: CONTRACT_A,
    creator: DEPLOYER,
    txFrom: DEPLOYER,
    txTo: null,
    txHash: TX_HASH,
    blockNumber: 100,
    blockTime: 1_700_000_000,
    kind: 'direct',
    codeKind: 'runtime',
    codeSize: (code.length - 2) / 2,
    codeHash: hashTestCode(code),
    skeletonHash: 'skeleton-a',
    proxyImpl: null,
    reason: null,
    label: '',
    matchAddress: null,
    matchScore: null,
    ...overrides,
  };
};
