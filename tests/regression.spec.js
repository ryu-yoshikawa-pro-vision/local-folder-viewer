import { test, expect } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';

const cases = JSON.parse(readFileSync(new URL('./case-names.json', import.meta.url), 'utf8'));
const performanceCases = new Set([
  'large_workspace_tree',
  'performance_profile',
  'full_csv_performance',
  'memory_lifecycle',
  'nested_tree_expansion_yields',
  'aggregate_preview_performance',
  'replacement_performance',
  'syntax_validation_performance',
  'syntax_validation_lifecycle',
  'formatter_performance',
  'lint_performance',
]);
for (const name of cases) {
  const details = performanceCases.has(name) ? { tag: '@performance' } : {};
  test(name, details, async ({ page }, testInfo) => {
    const strict = testInfo.config.workers === 1;
    if (['memory_lifecycle', 'replacement_performance', 'replacement_near_tab_budget'].includes(name))
      test.setTimeout(120000);
    const errors = [],
      outgoing = [];
    if (['mobile_drawer_focus', 'replacement_review_copy_download'].includes(name))
      await page.setViewportSize({ width: 600, height: 800 });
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
    await page.evaluate((enabled) => {
      window.__lfvPerfStrict = enabled;
    }, strict);
    const cdp = [
      'performance_profile',
      'memory_lifecycle',
      'replacement_performance',
      'syntax_validation_performance',
      'syntax_validation_lifecycle',
      'formatter_performance',
      'lint_performance',
    ].includes(name)
      ? await page.context().newCDPSession(page)
      : null;
    let initialNodes;
    let firstReviewHeap;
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
      const connectedElements = await page.evaluate(() => document.querySelectorAll('*').length);
      if (label === 'before') initialNodes = values.Nodes;
      else if (['memory_lifecycle', 'replacement_performance'].includes(name) && strict) {
        // GC'd native node count may vary slightly with Chromium internals; catch substantial retained previews.
        expect(values.Nodes - initialNodes).toBeLessThan(500);
      }
      if (
        [
          'replacement_performance',
          'syntax_validation_performance',
          'syntax_validation_lifecycle',
          'formatter_performance',
          'lint_performance',
        ].includes(name) &&
        strict
      ) {
        if (label === 'after') firstReviewHeap = values.JSHeapUsedSize;
        else if (label.startsWith('after-repeat-'))
          expect(values.JSHeapUsedSize - firstReviewHeap).toBeLessThan(8 * 1024 * 1024);
      }
      console.log('LFV_PERF metrics=' + label + ' ' + JSON.stringify({ ...snapshot, connectedElements }));
    };
    if (cdp) await cdp.send('Performance.enable');
    if (name === 'replacement_performance') {
      await page.exposeFunction('__lfvReviewMetrics', async (label) => {
        const { metrics } = await cdp.send('Performance.getMetrics');
        const values = Object.fromEntries(metrics.map(({ name, value }) => [name, value]));
        console.log(
          'LFV_PERF replacement-heap=' + label + ' bytes=' + values.JSHeapUsedSize + ' nodes=' + values.Nodes,
        );
      });
    }
    const csvCdp = name === 'full_csv_performance' ? await page.context().newCDPSession(page) : null;
    if (csvCdp) {
      await csvCdp.send('Performance.enable');
      let previous;
      await page.exposeFunction('__lfvPerfMetrics', async (label) => {
        const { metrics } = await csvCdp.send('Performance.getMetrics');
        const values = Object.fromEntries(metrics.map(({ name, value }) => [name, value]));
        const fields = ['ScriptDuration', 'LayoutDuration', 'RecalcStyleDuration', 'TaskDuration'];
        if (previous) {
          const delta = Object.fromEntries(
            fields.map((field) => [field, Math.round((values[field] - previous[field]) * 1000)]),
          );
          console.log('LFV_PERF full-csv-cdp=' + label + ' ' + JSON.stringify(delta));
        }
        previous = values;
      });
    }
    await logMemory('before');
    const runCase = () =>
      page.evaluate(async (caseName) => {
        if (typeof window.__lfvRegression?.[caseName] !== 'function')
          throw new Error(`Missing regression case: ${caseName}`);
        await window.__lfvRegression[caseName]();
      }, name);
    await runCase();
    if (name === 'inactive_table_width_and_focus') {
      // Leave the CSV inactive and check that its unique text is still exposed to Chromium AX.
      const ax = await page.context().newCDPSession(page);
      try {
        const { nodes } = await ax.send('Accessibility.getFullAXTree');
        expect(nodes.some((node) => !node.ignored && node.name?.value === 'CSV_SENTINEL_8472')).toBeTruthy();
      } finally {
        await ax.detach();
      }
    }
    if (name === 'inactive_scroll_focus') {
      await page.evaluate(() => window.__lfvFocusTest.sentinel.focus());
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => document.activeElement !== window.__lfvFocusTest.scroll)).toBeTruthy();
    }
    await logMemory('after');
    if (cdp) {
      const repeats = name === 'memory_lifecycle' && strict ? 8 : 3;
      for (let i = 2; i <= repeats; i++) {
        await runCase();
        await logMemory('after-repeat-' + i);
      }
      if (name === 'memory_lifecycle' && strict) {
        // Collect before the DOM inspector itself creates references to detached nodes.
        const chunks = [];
        const onChunk = ({ chunk }) => chunks.push(chunk);
        cdp.on('HeapProfiler.addHeapSnapshotChunk', onChunk);
        try {
          await cdp.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false });
          const path = testInfo.outputPath('after-lifecycle.heapsnapshot');
          writeFileSync(path, chunks.join(''));
          await testInfo.attach('after-lifecycle.heapsnapshot', { path, contentType: 'application/json' });
        } finally {
          cdp.off('HeapProfiler.addHeapSnapshotChunk', onChunk);
        }
        try {
          const { detachedNodes } = await cdp.send('DOM.getDetachedDomNodes');
          console.log(
            'LFV_PERF detached=' +
              JSON.stringify(
                detachedNodes.map(({ treeNode, retainedNodeIds }) => ({
                  name: treeNode.nodeName,
                  retained: retainedNodeIds.length,
                })),
              ),
          );
        } catch (error) {
          console.log('LFV_PERF detached-unavailable=' + error.message);
        }
      }
      await cdp.detach();
    }
    if (csvCdp) await csvCdp.detach();
    expect(errors).toEqual([]);
    // startup_csp intentionally attempts a blocked fetch; CSP must prevent a network request.
    expect(outgoing).toEqual([]);
  });
}
