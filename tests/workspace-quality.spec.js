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
