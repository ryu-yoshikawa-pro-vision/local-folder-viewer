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
    await page.evaluate(async (caseName) => {
      if (typeof window.__lfvRegression?.[caseName] !== 'function')
        throw new Error(`Missing regression case: ${caseName}`);
      await window.__lfvRegression[caseName]();
    }, name);
    expect(errors).toEqual([]);
    // startup_csp intentionally attempts a blocked fetch; CSP must prevent a network request.
    expect(outgoing).toEqual([]);
  });
}
