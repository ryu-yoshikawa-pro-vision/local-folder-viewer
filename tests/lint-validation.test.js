import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixLintSource, inspectLint, MAX_LINT_CHARS } from '../src/lint-validation.js';

test('lint profiles distinguish script, modules, Node and GAS globals', async () => {
  assert.equal((await inspectLint('export const x = 1;', 'mjs', 'module')).status, 'PASS');
  assert.equal((await inspectLint('document.title = "x";', 'js', 'browser')).status, 'PASS');
  assert.equal((await inspectLint('document.title = "x";', 'js', 'script')).status, 'FAIL');
  assert.equal((await inspectLint('module.exports = 1;', 'cjs', 'commonjs')).status, 'PASS');
  assert.equal((await inspectLint('Logger.log(SpreadsheetApp.getActive());', 'gs', 'gas')).status, 'PASS');
  const gas = await inspectLint('Logger.log(otherFile());', 'gs', 'gas');
  assert.equal(gas.status, 'WARNING');
  assert.equal(gas.diagnostics[0].ruleId, 'no-undef');
});

test('lint result preserves diagnostics and refuses unsupported input', async () => {
  const result = await inspectLint('/* eslint-disable no-undef */\nlet x=missing;', 'js', 'script');
  assert.equal(result.status, 'FAIL');
  assert.ok(result.diagnostics.some((item) => item.ruleId === 'no-undef'));
  assert.ok(result.diagnostics.some((item) => item.ruleId === 'prefer-const' && item.fixable));
  assert.equal(result.contentHash.length, 64);
  assert.equal((await inspectLint('const x = ;', 'js', 'script')).code, 'PARSE_ERROR');
  assert.equal((await inspectLint(' ', 'css', 'script')).status, 'NOT RUN');
  assert.equal((await inspectLint(' '.repeat(MAX_LINT_CHARS + 1), 'js', 'script')).code, 'INPUT_LIMIT');
  const many = await inspectLint('missing;\n'.repeat(220), 'js', 'script');
  assert.equal(many.diagnosticCount, 220);
  assert.equal(many.diagnostics.length, 200);
  assert.equal(many.status, 'FAIL');
});

test('lint fixes are restricted to automatic allowed rules and reject invalid inputs', async () => {
  const source = 'let x = 1; var y = 2; if (typeof x == "number") y++;';
  const candidate = await fixLintSource(source, 'js', 'script');
  assert.equal(candidate, 'const x = 1; var y = 2; if (typeof x === "number") y++;');
  assert.equal(await fixLintSource(candidate, 'js', 'script'), candidate);
  assert.equal(await fixLintSource('var x = 1;', 'js', 'script'), 'var x = 1;');
  assert.equal(await fixLintSource('let x = 1; x++;', 'js', 'script'), 'let x = 1; x++;');
  await assert.rejects(fixLintSource('let = ;', 'js', 'script'), /構文エラー/);
  await assert.rejects(fixLintSource('let x = 1;', 'gs', 'module'), /未対応/);
  await assert.rejects(fixLintSource(' '.repeat(MAX_LINT_CHARS + 1), 'js', 'script'), /上限/);
});
