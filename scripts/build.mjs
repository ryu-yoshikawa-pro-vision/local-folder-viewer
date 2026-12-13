import { readFile, writeFile, mkdir, rm, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { Script } from 'node:vm';
import { build } from 'esbuild';
import { lintBrowserBuildOptions } from './lint-browser-build.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path) => readFile(resolve(root, path), 'utf8');
const testBuild = process.argv[2] === '--test';
if (process.argv.length !== (testBuild ? 3 : 2)) throw new Error('Usage: node scripts/build.mjs [--test]');
const packageJson = JSON.parse(await read('package.json'));
const specs = [
  ['marked', 'lib/marked.umd.js', 'LICENSE.md'],
  ['dompurify', 'dist/purify.min.js', 'LICENSE'],
  ['@highlightjs/cdn-assets', 'highlight.min.js', 'LICENSE'],
  ['jszip', 'dist/jszip.min.js', 'LICENSE.markdown'],
  ['yaml', null, 'LICENSE'],
  ['acorn', null, 'LICENSE'],
  ['diff', null, 'LICENSE'],
  ['prettier', null, 'LICENSE'],
];
const scripts = [];
const notices = [];
const safeScript = (text) => text.replace(/<\/script/gi, '<\\/script').replace(/\r\n?/g, '\n');
function addScript(text, label) {
  const safe = safeScript(text);
  new Script(safe, { filename: label });
  scripts.push(safe);
  return `<script>${safe}</script>`;
}
let vendorHtml = '';
for (const [name, entry, license] of specs) {
  const pkg = JSON.parse(await read(`node_modules/${name}/package.json`));
  if (pkg.version !== packageJson.dependencies[name]) throw new Error(`${name}: バージョン不一致`);
  if (entry) vendorHtml += `${addScript(await read(`node_modules/${name}/${entry}`), name)}\n`;
  let licenseText;
  for (const candidate of new Set([license, 'LICENSE', 'LICENSE.md', 'LICENSE.txt', 'LICENSE.markdown'])) {
    try {
      licenseText = await read(`node_modules/${name}/${candidate}`);
      break;
    } catch (_) {
      /* next */
    }
  }
  if (!licenseText) throw new Error(`${name}: LICENSEが見つかりません。`);
  notices.push(`${name} ${pkg.version} (${pkg.license})\n${licenseText}`);
}
const source = await read('src/app.js');
const bundleOptions = {
  stdin: {
    contents: testBuild ? `${source}\n${await read('tests/browser-cases.js')}` : source,
    resolveDir: resolve(root, 'src'),
    sourcefile: 'app.js',
  },
  bundle: true,
  platform: 'browser',
  format: 'iife',
  target: 'es2022',
  write: false,
  legalComments: 'inline',
  metafile: true,
  ...lintBrowserBuildOptions(root),
};
const bundled = await build({ ...bundleOptions, minify: !testBuild });
if (
  bundled.outputFiles.length !== 1 ||
  Object.values(bundled.metafile.outputs).some((file) => file.imports.length)
)
  throw new Error('Offline entry must include all lazy imports in one script');
if (!testBuild) {
  const baseline = await build(bundleOptions);
  console.log(
    'Application bundle bytes: unminified=' +
      Buffer.byteLength(baseline.outputFiles[0].text) +
      ' minified=' +
      Buffer.byteLength(bundled.outputFiles[0].text),
  );
}
// Account for every bundled dependency, including ESLint's transitive dependencies.
const included = new Set(specs.map(([name]) => 'node_modules/' + name));
const lock = JSON.parse(await read('package-lock.json'));
const missingLicenses = [];
for (const input of Object.keys(bundled.metafile.inputs).sort()) {
  const segments = input.split('/');
  const index = segments.lastIndexOf('node_modules');
  if (index < 0) continue;
  const dir = segments.slice(0, index + (segments[index + 1].startsWith('@') ? 3 : 2)).join('/');
  if (included.has(dir)) continue;
  included.add(dir);
  const pkg = JSON.parse(await read(dir + '/package.json'));
  if (!lock.packages[dir] || lock.packages[dir].dev || pkg.version !== lock.packages[dir].version)
    throw new Error('Bundled dependency missing from runtime lock: ' + dir);
  const files = await readdir(resolve(root, dir), { withFileTypes: true });
  const licenseFiles = files
    .filter((file) => file.isFile() && /^(licen[cs]e|copying|notice)([.-].+)?$/i.test(file.name))
    .map((file) => file.name)
    .sort();
  const texts = await Promise.all(licenseFiles.map((file) => read(dir + '/' + file)));
  // esrecurse distributes its complete BSD notice in the main source header.
  if (!texts.length && pkg.name === 'esrecurse' && pkg.version === '4.3.0') {
    const header = (await read(dir + '/esrecurse.js')).match(/^\/\*[\s\S]*?\*\//)?.[0];
    if (header?.includes('Redistribution and use') && header.includes('THIS SOFTWARE IS PROVIDED'))
      texts.push(header);
  }
  // natural-compare 1.4.0 declares MIT and its copyright in the distributed README.
  if (!texts.length && pkg.name === 'natural-compare' && pkg.version === '1.4.0') {
    const readme = await read(dir + '/README.md');
    const copyright = 'Copyright (c) 2012-2015 Lauri Rooden';
    if (readme.includes(copyright) && readme.includes('The MIT License') && pkg.license === 'MIT') {
      const mit = await read('LICENSE');
      texts.push(mit.replace(/^Copyright[^\n]*$/m, copyright + ' <lauri@rooden.ee>'));
    }
  }
  if (!texts.length) {
    missingLicenses.push(dir);
    continue;
  }
  notices.push(pkg.name + ' ' + pkg.version + ' (' + pkg.license + ')\n' + texts.join('\n\n'));
}
if (missingLicenses.length)
  throw new Error('Bundled dependency license missing: ' + missingLicenses.join(', '));
const appHtml = addScript(bundled.outputFiles[0].text, 'app.js');
const css = await read('src/styles.css');
if (/<\/style/i.test(css)) throw new Error('CSSに閉じタグが含まれています。');
const hashes = scripts.map((text) => `'sha256-${createHash('sha256').update(text).digest('base64')}'`);
const csp = `default-src 'none'; script-src ${hashes.join(' ')}; style-src 'unsafe-inline'; img-src blob:; font-src 'none'; connect-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'; worker-src 'none'`;
let html = await read('src/index.html');
for (const [marker, value] of [
  [
    '<!-- BUILD_CSP -->',
    `<meta http-equiv="Content-Security-Policy" content="${csp}">\n  <meta name="referrer" content="no-referrer">`,
  ],
  ['<!-- BUILD_VENDOR -->', vendorHtml],
  ['<!-- BUILD_STYLE -->', `<style>${css}</style>`],
  ['<!-- BUILD_APP -->', appHtml],
]) {
  if (html.split(marker).length !== 2) throw new Error(`ビルドマーカーの不一致: ${marker}`);
  html = html.replace(marker, () => value);
}
if (testBuild) html = html.replace('<div id="app">', '<div id="app" data-test-build="true">');
html += `\n<!-- LICENSES\n${[await read('LICENSE'), ...notices].join('\n\n').replace(/--/g, '—')}\n-->\n`;
const out = resolve(root, testBuild ? 'test-build' : 'dist');
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
await writeFile(resolve(out, 'index.html'), html);
if (!testBuild) {
  if (html.includes('__lfvRegression') || html.includes('data-test-build'))
    throw new Error('テスト専用コードが正式版に含まれています。');
  await writeFile(resolve(out, 'local-folder-viewer.html'), html);
  await writeFile(resolve(out, 'THIRD_PARTY_NOTICES.txt'), notices.join('\n\n'));
  await writeFile(resolve(out, 'LICENSE.txt'), await read('LICENSE'));
}
console.log(`Built ${testBuild ? 'test-build' : 'dist'}/index.html (${Buffer.byteLength(html)} bytes)`);
