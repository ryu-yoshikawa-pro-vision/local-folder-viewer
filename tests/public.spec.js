import { test, expect } from '@playwright/test';
import JSZip from 'jszip';
import { readFileSync, copyFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
const versions = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).dependencies;

const url = process.env.PAGES_URL ? `${process.env.PAGES_URL.replace(/\/$/, '')}/` : '/local-folder-viewer/';
test('published bundle and ZIP editing @public', async ({ page }, testInfo) => {
  const errors = [],
    external = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const expected = new URL(url, 'http://127.0.0.1:4173').href;
  const offlineUrl = new URL('local-folder-viewer.html', expected).href;
  let allowOfflineDownload = false;
  await page.route('**/*', async (route) => {
    const req = route.request();
    if (
      (req.isNavigationRequest() && req.url() === expected) ||
      (allowOfflineDownload && req.url() === offlineUrl)
    )
      await route.continue();
    else {
      external.push(req.url());
      await route.abort();
    }
  });
  const response = await page.goto(url);
  expect(response?.ok()).toBe(true);
  const bytes = await response.body();
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (process.env.EXPECTED_SHA) expect(digest).toBe(process.env.EXPECTED_SHA);
  await expect(page.locator('#app')).toBeVisible();
  for (const [id, label] of [
    ['btn-sidebar-open', 'フォルダを開く'],
    ['btn-refresh-workspace', 'フォルダを再読み込み'],
    ['btn-sidebar-zip', 'ZIPを開く'],
    ['btn-download-app', 'オフライン版をダウンロード'],
  ]) {
    const control = page.locator('#' + id);
    await expect(control).toBeVisible();
    await expect(control).toHaveAccessibleName(label);
    await expect(control).toHaveAttribute('title', new RegExp(label));
    await expect(control.locator('svg[aria-hidden="true"]')).toHaveCount(1);
    await expect(control).toHaveText('');
  }
  await expect(page.locator('#btn-refresh-workspace')).toBeDisabled();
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
  const header = page.locator('.tab-panel:not(.is-inactive) .file-header');
  const edit = header.getByRole('button', { name: '編集', exact: true });
  const copy = header.getByRole('button', { name: 'コピー', exact: true });
  await expect(edit).toHaveAttribute('title', '編集モードに切り替え (Ctrl+E)');
  await expect(edit.locator('svg')).toHaveCount(1);
  await expect(copy).toHaveAttribute('title', 'コピー');
  await expect(copy.locator('svg')).toHaveCount(1);
  await expect(edit).toHaveText('');
  await expect(copy).toHaveText('');
  await edit.focus();
  await expect(edit).toBeFocused();
  await edit.press('Enter');
  await expect(header.getByRole('button', { name: 'コピー', exact: true }).locator('svg')).toHaveCount(1);
  await page.locator('textarea.editor-textarea:visible').fill('h\nnew');
  await expect(page.locator('.tab-panel:not(.is-inactive) .dirty-pill')).toHaveText('未保存');
  const download = page.waitForEvent('download');
  await page
    .locator('.tab-panel:not(.is-inactive)')
    .getByRole('button', { name: 'ダウンロード', exact: true })
    .click();
  const downloaded = await download;
  expect(downloaded.suggestedFilename()).toBe('data.csv');
  expect(readFileSync(await downloaded.path(), 'utf8')).toBe('h\nnew');
  for (const name of ['LICENSE.txt', 'THIRD_PARTY_NOTICES.txt']) {
    const notice = await page.request.get(new URL(name, expected).href);
    expect(notice.ok()).toBe(true);
    expect((await notice.text()).length).toBeGreaterThan(100);
  }
  allowOfflineDownload = true;
  const offlineDownload = page.waitForEvent('download');
  await page.locator('#btn-download-app').click();
  const offline = await offlineDownload;
  const offlinePath = testInfo.outputPath('offline.html');
  copyFileSync(await offline.path(), offlinePath);
  expect(createHash('sha256').update(readFileSync(offlinePath)).digest('hex')).toBe(digest);
  const local = await page.context().newPage();
  await local.context().setOffline(true);
  await local.goto(pathToFileURL(offlinePath).href);
  await expect(local.locator('#app')).toBeVisible();
  await expect(local.locator('#btn-sidebar-open').locator('svg')).toHaveCount(1);
  await expect(local.locator('#btn-download-app')).toBeHidden();
  expect(await local.evaluate(() => typeof window.JSZip)).toBe('function');
  await local.close();
  expect(errors).toEqual([]);
  expect(external).toEqual([]);
});
