import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFrontmatter } from '../src/parsers.js';

test('YAML frontmatter supports quoted commas, Unicode and nesting', () => {
  const result = parseFrontmatter(
    '---\ntags: ["a,b", c]\n日本語: |\n  multi\n  line\nnested: {a: true}\n---\n# Body',
  );
  assert.deepEqual(result.fields[0].value, ['a,b', 'c']);
  assert.equal(result.fields[1].value, 'multi\nline\n');
  assert.equal(result.fields[2].value, '{"a":true}');
  assert.equal(result.body, '# Body');
});
test('invalid YAML and aliases are shown as original source', () => {
  for (const header of ['a: &x [1]\nb: *x', 'a: 1\na: 2', 'a: !custom value']) {
    const raw = `---\n${header}\n---\n`;
    const result = parseFrontmatter(raw + '# Body');
    assert.equal(result.fields, null);
    assert.equal(result.error, raw);
    assert.equal(result.body, '# Body');
  }
});
