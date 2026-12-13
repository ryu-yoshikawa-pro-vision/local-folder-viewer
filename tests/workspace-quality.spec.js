import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { Linter } from 'eslint/universal';
import { lintConfig, LINT_RULES } from '../src/lint-profile.js';
import JSZip from 'jszip';

async function openZip(page, files) {
  const zip = new JSZip();
  for (const [path, body] of Object.entries(files)) zip.file(path, body);
  await page.locator('#zip-input').setInputFiles({
    name: 'quality.zip',
    mimeType: 'application/zip',
    buffer: await zip.generateAsync({ type: 'nodebuffer' }),
  });
}

test('offline reference review lists missing files without executing or fetching HTML', async ({
  page,
  context,
}) => {
  const network = [];
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await context.route(/^https?:/, (route) => {
    network.push(route.request().url());
    return route.abort();
  });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (value) => {
          window.__copiedReferenceEvidence = value;
        },
      },
    });
  });
  await page.goto(new URL('../dist/local-folder-viewer.html', import.meta.url).href);
  await openZip(page, {
    'app.js': "import './ok.js'; export * from './missing.js';",
    'ok.js': 'export const n = 1;',
    'page.html': `<script src="ok.js?fixture-only"></script><link rel="stylesheet" href="missing.css">
      <img src="https://example.invalid/no-fetch?fixture-only" onerror="window.__viewerPayloadRan = true">
      <script>window.__viewerPayloadRan = true</script>`,
  });
  const refButton = (path) =>
    page
      .locator('.tab-panel:not(.is-inactive)[data-file-path="' + path + '"]')
      .getByRole('button', { name: '参照検査', exact: true });
  await refButton('app.js').click();
  const dialog = page.getByRole('dialog', { name: 'ファイル参照検査' });
  await expect(dialog.getByRole('status')).toContainText('FAIL');
  await expect(dialog.locator('pre')).toContainText('PASS 1行: ./ok.js');
  await expect(dialog.locator('pre')).toContainText('FAIL 1行: ./missing.js');
  await dialog.getByRole('button', { name: '閉じる' }).click();
  await page.locator('#file-tree').getByText('page.html', { exact: true }).click();
  await refButton('page.html').click();
  await expect(dialog.locator('pre')).toContainText('PASS ok.js');
  await expect(dialog.locator('pre')).toContainText('FAIL missing.css');
  await expect(dialog.locator('pre')).toContainText('NOT RUN https://example.invalid/no-fetch');
  const readCopy = () => page.evaluate(() => window.__copiedReferenceEvidence);
  const expectRedacted = (references) => {
    expect(references).toEqual([
      expect.objectContaining({ status: 'PASS', reference: 'ok.js', target: 'ok.js' }),
      expect.objectContaining({ status: 'FAIL', reference: 'missing.css', target: 'missing.css' }),
      expect.objectContaining({ status: 'NOT RUN' }),
    ]);
    expect(references[2]).not.toHaveProperty('reference');
    expect(references[2]).not.toHaveProperty('target');
  };
  await dialog.getByRole('button', { name: 'JSONをコピー' }).click();
  await expect.poll(readCopy).not.toBeUndefined();
  expectRedacted(JSON.parse(await readCopy()).result.references);
  await dialog.getByRole('button', { name: '閉じる' }).click();

  await page.getByRole('button', { name: '一括検証', exact: true }).click();
  const batchDialog = page.getByRole('dialog', { name: 'ワークスペース一括検証' });
  await batchDialog.getByRole('button', { name: '検査を開始' }).click();
  await batchDialog.getByRole('button', { name: 'JSONをコピー' }).click();
  await expect.poll(async () => JSON.parse(await readCopy()).schemaVersion).toBe(1);
  const row = JSON.parse(await readCopy()).rows.find((entry) => entry.path === 'page.html');
  expectRedacted(row.references.references);
  expect(await page.evaluate(() => window.__viewerPayloadRan)).toBeUndefined();
  expect(network).toEqual([]);
  expect(errors).toEqual([]);
});

test('offline expanded formatting requires approval and yields exact TSX and Markdown bytes', async ({
  page,
  context,
}) => {
  await context.setOffline(true);
  await page.goto(new URL('../dist/local-folder-viewer.html', import.meta.url).href);
  await openZip(page, {
    'README.md': '#  Title\n\nline  \nbreak\n',
    'piece.tsx': 'const atom=<b>{1+2}</b>',
  });
  const inspect = async (path, original, expected) => {
    const panel = page.locator(`.tab-panel:not(.is-inactive)[data-file-path="${path}"]`);
    await panel.getByRole('button', { name: '整形', exact: true }).click();
    const review = page.getByRole('dialog', { name: '変更内容の確認' });
    const approval = review.locator('#replacement-approved');
    const download = review.getByRole('button', { name: '別名でダウンロード' });
    await expect(approval).toBeEnabled();
    await expect(download).toBeDisabled();
    await expect(review.locator('#replacement-save')).toBeDisabled();
    await approval.check();
    const [file] = await Promise.all([page.waitForEvent('download'), download.click()]);
    const data = await file.createReadStream();
    const buffers = [];
    for await (const part of data) buffers.push(part);
    expect(Buffer.concat(buffers).toString('utf8')).toBe(expected);
    await review.getByRole('button', { name: 'キャンセル' }).click();
    const raw = panel.getByRole('button', { name: '編集', exact: true });
    await raw.click();
    await expect(panel.locator('textarea.editor-textarea')).toHaveValue(original);
  };
  await inspect('README.md', '#  Title\n\nline  \nbreak\n', '# Title\n\nline  \nbreak\n');
  await page.locator('#file-tree').getByRole('button', { name: 'piece.tsx', exact: true }).click();
  await inspect('piece.tsx', 'const atom=<b>{1+2}</b>', 'const atom = <b>{1 + 2}</b>;\n');
});

test('offline workspace batch shows limits, supports cancel, and copies scoped evidence', async ({
  page,
  context,
}) => {
  await context.setOffline(true);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (value) => {
          window.__qualityEvidence = value;
        },
      },
    });
  });
  await page.goto(new URL('../dist/local-folder-viewer.html', import.meta.url).href);
  const files = {
    'main.js': "import './missing.js'; window.x = 1;",
    'invalid.json': '{',
    'over.js': ' '.repeat(65537),
    'README.md': '# markdown',
  };
  for (let i = 0; i < 100; i++) files['small-' + i + '.json'] = '{}';
  await openZip(page, files);
  const batch = page.getByRole('button', { name: '一括検証', exact: true });
  await batch.click();
  const dialog = page.getByRole('dialog', { name: 'ワークスペース一括検証' });
  const start = dialog.getByRole('button', { name: '検査を開始', exact: true });
  const copy = dialog.getByRole('button', { name: 'JSONをコピー' });
  await expect(copy).toBeDisabled();
  await start.click();
  await dialog.getByRole('button', { name: '中止して閉じる' }).click();
  await expect(dialog).toBeHidden();
  await batch.click();
  await expect(dialog.getByRole('status')).toHaveText('未実行');
  await dialog.locator('select').selectOption('browser-module');
  await start.click();
  await expect(dialog.getByRole('status')).toContainText('100/103件');
  await expect(dialog.locator('pre')).toContainText('ファイル数上限で未実施：3件');
  await expect(dialog.locator('pre')).toContainText('main.js ｜ 構文 PASS / Lint PASS / 参照 FAIL');
  await expect(dialog.locator('pre')).toContainText('invalid.json ｜ 構文 FAIL');
  await expect(dialog.locator('pre')).toContainText('over.js ｜ NOT RUN');
  await copy.click();
  await expect.poll(() => page.evaluate(() => Boolean(window.__qualityEvidence))).toBe(true);
  const evidence = await page.evaluate(() => JSON.parse(window.__qualityEvidence));
  expect(evidence.omittedByFileCount).toBe(3);
  expect(evidence.unsupported).toBe(1);
  expect(evidence.rows.find((file) => file.path === 'main.js').contentSha256).toMatch(/^[0-9a-f]{64}$/);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(batch).toBeFocused();
});

test('offline fixed rules and approved fixes match official ESLint with inline directives disabled', async ({
  page,
  context,
}) => {
  const input = `/* eslint-disable */
/* eslint no-alert: "error" */
import { val } from "./other.js";
val = 2;
let hold = 1;
var other;
missing;
function test(x) { return 2; x++; }
function redeclared() {}
redeclared = 8;
const duplicate = { a: 1, a: 2 };
switch (other) { case 1: break; case 1: break; }
if (other = 1) void other;
if (true) void other;
function unsafe() { try { throw Error(); } finally { return 2; } }
if (other === NaN) void other;
typeof other == 'bad';
eval("1");
setTimeout("void 1", 10);
new Function("return true;");
debugger;
alert("ignored");
`;
  const config = lintConfig('browser-module');
  const linter = new Linter({ cwd: '/' });
  const expected = linter.verify(input, config, { allowInlineConfig: false });
  expect(new Set(expected.map((item) => item.ruleId))).toEqual(new Set(Object.keys(LINT_RULES)));
  await context.setOffline(true);
  await page.addInitScript(() =>
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text) => {
          window.__lintEvidence = JSON.parse(text).result;
        },
      },
    }),
  );
  await page.goto(new URL('../dist/local-folder-viewer.html', import.meta.url).href);
  await openZip(page, { 'lint.mjs': input });
  await page.getByRole('button', { name: 'Lint', exact: true }).click();
  await page.locator('#lint-profile').selectOption('browser-module');
  await page.locator('#lint-copy').click();
  await expect
    .poll(() => page.evaluate(() => window.__lintEvidence?.diagnostics))
    .toEqual(
      expected.map(({ ruleId, severity, line, column, message, fatal, fix }) => ({
        ruleId,
        severity: severity === 2 ? 'error' : 'warning',
        line,
        column,
        message,
        fatal: Boolean(fatal),
        fixable: Boolean(fix),
      })),
    );
  const fixed = linter.verifyAndFix(
    input,
    { ...config, rules: { 'prefer-const': 'warn', eqeqeq: 'warn' } },
    { allowInlineConfig: false, fix: true },
  );
  expect(fixed.fixed).toBe(true);
  await page.locator('#lint-fix').click();
  await page.locator('#replacement-approved').check();
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#replacement-download').click(),
  ]);
  expect(await readFile(await file.path(), 'utf8')).toBe(fixed.output);
});

for (const [kind, name] of [
  ['workspace-quality', '一括検証'],
  ['reference', '参照検査'],
]) {
  test(kind + ' ignores a queued close after immediate reopen', async ({ page, context }) => {
    await context.setOffline(true);
    await page.addInitScript(() =>
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: async (text) => {
            window.__qualityEvidence = JSON.parse(text);
          },
        },
      }),
    );
    await page.goto(new URL('../dist/local-folder-viewer.html', import.meta.url).href);
    await openZip(page, { 'a.js': "import './missing.js';" });
    await expect(page.getByRole('button', { name: '参照検査', exact: true })).toBeVisible();
    const trigger = page.getByRole('button', { name, exact: true });
    // Reopen in the same task, before the browser delivers the first native close event.
    const reopened = await trigger.evaluate(
      (button, prefix) =>
        new Promise((resolve) => {
          const dialog = document.getElementById(prefix + '-dialog');
          dialog.addEventListener('close', () => resolve(dialog.open), { once: true });
          button.click();
          document.getElementById(prefix + '-start')?.click();
          document.getElementById(prefix + '-close').click();
          button.click();
        }),
      kind,
    );
    expect(reopened).toBe(true);
    const dialog = page.locator('#' + kind + '-dialog');
    if (kind === 'workspace-quality') await page.locator('#workspace-quality-start').click();
    const copy = page.locator('#' + kind + '-copy');
    await expect(copy).toBeEnabled();
    await copy.click();
    await expect
      .poll(() =>
        page.evaluate(() => window.__qualityEvidence?.rows?.[0].path ?? window.__qualityEvidence?.path),
      )
      .toBe('a.js');
    await dialog.evaluate((el) => el.close());
    await expect(copy).toBeDisabled();
    await expect(dialog.locator('pre')).toBeEmpty();
  });
}
