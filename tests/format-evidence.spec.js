import { test, expect } from '@playwright/test';
import { createHash } from 'node:crypto';
import JSZip from 'jszip';

const source = 'function sample(){return "test"}';
const url = new URL('../dist/local-folder-viewer.html', import.meta.url).href;

async function load(page) {
  await page.context().setOffline(true);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text) => {
          window.copied = text;
        },
      },
    });
  });
  const zip = new JSZip();
  zip.file('a.js', source);
  zip.file('b.tsx', 'const x = <b>Hello</b>;\n');
  zip.file('c.js', 'const x = ;');
  await page.goto(url);
  await page.locator('#zip-input').setInputFiles({
    name: 'evidence.zip',
    mimeType: 'application/zip',
    buffer: await zip.generateAsync({ type: 'nodebuffer' }),
  });
  const panel = page.locator('.tab-panel:not(.is-inactive)');
  const settings = panel.locator('.tab-format');
  const format = panel.getByRole('button', { name: '整形', exact: true });
  const copy = async () => {
    await page.evaluate(() => {
      window.copied = '';
    });
    await settings.getByRole('button', { name: '検証証跡をJSONでコピー' }).click();
    return page.evaluate(() => JSON.parse(window.copied));
  };
  return { panel, settings, format, copy };
}

test('returning focus after Lint keeps the formatter disclosure clickable', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const { panel, settings } = await load(page);
  const lint = panel.getByRole('button', { name: 'Lint', exact: true });
  await lint.click();
  await expect(page.locator('#lint-copy')).toBeEnabled();
  await page.locator('#lint-close').click();
  await expect(lint).toBeFocused();
  const summary = settings.locator('summary');
  expect(
    await summary.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    }),
  ).toBe(true);
  await summary.click();
  await expect(settings.getByLabel('インデント')).toBeVisible();
});

test('offline settings affect only this tab; approved candidate and evidence agree', async ({ page }) => {
  const { panel, settings, format, copy } = await load(page);
  await settings.locator('summary').click();
  expect((await copy()).format).toEqual({ freshness: 'NOT RUN', currentStatus: 'NOT RUN' });
  await settings.getByLabel('インデント').selectOption('4');
  await settings.getByLabel('折り返しの目安').selectOption('80');
  await format.click();
  const download = page.locator('#replacement-download');
  await expect(page.locator('#replacement-approved')).toBeEnabled();
  await expect(download).toBeDisabled();
  await page.locator('#replacement-approved').check();
  const [file] = await Promise.all([page.waitForEvent('download'), download.click()]);
  const chunks = [];
  for await (const chunk of await file.createReadStream()) chunks.push(chunk);
  expect(Buffer.concat(chunks).toString('utf8')).toBe("function sample() {\n    return 'test';\n}\n");
  await page.locator('#replacement-cancel').click();
  const evidence = await copy();
  expect(evidence.format).toMatchObject({
    freshness: 'CURRENT',
    currentStatus: 'FAIL',
    result: {
      formatted: false,
      engine: expect.stringMatching(/^Prettier \d+\./),
      parser: 'babel',
      contentHash: createHash('sha256').update(source).digest('hex'),
      options: { tabWidth: 4, printWidth: 80 },
    },
  });
  expect(JSON.stringify(evidence)).not.toContain('function sample');
  await settings.getByLabel('インデント').selectOption('2');
  expect((await copy()).format).toMatchObject({
    freshness: 'STALE',
    currentStatus: 'NOT RUN',
    result: { options: { tabWidth: 4 } },
  });
  await page.locator('#file-tree').getByText('b.tsx', { exact: true }).click();
  await expect(panel).toHaveAttribute('data-file-path', 'b.tsx');
  await settings.locator('summary').click();
  await expect(settings.getByLabel('折り返しの目安')).toHaveValue('110');
  await format.click();
  await expect(settings.locator('summary')).toContainText('整形済み');
  await expect(page.locator('#replacement-dialog')).toBeHidden();
  expect((await copy()).format).toMatchObject({ currentStatus: 'PASS', result: { formatted: true } });
  await panel.getByRole('button', { name: '編集', exact: true }).click();
  await panel.locator('textarea.editor-textarea').fill('const x = <b>Edit</b>;');
  expect((await copy()).format).toMatchObject({ freshness: 'STALE', currentStatus: 'NOT RUN' });
});

test('changed settings discard pending format; syntax changes and failures cannot report a current pass', async ({
  page,
}) => {
  const { panel, settings, format, copy } = await load(page);
  await settings.locator('summary').click();
  await panel.evaluate((el) => {
    el.querySelector('[aria-label="整形"]').click();
    const choice = el.querySelector('.tab-format select');
    choice.value = '4';
    choice.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect(format).toBeEnabled();
  await expect(page.locator('#replacement-dialog')).toBeHidden();
  expect((await copy()).format.freshness).toBe('NOT RUN');
  await format.click();
  await page.locator('#replacement-approved').check();
  const download = page.locator('#replacement-download');
  await expect(download).toBeEnabled();
  // Simulate a queued setting change arriving after the review was approved.
  await settings
    .locator('select')
    .first()
    .evaluate((choice) => {
      choice.value = '2';
      choice.dispatchEvent(new Event('change', { bubbles: true }));
    });
  await download.click();
  await expect(download).toBeDisabled();
  await page.locator('#replacement-cancel').click();
  await format.click();
  await expect(page.locator('#replacement-approved')).toBeEnabled();
  await page.locator('#replacement-cancel').click();
  await panel.getByRole('button', { name: '構文検査', exact: true }).click();
  await page.locator('#syntax-edition').selectOption('2022');
  await page.locator('#syntax-close').click();
  expect((await copy()).format).toMatchObject({ freshness: 'STALE', currentStatus: 'NOT RUN' });
  await page.locator('#file-tree').getByText('c.js', { exact: true }).click();
  await expect(panel).toHaveAttribute('data-file-path', 'c.js');
  await format.click();
  await expect(settings.locator('summary')).toContainText('整形できませんでした');
  await settings.locator('summary').click();
  expect((await copy()).format).toMatchObject({ currentStatus: 'ERROR', result: { formatted: null } });
  await expect(page.locator('#replacement-dialog')).toBeHidden();
});
