import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  inspectSyntax,
  reuseSyntaxMode,
  syntaxContentHash,
  syntaxEvidence,
  syntaxOffset,
  summarizeModes,
  validateSyntax,
} from '../src/syntax-validation.js';
import { prepareReplacement } from '../src/replacement-validation.js';

test('JavaScript parser validates without executing source and uses explicit grammar', () => {
  assert.equal(validateSyntax('throw new Error("must not run");', 'js').status, 'PASS');
  assert.equal(validateSyntax('export const value = 1;', 'mjs').status, 'PASS');
  assert.equal(validateSyntax('export const value = 1;', 'js').status, 'WARNING');
  assert.equal(validateSyntax('export const value = 1;', 'js', 'module').status, 'PASS');
  assert.equal(validateSyntax('export const value = 1;', 'js', 'script').status, 'FAIL');
  assert.equal(validateSyntax('export const value = 1;', 'gs').status, 'FAIL');
  assert.equal(validateSyntax('return 1;', 'cjs').status, 'PASS');
  assert.equal(validateSyntax('return 1;', 'js').status, 'WARNING');
  assert.equal(validateSyntax('return 1;', 'js', 'commonjs').status, 'PASS');
  assert.equal(validateSyntax('const target = new.target;', 'cjs').status, 'PASS');
  assert.equal(validateSyntax('const x = ;', 'js').status, 'FAIL');
  const error = validateSyntax('\nconst x = ;', 'mjs');
  assert.equal(error.line, 2);
  assert.equal(error.column, 11);
  assert.equal(error.message, 'Unexpected token');
  const modern = "import config from './config.json' with { type: 'json' };";
  assert.equal(validateSyntax(modern, 'mjs').status, 'PASS');
  assert.equal(validateSyntax(modern, 'mjs', 'auto', 2022).status, 'FAIL');
  const auto = validateSyntax('export const x = 1;', 'js');
  assert.deepEqual(
    auto.modes.map((item) => item.status),
    ['PASS', 'FAIL', 'FAIL'],
  );
  const deep = validateSyntax('('.repeat(20000) + '0' + ')'.repeat(20000), 'mjs');
  assert.equal(deep.status, 'NOT RUN');
  assert.equal(deep.code, 'PARSER_STACK_LIMIT');
});

test('unsupported and oversized sources never pass', () => {
  assert.equal(validateSyntax('x', 'ts').status, 'NOT RUN');
  for (const n of [256 * 1024 - 1, 256 * 1024]) {
    assert.equal(validateSyntax(' '.repeat(n), 'mjs').status, 'PASS');
  }
  const oversized = ' '.repeat(256 * 1024 + 1);
  const limited = validateSyntax(oversized, 'js', 'module', 2022);
  assert.equal(limited.status, 'NOT RUN');
  assert.equal(limited.mode, 'module');
  assert.equal(limited.edition, 2022);
  assert.equal(validateSyntax(oversized, 'cjs').mode, 'commonjs');
  assert.equal(validateSyntax(' '.repeat(65536), 'yaml').status, 'WARNING');
  assert.equal(validateSyntax(' '.repeat(65537), 'yaml').status, 'NOT RUN');
  for (const n of [1024 * 1024 - 1, 1024 * 1024]) {
    assert.equal(validateSyntax('0' + ' '.repeat(n - 1), 'json').status, 'PASS');
  }
  assert.equal(validateSyntax(' '.repeat(1024 * 1024 + 1), 'json').status, 'NOT RUN');
  assert.equal(validateSyntax(' '.repeat(2 * 1024 * 1024 + 1), 'csv').status, 'NOT RUN');
});

test('JSON, YAML and table checks preserve distinct outcomes', () => {
  assert.equal(validateSyntax('{"a":1}', 'json').status, 'PASS');
  assert.equal(validateSyntax('{', 'json').status, 'FAIL');
  assert.equal(validateSyntax('', 'json').status, 'FAIL');
  assert.equal(validateSyntax('{"a":1,}', 'json').status, 'FAIL');
  assert.equal(validateSyntax('a: 1\na: 2', 'yaml').status, 'FAIL');
  assert.equal(validateSyntax('a: 1', 'yaml').status, 'PASS');
  assert.equal(validateSyntax('---\na: 1\n---\nb: 2', 'yaml').status, 'PASS');
  const invalid = validateSyntax('---\na: 1\n---\nb: 2\nb: 3', 'yaml');
  assert.equal(invalid.status, 'FAIL');
  assert.equal(invalid.diagnostics[0].document, 2);
  assert.match(invalid.diagnostics[0].message, /unique/i);
  assert.equal(validateSyntax('# comment only', 'yaml').status, 'WARNING');
  assert.equal(validateSyntax('%YAML invalid', 'yaml').status, 'FAIL');
  assert.equal(validateSyntax('%YAML 1.2', 'yaml').status, 'FAIL');
  assert.equal(validateSyntax('---\na: 1\n...\n%YAML 1.2', 'yaml').status, 'FAIL');
  assert.equal(validateSyntax('---\na: 1\n...\n%YAML 1.2\n---\nb: 2', 'yaml').status, 'PASS');
  assert.equal(validateSyntax('---\na: |\n  %YAML 1.2\n', 'yaml').status, 'PASS');
  const many = validateSyntax(Array.from({ length: 25 }, () => '---\na: 1\na: 2').join('\n'), 'yaml');
  assert.equal(many.diagnostics.length, 20);
  assert.equal(many.diagnosticCount, 25);
  assert.equal(validateSyntax('', 'yaml').status, 'WARNING');
  assert.equal(validateSyntax('a,b\n1,2', 'csv').status, 'PASS');
  assert.equal(validateSyntax('a,b\n1', 'csv').status, 'WARNING');
  assert.equal(validateSyntax('', 'csv').status, 'WARNING');
  assert.equal(validateSyntax('a\tb\n1\t2', 'tsv').status, 'PASS');
  assert.equal(validateSyntax('"a\nb",c\n1,2', 'csv').status, 'PASS');
  assert.equal(validateSyntax('"unclosed', 'csv').status, 'FAIL');
  assert.equal(validateSyntax('a"b', 'csv').column, 2);
  assert.equal(validateSyntax('x\n'.repeat(100000), 'csv').status, 'PASS');
  assert.equal(validateSyntax('x\n'.repeat(100001), 'csv').status, 'NOT RUN');
  assert.equal(validateSyntax(','.repeat(999), 'csv').status, 'PASS');
  assert.equal(validateSyntax(','.repeat(1000), 'csv').status, 'NOT RUN');
});

test('snapshot evidence is exact and abort is cooperative', async () => {
  const text = '\ufeff日本語\n';
  const expected = createHash('sha256').update(text, 'utf8').digest('hex');
  assert.equal(await syntaxContentHash(text), expected);
  assert.equal(await syntaxContentHash('\ud800'), null);
  const report = await inspectSyntax(text, 'mjs');
  assert.equal(report.contentHash, expected);
  assert.notEqual(await syntaxContentHash(text + ' '), report.contentHash);
  assert.ok(Number.isFinite(report.durationMs));
  const auto = await inspectSyntax('export const x = 1;', 'js');
  const derived = reuseSyntaxMode(auto, 'module');
  assert.equal(derived.status, 'PASS');
  assert.equal(derived.contentHash, auto.contentHash);
  assert.equal(derived.reused, true);
  assert.equal((await inspectSyntax('abc', 'md')).contentHash, null);
  assert.equal(syntaxOffset('abc\ndef', 2, 2), 5);
  assert.equal(syntaxOffset('abc', 2, 1), null);
  assert.equal(syntaxOffset('abc\u2028def', 2, 2, true), 5);
  assert.equal(syntaxOffset('abc\r\ndef', 2, 2), 6);
  assert.equal(syntaxEvidence(await inspectSyntax('SECRET\n1', 'csv')).table, undefined);
  await assert.rejects(inspectSyntax(text, 'mjs', 'auto', AbortSignal.abort()), { name: 'AbortError' });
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
  assert.equal(result.validation.code, 'JS_SYNTAX');
  assert.ok(result.warnings.some((warning) => warning.includes('Unexpected token')));
  assert.equal(result.validation.contentHash, await syntaxContentHash('const x = ;'));
  assert.equal(target.savedText, 'const x = 1;');
  const modern = new File(["import config from './config.json' with { type: 'json' };"], 'app.js');
  const legacy = await prepareReplacement(modern, target, undefined, { requested: 'module', grammar: 2022 });
  assert.equal(legacy.validation.status, 'FAIL');
  assert.equal(legacy.validation.edition, 2022);
  assert.equal(legacy.validation.mode, 'module');
});

test('incomplete mode aggregation is independent of order', () => {
  const limited = { mode: 'module', status: 'NOT RUN', code: 'LIMIT', message: 'limit' };
  const error = { mode: 'script', status: 'ERROR', code: 'PARSER_ERROR', message: 'error' };
  assert.equal(summarizeModes([limited, error], 'auto', 'latest').status, 'ERROR');
  assert.equal(summarizeModes([error, limited], 'auto', 'latest').status, 'ERROR');
});

test('large JavaScript auto inspection preserves all modes and cooperatively aborts between parses', async () => {
  const text = '/*' + ' '.repeat(64 * 1024) + '*/\nexport const value = 1;';
  const inspected = await inspectSyntax(text, 'js');
  const { contentHash, checkedAt, durationMs, ...result } = inspected;
  assert.deepEqual(result, validateSyntax(text, 'js'));
  assert.match(contentHash, /^[0-9a-f]{64}$/);
  assert.ok(Date.parse(checkedAt));
  assert.ok(durationMs >= 0);

  const controller = new AbortController();
  const pending = inspectSyntax(text, 'js', 'auto', controller.signal);
  setTimeout(() => controller.abort(), 0);
  await assert.rejects(pending, { name: 'AbortError' });
});
