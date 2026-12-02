import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  decodeTextMetadata,
  encodeTextForDisk,
  normalizePathSegments,
  shouldSkipPathSegments,
} from '../src/file-system.js';
import { parseDelimitedTable } from '../src/delimited.js';
import { computeByteLength, slugifyScopedHeading } from '../src/utils.js';
import { rasterImagePixels } from '../src/image-limits.js';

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

test('UTF-8 byte length matches encoding, including surrogate pairs and CRLF', () => {
  for (const text of ['abc', '日本語', '😀', '\ud800', '\udc00', 'é\nあ\n😀']) {
    for (const eol of ['\n', '\r\n']) {
      for (const hadBom of [false, true]) {
        const disk = eol === '\r\n' ? text.replace(/\n/g, '\r\n') : text;
        assert.equal(
          computeByteLength(text, eol, hadBom),
          new TextEncoder().encode(disk).length + (hadBom ? 3 : 0),
        );
      }
    }
  }
});

test('raster header dimensions are checked without decoding', () => {
  const png = new Uint8Array(24);
  png.set([0x89, 0x50, 0x4e, 0x47], 0);
  png.set([0x49, 0x48, 0x44, 0x52], 12);
  const view = new DataView(png.buffer);
  view.setUint32(16, 10000);
  view.setUint32(20, 10000);
  assert.equal(rasterImagePixels(png, 'png'), 100000000);
  assert.equal(rasterImagePixels(png.subarray(0, 23), 'png'), null);
  assert.equal(rasterImagePixels(png, 'svg'), null);
  const gif = Uint8Array.from([71, 73, 70, 56, 57, 97, 10, 0, 20, 0]);
  assert.equal(rasterImagePixels(gif, 'gif'), 200);
});
