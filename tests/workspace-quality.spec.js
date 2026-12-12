import { test, expect } from '@playwright/test';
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
  await page.goto(new URL('../dist/local-folder-viewer.html', import.meta.url).href);
  await openZip(page, {
    'app.js': "import './ok.js'; export * from './missing.js';",
    'ok.js': 'export const n = 1;',
    'page.html': `<script src="ok.js"></script><link rel="stylesheet" href="missing.css">
      <img src="https://example.invalid/no-fetch" onerror="window.__viewerPayloadRan = true">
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
