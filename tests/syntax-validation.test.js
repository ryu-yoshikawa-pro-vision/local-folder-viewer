import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateSyntax } from '../src/syntax-validation.js';
import { prepareReplacement } from '../src/replacement-validation.js';

test('JavaScript parser validates without executing source', () => {
  assert.equal(validateSyntax('throw new Error("must not run");', 'js').status, 'PASS');
  assert.equal(validateSyntax('export const value = 1;', 'mjs').status, 'PASS');
  assert.equal(validateSyntax('const value = ;', 'js').status, 'FAIL');
  assert.match(validateSyntax('const value = ;', 'js').message, /1:/);
  assert.equal(validateSyntax('export const value = 1;', 'gs').status, 'FAIL');
  assert.equal(validateSyntax('return 1;', 'cjs').status, 'PASS');
});

test('unsupported and oversized sources never pass', () => {
  assert.equal(validateSyntax('x', 'ts').status, 'NOT RUN');
  assert.equal(validateSyntax(' '.repeat(256 * 1024 + 1), 'js').status, 'NOT RUN');
  assert.equal(validateSyntax(' '.repeat(65537), 'yaml').status, 'NOT RUN');
});

test('JSON, YAML and table checks preserve distinct outcomes', () => {
  assert.equal(validateSyntax('{"a":1}', 'json').status, 'PASS');
  assert.equal(validateSyntax('{', 'json').status, 'FAIL');
  assert.equal(validateSyntax('a: 1\na: 2', 'yaml').status, 'FAIL');
  assert.equal(validateSyntax('a: 1', 'yaml').status, 'PASS');
  assert.equal(validateSyntax('a,b\n1,2', 'csv').status, 'PASS');
  assert.equal(validateSyntax('a,b\n1', 'csv').status, 'WARNING');
  assert.equal(validateSyntax('"unclosed', 'csv').status, 'ERROR');
});

test('replacement reports the candidate and uses the target extension', async () => {
  const target = {
    kind: 'source',
    name: 'app.js',
    ext: 'js',
    savedText: 'const x = 1;',
    eol: '\n',
    hadBom: false,
    canSave: true,
  };
  const result = await prepareReplacement(new File(['const x = ;'], 'candidate.txt'), target);
  assert.equal(result.validation.status, 'FAIL');
  assert.ok(result.warnings.some((warning) => warning.includes('Unexpected token')));
  assert.equal(target.savedText, 'const x = 1;');
});
