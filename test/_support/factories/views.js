import { CONTRACT_A, CONTRACT_B } from '#test/_support/fixtures/addresses.js';
import { createTestContract } from './creation.js';

/**
 * @import { ContractView, DiffView, StorageView } from '#src/app/contract-explorer.js'
 */

/**
 * @param {Partial<StorageView>} [overrides]
 * @returns {StorageView} full storage of a kept contract without rows and without a creation record
 */
export const createTestStorageView = (overrides = {}) => ({
  contract: createTestContract({ reason: 'watched' }),
  source: 'dump',
  blockNumber: 500,
  rows: [],
  nextKey: null,
  hasCreationStorage: false,
  ...overrides,
});

/**
 * @param {Partial<ContractView>} [overrides]
 * @returns {ContractView} view of a kept contract without a creation record
 */
export const createTestContractView = (overrides = {}) => ({
  contract: createTestContract({ reason: 'watched' }),
  code: '0x6001600201',
  disassembly: {
    instructions: [
      { pc: 0, name: 'PUSH1', data: '0x01' },
      { pc: 2, name: 'PUSH1', data: '0x02' },
      { pc: 4, name: 'ADD', data: '' },
    ],
    metadata: null,
  },
  selectors: [],
  decompilation: { source: 'contract Contract {\n}', error: null },
  creation: null,
  constructorArgs: null,
  storage: null,
  match: null,
  ...overrides,
});

/**
 * @param {Partial<DiffView>} [overrides]
 * @returns {DiffView} diff of two contracts with one added opcode and equal sources
 */
export const createTestDiffView = (overrides = {}) => ({
  contract: createTestContract({ reason: 'similar', codeSize: 6 }),
  base: createTestContract({ address: CONTRACT_B, reason: 'watched', codeSize: 5 }),
  similarity: {
    score: 0.75,
    identical: false,
    sameSkeleton: false,
    sharedSelectors: 3,
    totalSelectors: 4,
  },
  opcodes: {
    ok: true,
    a: [{ label: '0000', text: 'ADD' }],
    b: [
      { label: '0000', text: 'ADD' },
      { label: '0001', text: 'STOP' },
    ],
    items: [
      { kind: 'same', a: 0, b: 0 },
      { kind: 'added', a: null, b: 1 },
    ],
    stats: { same: 1, changed: 0, removed: 0, added: 1 },
  },
  source: {
    ok: true,
    a: [{ label: '1', text: 'contract Contract {}' }],
    b: [{ label: '1', text: 'contract Contract {}' }],
    items: [{ kind: 'skip', count: 1 }],
    stats: { same: 1, changed: 0, removed: 0, added: 0 },
  },
  ...overrides,
});

export { CONTRACT_A, CONTRACT_B };
