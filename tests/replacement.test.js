import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildReplacementDiff, replacementPatch, replacementPage, replacementPages } from '../src/diff.js';
import { encodeTextForDisk } from '../src/file-system.js';
import { applyPatch } from 'diff';
import { inspectDelimitedTable, parseDelimitedTable } from '../src/delimited.js';
import { prepareReplacement } from '../src/replacement-validation.js';

test('complete diff preserves whitespace and final newline', async () => {
  const diff = await buildReplacementDiff('one\n two\nlast\n', 'one\n  two\nlast');
  assert.equal(diff.added, 2);
  assert.equal(diff.removed, 2);
  const patch = replacementPatch(diff, 'a.txt');
  assert.ok(patch.includes('- two\n'));
  assert.ok(patch.includes('+  two\n'));
  assert.ok(patch.includes('\\ No newline at end of file'));
  assert.ok(replacementPage(diff, replacementPages(diff, true)[0]).some((row) => row.old === 'one\n'));
});

test('unchanged file has no changes', async () => {
  assert.equal((await buildReplacementDiff('日本語\n', '日本語\n')).pages.length, 0);
});

test('complete deletion and large changes are paged', async () => {
  const before = Array.from({ length: 250 }, (_, i) => i + '\n').join('');
  const diff = await buildReplacementDiff(before, '');
  assert.equal(diff.removed, 250);
  assert.equal(diff.pages.length, 3);
  assert.equal(replacementPage(diff, diff.pages[2]).length, 50);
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
  assert.deepEqual(
    Array.from(encodeTextForDisk(result.text, result.eol, result.hadBom)),
    [239, 187, 191, 123, 13, 10],
  );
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
  assert.equal(replacementPages(diff, true, true).length, 3);
  assert.equal(replacementPage(diff, replacementPages(diff, true, true)[0]).length, 100);
  assert.ok(replacementPage(diff, replacementPages(diff, true, true)[0]).every((row) => row.equal));
});

test('large rewrite has complete fallback and an applicable patch', async () => {
  const old = 'head\n' + Array.from({ length: 5000 }, (_, i) => 'old ' + i + '\n').join('') + 'tail\n';
  const next = 'head\n' + Array.from({ length: 5000 }, (_, i) => 'new ' + i + '\n').join('') + 'tail\n';
  const diff = await buildReplacementDiff(old, next);
  assert.equal(diff.coarse, true);
  assert.equal(diff.removed, 5000);
  assert.equal(diff.added, 5000);
  assert.equal(applyPatch(old, replacementPatch(diff, 'test.txt')), next);
  assert.equal(applyPatch(old, replacementPatch(diff, 'test.txt', true)), next);
});

test('dispersed changes share pages and contextual patch omits unrelated data', async () => {
  const old = Array.from({ length: 1000 }, (_, i) => 'line ' + i + '\n').join('');
  const next = old.replace(/^line (?:[1-9]0)$/gm, (line) => line + ' edited');
  const diff = await buildReplacementDiff(old, next);
  assert.equal(diff.changes, 9);
  assert.equal(diff.pages.length, 1);
  assert.equal(replacementPages(diff, true).length, 1);
  const patch = replacementPatch(diff, 'test.txt');
  assert.ok(!patch.includes('line 900\n'));
  assert.equal(applyPatch(old, patch), next);
  assert.equal(applyPatch(old, replacementPatch(diff, 'test.txt', true)), next);
});

test('patch preserves empty input, trailing newline and insertion offsets', async () => {
  for (const [old, next] of [
    ['', 'x'],
    ['x', ''],
    ['a\n', 'a'],
    ['a', 'a\n'],
    ['a\nb\nc\nd\ne\nf\ng\nh\n', 'x\na\nb\nc\nd\ne\nf\ng\nh\ny'],
    ['a\nb\nc\nd\ne\nf\ng\nh\n', 'b\nc\nd\ne\nf\ng\n'],
  ]) {
    const diff = await buildReplacementDiff(old, next);
    assert.equal(applyPatch(old, replacementPatch(diff, 'x.txt')), next);
  }
});

test('long line fragments reconstruct both originals without splitting surrogate pairs', async () => {
  const old = 'a'.repeat(3999) + '😀'.repeat(20000) + '\n';
  const next = 'b'.repeat(15000) + '😃'.repeat(10000);
  const diff = await buildReplacementDiff(old, next);
  let a = '';
  let b = '';
  for (let i = 0; i < diff.pages.length; i++) {
    const rows = replacementPage(diff, diff.pages[i]);
    assert.ok(rows.reduce((n, row) => n + (row.old?.length || 0) + (row.next?.length || 0), 0) <= 16000);
    for (const row of rows) {
      assert.ok(!/[\ud800-\udbff]$/.test(row.old || ''));
      assert.ok(!/[\ud800-\udbff]$/.test(row.next || ''));
      a += row.old || '';
      b += row.next || '';
    }
  }
  assert.equal(a, old);
  assert.equal(b, next);
});

test('line limit and cancellation are enforced', async () => {
  await assert.rejects(buildReplacementDiff('x\n'.repeat(100001), 'x'));
  const signal = AbortSignal.abort();
  await assert.rejects(buildReplacementDiff('a\n', 'b\n', signal));
});

test('streamed CSV inspection shares parser rules and does not retain rows', () => {
  const text = '"a,b",c\n1,"two\nlines"\n3\n';
  const rows = parseDelimitedTable(text, ',');
  assert.deepEqual(inspectDelimitedTable(text, ','), { header: rows[0], ragged: true });
  assert.throws(() => inspectDelimitedTable('"unclosed', ','));
  assert.throws(() => inspectDelimitedTable('a\n'.repeat(100001), ','));
});

test('replacement output format is lossless for literal BOM and checks expanded size', async () => {
  const input = new File([new Uint8Array([239, 187, 191, 239, 187, 191, 65])], 'a.json');
  await assert.rejects(prepareReplacement(input, { ...target, hadBom: false }));
  const result = await prepareReplacement(input, target);
  assert.deepEqual(
    Array.from(encodeTextForDisk(result.text, result.eol, result.hadBom)),
    [239, 187, 191, 239, 187, 191, 65],
  );
  const large = new File([('x'.repeat(10) + '\n').repeat(90000)], 'a.md');
  await assert.rejects(prepareReplacement(large, { ...target, kind: 'markdown' }), /保存サイズ/);
});

test('CSV candidate validation does not depend on parsing the original', async () => {
  const csv = { ...target, kind: 'tabular', name: 'a.csv', ext: 'csv', savedText: '"unclosed' };
  const valid = await prepareReplacement(new File(['a,b\n1,2\n'], 'a.csv'), csv);
  assert.ok(valid.warnings.some((warning) => warning.includes('元のCSV/TSV')));
  assert.ok(!valid.warnings.some((warning) => warning.includes('候補のCSV/TSV')));
  const invalid = await prepareReplacement(new File(['"invalid'], 'a.csv'), csv);
  assert.ok(invalid.warnings.some((warning) => warning.includes('候補のCSV/TSV')));
});

test('dispersed edits preserve exactness even when the detail budget is exhausted', async () => {
  const old = Array.from({ length: 20000 }, (_, i) => 'row ' + i + '\n').join('');
  const next = old.replace(/^row (?:[1-9]\d*00)$/gm, (line) => line + ' edited');
  const diff = await buildReplacementDiff(old, next);
  if (!diff.coarse) assert.equal(diff.added, 199);
  assert.equal(applyPatch(old, replacementPatch(diff, 'x.txt')), next);
});
