import assert from 'node:assert/strict';
import test from 'node:test';
import { inspectWorkspace, MAX_BATCH_FILES } from '../src/workspace-quality.js';

const entry = (path, ext, text) => {
  const bytes = new TextEncoder().encode(text);
  return { path, ext, size: bytes.length, fileHandle: null, loadBytes: async () => bytes };
};
const map = (entries) => new Map(entries.map((item) => [item.path, item]));

test('workspace reports syntax, lint, references, unsupported and unavailable files separately', async () => {
  const unreadable = {
    ...entry('error.js', 'js', ''),
    loadBytes: async () => {
      throw Error('read failed');
    },
  };
  const oversize = {
    ...entry('large.js', 'js', ''),
    size: 65537,
    loadBytes: async () => assert.fail('oversize read'),
  };
  const results = await inspectWorkspace(
    map([
      entry('app.js', 'js', "import './missing.js'; window.x = 1;"),
      entry('bad.json', 'json', '{'),
      entry('docs.md', 'md', '# notes'),
      unreadable,
      oversize,
    ]),
    'browser-module',
    new AbortController().signal,
  );
  assert.equal(results.unsupported, 1);
  assert.equal(results.rows.length, 4);
  const [app, bad, err, large] = results.rows;
  assert.equal(app.syntax.status, 'PASS');
  assert.equal(app.lint.status, 'PASS');
  assert.equal(app.references.status, 'FAIL');
  assert.equal(app.contentSha256.length, 64);
  assert.equal(bad.syntax.status, 'FAIL');
  assert.equal(bad.lint.status, 'NOT RUN');
  assert.equal(err.read.status, 'ERROR');
  assert.equal(large.read.status, 'NOT RUN');
  assert.equal(large.read.code, 'FILE_LIMIT');
});

test('workspace bounds reads and stops on abort without starting the next file', async () => {
  const entries = Array.from({ length: MAX_BATCH_FILES + 1 }, (_, index) =>
    entry(index + '.json', 'json', ' '.repeat(65534) + '{}'),
  );
  let attempted = 0;
  for (const row of entries) {
    const read = row.loadBytes;
    row.loadBytes = () => {
      attempted++;
      return read();
    };
  }
  const results = await inspectWorkspace(map(entries), 'module', new AbortController().signal);
  assert.equal(results.eligible, MAX_BATCH_FILES + 1);
  assert.equal(results.rows.length, MAX_BATCH_FILES);
  assert.equal(results.omittedByFileCount, 1);
  assert.equal(attempted, 64);
  assert.equal(results.rows.at(-1).read.code, 'TOTAL_LIMIT');
  attempted = 0;
  const controller = new AbortController();
  await assert.rejects(
    inspectWorkspace(map(entries), 'module', controller.signal, (index) => {
      if (index === 1) controller.abort();
    }),
    { name: 'AbortError' },
  );
  assert.equal(attempted, 1);
});

test('batch evidence never exports source header cells from CSV or TSV', async () => {
  const entries = ['csv', 'tsv'].map((ext) => {
    const delimiter = ext === 'csv' ? ',' : '\t';
    return entry('sample.' + ext, ext, 'private-column' + delimiter + 'amount\nitem' + delimiter + '2');
  });
  const result = await inspectWorkspace(map(entries), 'module', new AbortController().signal);
  assert.equal(result.rows.length, 2);
  assert.doesNotMatch(JSON.stringify(result), /private-column/);
  for (const row of result.rows) {
    assert.equal(row.syntax.status, 'PASS');
    assert.equal('table' in row.syntax, false);
    assert.match(row.contentSha256, /^[a-f0-9]{64}$/);
  }
});

test('batch respects module grammar and selected runtime without leaking globals across extensions', async () => {
  const files = map([
    entry('browser.mjs', 'mjs', 'export const title = window.document.title;'),
    entry('node.mjs', 'mjs', 'export const platform = process.platform;'),
    entry('node.cjs', 'cjs', 'module.exports = process.platform;'),
    entry('gas.gs', 'gs', 'Logger.log(1);'),
  ]);
  for (const [selected, applied, browserStatus, nodeStatus] of [
    ['browser', 'browser-module', 'PASS', 'FAIL'],
    ['browser-module', 'browser-module', 'PASS', 'FAIL'],
    ['commonjs', 'node', 'FAIL', 'PASS'],
    ['node', 'node', 'FAIL', 'PASS'],
    ['script', 'module', 'FAIL', 'FAIL'],
    ['module', 'module', 'FAIL', 'FAIL'],
    ['gas', 'module', 'FAIL', 'FAIL'],
  ]) {
    const { rows } = await inspectWorkspace(files, selected, new AbortController().signal);
    assert.deepEqual(
      rows.map((row) => row.syntax.mode),
      ['module', 'module', 'commonjs', 'script'],
    );
    assert.deepEqual(
      rows.map((row) => row.lint.profile),
      [applied, applied, 'commonjs', 'gas'],
    );
    assert.deepEqual(
      rows.map((row) => row.lint.status),
      [browserStatus, nodeStatus, 'PASS', 'PASS'],
    );
  }
});
