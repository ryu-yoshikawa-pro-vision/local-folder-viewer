import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  decodeTextMetadata,
  encodeTextForDisk,
  normalizePathSegments,
  shouldSkipPathSegments,
} from '../src/file-system.js';
import { parseDelimitedTable } from '../src/delimited.js';
import { slugifyScopedHeading } from '../src/utils.js';

const utf8 = (text) => new TextEncoder().encode(text);
test('UTF-8 BOM and CRLF roundtrip', () => {
  const bytes = Uint8Array.from([239, 187, 191, ...utf8('one\r\ntwo')]);
  const meta = decodeTextMetadata(bytes);
  assert.equal(meta.canSave, true);
  assert.deepEqual(encodeTextForDisk(meta.text, meta.eol, meta.hadBom), bytes);
});
test('unsafe encodings and EOLs cannot overwrite', () => {
  for (const bytes of [Uint8Array.from([0x82, 0xa0]), utf8('one\r\ntwo\n'), utf8('one\r')])
    assert.equal(decodeTextMetadata(bytes).canSave, false);
});
test('repository paths', () => {
  assert.deepEqual(normalizePathSegments('root/sub/../a.txt'), ['root', 'a.txt']);
  assert.equal(shouldSkipPathSegments(['.github', 'workflows', 'ci.yml'], true), false);
  assert.equal(shouldSkipPathSegments(['.git', 'config']), true);
  assert.equal(shouldSkipPathSegments(['.env']), true);
});
test('CSV record boundaries and escaped quotes', () => {
  assert.deepEqual(parseDelimitedTable('h\n""', ','), [['h'], ['']]);
  assert.deepEqual(parseDelimitedTable('h\n\n', ','), [['h'], ['']]);
  assert.deepEqual(parseDelimitedTable('a,b\r\n"x,y","z""w"\r\n', ','), [
    ['a', 'b'],
    ['x,y', 'z"w'],
  ]);
  assert.deepEqual(parseDelimitedTable('a\tb\n"x\ny"\tz', '\t'), [
    ['a', 'b'],
    ['x\ny', 'z'],
  ]);
  assert.throws(() => parseDelimitedTable('a\n"b', ','));
  assert.throws(() => parseDelimitedTable('a\n"b"c', ','));
});

test('CSV parser rejects excessive rows and columns before retaining them', () => {
  assert.throws(() => parseDelimitedTable('\n'.repeat(100001), ','), /上限/);
  assert.throws(() => parseDelimitedTable(','.repeat(1000), ','), /上限/);
});

test('heading IDs preserve suffix collisions and avoid repeated searches', () => {
  const ids = new Set();
  const next = new Map();
  const add = (text, i) => slugifyScopedHeading('t1', text, i, ids, next).id;
  assert.deepEqual(['A', 'A-2', 'A', 'A-3', 'A'].map(add), [
    't1-a',
    't1-a-2',
    't1-a-3',
    't1-a-3-2',
    't1-a-4',
  ]);
  let checks = 0;
  class CountingSet extends Set {
    has(id) {
      checks++;
      return super.has(id);
    }
  }
  const repeated = new CountingSet();
  const suffixes = new Map();
  for (let i = 0; i < 20000; i++) slugifyScopedHeading('t2', 'same', i, repeated, suffixes);
  assert.equal(repeated.size, 20000);
  assert.ok(checks < 40000, `too many ID lookups: ${checks}`);
});

test('UTF-8 byte length matches encoding, including surrogate pairs and CRLF', async () => {
  const { computeByteLength } = await import('../src/utils.js');
  for (const text of ['abc', '日本語', '😀', '\ud800', '\udc00', 'é\nあ\n😀']) {
    for (const eol of ['\n', '\r\n']) {
      for (const hadBom of [false, true]) {
        const disk = eol === '\r\n' ? text.replace(/\n/g, '\r\n') : text;
        assert.equal(computeByteLength(text, eol, hadBom), new TextEncoder().encode(disk).length + (hadBom ? 3 : 0));
      }
    }
  }
});
