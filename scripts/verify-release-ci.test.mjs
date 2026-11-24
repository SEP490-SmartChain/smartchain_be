import assert from 'node:assert/strict';
import test from 'node:test';

import { evidenceMessage, verifyLocalRelease } from './verify-release-ci.mjs';

const base = 'a'.repeat(40);
const head = 'b'.repeat(40);
const merge = 'c'.repeat(40);
const tree = 'd'.repeat(40);
const tagId = 'e'.repeat(40);

function fixture() {
  const proof = {
    parents: `${base} ${head}`,
    target: head,
    tree,
    signedBase: base,
    signature: true,
  };
  const readGit = (...args) => {
    if (args[0] === 'show') return `${tree} ${proof.parents}`;
    if (args[0] === 'rev-parse') {
      assert.deepEqual(args, [
        'rev-parse',
        '--verify',
        `refs/tags/local-ci/${head}^{tag}`,
      ]);
      return tagId;
    }
    if (args[0] === '-c') {
      assert.deepEqual(args.slice(-2), ['verify-tag', tagId]);
      if (!proof.signature) throw new Error('Invalid signature');
      return '';
    }
    if (args[0] === 'cat-file') {
      assert.deepEqual(args, ['cat-file', 'tag', tagId]);
      return [
        `object ${proof.target}`,
        'type commit',
        `tag local-ci/${head}`,
        'tagger Test <test@example.invalid> 0 +0000',
        '',
        evidenceMessage(proof.signedBase, proof.tree),
        '-----BEGIN SSH SIGNATURE-----',
      ].join('\n');
    }
    assert.fail(`Unexpected Git invocation: ${args.join(' ')}`);
  };
  return {
    proof,
    verify: () =>
      verifyLocalRelease({ mergeSha: merge, previousSha: base, readGit }),
  };
}

test('accepts a verified signature bound to the actual head, base and tree', () => {
  assert.equal(fixture().verify(), true);
});

test('rejects a squash merge', () => {
  const { proof, verify } = fixture();
  proof.parents = base;
  assert.equal(verify(), false);
});

test('rejects a merge with unrelated parents', () => {
  const { proof, verify } = fixture();
  proof.parents = `${head} ${base}`;
  assert.equal(verify(), false);
});

test('rejects signed evidence for a different base, head or tree', () => {
  for (const field of ['signedBase', 'target', 'tree']) {
    const { proof, verify } = fixture();
    proof[field] = 'f'.repeat(40);
    assert.equal(verify(), false);
  }
});

test('never accepts evidence when signature verification fails', () => {
  const { proof, verify } = fixture();
  proof.signature = false;
  assert.throws(verify, /Invalid signature/);
});
