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

test('more formats preserve YAML values, Markdown breaks and JSX/TS syntax in candidates', async () => {
  const examples = [
    [
      'md',
      '#  Title\n\nline  \nbreak\n\n```js\nconst  a={x:1}\n```\n',
      /# Title\n.*line  \nbreak\n.*const  a=\{x:1\}/s,
    ],
    [
      'yaml',
      'a: [1,2]\n---\ntext: |\n  alpha  \n  beta\n',
      /a: \[1, 2\]\n---\ntext: \|\n  alpha  \n  beta\n/,
    ],
    [
      'ts',
      'const a=<number>x;\nconst fn=(a:number)=>a*2',
      /const a = <number>x;\nconst fn = \(a: number\) => a \* 2;/,
    ],
    [
      'tsx',
      'const id=<T,>(value:T):T=>value;\nconst t=<div>{id(1)}</div>',
      /const id = <T,>\(value: T\): T => value;\nconst t = <div>\{id\(1\)\}<\/div>;/,
    ],
    ['htm', '<script>const x={a:1}</script><style>a{color:red}</style>', /const x=\{a:1\}.*a\{color:red\}/s],
    ['jsx', 'const element=<div>{x+1}</div>', /const element = <div>\{x \+ 1\}<\/div>;/],
    ['scss', '$color:red;.a{color:$color}', /\$color: red;\n\.a \{\n  color: \$color;/],
    ['less', '@color:red;.a{color:@color}', /@color: red;\n\.a \{\n  color: @color;/],
    ['graphql', 'query{me{id name}}', /query \{\n  me \{\n    id\n    name/],
  ];
  for (const [ext, input, expected] of examples) {
    const output = await formatSource(input, ext);
    assert.match(output, expected);
    assert.equal(await formatSource(output, ext), output);
  }
  for (const ext of ['markdown', 'yml', 'mts', 'cts', 'gql']) assert.equal(supportsFormat(ext), true);
  for (const ext of ['mdx', 'csv', 'py']) assert.equal(supportsFormat(ext), false);
  await assert.rejects(formatSource('const value: = 1;', 'ts'), /Unexpected token/);
  await assert.rejects(formatSource('key: 1\nkey: 2', 'yaml'), /構文検査/);
});
