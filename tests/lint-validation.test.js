import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inspectLint, MAX_LINT_CHARS } from '../src/lint-validation.js';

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
