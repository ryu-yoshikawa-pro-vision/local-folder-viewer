import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  decodeTextMetadata,
  encodeTextForDisk,
  normalizePathSegments,
  shouldSkipPathSegments,
} from '../src/file-system.js';
import { parseDelimitedTable } from '../src/delimited.js';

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
