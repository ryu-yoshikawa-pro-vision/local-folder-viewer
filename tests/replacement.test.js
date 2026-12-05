import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildReplacementDiff, replacementPatch, replacementPage } from '../src/diff.js';
import { prepareReplacement } from '../src/replacement-validation.js';

test('complete diff preserves whitespace and final newline', async () => {
  const diff = await buildReplacementDiff('one\n two\nlast\n', 'one\n  two\nlast');
  assert.equal(diff.added, 2);
  assert.equal(diff.removed, 2);
  const patch = replacementPatch(diff, 'a.txt');
  assert.ok(patch.includes('- two\n'));
  assert.ok(patch.includes('+  two\n'));
  assert.ok(patch.includes('\\ No newline at end of file'));
  assert.ok(replacementPage(diff, 0, true).some((row) => row.old === 'one\n'));
});

test('unchanged file has no changes', async () => {
  assert.equal((await buildReplacementDiff('日本語\n', '日本語\n')).pages.length, 0);
});

test('complete deletion and large changes are paged', async () => {
  const before = Array.from({ length: 250 }, (_, i) => i + '\n').join('');
  const diff = await buildReplacementDiff(before, '');
  assert.equal(diff.removed, 250);
  assert.equal(diff.pages.length, 3);
  assert.equal(replacementPage(diff, 2, false).length, 50);
});

const target = {
  kind: 'source',
  name: 'a.json',
  ext: 'json',
  savedText: '{"a":1}\n',
  eol: '\r\n',
  hadBom: true,
  canSave: true,
};
test('candidate maintains original format and warns on filename and malformed JSON', async () => {
  const result = await prepareReplacement(new File(['{\n'], 'other.txt'), target);
  assert.deepEqual(Array.from(result.bytes), [239, 187, 191, 123, 13, 10]);
  assert.ok(result.warnings.some((warning) => warning.includes('ファイル名')));
  assert.ok(result.warnings.some((warning) => warning.includes('JSON')));
});
test('reject binary and mixed newline input', async () => {
  await assert.rejects(prepareReplacement(new File([new Uint8Array([0, 1])], 'a.txt'), target));
  await assert.rejects(prepareReplacement(new File(['a\nb\r\n'], 'a.txt'), target));
});

test('unchanged context can be expanded across pages', async () => {
  const prefix = 'same\n'.repeat(250);
  const diff = await buildReplacementDiff(prefix + 'old\n', prefix + 'new\n');
  assert.equal(diff.pages.length, 1);
  assert.equal(diff.allPages.length, 4);
  assert.equal(replacementPage(diff, 0, true, true).length, 100);
  assert.ok(replacementPage(diff, 0, true, true).every((row) => row.equal));
});
