import assert from 'node:assert/strict';
import test from 'node:test';
import { inspectReferences, resolveReference } from '../src/reference-validation.js';

test('resolves explicit relative paths without aliases, guessing or escaping the workspace', () => {
  const files = new Set(['src/x.js', 'lib/日本語.js', 'lib/entry.js']);
  assert.equal(resolveReference('src/a.js', './x.js?v=1#fragment', files).status, 'PASS');
  assert.equal(resolveReference('src/a.js', '../lib/%E6%97%A5%E6%9C%AC%E8%AA%9E.js', files).status, 'PASS');
  assert.equal(resolveReference('src/a.js', './X.js', files).status, 'FAIL');
  assert.equal(resolveReference('src/a.js', '../lib/entry', files).status, 'FAIL');
  for (const ref of ['../../outside.js', '../%2Fsecret', '/src/x.js', './%zz', '//example.invalid/x']) {
    assert.equal(resolveReference('src/a.js', ref, files).status, 'NOT RUN', ref);
  }
  for (const ref of ['./x.js/', './x.js/.', './x.js/%2e', '../lib//entry.js', '../lib/entry.js/..']) {
    assert.equal(resolveReference('src/a.js', ref, files).status, 'NOT RUN', ref);
  }
});

test('extracts only static module statements; invalid or oversized inputs are not a pass', () => {
  const paths = new Set(['src/x.js']);
  const result = inspectReferences(
    `// import fake from './comment.js'
    import './x.js'; export { value } from './missing.js'; export * from 'package';
    const dynamic = () => import('./dynamic.js');`,
    'src/main.js',
    'js',
    paths,
  );
  assert.equal(result.status, 'FAIL');
  assert.deepEqual(
    result.references.map(({ reference, status }) => [reference, status]),
    [
      ['./x.js', 'PASS'],
      ['./missing.js', 'FAIL'],
      ['package', 'NOT RUN'],
    ],
  );
  assert.equal(result.references[1].line, 2);
  assert.equal(inspectReferences('import broken', 'main.js', 'js', paths).status, 'NOT RUN');
  assert.equal(inspectReferences(' '.repeat(65537), 'main.js', 'js', paths).status, 'NOT RUN');
  const capped = inspectReferences("import './x.js';\n".repeat(201), 'src/main.js', 'js', paths);
  assert.equal(capped.references.length, 200);
  assert.equal(capped.status, 'WARNING');
});
