import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';

const cases = JSON.parse(readFileSync(new URL('./case-names.json', import.meta.url), 'utf8'));
for (const name of cases) {
  test(name, async ({ page }) => {
    const errors = [],
      outgoing = [];
    if (name === 'mobile_drawer_focus') await page.setViewportSize({ width: 600, height: 800 });
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (message.text().startsWith('LFV_PERF ')) console.log(message.text());
    });
    await page.route('**/*', async (route) => {
      if (route.request().url() === 'http://127.0.0.1:4173/__test/' && route.request().isNavigationRequest())
        await route.continue();
      else {
        outgoing.push(route.request().url());
        await route.abort();
      }
    });
    await page.goto('/__test/');
    await expect(page.locator('#app')).toHaveAttribute('data-test-build', 'true');
    const cdp = name === 'performance_profile' ? await page.context().newCDPSession(page) : null;
    const logMemory = async (label) => {
      if (!cdp) return;
      await cdp.send('HeapProfiler.collectGarbage');
      const { metrics } = await cdp.send('Performance.getMetrics');
      const values = Object.fromEntries(metrics.map(({ name, value }) => [name, value]));
      const names = [
        'JSHeapUsedSize',
        'JSHeapTotalSize',
        'Nodes',
        'Documents',
        'Frames',
        'LayoutCount',
        'RecalcStyleCount',
        'ScriptDuration',
        'TaskDuration',
        'LayoutDuration',
        'RecalcStyleDuration',
      ];
      const snapshot = Object.fromEntries(
        names.filter((name) => values[name] !== undefined).map((name) => [name, values[name]]),
      );
      console.log('LFV_PERF metrics=' + label + ' ' + JSON.stringify(snapshot));
    };
    if (cdp) await cdp.send('Performance.enable');
    await logMemory('before');
    const runCase = () =>
      page.evaluate(async (caseName) => {
        if (typeof window.__lfvRegression?.[caseName] !== 'function')
          throw new Error(`Missing regression case: ${caseName}`);
        await window.__lfvRegression[caseName]();
      }, name);
    await runCase();
    if (name === 'inactive_scroll_focus') {
      await page.evaluate(() => window.__lfvFocusTest.sentinel.focus());
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => document.activeElement !== window.__lfvFocusTest.scroll)).toBeTruthy();
    }
    await logMemory('after');
    if (cdp) {
      await runCase();
      await logMemory('after-repeat');
      await cdp.detach();
    }
    expect(errors).toEqual([]);
    // startup_csp intentionally attempts a blocked fetch; CSP must prevent a network request.
    expect(outgoing).toEqual([]);
  });
}
