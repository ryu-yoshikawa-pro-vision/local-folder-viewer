import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatSource, supportsFormat, MAX_FORMAT_CHARS } from '../src/formatter.js';

test('formatter generates deterministic candidates with standard options', async () => {
  for (const [ext, input, expected] of [
    ['js', 'const x={a:1}', 'const x = { a: 1 };\n'],
    ['gs', 'function run(){Logger.log("hello")}', "function run() {\n  Logger.log('hello');\n}\n"],
    ['json', '{"a":1}', '{ "a": 1 }\n'],
    ['html', '<div><span>hello</span></div>', '<div><span>hello</span></div>\n'],
    ['css', 'a{color:red}', 'a {\n  color: red;\n}\n'],
  ]) {
    assert.ok(supportsFormat(ext));
    const output = await formatSource(input, ext);
    assert.equal(output, expected);
    assert.equal(await formatSource(output, ext), output);
  }
});

test('formatter refuses unsupported, invalid and over-limit input', async () => {
  assert.equal(supportsFormat('csv'), false);
  await assert.rejects(formatSource('a,b', 'csv'), /未対応/);
  await assert.rejects(formatSource('const x = ;', 'js'), /構文検査/);
  await assert.rejects(formatSource('{a:1}', 'json'), /構文検査/);
  await assert.rejects(formatSource(' '.repeat(MAX_FORMAT_CHARS + 1), 'js'), /上限/);
  assert.equal(await formatSource(' '.repeat(MAX_FORMAT_CHARS), 'js'), '');
  await assert.rejects(
    formatSource('export const x=1', 'js', { requested: 'script', grammar: 2022 }),
    /構文検査/,
  );
});
