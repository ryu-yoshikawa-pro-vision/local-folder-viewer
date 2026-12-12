import { test, expect } from '@playwright/test';
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';

const prettierSource = `
import * as prettier from 'prettier/standalone';
import * as babel from 'prettier/plugins/babel';
import * as estree from 'prettier/plugins/estree';
import * as html from 'prettier/plugins/html';
import * as postcss from 'prettier/plugins/postcss';
import * as markdown from 'prettier/plugins/markdown';
import * as yaml from 'prettier/plugins/yaml';
import * as typescript from 'prettier/plugins/typescript';
const plugins = [babel, estree, html, postcss, markdown, yaml, typescript];
const cases = [
  ['babel', 'const x={a:1}'],
  ['babel', 'function run(){Logger.log("hello")}'],
  ['json', '{"a":1,"b":[2,3]}'],
  ['html', '<div><span>hello</span></div>'],
  ['css', 'a{color:red}'],
  ['markdown', '# hello\\n\\n-   item'],
  ['yaml', 'a: [1,2]'],
  ['typescript', 'const x:{a:number}={a:1}'],
  ['typescript', 'const x=<div>hello</div>'],
];
async function run() {
  const started = performance.now();
  const results = [];
  for (const [parser, input] of cases) {
    const options = { parser, plugins, singleQuote: true, endOfLine: 'lf', embeddedLanguageFormatting: 'off' };
    const output = await prettier.format(input, options);
    const repeated = await prettier.format(output, options);
    results.push({ parser, output, changed: input !== output, idempotent: output === repeated });
  }
  const startLarge = performance.now();
  const large = 'const item = {a:1,b:2};\\n' + 'item.a++;\\n'.repeat(8000);
  const formatted = await prettier.format(large, { parser: 'babel', plugins });
  return {
    results,
    largeMs: Math.round(performance.now() - startLarge),
    largeChars: large.length,
    largeOutputChars: formatted.length,
    durationMs: Math.round(performance.now() - started),
  };
}
globalThis.probe = run().then(
  (value) => ({ ok: true, value }),
  (error) => ({ ok: false, error: String(error) }),
);
`;

const lintSource = `
import { Linter } from 'eslint/universal';
function run() {
  const linter = new Linter({ cwd: '/' });
  const config = {
    languageOptions: { ecmaVersion: 2022, sourceType: 'script', globals: { Logger: 'readonly' } },
    rules: { 'no-undef': 'error', 'no-unused-vars': 'warn', 'prefer-const': 'warn' },
  };
  const input = 'let unused = 1; Logger.log(missing);';
  const started = performance.now();
  const messages = linter.verify(input, config);
  const fixed = linter.verifyAndFix(input, config);
  return {
    rules: messages.map((message) => message.ruleId),
    fixed: fixed.fixed,
    output: fixed.output,
    durationMs: Math.round(performance.now() - started),
  };
}
globalThis.probe = Promise.resolve().then(run).then(
  (value) => ({ ok: true, value }),
  (error) => ({ ok: false, error: String(error) }),
);
`;

async function bundleProbe(source, alias = undefined) {
  const result = await build({
    stdin: { contents: source, resolveDir: process.cwd(), sourcefile: 'quality-probe.js' },
    platform: 'browser',
    format: 'iife',
    target: 'es2022',
    bundle: true,
    minify: true,
    write: false,
    logLevel: 'silent',
    alias,
  });
  return result.outputFiles[0].text.replace(/<\/script/gi, '<\\/script').replace(/\r\n?/g, '\n');
}

async function runOfflineProbe(page, testInfo, source) {
  const hash = createHash('sha256').update(source).digest('base64');
  const csp = `default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; img-src blob:; font-src 'none'; connect-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'; worker-src 'none'`;
  const path = testInfo.outputPath('quality-probe.html');
  await mkdir(dirname(path), { recursive: true });
  await writeFile(
    path,
    `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><script>${source}</script>`,
  );
  const outgoing = [];
  const errors = [];
  const cspErrors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (/Content Security Policy|unsafe-eval/i.test(message.text())) cspErrors.push(message.text());
  });
  await page.route(/^https?:/, async (route) => {
    outgoing.push(route.request().url());
    await route.abort();
  });
  await page.goto(pathToFileURL(path).href);
  // The probe promise is installed synchronously by its inline script. A missing
  // promise after load means startup failed; capture that failure instead of waiting.
  const result = await page.evaluate(() => globalThis.probe || null);
  expect(outgoing).toEqual([]);
  return {
    ...(result || { ok: false, error: 'Inline probe did not initialize' }),
    pageErrors: errors,
    cspErrors,
  };
}

test('Prettier standalone offline feasibility', async ({ page }, testInfo) => {
  const source = await bundleProbe(prettierSource);
  const result = await runOfflineProbe(page, testInfo, source);
  expect(result.ok, result.error).toBe(true);
  expect(result.cspErrors).toEqual([]);
  expect(result.pageErrors).toEqual([]);
  expect(result.value.results).toHaveLength(9);
  expect(result.value.results.every((item) => item.changed && item.idempotent)).toBe(true);
  expect(result.value.results[0].output).toBe('const x = { a: 1 };\n');
  expect(result.value.largeOutputChars).toBeGreaterThan(0);
  console.log(
    'QUALITY_PROBE prettier ' + JSON.stringify({ bytes: Buffer.byteLength(source), ...result.value }),
  );
});

test('ESLint universal browser feasibility', async ({ page }, testInfo) => {
  let source;
  try {
    source = await bundleProbe(lintSource);
  } catch (error) {
    // This is an explicit feasibility outcome, not a production Lint test or a bypass of existing CI.
    console.log('QUALITY_PROBE eslint BLOCKED ' + String(error));
    return;
  }
  const result = await runOfflineProbe(page, testInfo, source);
  console.log('QUALITY_PROBE eslint ' + JSON.stringify({ bytes: Buffer.byteLength(source), ...result }));
  if (!result.ok) return;
  expect(result.pageErrors).toEqual([]);
  expect(result.cspErrors).toEqual([]);
  expect(result.value.rules).toContain('no-undef');
  expect(result.value.rules).toContain('no-unused-vars');
  expect(result.value.fixed).toBe(true);
  expect(result.value.output).toContain('const unused');
});

test('ESLint path polyfill and strict CSP feasibility', async ({ page }, testInfo) => {
  let source;
  try {
    source = await bundleProbe(lintSource, { 'node:path': 'path-browserify' });
  } catch (error) {
    console.log('QUALITY_PROBE eslint-path BLOCKED ' + String(error));
    return;
  }
  const result = await runOfflineProbe(page, testInfo, source);
  const supported =
    result.ok &&
    result.cspErrors.length === 0 &&
    result.pageErrors.length === 0 &&
    result.value.rules.includes('no-undef') &&
    result.value.rules.includes('no-unused-vars') &&
    result.value.fixed;
  console.log(
    'QUALITY_PROBE eslint-path ' +
      (supported ? 'SUPPORTED ' : 'BLOCKED ') +
      JSON.stringify({ bytes: Buffer.byteLength(source), ...result }),
  );
  if (supported) expect(result.value.output).toContain('const unused');
});
