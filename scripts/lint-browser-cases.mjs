import { readFile } from 'node:fs/promises';
import { ESLint } from 'eslint';

// The regression cases share the application entry's lexical scope in the test-only build.
// Lint the actual combined entry rather than hiding missing names with a globals allowlist.
const source = await readFile(new URL('../src/app.js', import.meta.url), 'utf8');
const cases = await readFile(new URL('../tests/browser-cases.js', import.meta.url), 'utf8');
const eslint = new ESLint();
const results = await eslint.lintText(`${source}\n${cases}`, { filePath: 'src/app.js' });
const formatter = await eslint.loadFormatter('stylish');
const output = formatter.format(results);
if (output) console.log(output);
if (results.some((result) => result.errorCount)) process.exitCode = 1;
