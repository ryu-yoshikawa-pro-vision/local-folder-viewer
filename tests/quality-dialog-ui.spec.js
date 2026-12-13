import { test, expect } from '@playwright/test';
import JSZip from 'jszip';

async function load(page, source = "import './missing.js';\n".repeat(40) + 'let value = missing;') {
  const zip = new JSZip();
  zip.file('a.js', source);
  for (let i = 0; i < 20; i++) zip.file('f' + i + '.json', '{}');
  await page.context().setOffline(true);
  await page.goto(new URL('../dist/local-folder-viewer.html', import.meta.url).href);
  await page.locator('#zip-input').setInputFiles({
    name: 'review.zip',
    mimeType: 'application/zip',
    buffer: await zip.generateAsync({ type: 'nodebuffer' }),
  });
  await expect(
    page.locator('.tab-panel:not(.is-inactive)').getByRole('button', { name: 'Lint', exact: true }),
  ).toBeVisible();
}

for (const [width, height] of [
  [320, 700],
  [768, 420],
  [568, 320],
]) {
  test.describe('quality dialogs at ' + width + 'x' + height, () => {
    test.use({ viewport: { width, height }, hasTouch: true, isMobile: true });
    test('actions remain reachable while scrolling the report', async ({ page }) => {
      await load(page);
      for (const [name, selector] of [
        ['構文検査', 'syntax'],
        ['Lint', 'lint'],
        ['参照検査', 'reference'],
        ['一括検証', 'workspace-quality'],
      ]) {
        if (selector === 'workspace-quality') {
          await page.locator('#btn-mobile-menu').tap();
          if (height <= 420) {
            const sidebar = page.locator('.sidebar');
            await expect(sidebar).toHaveCSS('overflow-y', 'auto');
            await sidebar.evaluate((el) => {
              el.scrollTop = el.scrollHeight;
            });
            await expect(page.locator('#file-tree')).toBeInViewport({ ratio: 0.9 });
          }
        }
        await page.getByRole('button', { name, exact: true }).tap();
        const dialog = page.locator('#' + selector + '-dialog');
        if (selector === 'workspace-quality') await page.locator('#workspace-quality-start').tap();
        await expect(page.locator('#' + selector + '-copy')).toBeEnabled();
        const actions = dialog.locator('.replacement-controls button');
        const visible = () =>
          actions.evaluateAll((buttons) =>
            buttons.every((button) => {
              const r = button.getBoundingClientRect();
              const center = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
              return (
                r.x >= 0 &&
                r.right <= innerWidth &&
                r.y >= 0 &&
                r.bottom <= innerHeight &&
                r.height >= 44 &&
                button.contains(center)
              );
            }),
          );
        expect(await visible(), name).toBe(true);
        expect(
          await dialog.evaluate(
            (el) => el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth,
          ),
        ).toBe(true);
        const body = dialog.locator('.quality-body');
        await dialog.locator('pre').press('End');
        await expect.poll(() => body.evaluate((el) => el.scrollTop > 0 && el.clientHeight >= 44)).toBe(true);
        expect(await visible(), name + ' after scroll').toBe(true);
        await page.locator('#' + selector + '-close').tap();
        await expect(dialog).toBeHidden();
      }
    });
  });
}

test('JSON copy feedback leaves the text button and accessible name intact on success, failure and reopen', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (value) => {
          if (window.denyCopy) throw new Error('Denied');
          window.jsonEvidence = JSON.parse(value);
        },
      },
    });
    document.execCommand = () => false;
  });
  await load(page);
  for (const [name, selector] of [
    ['構文検査', 'syntax'],
    ['Lint', 'lint'],
    ['参照検査', 'reference'],
    ['一括検証', 'workspace-quality'],
  ]) {
    const trigger = page.getByRole('button', { name, exact: true });
    const dialog = page.locator('#' + selector + '-dialog');
    const copy = dialog.getByRole('button', { name: 'JSONをコピー' });
    for (const deny of [false, true]) {
      await page.evaluate((fail) => {
        window.denyCopy = fail;
        window.jsonEvidence = null;
      }, deny);
      await trigger.click();
      if (selector === 'workspace-quality') {
        await page.locator('#workspace-quality-start').click();
        await expect(page.locator('#workspace-quality-close')).toBeFocused();
      }
      await expect(copy).toBeEnabled();
      await expect(copy).toHaveAccessibleName('JSONをコピー');
      await expect(dialog.locator('.quality-feedback')).toBeEmpty();
      await copy.focus();
      await page.keyboard.press('Enter');
      await expect(dialog.locator('.quality-feedback')).toHaveText(
        deny ? 'コピーできませんでした。' : 'コピーしました。',
      );
      await expect(copy).toBeFocused();
      await expect(copy).toHaveText('JSONをコピー');
      await expect(copy).toHaveAccessibleName('JSONをコピー');
      expect(await page.evaluate(() => Boolean(window.jsonEvidence))).toBe(!deny);
      await page.keyboard.press('Escape');
      await expect(trigger).toBeFocused();
    }
  }
});

test('Tab skips a scrollable Lint report only while its tab is inactive', async ({ page }) => {
  await load(page, 'missing();\n'.repeat(80));
  await page.getByRole('button', { name: 'Lint', exact: true }).press('Enter');
  await expect(page.locator('#lint-copy')).toBeEnabled();
  await page.keyboard.press('Escape');
  const report = page.locator('.tab-lint pre');
  const summary = page.locator('.tab-lint summary');
  await summary.press('Enter');
  expect(await report.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  const tree = page.locator('#file-tree');
  await tree.getByText('f0.json', { exact: true }).click();
  const active = page.locator('.tab-panel:not(.is-inactive)');
  await expect(active).toHaveAttribute('data-file-path', 'f0.json');
  await page.locator('#btn-close-all-tabs').press('Tab');
  await expect(active.locator('.file-header :focus')).toHaveCount(1);
  await tree.getByText('a.js', { exact: true }).click();
  await expect(active).toHaveAttribute('data-file-path', 'a.js');
  await summary.press('Tab');
  await expect(report).toBeFocused();
});
