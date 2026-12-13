import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeFormat, formatSource } from '../src/formatter.js';

test('formatter restricts local preferences and records actual settings', async () => {
  const source = 'function sample(){return "test"}';
  const options = { tabWidth: 4, printWidth: 80, semi: false, parser: 'html', plugins: ['plugin'] };
  const details = await describeFormat('js', options);
  assert.equal(details.parser, 'babel');
  assert.match(details.engine, /^Prettier \d+\.\d+\.\d+$/);
  assert.equal(details.options.tabWidth, 4);
  assert.equal(details.options.printWidth, 80);
  assert.equal(details.options.semi, true);
  assert.equal('plugins' in details.options, false);
  assert.equal(
    await formatSource(source, 'js', undefined, options),
    "function sample() {\n    return 'test';\n}\n",
  );
  assert.equal(await formatSource(source, 'js'), "function sample() {\n  return 'test';\n}\n");
  await assert.rejects(formatSource(source, 'js', undefined, { tabWidth: 99 }), /未対応の整形設定/);
  await assert.rejects(formatSource(source, 'js', undefined, { printWidth: 40 }), /未対応の整形設定/);
});
