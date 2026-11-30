import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  compareFingerprints,
  createFingerprint,
  findProxyImplementation,
  hexToBytes,
  readOpcodes,
  stripMetadata,
} from '#src/app/domain/bytecode.js';
import {
  createTestCode,
  createTestProxyCode,
  extendTestCode,
  hashTestCode,
} from '#test/_support/factories/bytecode.js';
import { IMPLEMENTATION } from '#test/_support/fixtures/addresses.js';

/**
 * @import { Hex } from '#src/app/domain/types.ts'
 */

const METADATA_A = `a264697066735822${'11'.repeat(34)}64736f6c63430008140033`;
const METADATA_B = `a264697066735822${'22'.repeat(34)}64736f6c63430008140033`;

/** @param {Hex} code */
const fingerprintOf = (code) => createFingerprint(code, hashTestCode(code));

describe('stripMetadata', () => {
  it('removes the CBOR metadata of the Solidity compiler', () => {
    const code = hexToBytes(`0x6001600201${METADATA_A}`);

    assert.deepEqual([...stripMetadata(code)], [0x60, 0x01, 0x60, 0x02, 0x01]);
  });

  it('keeps a code that has no metadata', () => {
    const code = hexToBytes('0x6001600201');

    assert.equal(stripMetadata(code), code);
  });

  it('keeps a code whose last bytes are not a metadata length', () => {
    const code = hexToBytes('0x60016002010005');

    assert.equal(stripMetadata(code), code);
  });
});

describe('readOpcodes', () => {
  it('drops the data of PUSH opcodes', () => {
    const { opcodes } = readOpcodes(hexToBytes('0x6001617fff0100'));

    assert.deepEqual([...opcodes], [0x60, 0x61, 0x01, 0x00]);
  });

  it('reads a PUSH that ends after the code', () => {
    const { opcodes } = readOpcodes(hexToBytes('0x017f0102'));

    assert.deepEqual([...opcodes], [0x01, 0x7f]);
  });

  it('finds the selector of a PUSH4 that EQ follows', () => {
    const { selectors } = readOpcodes(hexToBytes('0x8063a9059cbb1461001057'));

    assert.deepEqual(selectors, ['a9059cbb']);
  });

  it('does not take a PUSH4 without EQ as a selector', () => {
    const { selectors } = readOpcodes(hexToBytes('0x63a9059cbb50'));

    assert.deepEqual(selectors, []);
  });
});

describe('findProxyImplementation', () => {
  it('reads the implementation of a minimal proxy', () => {
    assert.equal(findProxyImplementation(createTestProxyCode(IMPLEMENTATION)), IMPLEMENTATION);
  });

  it('returns null for a code that is not a minimal proxy', () => {
    assert.equal(findProxyImplementation(createTestCode()), null);
  });
});

describe('createFingerprint', () => {
  it('gives the same skeleton for codes that differ only in PUSH data', () => {
    const a = fingerprintOf('0x6001600201600355');
    const b = fingerprintOf('0x60ff60ee0160dd55');

    assert.equal(a.skeletonHash, b.skeletonHash);
    assert.notEqual(a.codeHash, b.codeHash);
  });

  it('gives the same skeleton for codes that differ only in metadata', () => {
    const a = fingerprintOf(`0x6001600201${METADATA_A}`);
    const b = fingerprintOf(`0x6001600201${METADATA_B}`);

    assert.equal(a.skeletonHash, b.skeletonHash);
  });

  it('gives a different skeleton for different opcodes', () => {
    assert.notEqual(
      fingerprintOf('0x6001600201').skeletonHash,
      fingerprintOf('0x6001600202').skeletonHash,
    );
  });

  it('counts the metadata in the code size', () => {
    assert.equal(fingerprintOf(`0x6001600201${METADATA_A}`).size, 5 + METADATA_A.length / 2);
  });

  it('gives no shingles for an empty code', () => {
    assert.equal(fingerprintOf('0x').shingles.length, 0);
  });
});

describe('compareFingerprints', () => {
  it('gives score 1 and identical for the same code', () => {
    const code = createTestCode();

    const similarity = compareFingerprints(fingerprintOf(code), fingerprintOf(code));

    assert.equal(similarity.score, 1);
    assert.equal(similarity.identical, true);
    assert.equal(similarity.sameSkeleton, true);
  });

  it('gives score 1 without identical for codes that differ only in constants', () => {
    const similarity = compareFingerprints(
      fingerprintOf('0x6001600201600355600435'),
      fingerprintOf('0x60aa60bb0160cc5560dd35'),
    );

    assert.equal(similarity.score, 1);
    assert.equal(similarity.identical, false);
    assert.equal(similarity.sameSkeleton, true);
  });

  it('gives a high score to a code with a small addition', () => {
    const code = createTestCode({ length: 4000 });

    const { score, sameSkeleton } = compareFingerprints(
      fingerprintOf(code),
      fingerprintOf(extendTestCode(code, 200)),
    );

    assert.ok(score > 0.9 && score < 1, `score ${score}`);
    assert.equal(sameSkeleton, false);
  });

  it('gives a low score to unrelated codes', () => {
    const { score } = compareFingerprints(
      fingerprintOf(createTestCode({ seed: 1 })),
      fingerprintOf(createTestCode({ seed: 2 })),
    );

    assert.ok(score < 0.05, `score ${score}`);
  });

  it('gives score 0 for an empty code', () => {
    const { score } = compareFingerprints(fingerprintOf('0x'), fingerprintOf('0x'));

    assert.equal(score, 0);
  });

  it('counts the selectors of the two codes', () => {
    const { sharedSelectors, totalSelectors } = compareFingerprints(
      fingerprintOf('0x63a9059cbb146370a0823114'),
      fingerprintOf('0x63a9059cbb146318160ddd14'),
    );

    assert.equal(sharedSelectors, 1);
    assert.equal(totalSelectors, 3);
  });

  it('gives score 1 to two minimal proxies of the same implementation', () => {
    const proxy = fingerprintOf(createTestProxyCode(IMPLEMENTATION));

    assert.equal(compareFingerprints(proxy, proxy).score, 1);
  });

  it('gives score 0 to minimal proxies of different implementations', () => {
    const { score, sameSkeleton } = compareFingerprints(
      fingerprintOf(createTestProxyCode(IMPLEMENTATION)),
      fingerprintOf(createTestProxyCode('0xcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd')),
    );

    assert.equal(score, 0);
    assert.equal(sameSkeleton, false);
  });
});
