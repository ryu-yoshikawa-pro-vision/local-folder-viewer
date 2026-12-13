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
    await expect(control).toHaveAttribute('data-tooltip', new RegExp(label));
    await expect(control.locator('svg[aria-hidden="true"]')).toHaveCount(1);
    await expect(control.locator('.action-label')).toBeHidden();
  }
  const tooltip = page.locator('#action-tooltip');
  async function expectNearFolderAction(id) {
    await expect
      .poll(() =>
        page.locator('#' + id).evaluate((el) => {
          const anchor = el.getBoundingClientRect();
          const tip = document.getElementById('action-tooltip').getBoundingClientRect();
          return (
            tip.width > 0 &&
            tip.top <= anchor.bottom + 5 &&
            tip.left >= 0 &&
            tip.right <= innerWidth &&
            tip.bottom <= innerHeight &&
            [...el.closest('.sidebar-header').querySelectorAll('button, a, input, [tabindex="0"]')].every(
              (control) => {
                const rect = control.getBoundingClientRect();
                return (
                  !rect.width ||
                  !rect.height ||
                  tip.right <= rect.left ||
                  tip.left >= rect.right ||
                  tip.bottom <= rect.top ||
                  tip.top >= rect.bottom
                );
              },
            )
          );
        }),
      )
      .toBe(true);
  }
  await page.locator('#btn-sidebar-open').hover();
  await expect(tooltip).toHaveText('フォルダを開く');
  await expect(tooltip).toBeVisible();
  await expectNearFolderAction('btn-sidebar-open');
  await tooltip.hover();
  await expect(tooltip).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(tooltip).toBeHidden();
  const refresh = page.locator('#btn-refresh-workspace');
  await expect(refresh).toBeDisabled();
  const disabledWrapper = refresh.locator('..');
  await disabledWrapper.hover();
  await expect(tooltip).toContainText('先にフォルダを開いて');
  await expectNearFolderAction('btn-refresh-workspace');
  await disabledWrapper.focus();
  await expect(disabledWrapper).toBeFocused();
  await expect(tooltip).toBeVisible();
  await expectNearFolderAction('btn-refresh-workspace');
  await page.locator('#btn-sidebar-zip').focus();
  await expect(tooltip).toHaveText('ZIPを開く');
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
  zip.file('demo/app.js', 'const value = ;');
  zip.file('demo/format.js', 'const x={a:1}');
  await page.locator('#zip-input').setInputFiles({
    name: 'demo.zip',
    mimeType: 'application/zip',
    buffer: await zip.generateAsync({ type: 'nodebuffer' }),
  });
  await expect(page.locator('.md-body h1')).toHaveText('Sample');
  await expect(refresh).toHaveAttribute('data-tooltip', /ZIPは再選択/);
  await expect(page.locator('.md-body strong')).toHaveText('bold');
  await expect(
    page.locator('.tab-panel:not(.is-inactive)').getByRole('button', { name: '構文検査', exact: true }),
  ).toBeDisabled();
  await page.getByRole('button', { name: 'format.js', exact: true }).click();
  await page
    .locator('.tab-panel[data-file-path="demo/format.js"]:not(.is-inactive)')
    .getByRole('button', { name: 'Lint', exact: true })
    .click();
  await expect(page.locator('#lint-state')).toHaveText('WARNING');
  await expect(page.locator('#lint-report')).toContainText('no-unused-vars');
  await expect(page.locator('#lint-report')).toContainText(/SHA-256.*[a-f0-9]{64}/);
  await page.locator('#lint-close').click();
  await page
    .locator('.tab-panel[data-file-path="demo/format.js"]:not(.is-inactive)')
    .getByRole('button', { name: '整形', exact: true })
    .click();
  await expect(page.locator('#replacement-approved')).toBeEnabled();
  await expect(page.locator('#replacement-output')).toContainText('const·x·=·{·a:·1·};');
  await expect(page.locator('#replacement-save')).toBeDisabled();
  await page.locator('#replacement-approved').check();
  const formatDownload = page.waitForEvent('download');
  await page.locator('#replacement-download').click();
  expect(readFileSync(await (await formatDownload).path(), 'utf8')).toBe('const x = { a: 1 };\n');
  await page.locator('#replacement-cancel').click();
  await page.getByRole('button', { name: 'app.js', exact: true }).click();
  const jsPanel = page.locator('.tab-panel[data-file-path="demo/app.js"]:not(.is-inactive)');
  const syntaxButton = jsPanel.getByRole('button', { name: '構文検査', exact: true });
  await syntaxButton.click();
  await expect(page.locator('#syntax-report')).toContainText('FAIL');
  const duration = await page.locator('#syntax-report').textContent();
  expect(Number(/解析時間: (\d+) ms/.exec(duration)[1])).toBeLessThan(250);
  await expect(page.locator('#syntax-report')).toContainText(/SHA-256.*[a-f0-9]{64}/);
  await page.locator('#syntax-close').click();
  await expect(syntaxButton).toBeFocused();
  await jsPanel.getByRole('button', { name: '編集', exact: true }).click();
  await jsPanel.locator('textarea.editor-textarea').fill('export const value = 1;');
  await syntaxButton.click();
  await expect(page.locator('#syntax-state')).toHaveText('WARNING');
  await page.locator('#syntax-mode').selectOption('module');
  await expect(page.locator('#syntax-state')).toHaveText('PASS');
  await expect(page.locator('#syntax-report')).toContainText('未保存の下書き');
  await expect(page.locator('#syntax-report')).toContainText('元の解析結果を再利用');
  await expect(page.locator('#syntax-json')).toBeEnabled();
  await page.locator('#syntax-close').click();
  await expect(jsPanel.locator('.tab-syntax summary')).toContainText('PASS');
  await jsPanel.locator('textarea.editor-textarea').fill('const x = ;');
  await expect(jsPanel.locator('.tab-syntax summary')).toContainText('STALE');
  const longLine = 'const x = ' + ' '.repeat(2000) + ';';
  const editor = jsPanel.locator('textarea.editor-textarea');
  await editor.fill(longLine);
  await syntaxButton.click();
  await expect(page.locator('#syntax-mode')).toHaveValue('module');
  await expect(page.locator('#syntax-state')).toHaveText('FAIL');
  await page.locator('#syntax-jump').click();
  expect(await editor.evaluate((el) => el.selectionStart)).toBe(longLine.length - 1);
  expect(await editor.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
  await jsPanel.getByRole('button', { name: '破棄', exact: true }).click();
  await page.locator('#btn-confirm-proceed').click();
  await jsPanel.getByRole('button', { name: '閲覧に戻る', exact: true }).click();
  await expect(page.locator('#syntax-dialog')).toBeHidden();
  await page.getByRole('button', { name: 'data.csv', exact: true }).click();
  await expect(page.locator('.csv-table tbody tr')).toHaveCount(1);
  const header = page.locator('.tab-panel:not(.is-inactive) .file-header');
  const edit = header.getByRole('button', { name: '編集', exact: true });
  const copy = header.getByRole('button', { name: 'コピー', exact: true });
  await expect(edit).toHaveAttribute('data-tooltip', '編集モードに切り替え (Ctrl+E)');
  await expect(edit.locator('svg')).toHaveCount(1);
  await expect(copy).toHaveAttribute('data-tooltip', 'コピー');
  await expect(copy.locator('svg')).toHaveCount(1);
  await expect(edit.locator('.action-label')).toBeHidden();
  await expect(copy.locator('.action-label')).toBeHidden();
  await header.getByRole('button', { name: 'ファイルを取り込む', exact: true }).click();
  await page.locator('#replacement-input').setInputFiles({
    name: 'data.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('h\nreplacement\n'),
  });
  await expect(page.locator('#replacement-output')).toContainText('replacement');
  await expect(page.locator('#replacement-status')).toContainText('PASS');
  await expect(page.locator('#replacement-validation')).toContainText(/SHA-256.*[a-f0-9]{64}/);
  const reviewDialog = page.locator('#replacement-dialog');
  const settings = page.locator('#replacement-settings');
  await expect(settings.locator('summary')).toBeVisible();
  await expect(page.locator('#replacement-unified')).toBeHidden();
  await expect(page.locator('#replacement-target')).toBeVisible();
  await expect(page.locator('#replacement-source')).toHaveText('data.csv');
  await settings.locator('summary').click();
  await expect(page.locator('#replacement-unified')).toBeVisible();
  await settings.locator('summary').click();
  await expect(page.locator('#replacement-unified')).toBeHidden();
  await page.locator('#replacement-mode').selectOption('scroll');
  await expect(page.locator('#replacement-pagination')).toBeHidden();
  await expect(page.locator('#replacement-output')).toContainText('replacement');
  await page.locator('#replacement-mode').selectOption('page');
  await expect(page.locator('#replacement-pagination')).toBeVisible();
  expect(await reviewDialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await expect(page.locator('#replacement-save')).toBeDisabled();
  await page.locator('#replacement-approved').check();
  await expect(page.locator('#replacement-save')).toBeDisabled();
  const replacementDownload = page.waitForEvent('download');
  await page.locator('#replacement-download').click();
  const replacementFile = await replacementDownload;
  expect(replacementFile.suggestedFilename()).toBe('data.replacement.csv');
  expect(readFileSync(await replacementFile.path(), 'utf8')).toBe('h\nreplacement\n');
  await page.locator('#replacement-cancel').click();
  await expect(page.locator('#replacement-dialog')).toBeHidden();
  await expect(page.locator('.tab-panel:not(.is-inactive) .csv-table tbody tr')).not.toContainText(
    'replacement',
  );
  await edit.focus();
  await expect(edit).toBeFocused();
  await expect(tooltip).toHaveText('編集モードに切り替え (Ctrl+E)');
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
  await page.locator('#btn-close-all-tabs').click();
  const confirm = page.locator('#confirm-bar');
  await expect(confirm).toBeVisible();
  await header.getByRole('button', { name: '閲覧に戻る', exact: true }).hover();
  await expect(tooltip).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(tooltip).toBeHidden();
  await expect(confirm).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(confirm).toBeHidden();
  await expect(header.locator('.dirty-pill')).toHaveText('未保存');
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
  await local.locator('#zip-input').setInputFiles({
    name: 'demo.zip',
    mimeType: 'application/zip',
    buffer: await zip.generateAsync({ type: 'nodebuffer' }),
  });
  await expect(local.locator('.md-body h1')).toHaveText('Sample');
  await local.getByRole('button', { name: 'format.js', exact: true }).click();
  await local
    .locator('.tab-panel[data-file-path="demo/format.js"]:not(.is-inactive)')
    .getByRole('button', { name: 'Lint', exact: true })
    .click();
  await expect(local.locator('#lint-state')).toHaveText('WARNING');
  await expect(local.locator('#lint-report')).toContainText('no-unused-vars');
  await local.locator('#lint-close').click();
  await local
    .locator('.tab-panel[data-file-path="demo/format.js"]:not(.is-inactive)')
    .getByRole('button', { name: '整形', exact: true })
    .click();
  await expect(local.locator('#replacement-approved')).toBeEnabled();
  await local.locator('#replacement-approved').check();
  const offlineFormat = local.waitForEvent('download');
  await local.locator('#replacement-download').click();
  expect(readFileSync(await (await offlineFormat).path(), 'utf8')).toBe('const x = { a: 1 };\n');
  await local.locator('#replacement-cancel').click();
  await local.getByRole('button', { name: 'app.js', exact: true }).click();
  await local
    .locator('.tab-panel[data-file-path="demo/app.js"]:not(.is-inactive)')
    .getByRole('button', { name: '構文検査', exact: true })
    .click();
  await expect(local.locator('#syntax-state')).toHaveText('FAIL');
  await local.locator('#syntax-close').click();
  await local.locator('#tab-strip').getByRole('button', { name: 'README.md', exact: true }).click();
  await local
    .locator('.tab-panel:not(.is-inactive)')
    .getByRole('button', { name: 'ファイルを取り込む', exact: true })
    .click();
  await local.locator('#replacement-input').setInputFiles({
    name: 'README.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('# Offline changed\n'),
  });
  await expect(local.locator('#replacement-output')).toContainText('Offline·changed');
  await local.locator('#replacement-approved').check();
  const localDownload = local.waitForEvent('download');
  await local.locator('#replacement-download').click();
  expect(readFileSync(await (await localDownload).path(), 'utf8')).toBe('# Offline changed\n');
  await local.close();
  expect(errors).toEqual([]);
  expect(external).toEqual([]);
});

test.describe('touch controls', () => {
  test.use({ viewport: { width: 360, height: 800 }, hasTouch: true, isMobile: true });

  test('action labels remain visible without hover @public', async ({ page }) => {
    await page.goto(url);
    await expect(page.locator('#btn-mobile-menu .action-label')).toBeVisible();
    await page.locator('#btn-mobile-menu').tap();
    await expect(page.locator('#btn-sidebar-open .action-label')).toBeVisible();
    await expect(page.locator('#btn-sidebar-zip .action-label')).toBeVisible();
    await expect(page.locator('#btn-refresh-workspace .action-label')).toBeVisible();
    const disabled = page.locator('#btn-refresh-workspace').locator('..');
    await disabled.tap();
    const tooltip = page.locator('#action-tooltip');
    await expect(tooltip).toBeVisible();
    await expect(tooltip).toContainText('先にフォルダを開いて');
    const actions = page.locator('.sidebar-actions');
    expect(await actions.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect(
      await actions.evaluate((el) => {
        const tip = document.getElementById('action-tooltip').getBoundingClientRect();
        return [...el.querySelectorAll('button, a')].every((button) => {
          const rect = button.getBoundingClientRect();
          return (
            !rect.width ||
            tip.right <= rect.left ||
            tip.left >= rect.right ||
            tip.bottom <= rect.top ||
            tip.top >= rect.bottom
          );
        });
      }),
    ).toBe(true);
    await page.keyboard.press('Escape');
    await expect(tooltip).toBeHidden();
    await expect(page.locator('#sidebar')).toHaveClass(/is-open/);
    await page.keyboard.press('Escape');
    await expect(page.locator('#sidebar')).not.toHaveClass(/is-open/);
    const zip = new JSZip();
    zip.file('demo/README.md', '# Sample');
    zip.file('demo/data.csv', 'h\n1');
    await page.locator('#zip-input').setInputFiles({
      name: 'demo.zip',
      mimeType: 'application/zip',
      buffer: await zip.generateAsync({ type: 'nodebuffer' }),
    });
    await expect(page.locator('.md-body h1')).toHaveText('Sample');
    await page.locator('#btn-mobile-menu').tap();
    await page.getByRole('button', { name: 'data.csv', exact: true }).tap();
    // The previous tab remains mounted while CSV loading completes.
    const panel = page.locator('.tab-panel[data-file-path="demo/data.csv"]:not(.is-inactive)');
    await expect(panel.locator('.csv-table')).toBeVisible();
    await expect(page.locator('#sidebar')).not.toHaveClass(/is-open/);
    const header = panel.locator('.file-header');
    await header.getByRole('button', { name: '構文検査', exact: true }).tap();
    await expect(page.locator('#syntax-state')).toHaveText('PASS');
    expect(await page.locator('#syntax-dialog').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
    await page.locator('#syntax-close').tap();
    await header.getByRole('button', { name: 'ファイルを取り込む', exact: true }).tap();
    const candidateName = '修正後のファイル'.repeat(8) + '.csv';
    await page.locator('#replacement-input').setInputFiles({
      name: candidateName,
      mimeType: 'text/csv',
      buffer: Buffer.from('h\n2'),
    });
    await expect(page.locator('#replacement-source')).toHaveText(candidateName);
    await expect(page.locator('#replacement-warnings')).toContainText('ファイル名');
    await expect(page.locator('#replacement-output')).toContainText('2');
    await page.locator('#replacement-mode').selectOption('scroll');
    await expect(page.locator('#replacement-pagination')).toBeHidden();
    await expect(page.locator('#replacement-output')).toContainText('2');
    await page.locator('#replacement-mode').selectOption('page');
    const reviewDialog = page.locator('#replacement-dialog');
    expect(await reviewDialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    const settings = page.locator('#replacement-settings');
    await settings.locator('summary').tap();
    await expect(page.locator('#replacement-unified')).toBeChecked();
    await settings.locator('summary').tap();
    await expect(page.locator('#replacement-unified')).toBeHidden();
    await page.locator('#replacement-approved').check();
    await expect(page.locator('#replacement-save')).toBeDisabled();
    await page.locator('#replacement-cancel').tap();
    await expect(reviewDialog).toBeHidden();
    await header.getByRole('button', { name: '編集', exact: true }).tap();
    await page.locator('textarea.editor-textarea:visible').fill('h\n2');
    await expect(header.locator('.dirty-pill')).toHaveText('未保存');
    await expect(header.getByRole('button', { name: '保存', exact: true })).toBeDisabled();
    const download = page.waitForEvent('download');
    await header.getByRole('button', { name: 'ダウンロード', exact: true }).tap();
    expect(readFileSync(await (await download).path(), 'utf8')).toBe('h\n2');
    await header.getByRole('button', { name: '閲覧に戻る', exact: true }).tap();
    await expect(header.getByRole('button', { name: '編集', exact: true })).toBeVisible();
  });

  test('replacement evidence remains scrollable and resets on a narrow screen @public', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto(url);
    await page.evaluate(() => {
      const handle = {
        kind: 'file',
        name: 'sample.yaml',
        getFile: async () => new File(['a: 1\n'], 'sample.yaml'),
      };
      window.showDirectoryPicker = async () => ({
        name: 'root',
        async *entries() {
          yield [handle.name, handle];
        },
      });
    });
    await page.locator('#btn-mobile-open').tap();
    const header = page.locator('.tab-panel:not(.is-inactive) .file-header');
    await expect(header).toContainText('sample.yaml');
    const importFile = header.getByRole('button', { name: 'ファイルを取り込む', exact: true });
    await importFile.tap();
    const text = Array.from({ length: 22 }, (_, i) => `key${i}: 1\nkey${i}: 2\n`).join('');
    await page.locator('#replacement-input').setInputFiles({
      name: 'sample.yaml',
      mimeType: 'text/yaml',
      buffer: Buffer.from(text),
    });
    await expect(page.locator('#replacement-status')).toContainText('構文検査: FAIL');
    const details = page.locator('#replacement-evidence');
    const report = page.locator('#replacement-validation');
    await details.locator('summary').tap();
    await expect(report).toBeVisible();
    const size = await report.evaluate((el) => ({ height: el.clientHeight, full: el.scrollHeight }));
    expect(size.height).toBeLessThanOrEqual(240);
    expect(size.full).toBeGreaterThan(size.height);
    await details.locator('summary').focus();
    await page.keyboard.press('Tab');
    await expect(report).toBeFocused();
    const dialog = page.locator('#replacement-dialog');
    await page.locator('#replacement-cancel').tap();
    await expect(dialog).toBeHidden();
    await importFile.tap();
    await expect(report).toBeHidden();
    await expect(details).not.toHaveAttribute('open', '');
    await expect(page.locator('#replacement-approved')).not.toBeChecked();
  });

  test('touch folder editing and saving @public', async ({ page }) => {
    await page.goto(url);
    await page.evaluate(() => {
      let bytes = new TextEncoder().encode('old');
      const handle = {
        kind: 'file',
        name: 'note.txt',
        getFile: async () => new File([bytes], 'note.txt'),
        queryPermission: async () => 'granted',
        requestPermission: async () => 'granted',
        createWritable: async () => {
          let staged;
          return {
            write: async (value) => {
              staged = value.slice();
            },
            close: async () => {
              bytes = staged;
            },
            abort: async () => {},
          };
        },
      };
      window.showDirectoryPicker = async () => ({
        name: 'root',
        async *entries() {
          yield [handle.name, handle];
        },
      });
    });
    await page.locator('#btn-mobile-open').tap();
    const header = page.locator('.tab-panel:not(.is-inactive) .file-header');
    await expect(header).toContainText('note.txt');
    await header.getByRole('button', { name: '編集', exact: true }).tap();
    await page.locator('textarea.editor-textarea:visible').fill('new');
    await expect(header.locator('.dirty-pill')).toHaveText('未保存');
    await header.getByRole('button', { name: '保存', exact: true }).tap();
    await expect(header.locator('.dirty-pill')).toHaveCount(0);
    expect(
      await page.evaluate(async () => {
        const dir = await window.showDirectoryPicker();
        for await (const [, handle] of dir.entries()) return (await handle.getFile()).text();
      }),
    ).toBe('new');
    await header.getByRole('button', { name: '閲覧に戻る', exact: true }).tap();
    await expect(page.locator('.tab-panel:not(.is-inactive) .rendered-wrap')).toContainText('new');
  });
});
