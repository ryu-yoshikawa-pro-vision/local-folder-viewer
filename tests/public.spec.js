import { test, expect } from '@playwright/test';
import JSZip from 'jszip';
import { readFileSync } from 'node:fs';
const versions = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).dependencies;

const url = process.env.PAGES_URL ? `${process.env.PAGES_URL.replace(/\/$/, '')}/` : '/local-folder-viewer/';
test('published bundle and ZIP editing @public', async ({ page }) => {
  const errors = [],
    external = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const expected = new URL(url, 'http://127.0.0.1:4173').href;
  await page.route('**/*', async (route) => {
    const req = route.request();
    if (req.isNavigationRequest() && req.url() === expected) await route.continue();
    else {
      external.push(req.url());
      await route.abort();
    }
  });
  const response = await page.goto(url);
  expect(response?.ok()).toBe(true);
  await expect(page.locator('#app')).toBeVisible();
  expect(
    await page.evaluate(() => ({
      testCode: '__lfvRegression' in window,
      marked: typeof window.marked?.parse === 'function',
      purify: window.DOMPurify?.version,
      highlight: window.hljs?.versionString,
      zip: window.JSZip?.version,
    })),
  ).toEqual({
    testCode: false,
    marked: true,
    purify: versions.dompurify,
    highlight: versions['@highlightjs/cdn-assets'],
    zip: versions.jszip,
  });
  const zip = new JSZip();
  zip.file('demo/README.md', '# Sample\n\n**bold**\n\n![external](https://example.invalid/x.png)');
  zip.file('demo/data.csv', 'h\n""');
  await page.locator('#zip-input').setInputFiles({
    name: 'demo.zip',
    mimeType: 'application/zip',
    buffer: await zip.generateAsync({ type: 'nodebuffer' }),
  });
  await expect(page.locator('.md-body h1')).toHaveText('Sample');
  await expect(page.locator('.md-body strong')).toHaveText('bold');
  await page.getByRole('button', { name: 'data.csv', exact: true }).click();
  await expect(page.locator('.csv-table tbody tr')).toHaveCount(1);
  await page
    .locator('.tab-panel:not(.is-inactive)')
    .getByRole('button', { name: '編集', exact: true })
    .click();
  await page.locator('textarea.editor-textarea:visible').fill('h\nnew');
  await expect(page.locator('.tab-panel:not(.is-inactive) .dirty-pill')).toHaveText('未保存');
  const download = page.waitForEvent('download');
  await page
    .locator('.tab-panel:not(.is-inactive)')
    .getByRole('button', { name: 'ダウンロード', exact: true })
    .click();
  expect((await download).suggestedFilename()).toBe('data.csv');
  expect(errors).toEqual([]);
  expect(external).toEqual([]);
});
