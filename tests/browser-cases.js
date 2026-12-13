import { parseDelimitedTable } from './delimited.js';
import { Linter as BrowserLinter } from 'eslint/universal';
import { replacementPatch } from './diff.js';
import { prepareReplacement } from './replacement-validation.js';
import { MAX_TABLE_CELLS, MAX_PREVIEW_ELEMENTS } from './constants.js';
// Test-only source appended to the application entry by build.mjs --test.
// Never import or include this file in the production bundle.

const t = {
  assert(v, m) {
    if (!v) throw Error(m);
  },
  bytes(s) {
    return new TextEncoder().encode(s);
  },
  text(b) {
    return new TextDecoder().decode(b);
  },
  gate() {
    let resolve;
    const promise = new Promise((r) => (resolve = r));
    return { promise, resolve };
  },
  async until(p) {
    for (let i = 0; i < 500; i++) {
      if (p()) return;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw Error('timeout');
  },
  entry(name, content, delay) {
    return {
      rawPath: 'root/' + name,
      size: t.bytes(content).byteLength,
      loadBytes: async () => {
        if (delay) await delay;
        return t.bytes(content);
      },
    };
  },
  file(initial, options = {}) {
    const state = {
      bytes: typeof initial === 'string' ? t.bytes(initial) : initial.slice(),
      reads: 0,
      opened: 0,
      writes: 0,
      closes: 0,
      aborts: 0,
    };
    const h = {
      kind: 'file',
      name: options.name || 'a.txt',
      queryPermission: async () => options.permission || 'granted',
      requestPermission: async () => options.permission || 'granted',
      getFile: async () => {
        state.reads++;
        return new File([state.bytes.slice()], h.name);
      },
      createWritable: async () => {
        state.opened++;
        let staged;
        return {
          write: async (b) => {
            state.writes++;
            staged = b.slice();
            if (options.onWrite) await options.onWrite(state);
            if (options.writeError) throw Error('write failed');
          },
          close: async () => {
            if (options.closeError) throw Error('close failed');
            state.closes++;
            state.bytes = staged;
          },
          abort: async () => {
            state.aborts++;
          },
        };
      },
    };
    return {
      state,
      h,
      options,
      entry: {
        rawPath: 'root/' + h.name,
        fileHandle: h,
        loadBytes: async () => readFileBytes(await h.getFile()),
      },
    };
  },
  async ws(entries, opts = {}) {
    return applyWorkspaceEntries(entries, 'root', opts);
  },
  async fillCsv(tab) {
    while (true) {
      const table = tab.renderedWrapEl.querySelector('table');
      const more = tab.renderedWrapEl.querySelector('.csv-more-bar button');
      if (!table || !more || more.disabled) return;
      const before = table.tBodies[0].rows.length;
      more.click();
      await t.until(
        () => tab.previewBudgetFallback || table.tBodies[0].rows.length > before || more.disabled,
      );
    }
  },
  edit(tab, value) {
    enterEditMode(tab);
    tab.textareaEl.value = value;
    tab.textareaEl.dispatchEvent(new Event('input'));
  },
  async confirm(value) {
    await t.until(() => !confirmBarEl.classList.contains('hidden'));
    resolveInlineConfirm(value);
  },
  notice() {
    return noticeTextEl.textContent;
  },
};

const regressionCases = {
  syntax_validation_lifecycle: async () => {
    const file = t.file('const x = 1;', { name: 'a.js' });
    await t.ws([file.entry, t.entry('b.js', 'const b = 2;')], { writable: true });
    await openFile('a.js');
    const tab = getActiveTab();
    const dialog = document.getElementById('syntax-dialog');
    const output = document.getElementById('syntax-report');
    const state = document.getElementById('syntax-state');
    const feedback = document.getElementById('syntax-feedback');
    const copy = document.getElementById('syntax-copy');
    const desc = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const gate = t.gate();
    let copyGate = gate;
    let copied = '';
    try {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (value) => {
            copied = value;
            await copyGate.promise;
          },
        },
      });
      showSyntaxReview(tab);
      await t.until(() => !copy.disabled);
      t.assert(state.textContent === 'PASS', 'valid source not passed');
      copy.click();
      await t.until(() => copied.includes('SHA-256'));
      t.assert(copied === output.textContent, 'clipboard does not match report');
      t.assert(!(await copyText('overlap', null)), 'concurrent ordinary copy was accepted');
      dialog.close();
      await t.until(() => !output.textContent);
      await openFile('b.js');
      showSyntaxReview(getActiveTab());
      await t.until(() => state.textContent === 'PASS');
      t.assert(copy.disabled, 'overlapping syntax copies allowed');
      gate.resolve();
      await t.until(() => !copy.disabled);
      t.assert(!feedback.textContent, 'stale clipboard feedback');
      document.getElementById('syntax-json').click();
      await t.until(() => copied.startsWith('{'));
      const json = JSON.parse(copied);
      t.assert(json.freshness === 'CURRENT' && json.currentStatus === 'PASS', 'JSON status incorrect');
      t.assert(json.result.contentHash.length === 64, 'JSON hash missing');
      await t.until(() => !copy.disabled);
      copyGate = t.gate();
      copy.click();
      await t.until(() => syntaxCopyPending);
      t.edit(getActiveTab(), 'const b = ;');
      t.assert(state.dataset.status === 'STALE', 'copy source was not invalidated');
      copyGate.resolve();
      await t.until(() => !syntaxCopyPending);
      t.assert(copy.disabled && document.getElementById('syntax-json').disabled, 'stale copy re-enabled');
      dialog.close();
      await t.until(() => !output.textContent);
    } finally {
      gate.resolve();
      copyGate.resolve();
      if (desc) Object.defineProperty(navigator, 'clipboard', desc);
      else delete navigator.clipboard;
      if (dialog.open) dialog.close();
    }
    await openFile('a.js');
    t.assert(
      tab.bodyEl.querySelector('.tab-syntax summary').textContent.includes('PASS'),
      'missing retained result',
    );
    // An explicit recheck must execute again even when the retained source is unchanged.
    const nowDescriptor = Object.getOwnPropertyDescriptor(performance, 'now');
    try {
      Object.defineProperty(performance, 'now', {
        configurable: true,
        value: () => {
          throw new Error('injected inspection failure');
        },
      });
      showSyntaxReview(tab, true);
      await t.until(() => state.dataset.status === 'ERROR');
      t.assert(syntaxRecords.get(tab).result.code === 'INSPECTION_ERROR', 'unexpected failure not recorded');
      t.assert(
        tab.bodyEl.querySelector('.tab-syntax summary').textContent.includes('ERROR'),
        'old PASS retained',
      );
      document.getElementById('syntax-close').click();
    } finally {
      if (nowDescriptor) Object.defineProperty(performance, 'now', nowDescriptor);
      else delete performance.now;
    }
    showSyntaxReview(tab);
    await t.until(() => state.textContent === 'PASS');
    document.getElementById('syntax-close').click();
    t.edit(tab, 'const x = ;');
    t.assert(
      tab.bodyEl.querySelector('.tab-syntax summary').textContent.includes('STALE'),
      'missing stale result',
    );
    showSyntaxReview(tab);
    await t.until(() => state.textContent === 'FAIL');
    document.getElementById('syntax-jump').click();
    t.assert(tab.textareaEl.selectionStart === 10, 'wrong diagnostic offset');
    t.edit(tab, 'const x = 1;');
    await exitEditMode(tab);
    showSyntaxReview(tab);
    await t.until(() => state.textContent === 'PASS');
    const edition = document.getElementById('syntax-edition');
    edition.value = '2022';
    edition.dispatchEvent(new Event('change'));
    await t.until(() => output.textContent.includes('ES2022'));
    document.getElementById('syntax-close').click();
    showSyntaxReview(tab);
    await t.until(() => state.textContent === 'PASS');
    t.assert(edition.value === '2022', 'grammar selection reset');
    document.getElementById('syntax-close').click();
    const review = document.getElementById('replacement-dialog');
    const input = document.getElementById('replacement-input');
    const approve = document.getElementById('replacement-approved');
    const save = document.getElementById('replacement-save');
    const load = async () => {
      openReplacementReview(tab);
      const data = new DataTransfer();
      data.items.add(new File(['const x = ;'], 'a.js'));
      input.files = data.files;
      input.dispatchEvent(new Event('change'));
      await t.until(() => !approve.disabled);
      t.assert(save.disabled && file.state.writes === 0, 'premature write');
      t.assert(document.getElementById('replacement-status').textContent.includes('FAIL'), 'missing FAIL');
      t.assert(
        document.getElementById('replacement-approval-label').textContent.includes('不合格'),
        'missing explicit approval',
      );
    };
    await load();
    document.getElementById('replacement-cancel').click();
    await t.until(() => !review.open && !document.getElementById('replacement-target').textContent);
    t.assert(file.state.writes === 0, 'cancel wrote source');
    const previous = syntaxRecords.get(tab);
    await load();
    file.options.writeError = true;
    approve.click();
    save.click();
    await t.until(() => !approve.checked && !approve.disabled);
    t.assert(
      syntaxRecords.get(tab) === previous && previous.result.status === 'PASS',
      'failed write transferred candidate evidence',
    );
    file.options.writeError = false;
    approve.click();
    t.assert(!save.disabled, 'intentional invalid fixture cannot be approved');
    save.click();
    await t.until(() => !review.open && !document.getElementById('replacement-target').textContent);
    t.assert(t.text(file.state.bytes) === 'const x = ;', 'approved bytes not saved');
    const record = syntaxRecords.get(tab);
    t.assert(
      !record.stale && record.result.status === 'FAIL' && record.result.edition === 2022,
      'candidate evidence not transferred',
    );
    t.assert(!tab.bodyEl.querySelector('.syntax-jump').disabled, 'jump disabled after save');
    t.edit(tab, 'const y = ;');
    showSyntaxReview(tab);
    await t.until(() => state.textContent === 'FAIL');
    document.getElementById('syntax-close').click();
    const saved = await saveTabToDisk(tab);
    t.assert(saved.ok && !syntaxRecords.get(tab).stale, 'ordinary save lost current evidence');
    t.assert(!tab.bodyEl.querySelector('.syntax-jump').disabled, 'jump disabled after ordinary save');
    await closeTab(tab.id);
    t.assert(
      tab.disposed && !syntaxRecords.has(tab) && !syntaxSettings.has(tab),
      'closed tab retained evidence',
    );

    // The clipboard invalidation scenario deliberately leaves b.js dirty.
    // Exercise the normal discard confirmation before the next GC sample/iteration.
    const remaining = [...openTabs];
    t.assert(
      remaining.length === 1 && remaining[0].path === 'b.js' && remaining[0].isDirty,
      'expected dirty clipboard test tab',
    );
    const closing = closeAllTabs();
    await t.confirm(true);
    await closing;
    t.assert(openTabs.length === 0 && activeTabId === null, 'test tabs were not closed');
    for (const closed of remaining) {
      t.assert(
        closed.disposed && !syntaxRecords.has(closed) && !syntaxSettings.has(closed),
        'closed tab retained evidence',
      );
    }
    t.assert(!document.querySelector('dialog[open]') && !syntaxSession, 'test dialog/session left open');
    t.assert(!clipboardBusy && !syntaxCopyPending, 'clipboard operation left pending');
    t.assert(
      !pendingConfirmResolver && confirmBarEl.classList.contains('hidden'),
      'discard confirmation left pending',
    );
  },
  syntax_validation_encoding: async () => {
    const bom = t.file(new Uint8Array([239, 187, 191, ...t.bytes('const x = 1;\r\n')]), {
      name: 'bom.js',
    });
    const sjis = t.file(new Uint8Array([47, 47, 0x82, 0xa0, 10]), { name: 'sjis.js' });
    await t.ws([bom.entry, sjis.entry], { writable: true });
    for (const [name, text, encoding] of [
      ['bom.js', 'const x = 1;\n', 'UTF-8'],
      ['sjis.js', '//あ\n', 'Shift_JIS（推定）'],
    ]) {
      await openFile(name);
      const tab = getActiveTab();
      showSyntaxReview(tab);
      await t.until(() => document.getElementById('syntax-state').textContent === 'PASS');
      const record = syntaxRecords.get(tab);
      t.assert(record.metadata.encoding === encoding, 'source encoding missing');
      const expected = await inspectSyntax(text, 'js');
      t.assert(record.result.contentHash === expected.contentHash, 'normalized hash mismatch');
      t.assert(record.metadata.newline === 'LFに正規化', 'normalization missing');
      document.getElementById('syntax-close').click();
    }
  },
  syntax_validation_performance: async () => {
    const inputs = [
      ['mjs', 'const values = [' + '1,'.repeat(100000) + '];', 'PASS'],
      ['js', 'const values = [' + '1,'.repeat(100000) + '];', 'PASS'],
      ['js', 'const values = [' + '1,'.repeat(100000) + ']; @', 'FAIL'],
      ['yaml', 'a: [' + '1,'.repeat(30000) + ']', 'PASS'],
      ['json', '[' + '1,'.repeat(450000) + '1]', 'PASS'],
      ['csv', 'a,b\n' + '1,2\n'.repeat(90000), 'PASS'],
      ['mjs', '('.repeat(20000) + '0' + ')'.repeat(20000), 'NOT RUN'],
    ];
    const tasks = [];
    const observer = new PerformanceObserver((list) =>
      tasks.push(...list.getEntries().map((entry) => entry.duration)),
    );
    observer.observe({ entryTypes: ['longtask'] });
    try {
      for (const [ext, text, expected] of inputs) {
        const result = await inspectSyntax(text, ext);
        t.assert(result.contentHash?.length === 64, 'missing snapshot hash');
        t.assert(result.durationMs < 250, 'syntax validation exceeds regression budget');
        t.assert(result.status === expected, 'syntax performance fixture misclassified');
        console.log(
          'LFV_PERF syntax=' +
            ext +
            ' chars=' +
            text.length +
            ' ms=' +
            result.durationMs +
            ' ' +
            result.status,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
      t.assert(
        tasks.every((duration) => duration < 250),
        'syntax long task exceeds regression budget',
      );
      console.log('LFV_PERF syntax-long-tasks=' + JSON.stringify(tasks));
    } finally {
      observer.disconnect();
    }
  },
  formatter_performance: async () => {
    const input = 'const values=[' + '1,'.repeat(30000) + '];';
    const tasks = [];
    const observer = new PerformanceObserver((list) =>
      tasks.push(...list.getEntries().map((entry) => entry.duration)),
    );
    observer.observe({ entryTypes: ['longtask'] });
    try {
      const started = performance.now();
      const output = await formatSource(input, 'js');
      const elapsed = Math.round(performance.now() - started);
      await new Promise((resolve) => setTimeout(resolve, 0));
      t.assert(output !== input && output.startsWith('const values = ['), 'formatter output invalid');
      t.assert((await inspectSyntax(output, 'js')).status === 'PASS', 'formatted large JS invalid');
      t.assert(elapsed < 1000, 'formatter exceeds initial wall-time regression budget');
      console.log(
        'LFV_PERF formatter chars=' + input.length + ' ms=' + elapsed + ' longtasks=' + JSON.stringify(tasks),
      );
    } finally {
      observer.disconnect();
    }
  },
  lint_performance: async () => {
    const input = 'let x=0;\n' + 'x++;\n'.repeat(10000) + 'void x;\n';
    const tasks = [];
    const observer = new PerformanceObserver((list) =>
      tasks.push(...list.getEntries().map((entry) => entry.duration)),
    );
    observer.observe({ entryTypes: ['longtask'] });
    try {
      const start = performance.now();
      const result = await inspectLint(input, 'js', 'script');
      const elapsed = Math.round(performance.now() - start);
      await new Promise((resolve) => setTimeout(resolve, 0));
      t.assert(result.status === 'PASS' && result.contentHash?.length === 64, 'large lint result invalid');
      t.assert(elapsed < 2000, 'lint exceeds initial wall-time regression budget');
      console.log(
        'LFV_PERF lint chars=' + input.length + ' ms=' + elapsed + ' longtasks=' + JSON.stringify(tasks),
      );
    } finally {
      observer.disconnect();
    }
  },
  lint_fixed_rules: async () => {
    await t.ws([
      t.entry('a.js', 'let x=missing;'),
      t.entry('a.gs', 'Logger.log(SpreadsheetApp.getActive());'),
    ]);
    await openFile('a.js');
    const tab = getActiveTab();
    const dialog = document.getElementById('lint-dialog');
    const state = document.getElementById('lint-state');
    const report = document.getElementById('lint-report');
    tab.headerEl.querySelector('[aria-label="Lint"]').click();
    await t.until(() => state.textContent === 'FAIL');
    t.assert(
      report.textContent.includes('no-undef') && report.textContent.includes('prefer-const'),
      'lint diagnosis missing',
    );
    document.getElementById('lint-close').click();
    t.assert(!dialog.open && !lintSession, 'lint session retained');
    const panel = tab.bodyEl.querySelector('.tab-lint');
    t.assert(!panel.hidden && panel.dataset.status === 'FAIL', 'lint evidence not retained');
    const evidence = tabQualityEvidence(tab);
    t.assert(evidence.syntax.currentStatus === 'NOT RUN', 'missing syntax reported as checked');
    t.assert(evidence.lint.freshness === 'CURRENT', 'lint freshness incorrect');
    t.assert(evidence.lint.result.contentHash?.length === 64, 'lint hash missing');
    showSyntaxReview(tab);
    await t.until(() => document.getElementById('syntax-state').dataset.status === 'PASS');
    document.getElementById('syntax-close').click();
    const combined = tabQualityEvidence(tab);
    t.assert(
      combined.syntax.result.contentHash === combined.lint.result.contentHash,
      'snapshot hash mismatch',
    );
    const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    let copied = '';
    try {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (value) => {
            copied = value;
          },
        },
      });
      panel.open = true;
      panel.querySelector('.lint-inline-copy').click();
      await t.until(() => copied && !clipboardBusy);
      t.assert(copied === JSON.stringify(combined, null, 2), 'combined clipboard evidence mismatch');
    } finally {
      if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
      else delete navigator.clipboard;
    }
    showLintReview(tab);
    const profile = document.getElementById('lint-profile');
    profile.value = 'module';
    profile.dispatchEvent(new Event('change'));
    document.getElementById('lint-close').click();
    t.assert(panel.dataset.status === 'STALE', 'cancelled environment change kept a current result');
    showLintReview(tab);
    t.assert(profile.value === 'module', 'selected environment was not retained');
    await t.until(() => state.dataset.status === 'FAIL');
    document.getElementById('lint-close').click();
    t.assert(lintRecords.get(tab).result.profile === 'module', 'new environment result missing');
    t.edit(tab, 'const x = 1;');
    t.assert(panel.dataset.status === 'STALE', 'lint result not invalidated');
    t.assert(tabQualityEvidence(tab).lint.currentStatus === 'NOT RUN', 'stale lint reported as current');
    await openFile('a.gs');
    showLintReview(getActiveTab());
    await t.until(() => state.textContent === 'PASS');
    document.getElementById('lint-close').click();
    t.assert(lintRecords.get(getActiveTab()).result.profile === 'gas', 'profile leaked across tabs');
    t.assert(lintRecords.get(tab).stale, 'other tab changed retained evidence');
    const gas = getActiveTab();
    await closeTab(gas.id);
    t.assert(
      gas.disposed && !lintRecords.has(gas) && !lintSettings.has(gas),
      'closed tab retained lint state',
    );
    const blocked = await inspectLint('/* eslint-disable no-undef */\nmissing;', 'js', 'script');
    t.assert(blocked.status === 'FAIL', 'inline config bypass');
    let rejected = false;
    try {
      new BrowserLinter({ cwd: '/' }).verify('x == 1;', {
        rules: { eqeqeq: ['error', 'smart'] },
      });
    } catch (error) {
      rejected = error.message.includes('Unvalidated ESLint rule options');
    }
    t.assert(rejected, 'unvalidated rule options accepted');
  },
  lint_fix_review_save: async () => {
    const original = 'let x = 1;\nvar y = x;\n';
    const expected = 'const x = 1;\nvar y = x;\n';
    const file = t.file(new Uint8Array([239, 187, 191, ...t.bytes(original.replace(/\n/g, '\r\n'))]), {
      name: 'a.js',
    });
    await t.ws([file.entry], { writable: true });
    const tab = getActiveTab();
    const lintDialog = document.getElementById('lint-dialog');
    const fix = document.getElementById('lint-fix');
    const dialog = document.getElementById('replacement-dialog');
    const approve = document.getElementById('replacement-approved');
    const save = document.getElementById('replacement-save');
    const close = async () => {
      document.getElementById('replacement-cancel').click();
      await t.until(() => !dialog.open && !document.getElementById('replacement-target').textContent);
    };
    const load = async () => {
      showLintReview(tab);
      await t.until(() => lintDialog.open && !fix.disabled);
      fix.click();
      await t.until(() => dialog.open && !approve.disabled);
    };
    await load();
    t.assert(save.disabled && file.state.writes === 0, 'lint candidate saved before approval');
    t.assert(tab.savedText === original, 'lint candidate changed original');
    const input = document.getElementById('replacement-input');
    const dropped = new DataTransfer();
    dropped.items.add(new File(['const replaced = 1;'], 'a.js'));
    t.assert(input.disabled, 'generated candidate file picker enabled');
    dialog.dispatchEvent(new DragEvent('drop', { dataTransfer: dropped, bubbles: true, cancelable: true }));
    t.assert(
      !document.getElementById('replacement-output').textContent.includes('replaced'),
      'generated candidate could be replaced by drop',
    );
    await close();
    await load();
    approve.click();
    const originalBytes = file.state.bytes.slice();
    file.state.bytes = t.bytes('external\n');
    save.click();
    const feedback = document.getElementById('replacement-feedback');
    await t.until(() => feedback.textContent.includes('Lint修正候補を再生成'));
    const recompare = document.getElementById('replacement-recompare');
    t.assert(save.disabled && recompare.disabled && recompare.hidden, 'stale generated candidate can save');
    t.assert(file.state.writes === 0 && t.text(file.state.bytes) === 'external\n', 'conflict overwrote disk');
    await close();
    file.state.bytes = originalBytes;
    await load();
    approve.click();
    save.click();
    await t.until(() => !dialog.open && !document.getElementById('replacement-target').textContent);
    t.assert(tab.savedText === expected, 'lint candidate not saved');
    t.assert(
      bytesEqual(
        file.state.bytes,
        new Uint8Array([239, 187, 191, ...t.bytes(expected.replace(/\n/g, '\r\n'))]),
      ),
      'lint candidate changed BOM or CRLF',
    );
    t.assert(lintRecords.get(tab).stale, 'saved candidate retained old current lint result');
    t.edit(tab, 'let z = 1;');
    showLintReview(tab);
    await t.until(() => document.getElementById('lint-state').dataset.status === 'WARNING');
    t.assert(fix.disabled, 'dirty lint candidate enabled');
    document.getElementById('lint-close').click();
  },
  formatter_review_save: async () => {
    const file = t.file(new Uint8Array([239, 187, 191, ...t.bytes('const x={a:1}\r\n')]), {
      name: 'a.js',
    });
    await t.ws([file.entry], { writable: true });
    const tab = getActiveTab();
    const dialog = document.getElementById('replacement-dialog');
    const approve = document.getElementById('replacement-approved');
    const save = document.getElementById('replacement-save');
    const load = async () => {
      tab.headerEl.querySelector('[aria-label="整形"]').click();
      await t.until(() => dialog.open && !approve.disabled);
    };
    await load();
    t.assert(
      save.disabled && file.state.writes === 0 && tab.draftText === 'const x={a:1}\n',
      'premature format',
    );
    document.getElementById('replacement-cancel').click();
    await t.until(() => !dialog.open && !document.getElementById('replacement-target').textContent);
    t.assert(file.state.writes === 0, 'cancel wrote formatter candidate');
    await load();
    const original = file.state.bytes.slice();
    const external = t.bytes('const outside = true;\n');
    file.state.bytes = external;
    approve.click();
    save.click();
    const feedback = document.getElementById('replacement-feedback');
    await t.until(() => !document.getElementById('replacement-stale').hidden);
    const recompare = document.getElementById('replacement-recompare');
    t.assert(
      recompare.disabled && recompare.hidden,
      'stale format candidate can be reapproved by recomparing',
    );
    t.assert(
      save.disabled && file.state.writes === 0 && bytesEqual(file.state.bytes, external),
      'format overwrote external edit',
    );
    t.assert(
      approve.disabled && document.getElementById('replacement-download').disabled,
      'stale format could be reused',
    );
    t.assert(feedback.textContent.includes('整形候補を再生成'), 'specific regeneration help missing');
    document.getElementById('replacement-cancel').click();
    await t.until(() => !dialog.open && !document.getElementById('replacement-target').textContent);
    file.state.bytes = original;
    await load();
    const picker = document.getElementById('replacement-input');
    t.assert(
      picker.disabled && picker.closest('label').classList.contains('hidden'),
      'candidate picker shown',
    );

    approve.click();
    save.click();
    await t.until(() => !dialog.open && !document.getElementById('replacement-target').textContent);
    t.assert(tab.savedText === 'const x = { a: 1 };\n', 'format not saved');
    const evidence = tabQualityEvidence(tab).format;
    t.assert(evidence.freshness === 'STALE' && evidence.currentStatus === 'NOT RUN', 'old check after save');
    t.assert(
      bytesEqual(file.state.bytes, new Uint8Array([239, 187, 191, ...t.bytes('const x = { a: 1 };\r\n')])),
      'formatter changed BOM or CRLF',
    );
    t.edit(tab, 'const x=2;');
    t.assert(tab.headerEl.querySelector('[aria-label="整形"]').disabled, 'dirty format enabled');
  },
  replacement_review_save: async () => {
    const file = t.file(new Uint8Array([239, 187, 191, ...t.bytes('old\r\n')]));
    await t.ws([file.entry], { writable: true });
    await openFile('a.txt');
    const tab = getActiveTab();
    const dialog = document.getElementById('replacement-dialog');
    const input = document.getElementById('replacement-input');
    const approve = document.getElementById('replacement-approved');
    const save = document.getElementById('replacement-save');
    const load = async (text = 'new\n', name = 'a.txt') => {
      openReplacementReview(tab);
      const data = new DataTransfer();
      data.items.add(new File([text], name));
      input.files = data.files;
      input.dispatchEvent(new Event('change'));
      await t.until(() => !approve.disabled);
    };
    const close = async () => {
      document.getElementById('replacement-cancel').click();
      await t.until(() => !dialog.open && !document.getElementById('replacement-target').textContent);
    };
    await load();
    t.assert(save.disabled && file.state.writes === 0 && tab.draftText === 'old\n', 'premature change');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, cancelable: true }));
    t.assert(file.state.writes === 0, 'keyboard bypass');
    await close();
    t.assert(tab.draftText === 'old\n' && file.state.writes === 0, 'cancel changed original');
    await load();
    approve.click();
    t.assert(!save.disabled, 'approval failed');
    save.click();
    await t.until(() => !dialog.open && !document.getElementById('replacement-target').textContent);
    t.assert(file.state.closes === 1 && tab.savedText === 'new\n', 'replacement not saved');
    t.assert(
      bytesEqual(file.state.bytes, new Uint8Array([239, 187, 191, ...t.bytes('new\r\n')])),
      'format changed',
    );
    t.assert(tab.draftText === 'new\n' && !tab.isDirty, 'state not updated');
    t.assert(tab.renderedWrapEl.textContent.includes('new'), 'preview not updated');
    const syntax = tab.bodyEl.querySelector('.tab-syntax');
    t.assert(!syntax.hidden && syntax.dataset.status === 'NOT RUN', 'unsupported evidence not shown');
    t.assert(syntax.querySelector('.syntax-recheck').disabled, 'unsupported syntax recheck enabled');
  },
  replacement_drop_active_tab: async () => {
    const file = t.file('old\n');
    await t.ws([file.entry, t.entry('other.txt', 'other')], { writable: true });
    await openFile('other.txt');
    const other = getActiveTab();
    await openFile('a.txt');
    const tab = getActiveTab();
    const dialog = document.getElementById('replacement-dialog');
    const approve = document.getElementById('replacement-approved');
    const save = document.getElementById('replacement-save');
    const warnings = document.getElementById('replacement-warnings');
    const status = document.getElementById('replacement-status');
    const drop = (...files) => {
      const data = new DataTransfer();
      for (const file of files) data.items.add(file);
      for (const type of ['dragenter', 'drop']) {
        const event = new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true });
        window.dispatchEvent(event);
        t.assert(event.defaultPrevented, 'native drop not prevented');
      }
      t.assert(dropOverlayEl.classList.contains('hidden'), 'drop overlay retained');
    };
    const close = async () => {
      document.getElementById('replacement-cancel').click();
      await t.until(() => !dialog.open && !document.getElementById('replacement-target').textContent);
    };
    drop(new File(['new\n'], 'candidate.txt'));
    await t.until(() => dialog.open && !approve.disabled);
    t.assert(document.getElementById('replacement-target').textContent === 'root/a.txt', 'wrong target');
    t.assert(document.getElementById('replacement-source').textContent === 'candidate.txt', 'missing source');
    t.assert(warnings.textContent.includes('ファイル名'), 'missing warning');
    t.assert(save.disabled && file.state.writes === 0 && tab.draftText === 'old\n', 'premature change');
    t.assert(getActiveTab() === tab && findTabByPath('other.txt') === other, 'workspace changed');
    await close();
    t.assert(tab.draftText === 'old\n' && file.state.writes === 0, 'cancel changed original');
    drop(new File(['new\n'], 'a.txt'));
    await t.until(() => dialog.open && !approve.disabled);
    approve.click();
    save.click();
    await t.until(() => !dialog.open && !document.getElementById('replacement-target').textContent);
    t.assert(file.state.closes === 1 && tab.savedText === 'new\n', 'replacement not saved');
    t.assert(other.savedText === 'other' && findTabByPath('other.txt') === other, 'other tab changed');
    t.edit(tab, 'draft');
    drop(new File(['ignored'], 'a.txt'));
    await t.until(() => t.notice().includes('再度ドロップ'));
    t.assert(!dialog.open && tab.draftText === 'draft' && file.state.writes === 1, 'dirty draft lost');
    t.edit(tab, 'new\n');
    await exitEditMode(tab);
    const gate = t.gate();
    const pending = handleDroppedData({
      files: [new File(['ignored'], 'a.txt')],
      items: [{ kind: 'file', getAsFileSystemHandle: () => gate.promise }],
    });
    await openFile('other.txt');
    gate.resolve(null);
    await pending;
    t.assert(!dialog.open && getActiveTab() === other, 'drop retargeted after tab switch');
    drop(new File(['candidate'], 'other.txt'));
    await t.until(() => dialog.open && !approve.disabled);
    approve.click();
    t.assert(save.disabled, 'read-only overwrite enabled');
    t.assert(!document.getElementById('replacement-download').disabled, 'read-only download disabled');
    await close();
    drop(new File(['invalid'], 'image.png'));
    await t.until(() => status.textContent.includes('テキストファイル'));
    t.assert(approve.disabled && save.disabled && other.draftText === 'other', 'invalid input accepted');
    await close();
    drop(new File(['one'], 'one.txt'), new File(['two'], 'two.txt'));
    await t.until(() => workspaceFiles.has('one.txt') && workspaceFiles.has('two.txt'));
    t.assert(!dialog.open, 'multiple files opened replacement review');
    await openFile('one.txt');
    const zip = new window.JSZip();
    zip.file('zip.txt', 'archive');
    const bytes = await zip.generateAsync({ type: 'uint8array' });
    drop(new File([bytes], 'test.zip'));
    await t.until(() => workspaceFiles.has('zip.txt') && getActiveTab()?.path === 'zip.txt');
    t.assert(!dialog.open, 'ZIP opened replacement review');
    const child = t.file('folder', { name: 'folder.txt' });
    const dir = {
      kind: 'directory',
      name: 'folder',
      async *entries() {
        yield [child.h.name, child.h];
      },
    };
    await handleDroppedData({
      files: [new File([], 'folder')],
      items: [{ kind: 'file', getAsFileSystemHandle: async () => dir }],
    });
    t.assert(!dialog.open && getActiveTab()?.path === 'folder.txt', 'folder opened replacement review');
    await closeAllTabs();
    drop(new File(['standalone'], 'standalone.txt'));
    await t.until(() => getActiveTab()?.path === 'standalone.txt');
    t.assert(!dialog.open, 'single file without a tab opened replacement review');
  },
  replacement_review_conflict_and_readonly: async () => {
    const file = t.file('original\n', { name: 'a.js' });
    await t.ws([file.entry, t.entry('readonly.txt', 'readonly\n')], { writable: true });
    await openFile('a.js');
    const tab = getActiveTab();
    const dialog = document.getElementById('replacement-dialog');
    const input = document.getElementById('replacement-input');
    const approve = document.getElementById('replacement-approved');
    const save = document.getElementById('replacement-save');
    const download = document.getElementById('replacement-download');
    const feedback = document.getElementById('replacement-feedback');
    const load = async (target, text) => {
      openReplacementReview(target);
      const data = new DataTransfer();
      data.items.add(new File([text], target.name));
      input.files = data.files;
      input.dispatchEvent(new Event('change'));
      await t.until(() => !approve.disabled);
    };
    showSyntaxReview(tab);
    await t.until(() => document.getElementById('syntax-state').textContent === 'PASS');
    document.getElementById('syntax-close').click();
    const originalEvidence = syntaxRecords.get(tab);
    await load(tab, 'candidate\n');
    approve.click();
    file.state.bytes = t.bytes('external\n');
    save.click();
    await t.until(() => feedback.textContent.includes('外部でファイルが変更されています'));
    t.assert(dialog.open && !approve.checked && save.disabled, 'conflict must require new approval');
    t.assert(file.state.writes === 0 && t.text(file.state.bytes) === 'external\n', 'conflict overwrote disk');
    t.assert(tab.draftText === 'original\n', 'conflict changed draft');
    t.assert(syntaxRecords.get(tab) === originalEvidence, 'conflict transferred candidate evidence');
    t.assert(
      document.getElementById('replacement-output').textContent.includes('candidate'),
      'lost candidate',
    );
    approve.click();
    t.assert(save.disabled, 'stale approval enabled save');
    document.getElementById('replacement-recompare').click();
    await t.until(() => !approve.disabled && document.getElementById('replacement-recompare').hidden);
    t.assert(!approve.checked && save.disabled, 'recompare retained old approval');
    t.assert(
      document.getElementById('replacement-output').textContent.includes('external'),
      'stale baseline',
    );
    approve.click();
    save.click();
    await t.until(() => !dialog.open && !document.getElementById('replacement-target').textContent);
    t.assert(t.text(file.state.bytes) === 'candidate\n', 'recompared candidate not saved');
    await openFile('readonly.txt');
    const readonly = getActiveTab();
    await load(readonly, 'updated\n');
    approve.click();
    t.assert(save.disabled && !download.disabled, 'readonly can only download');
    document.getElementById('replacement-cancel').click();
    await t.until(() => !dialog.open && !document.getElementById('replacement-target').textContent);
    t.edit(readonly, 'draft\n');
    openReplacementReview(readonly);
    t.assert(!dialog.open && readonly.draftText === 'draft\n', 'dirty draft not protected');
  },
  replacement_review_retry_and_security: async () => {
    const file = t.file('old\n', { permission: 'denied' });
    await t.ws([file.entry], { writable: true });
    const tab = getActiveTab();
    const dialog = document.getElementById('replacement-dialog');
    const input = document.getElementById('replacement-input');
    const approve = document.getElementById('replacement-approved');
    const save = document.getElementById('replacement-save');
    const output = document.getElementById('replacement-output');
    const candidate = '<img src="https://example.invalid/x" onerror="window.bad=1">\u202e\n';
    openReplacementReview(tab);
    const data = new DataTransfer();
    data.items.add(new File([candidate], 'a.txt'));
    dialog.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
    await t.until(() => !approve.disabled);
    t.assert(output.textContent.includes('U+202E') && !output.querySelector('img'), 'unsafe diff rendering');
    t.assert(document.getElementById('replacement-target').textContent === 'root/a.txt', 'root missing');
    approve.click();
    save.click();
    await t.until(() => !approve.checked && !approve.disabled);
    t.assert(file.state.writes === 0 && dialog.open, 'denied permission wrote');
    t.assert(
      document.getElementById('replacement-feedback').textContent.includes('書き込み権限'),
      'permission reason hidden',
    );
    file.options.permission = 'granted';
    file.options.writeError = true;
    approve.click();
    save.click();
    await t.until(() => !approve.checked && !approve.disabled);
    t.assert(file.state.closes === 0 && file.state.aborts === 1 && dialog.open, 'write failure lost state');
    t.assert(
      document.getElementById('replacement-feedback').textContent.includes('write failed'),
      'write reason hidden',
    );
    file.options.writeError = false;
    approve.click();
    save.click();
    await t.until(() => !dialog.open && !document.getElementById('replacement-target').textContent);
    t.assert(t.text(file.state.bytes) === candidate && !window.bad, 'retry changed source');
    openReplacementReview(getActiveTab());
    input.files = data.files;
    input.dispatchEvent(new Event('change'));
    document.getElementById('replacement-cancel').click();
    await t.until(() => !dialog.open && !document.getElementById('replacement-target').textContent);
    t.assert(file.state.closes === 1, 'cancelled preparation saved');
  },
  replacement_review_copy_download: async () => {
    const source = 'before\n' + 'same\n'.repeat(100) + 'UNRELATED_SENTINEL\n';
    const candidate = source.replace('before', 'after');
    await t.ws([t.entry('a.txt', source)]);
    const tab = getActiveTab();
    const dialog = document.getElementById('replacement-dialog');
    const input = document.getElementById('replacement-input');
    const approve = document.getElementById('replacement-approved');
    const unified = document.getElementById('replacement-unified');
    const feedback = document.getElementById('replacement-feedback');
    openReplacementReview(tab);
    const data = new DataTransfer();
    data.items.add(new File([candidate], 'a.txt'));
    input.files = data.files;
    input.dispatchEvent(new Event('change'));
    await t.until(() => !approve.disabled);
    t.assert(unified.checked === matchMedia('(max-width: 819px)').matches, 'mobile diff default');
    let copied = '';
    const desc = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const originalUrl = URL.createObjectURL;
    const originalClick = HTMLAnchorElement.prototype.click;
    let blob, name;
    try {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (value) => {
            copied = value;
          },
        },
      });
      document.getElementById('replacement-copy').click();
      await t.until(() => !clipboardBusy && copied.includes('+after'));
      t.assert(!copied.includes('UNRELATED_SENTINEL'), 'unnecessary context copied');
      document.querySelector('#replacement-settings summary').click();
      document.getElementById('replacement-all').click();
      document.getElementById('replacement-review').click();
      await t.until(
        () => !clipboardBusy && copied.includes('UNRELATED_SENTINEL') && copied.includes('root/a.txt'),
      );
      t.assert(copied.includes('保存可能・修正必要・判断不能'), 'review prompt missing');
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async () => {
            throw Error('denied');
          },
        },
      });
      const execCommand = document.execCommand;
      try {
        document.execCommand = () => false;
        document.getElementById('replacement-copy').click();
        await t.until(() => feedback.textContent.includes('コピーできません'));
      } finally {
        document.execCommand = execCommand;
      }
      URL.createObjectURL = (value) => {
        blob = value;
        return 'blob:diagnostic';
      };
      HTMLAnchorElement.prototype.click = function () {
        name = this.download;
      };
      approve.click();
      document.getElementById('replacement-download').click();
      t.assert(name === 'a.replacement.txt' && (await blob.text()) === candidate, 'download bytes or name');
      t.assert(tab.savedText === source && tab.draftText === source, 'download changed tab');
    } finally {
      if (desc) Object.defineProperty(navigator, 'clipboard', desc);
      else delete navigator.clipboard;
      URL.createObjectURL = originalUrl;
      HTMLAnchorElement.prototype.click = originalClick;
    }
    document.getElementById('replacement-cancel').click();
    await t.until(() => !dialog.open && !document.getElementById('replacement-target').textContent);
  },
  replacement_review_failed_recompare: async () => {
    const file = t.file('old\n');
    await t.ws([file.entry], { writable: true });
    const tab = getActiveTab();
    const dialog = document.getElementById('replacement-dialog');
    const input = document.getElementById('replacement-input');
    const approve = document.getElementById('replacement-approved');
    const save = document.getElementById('replacement-save');
    const warnings = document.getElementById('replacement-warnings');
    const stale = document.getElementById('replacement-stale');
    const recompare = document.getElementById('replacement-recompare');
    const originalGet = file.h.getFile;
    file.h.getFile = async () => {
      throw Error('read denied');
    };
    openReplacementReview(tab);
    const data = new DataTransfer();
    data.items.add(new File([''], 'a.txt'));
    input.files = data.files;
    input.dispatchEvent(new Event('change'));
    await t.until(() => !approve.disabled);
    t.assert(
      stale.textContent.includes('read denied') &&
        !stale.hidden &&
        warnings.textContent.includes('空ファイル'),
      'candidate or read reason lost',
    );
    approve.click();
    t.assert(
      save.disabled && !document.getElementById('replacement-download').disabled,
      'read failure can overwrite or cannot download',
    );
    recompare.click();
    await t.until(() => !recompare.disabled);
    t.assert(warnings.textContent.includes('空ファイル') && !approve.checked, 'failed reload lost warnings');
    file.h.getFile = originalGet;
    file.state.bytes = t.bytes('x\n'.repeat(100001));
    recompare.click();
    await t.until(
      () =>
        !recompare.disabled &&
        document.getElementById('replacement-status').textContent.includes('再比較失敗'),
    );
    t.assert(warnings.textContent.includes('空ファイル') && save.disabled, 'failed diff lost warning');
    file.state.bytes = t.bytes('latest\n');
    recompare.click();
    await t.until(() => !approve.disabled && recompare.hidden);
    t.assert(
      !approve.checked &&
        save.disabled &&
        document.getElementById('replacement-output').textContent.includes('latest'),
      'retry did not compare current file',
    );
    approve.click();
    save.click();
    await t.until(() => !dialog.open && !document.getElementById('replacement-target').textContent);
    t.assert(file.state.bytes.length === 0 && file.state.closes === 1, 'candidate not retained');
  },
  replacement_review_navigation_and_budget: async () => {
    const file = t.file('a\t \n' + 'old\n'.repeat(350));
    await t.ws([file.entry, t.entry('other.txt', 'other')], { writable: true });
    const tab = getActiveTab();
    await openFile('other.txt');
    const other = getActiveTab();
    await openFile('a.txt');
    const dialog = document.getElementById('replacement-dialog');
    const input = document.getElementById('replacement-input');
    const approve = document.getElementById('replacement-approved');
    const save = document.getElementById('replacement-save');
    const output = document.getElementById('replacement-output');
    const page = document.getElementById('replacement-page');
    const whitespace = document.getElementById('replacement-whitespace');
    const candidate = 'a \t \n' + 'new\n'.repeat(350);
    openReplacementReview(tab);
    const data = new DataTransfer();
    data.items.add(new File([candidate], 'a.txt'));
    input.files = data.files;
    input.dispatchEvent(new Event('change'));
    await t.until(() => !approve.disabled);
    t.assert(
      output.textContent.includes('·') &&
        output.textContent.includes('→') &&
        output.textContent.includes('↵'),
      'whitespace markers missing',
    );
    document.querySelector('#replacement-settings summary').click();
    whitespace.click();
    t.assert(!output.textContent.includes('↵') && output.textContent.includes('\t'), 'raw view changed');
    document.getElementById('replacement-last').click();
    t.assert(page.value === page.max && Number(page.max) > 2, 'last page unavailable');
    page.value = '2';
    page.dispatchEvent(new Event('change'));
    t.assert(page.value === '2', 'direct page unavailable');
    document.getElementById('replacement-first').click();
    t.assert(page.value === '1', 'first page unavailable');
    other.currentByteLength = MAX_TAB_BYTES;
    other.byteLengthText = other.draftText;
    approve.click();
    save.click();
    await t.until(() => !approve.checked && !approve.disabled);
    t.assert(
      document.getElementById('replacement-feedback').textContent.includes('タブ合計サイズ'),
      'budget reason hidden',
    );
    t.assert(file.state.writes === 0 && dialog.open, 'budget bypass');
    other.currentByteLength = 5;
    approve.click();
    save.click();
    await t.until(() => !dialog.open && !document.getElementById('replacement-target').textContent);
    t.assert(t.text(file.state.bytes) === candidate, 'navigation or whitespace changed bytes');
  },
  replacement_review_scroll: async () => {
    const old = Array.from({ length: 5000 }, (_, i) => 'old ' + i + '\n').join('');
    const candidate = Array.from({ length: 5000 }, (_, i) => 'new ' + i + '\n').join('');
    const file = t.file(old);
    await t.ws([file.entry], { writable: true });
    const tab = getActiveTab();
    const dialog = document.getElementById('replacement-dialog');
    const mode = document.getElementById('replacement-mode');
    const output = document.getElementById('replacement-output');
    const approve = document.getElementById('replacement-approved');
    const save = document.getElementById('replacement-save');
    const pagination = document.getElementById('replacement-pagination');
    const page = document.getElementById('replacement-page');
    const changeMode = (value) => {
      mode.value = value;
      mode.dispatchEvent(new Event('change'));
    };
    openReplacementReview(tab, new File([candidate], 'a.txt'));
    await t.until(() => !approve.disabled);
    t.assert(mode.value === 'page' && page.value === '1', 'default page mode changed');
    const firstPage = output.textContent;
    changeMode('scroll');
    t.assert(pagination.classList.contains('hidden'), 'page controls visible in scroll mode');
    t.assert(output.textContent.includes('new·0↵'), 'first scroll page missing');
    t.assert(output.children.length === Number(page.max), 'scroll page ranges missing');
    output.scrollTop = output.scrollHeight;
    await t.until(() => output.textContent.includes('new·4999↵'));
    t.assert(output.querySelectorAll('.replacement-row').length <= 400, 'scroll DOM budget');
    t.assert(!output.textContent.includes('new·0↵'), 'distant page retained');
    changeMode('page');
    t.assert(!pagination.classList.contains('hidden') && Number(page.value) > 1, 'page position lost');
    document.getElementById('replacement-first').click();
    t.assert(output.textContent === firstPage, 'switch changed first page');
    changeMode('scroll');
    document.querySelector('#replacement-settings summary').click();
    document.getElementById('replacement-unified').click();
    t.assert(output.classList.contains('replacement-unified'), 'unified scroll unavailable');
    output.scrollTop = output.scrollHeight;
    await t.until(() => output.textContent.includes('new·4999↵'));
    t.assert(file.state.writes === 0 && tab.savedText === old && save.disabled, 'unapproved scroll save');
    approve.click();
    save.click();
    await t.until(() => !dialog.open && !document.getElementById('replacement-target').textContent);
    t.assert(t.text(file.state.bytes) === candidate && !output.childNodes.length, 'scroll save or cleanup');
  },
  replacement_review_scroll_long_lines: async () => {
    const old = ('a'.repeat(3000) + '\n').repeat(24) + 'old-end\n';
    const candidate = ('b'.repeat(3000) + '\n').repeat(24) + 'new-end\n';
    await t.ws([t.entry('a.txt', old)]);
    const dialog = document.getElementById('replacement-dialog');
    const mode = document.getElementById('replacement-mode');
    const output = document.getElementById('replacement-output');
    const approve = document.getElementById('replacement-approved');
    const unified = document.getElementById('replacement-unified');
    openReplacementReview(getActiveTab(), new File([candidate], 'a.txt'));
    await t.until(() => !approve.disabled);
    document.querySelector('#replacement-settings summary').click();
    for (const useUnified of [false, true]) {
      if (unified.checked !== useUnified) unified.click();
      mode.value = 'scroll';
      mode.dispatchEvent(new Event('change'));
      // Jump to the end before the estimated height of the last page is measured.
      output.scrollTop = output.scrollHeight;
      await t.until(() => output.textContent.includes('new-end'));
      // Allow subsequent observer batches to mount or release surrounding pages.
      for (let i = 0; i < 4; i++) await new Promise((resolve) => requestAnimationFrame(resolve));
      const last = [...output.querySelectorAll('.replacement-cell code')].find((code) =>
        code.textContent.includes('new-end'),
      );
      t.assert(last, 'last changed line missing');
      const line = last.getBoundingClientRect();
      const viewport = output.getBoundingClientRect();
      const top = viewport.top + output.clientTop;
      t.assert(line.top >= top - 1 && line.bottom <= top + output.clientHeight + 1, 'last line not visible');
      t.assert(output.scrollHeight - output.clientHeight - output.scrollTop <= 1, 'scroll end not retained');
      const middle = output.children[Math.floor(output.children.length / 2)];
      output.scrollTop += middle.getBoundingClientRect().top - top + 10;
      await t.until(() => middle.childElementCount > 0);
      for (let i = 0; i < 4; i++) await new Promise((resolve) => requestAnimationFrame(resolve));
      t.assert(Math.abs(middle.getBoundingClientRect().top - top + 10) <= 1, 'scroll anchor moved');
      mode.value = 'page';
      mode.dispatchEvent(new Event('change'));
      document.getElementById('replacement-first').click();
    }
    t.assert(getActiveTab().savedText === old, 'scroll changed original');
    document.getElementById('replacement-cancel').click();
    await t.until(() => !dialog.open && !document.getElementById('replacement-target').textContent);
    t.assert(!output.childNodes.length, 'scroll output retained');
  },
  replacement_review_pending_capacity: async () => {
    const file = t.file('a\n');
    const late = t.gate();
    await t.ws(
      [file.entry, t.entry('other.txt', 'other'), t.entry('late.txt', 'x'.repeat(100), late.promise)],
      {
        writable: true,
      },
    );
    await openFile('other.txt');
    const other = getActiveTab();
    await openFile('a.txt');
    const tab = getActiveTab();
    other.currentByteLength = MAX_TAB_BYTES - 150;
    other.byteLengthText = other.draftText;
    const pending = openFile('late.txt');
    await t.until(() => activeLoads > 0);
    file.options.onWrite = async () => {
      late.resolve();
      await pending;
      t.assert(!findTabByPath('late.txt'), 'pending load bypassed replacement reservation');
    };
    openReplacementReview(tab);
    const dialog = document.getElementById('replacement-dialog');
    const input = document.getElementById('replacement-input');
    const approve = document.getElementById('replacement-approved');
    const data = new DataTransfer();
    data.items.add(new File(['b'.repeat(128)], 'a.txt'));
    input.files = data.files;
    input.dispatchEvent(new Event('change'));
    await t.until(() => !approve.disabled);
    approve.click();
    document.getElementById('replacement-save').click();
    await t.until(() => !dialog.open && !document.getElementById('replacement-target').textContent);
    t.assert(file.state.closes === 1 && retainedTabBytes() <= MAX_TAB_BYTES, 'save exceeded retained budget');
    t.assert(!replacementSaveBytes.has(tab), 'save reservation retained');
  },
  replacement_review_unchanged_backup: async () => {
    const file = t.file('same\n');
    await t.ws([file.entry], { writable: true });
    const tab = getActiveTab();
    file.h.getFile = async () => {
      throw Error('read denied');
    };
    openReplacementReview(tab);
    const dialog = document.getElementById('replacement-dialog');
    const input = document.getElementById('replacement-input');
    const approve = document.getElementById('replacement-approved');
    const download = document.getElementById('replacement-download');
    const data = new DataTransfer();
    data.items.add(new File(['same\n'], 'a.txt'));
    input.files = data.files;
    input.dispatchEvent(new Event('change'));
    await t.until(() => !approve.disabled);
    approve.click();
    t.assert(
      document.getElementById('replacement-save').disabled && !download.disabled,
      'unchanged backup blocked',
    );
    let blob;
    const originalUrl = URL.createObjectURL;
    const originalClick = HTMLAnchorElement.prototype.click;
    try {
      URL.createObjectURL = (value) => {
        blob = value;
        return 'blob:diagnostic';
      };
      HTMLAnchorElement.prototype.click = function () {};
      download.click();
      t.assert((await blob.text()) === 'same\n', 'unchanged backup differs');
    } finally {
      URL.createObjectURL = originalUrl;
      HTMLAnchorElement.prototype.click = originalClick;
    }
    t.assert(file.state.writes === 0, 'unchanged backup wrote to disk');
    document.getElementById('replacement-cancel').click();
    await t.until(() => !dialog.open && !document.getElementById('replacement-target').textContent);
  },
  replacement_performance: async () => {
    const dialog = document.getElementById('replacement-dialog');
    const input = document.getElementById('replacement-input');
    const approve = document.getElementById('replacement-approved');
    const output = document.getElementById('replacement-output');
    const nextButton = document.getElementById('replacement-next');
    const old = Array.from({ length: 20000 }, (_, i) => 'old line ' + i + '\n').join('');
    const changed = Array.from({ length: 20000 }, (_, i) => 'new line ' + i + '\n').join('');
    const nearLimit = 'x\n'.repeat(99999) + 'end';
    const markdown = '# Heading\n\n' + 'a'.repeat(1000000);
    const csv = 'h1,h2,h3,h4,h5,h6,h7,h8,h9,value\n' + ('x,'.repeat(9) + 'v'.repeat(80) + '\n').repeat(19000);
    const json = '{"value":"' + 'x'.repeat(3900000) + '"}';
    const yaml = 'value: "' + 'x'.repeat(3900000) + '"\n';
    const writable = t.file(old, { name: 'save.txt' });
    await t.ws(
      [
        t.entry('large.txt', old),
        t.entry('rows.txt', nearLimit),
        t.entry('large.md', markdown),
        t.entry('large.csv', csv),
        t.entry('large.json', json),
        t.entry('large.yaml', yaml),
        writable.entry,
      ],
      { writable: true },
    );
    await openFile('rows.txt');
    await openFile('large.md');
    await openFile('large.csv');
    await openFile('large.json');
    await openFile('large.yaml');
    await openFile('large.txt');
    const tab = getActiveTab();
    const tasks = [];
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries())
        tasks.push({ startTime: entry.startTime, duration: entry.duration });
    });
    observer.observe({ type: 'longtask', buffered: false });
    try {
      const frames = () =>
        new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const measure = async (label, fn) => {
        await frames();
        const begin = performance.now();
        const value = await fn();
        await frames();
        const end = performance.now();
        const relevant = tasks.filter((task) => task.startTime >= begin && task.startTime < end);
        console.log(
          'LFV_PERF replacement-phase=' +
            label +
            ' elapsed=' +
            (end - begin).toFixed(1) +
            'ms longtasks=' +
            relevant.length +
            ' max=' +
            Math.max(0, ...relevant.map((task) => task.duration)).toFixed(1) +
            'ms',
        );
        await window.__lfvReviewMetrics?.(label);
        return value;
      };
      for (const [name, path, candidate] of [
        ['rewrite', 'large.txt', changed],
        ['long-line', 'large.txt', '😀'.repeat(1000000)],
        ['dispersed', 'large.txt', old.replace(/^old line (?:[1-9]\d*00)$/gm, (line) => line + ' updated')],
        ['100k-lines', 'rows.txt', nearLimit.replace('end', 'changed')],
        ['markdown', 'large.md', markdown.replace('Heading', 'New heading')],
        ['csv', 'large.csv', csv.replace(',value\n', ',newvalue\n')],
        ['json', 'large.json', json.replace('value', 'changed')],
        ['yaml', 'large.yaml', yaml.replace('value', 'changed')],
      ]) {
        await measure(name + ':switch', () => openFile(path));
        const baseline = document.querySelectorAll('*').length;
        const target = getActiveTab();
        const prepared = await measure(name + ':prepare', () =>
          prepareReplacement(new File([candidate], path), target),
        );
        const d = prepared.diff;
        console.log(
          'LFV_PERF replacement-quality=' +
            name +
            ' coarse=' +
            d.coarse +
            ' added=' +
            d.added +
            ' removed=' +
            d.removed +
            ' groups=' +
            d.changes,
        );
        if (name === 'dispersed' && !d.coarse)
          t.assert(d.added === 199 && d.removed === 199, 'dispersed diff quality');
        const patch = await measure(name + ':patch', () => replacementPatch(d, target.path));
        t.assert(patch.length > 0, 'empty performance patch');
        openReplacementReview(getActiveTab());
        const data = new DataTransfer();
        data.items.add(new File([candidate], path));
        const start = performance.now();
        await measure(name + ':import-render', async () => {
          input.files = data.files;
          input.dispatchEvent(new Event('change'));
          await t.until(() => !approve.disabled);
        });
        const elapsed = performance.now() - start;
        const maxInitial = window.__lfvPerfStrict ? 1000 : 2500;
        t.assert(elapsed < maxInitial, 'replacement initial display exceeded ' + maxInitial + 'ms: ' + name);
        t.assert(output.querySelectorAll('*').length < 12000, 'replacement DOM budget');
        let pageElapsed = null;
        if (!nextButton.disabled) {
          const pageStart = performance.now();
          nextButton.click();
          await frames();
          pageElapsed = performance.now() - pageStart;
          t.assert(pageElapsed < (window.__lfvPerfStrict ? 150 : 250), 'replacement paging exceeded budget');
        }
        if (name === '100k-lines') {
          document.querySelector('#replacement-settings summary').click();
          document.getElementById('replacement-all').click();
          const mode = document.getElementById('replacement-mode');
          await measure(name + ':scroll-full-context', async () => {
            mode.value = 'scroll';
            mode.dispatchEvent(new Event('change'));
            output.scrollTop = output.scrollHeight;
            await t.until(() => output.textContent.includes('changed'));
          });
          t.assert(
            output.querySelectorAll('.replacement-row').length <= 400,
            'full-context scroll DOM budget',
          );
          t.assert(output.querySelectorAll('*').length < 12000, 'full-context total DOM budget');
        }
        console.log(
          'LFV_PERF replacement=' +
            name +
            ' elapsed=' +
            elapsed.toFixed(1) +
            'ms page=' +
            (pageElapsed === null ? 'n/a' : pageElapsed.toFixed(1) + 'ms'),
        );
        document.getElementById('replacement-cancel').click();
        await t.until(() => !dialog.open && !document.getElementById('replacement-target').textContent);
        t.assert(document.querySelectorAll('*').length <= baseline + 5, 'replacement DOM retained');
      }
      await measure('repeat:switch', () => openFile('large.txt'));
      for (let i = 0; i < 20; i++) {
        await measure('repeat-' + i + ':import-close', async () => {
          openReplacementReview(tab);
          const data = new DataTransfer();
          data.items.add(new File([changed], 'large.txt'));
          input.files = data.files;
          input.dispatchEvent(new Event('change'));
          await t.until(() => !approve.disabled);
          document.getElementById('replacement-cancel').click();
          await t.until(() => !dialog.open && !document.getElementById('replacement-target').textContent);
        });
      }
      t.assert(!output.childNodes.length, 'replacement output retained');
      await measure('large:save-target-switch', () => openFile('save.txt'));
      openReplacementReview(getActiveTab());
      const saveData = new DataTransfer();
      saveData.items.add(new File([changed], 'save.txt'));
      input.files = saveData.files;
      input.dispatchEvent(new Event('change'));
      await t.until(() => !approve.disabled);
      writable.state.bytes = t.bytes('external\n' + old);
      approve.click();
      document.getElementById('replacement-save').click();
      const recompare = document.getElementById('replacement-recompare');
      await t.until(() => !recompare.disabled);
      await measure('large:recompare', async () => {
        recompare.click();
        await t.until(() => recompare.hidden && !approve.disabled);
      });
      await measure('large:save-render', async () => {
        approve.click();
        document.getElementById('replacement-save').click();
        await t.until(() => !dialog.open && !document.getElementById('replacement-target').textContent);
      });
      t.assert(t.text(writable.state.bytes) === changed && writable.state.closes === 1, 'large save failed');
      console.log(
        'LFV_PERF replacement longtasks=' +
          tasks.length +
          ' max=' +
          Math.max(0, ...tasks.map((task) => task.duration)).toFixed(1) +
          'ms',
      );
    } finally {
      observer.disconnect();
    }
    await closeAllTabs();
  },
  replacement_near_tab_budget: async () => {
    const file = t.file('a\n');
    const large = 'x'.repeat(4 * 1024 * 1024);
    await t.ws(
      [
        file.entry,
        ...Array.from({ length: 7 }, (_, i) => t.entry('large-' + i + '.txt', large)),
        t.entry('tail.txt', large.slice(0, -64)),
      ],
      { writable: true },
    );
    for (let i = 0; i < 7; i++) await openFile('large-' + i + '.txt');
    await openFile('tail.txt');
    await openFile('a.txt');
    t.assert(
      openTabs.length === 9 && retainedTabBytes() > MAX_TAB_BYTES - 128,
      'near-budget fixture not loaded',
    );
    openReplacementReview(getActiveTab());
    const dialog = document.getElementById('replacement-dialog');
    const input = document.getElementById('replacement-input');
    const approve = document.getElementById('replacement-approved');
    const data = new DataTransfer();
    data.items.add(new File(['b'.repeat(128)], 'a.txt'));
    input.files = data.files;
    input.dispatchEvent(new Event('change'));
    await t.until(() => !approve.disabled);
    approve.click();
    document.getElementById('replacement-save').click();
    await t.until(() => !approve.checked && !approve.disabled);
    t.assert(
      file.state.writes === 0 &&
        document.getElementById('replacement-feedback').textContent.includes('タブ合計サイズ'),
      'near-budget save guard',
    );
    document.getElementById('replacement-cancel').click();
    await t.until(() => !dialog.open && !document.getElementById('replacement-target').textContent);
    closeAllTabsInternal();
    syncWorkspaceChrome();
  },
  startup_csp: async () => {
    t.assert(typeof openFile === 'function' && typeof window.JSZip === 'function', 'scripts missing');
    t.assert(!document.querySelector('script[src],link[href]'), 'external dependency');
    const csp = document.querySelector('meta[http-equiv="Content-Security-Policy"]').content;
    t.assert(csp.includes("connect-src 'none'") && csp.includes('img-src blob:'), 'CSP absent');
    let denied = false;
    try {
      await fetch('https://example.invalid/blocked');
    } catch (_) {
      denied = true;
    }
    t.assert(denied, 'fetch allowed');
    const s = document.createElement('script');
    s.textContent = 'window.bad=1';
    document.body.append(s);
    t.assert(!window.bad, 'untrusted script ran');
  },
  encoding_roundtrip: () => {
    for (const b of [
      t.bytes('a\nb\n'),
      t.bytes('a\r\nb\r\n'),
      new Uint8Array([239, 187, 191, ...t.bytes('a\r\nb')]),
      new Uint8Array([239, 187, 191, 239, 187, 191, 65]),
      new Uint8Array([]),
    ]) {
      const m = decodeTextMetadata(b);
      t.assert(
        m.canSave && bytesEqual(b, encodeTextForDisk(m.text, m.eol, m.hadBom)),
        'UTF8 roundtrip failed',
      );
    }
    for (const b of [
      new Uint8Array([0x82, 0xa0]),
      t.bytes('a\rb'),
      t.bytes('a\r\nb\n'),
      new Uint8Array([255, 254, 65, 0]),
      new Uint8Array([255, 255]),
      new Uint8Array([65, 1, 66]),
    ])
      t.assert(!decodeTextMetadata(b).canSave, 'unsafe encoding writable');
    t.assert(decodeTextMetadata(new Uint8Array([0x82, 0xa0])).text === 'あ', 'SJIS decode failed');
  },
  unchanged_save: async () => {
    const f = t.file('old');
    await t.ws([f.entry], { writable: true });
    const tab = getActiveTab(),
      n = f.state.reads;
    f.state.bytes = t.bytes('external');
    await saveTabToDisk(tab);
    t.assert(
      f.state.writes === 0 && f.state.reads === n && t.text(f.state.bytes) === 'external',
      'no-op save altered data',
    );
  },
  save_snapshot_and_close_protection: async () => {
    const g = t.gate(),
      ready = t.gate(),
      f = t.file('old', {
        onWrite: async () => {
          ready.resolve();
          await g.promise;
        },
      });
    const dir = {
      name: 'root',
      async *entries() {
        yield [f.h.name, f.h];
      },
    };
    await loadDirectory(dir, ++workspaceRequest);
    const a = getActiveTab();
    t.edit(a, 'first');
    a.headerEl.querySelector('.btn-save').click();
    await ready.promise;
    const reload = a.headerEl.querySelector('[aria-label="再読み込み"]');
    t.assert(
      refreshWorkspaceBtn.disabled &&
        reload.disabled &&
        reload.parentElement.tabIndex === 0 &&
        reload.dataset.tooltip.includes('保存中'),
      'reload available during save',
    );
    t.edit(a, 'second');
    await closeTab(a.id);
    await closeAllTabs();
    await revertTabDraft(a);
    t.assert(!a.disposed && a.isSaving && a.draftText === 'second', 'saving draft discarded');
    g.resolve();
    await t.until(() => !a.isSaving);
    t.assert(
      !refreshWorkspaceBtn.disabled && !a.headerEl.querySelector('[aria-label="再読み込み"]').disabled,
      'reload disabled after save',
    );
    t.assert(
      t.text(f.state.bytes) === 'first' &&
        a.savedText === 'first' &&
        a.draftText === 'second' &&
        a.isDirty &&
        !a.justSaved,
      'save snapshot wrong',
    );
    const close = closeTab(a.id);
    await t.confirm(false);
    await close;
    t.assert(!a.disposed, 'cancel failed');
  },
  external_change_before_save: async () => {
    const f = t.file('old');
    await t.ws([f.entry], { writable: true });
    const a = getActiveTab();
    t.edit(a, 'mine');
    f.state.bytes = t.bytes('external');
    await saveTabToDisk(a);
    t.assert(
      f.state.opened === 0 &&
        a.isDirty &&
        t.text(f.state.bytes) === 'external' &&
        t.notice().includes('外部'),
      'external file overwritten',
    );
  },
  external_change_during_write: async () => {
    const f = t.file('old', {
      onWrite: async (s) => {
        s.bytes = t.bytes('external');
      },
    });
    await t.ws([f.entry], { writable: true });
    const a = getActiveTab();
    t.edit(a, 'mine');
    await saveTabToDisk(a);
    t.assert(
      f.state.aborts === 1 && f.state.closes === 0 && a.isDirty && t.text(f.state.bytes) === 'external',
      'mid-write conflict not aborted',
    );
  },
  write_close_failure_retry: async () => {
    const f = t.file('old', { writeError: true });
    await t.ws([f.entry], { writable: true });
    const a = getActiveTab();
    t.edit(a, 'changed');
    await saveTabToDisk(a);
    t.assert(
      f.state.aborts === 1 && a.isDirty && !a.isSaving && t.text(f.state.bytes) === 'old',
      'write error lost data',
    );
    f.options.writeError = false;
    f.options.closeError = true;
    await saveTabToDisk(a);
    t.assert(f.state.aborts === 2 && a.isDirty && t.text(f.state.bytes) === 'old', 'close error lost data');
    f.options.closeError = false;
    await saveTabToDisk(a);
    t.assert(!a.isDirty && t.text(f.state.bytes) === 'changed', 'retry failed');
  },
  permission_denied: async () => {
    const f = t.file('old', { permission: 'denied' });
    await t.ws([f.entry], { writable: true });
    const a = getActiveTab();
    t.edit(a, 'new');
    await saveTabToDisk(a);
    t.assert(f.state.opened === 0 && a.isDirty && !a.isSaving, 'permission failure lost draft');
  },
  bom_crlf_preserved: async () => {
    const f = t.file(new Uint8Array([239, 187, 191, ...t.bytes('one\r\ntwo\r\n')]));
    await t.ws([f.entry], { writable: true });
    const a = getActiveTab();
    t.edit(a, 'one\nthree\n');
    await saveTabToDisk(a);
    t.assert(
      bytesEqual(f.state.bytes, new Uint8Array([239, 187, 191, ...t.bytes('one\r\nthree\r\n')])) &&
        !a.isDirty,
      'BOM/CRLF changed',
    );
  },
  draft_control_byte_write_blocked: async () => {
    const file = t.file('original');
    await t.ws([file.entry], { writable: true });
    const tab = getActiveTab();
    const draft = 'test\x00data';
    t.edit(tab, draft);
    const result = await saveTabToDisk(tab);
    t.assert(!result.ok && file.state.opened === 0 && file.state.writes === 0, 'unsafe draft was written');
    t.assert(
      tab.isDirty &&
        tab.draftText === draft &&
        tab.textareaEl.value === draft &&
        tab.savedText === 'original' &&
        t.text(file.state.bytes) === 'original' &&
        t.notice().includes('制御文字'),
      'control byte warning, draft or original lost',
    );
    t.edit(tab, '修正済み\tテキスト\n');
    t.assert((await saveTabToDisk(tab)).ok && file.state.writes === 1 && !tab.isDirty, 'safe retry blocked');
  },
  unsafe_encoding_write_blocked: async () => {
    const f = t.file(new Uint8Array([0x82, 0xa0]));
    await t.ws([f.entry], { writable: true });
    const a = getActiveTab();
    t.assert(!a.canSave && a.savedText === 'あ', 'encoding detection');
    t.edit(a, 'い');
    await saveTabToDisk(a);
    t.assert(
      f.state.opened === 0 && a.isDirty && a.headerEl.querySelector('.btn-save').disabled,
      'unsafe save allowed',
    );
  },
  single_late_dirty: async () => {
    const g = t.gate();
    await t.ws([t.entry('a.txt', 'a'), t.entry('b.txt', 'b', g.promise)]);
    await setTabMode('single');
    const a = getActiveTab(),
      opening = openFile('b.txt');
    t.edit(a, 'new a');
    g.resolve();
    await t.confirm(false);
    await opening;
    t.assert(getActiveTab() === a && a.isDirty && !a.disposed, 'late edit lost');
    const again = openFile('b.txt');
    await t.confirm(true);
    await again;
    t.assert(getActiveTab().path === 'b.txt' && a.disposed, 'confirmed switch failed');
  },
  confirmation_snapshot: async () => {
    await t.ws([t.entry('a.txt', 'a'), t.entry('b.txt', 'b')]);
    await setTabMode('single');
    const a = getActiveTab();
    t.edit(a, 'first');
    const opening = openFile('b.txt');
    await t.until(() => !confirmBarEl.classList.contains('hidden'));
    t.edit(a, 'second');
    resolveInlineConfirm(true);
    await opening;
    t.assert(getActiveTab() === a && a.draftText === 'second' && a.isDirty, 'stale confirmation lost draft');
  },
  single_latest_intent: async () => {
    const b = t.gate(),
      c = t.gate();
    await t.ws([t.entry('a.txt', 'a'), t.entry('b.txt', 'b', b.promise), t.entry('c.txt', 'c', c.promise)]);
    await setTabMode('single');
    const first = openFile('b.txt'),
      last = openFile('c.txt');
    c.resolve();
    await last;
    b.resolve();
    await first;
    t.assert(openTabs.length === 1 && getActiveTab().path === 'c.txt', 'stale single request mounted');
  },
  multi_deduplicate_latest: async () => {
    const b = t.gate(),
      c = t.gate();
    await t.ws([t.entry('a.txt', 'a'), t.entry('b.txt', 'b', b.promise), t.entry('c.txt', 'c', c.promise)]);
    const first = openFile('b.txt'),
      same = openFile('b.txt'),
      last = openFile('c.txt');
    c.resolve();
    await last;
    b.resolve();
    await Promise.all([first, same]);
    t.assert(
      openTabs.length === 3 &&
        getActiveTab().path === 'c.txt' &&
        openTabs.filter((x) => x.path === 'b.txt').length === 1,
      'duplicate or stale multi request',
    );
  },
  close_all_pending: async () => {
    const g = t.gate();
    await t.ws([t.entry('a.txt', 'a'), t.entry('b.txt', 'b', g.promise)]);
    const p = openFile('b.txt');
    await closeAllTabs();
    g.resolve();
    await p;
    t.assert(
      openTabs.length === 0 && tabPanelsEl.children.length === 0 && pendingOpenPromises.size === 0,
      'closed tabs revived',
    );
  },
  mode_change_pending: async () => {
    const g = t.gate();
    await t.ws([t.entry('a.txt', 'a'), t.entry('b.txt', 'b', g.promise)]);
    const p = openFile('b.txt');
    await setTabMode('single');
    g.resolve();
    await p;
    t.assert(openTabs.length === 1 && getActiveTab().path === 'a.txt', 'old mode result mounted');
  },
  review_pins_target_during_load: async () => {
    const file = t.file('const n = 1;', { name: 'a.js' });
    const directory = t.gate(),
      next = t.gate();
    await t.ws([file.entry, t.entry('b.txt', 'next', next.promise)], { writable: true });
    const tab = getActiveTab();
    const dir = {
      name: 'other',
      async *entries() {
        await directory.promise;
        yield ['new.txt', t.file('different', { name: 'new.txt' }).h];
      },
    };
    const loading = loadDirectory(dir, nextWorkspaceRequest());
    showReferenceReview(tab);
    await t.until(() => !document.getElementById('reference-copy').disabled);
    directory.resolve();
    await loading;
    document.getElementById('reference-close').click();
    t.assert(
      getActiveTab() === tab && !tab.disposed && t.notice().includes('切り替えを中止'),
      'reference target replaced',
    );
    await setTabMode('single');
    const opening = openFile('b.txt');
    openReplacementReview(tab, new File(['const n = 2;'], 'a.js'));
    const approval = document.getElementById('replacement-approved');
    await t.until(() => !approval.disabled);
    approval.click();
    next.resolve();
    await opening;
    t.assert(
      getActiveTab() === tab &&
        !tab.disposed &&
        approval.checked &&
        !document.getElementById('replacement-save').disabled,
      'candidate lost its original target',
    );
    document.getElementById('replacement-cancel').click();
    await t.until(() => !document.getElementById('replacement-target').textContent);
    t.assert(file.state.opened === 0 && file.state.writes === 0, 'review wrote to disk');
    await loadDirectory(dir, nextWorkspaceRequest());
    t.assert(tab.disposed && getActiveTab().path === 'new.txt', 'retry after review blocked');
  },
  workspace_generation: async () => {
    const old = t.gate(),
      next = t.gate();
    await t.ws([t.entry('a.txt', 'a'), t.entry('b.txt', 'old b', old.promise)]);
    const p = openFile('b.txt');
    await t.ws([t.entry('a.txt', 'new a'), t.entry('b.txt', 'new b', next.promise)]);
    const q = openFile('b.txt');
    old.resolve();
    await p;
    t.assert(pendingOpenPromises.has('b.txt'), 'old cleanup deleted new promise');
    next.resolve();
    await q;
    t.assert(getActiveTab().draftText === 'new b' && openTabs.length === 2, 'stale workspace');
    const stale = ++workspaceRequest,
      latest = ++workspaceRequest;
    await t.ws([t.entry('c.txt', 'latest')], { request: latest });
    await t.ws([t.entry('x.txt', 'stale')], { request: stale });
    t.assert(workspaceFiles.has('c.txt') && !workspaceFiles.has('x.txt'), 'older workspace won');
  },
  loading_overlap: async () => {
    const a = t.gate(),
      b = t.gate();
    const p = withLoadingBar(() => a.promise),
      q = withLoadingBar(() => b.promise);
    await t.until(() => loadingBarEl.classList.contains('is-active'));
    a.resolve();
    await p;
    t.assert(loadingBarEl.classList.contains('is-active'), 'loading hidden early');
    b.resolve();
    await q;
    t.assert(!loadingBarEl.classList.contains('is-active') && loadingCount === 0, 'loading stuck');
  },
  reload_and_dirty_protection: async () => {
    const f = t.file('old');
    await t.ws([f.entry], { writable: true });
    let a = getActiveTab();
    f.state.bytes = t.bytes('external');
    a.headerEl.querySelector('[aria-label="再読み込み"]').click();
    await t.until(() => a.disposed && getActiveTab()?.savedText === 'external');
    t.assert(a.disposed && getActiveTab().savedText === 'external', 'reload failed');
    a = getActiveTab();
    t.edit(a, 'my draft');
    f.state.bytes = t.bytes('new external');
    let p = reloadTab(a);
    await t.confirm(false);
    await p;
    t.assert(getActiveTab() === a && a.isDirty, 'cancelled reload lost draft');
    p = reloadTab(a);
    await t.confirm(true);
    await p;
    t.assert(getActiveTab().savedText === 'new external' && a.disposed, 'confirmed reload failed');
  },
  workspace_refresh_and_empty: async () => {
    const a = t.file('a', { name: 'a.txt' }),
      b = t.file('b', { name: 'b.txt' });
    let children = [a.h, b.h];
    const dir = {
      kind: 'directory',
      name: 'root',
      async *entries() {
        for (const h of children) yield [h.name, h];
      },
    };
    await loadDirectory(dir, ++workspaceRequest);
    await openFile('b.txt');
    t.assert(!refreshWorkspaceBtn.disabled, 'folder reload not enabled');
    refreshWorkspaceBtn.focus();
    const tip = document.getElementById('action-tooltip');
    t.assert(tip.textContent.includes('一覧を再取得'), 'enabled reload tooltip missing');
    const anchor = refreshWorkspaceBtn.getBoundingClientRect();
    const bounds = tip.getBoundingClientRect();
    t.assert(bounds.width > 0 && bounds.top <= anchor.bottom + 5, 'enabled reload tooltip too far below');
    refreshWorkspaceBtn.blur();
    const c = t.file('c', { name: 'c.txt' });
    children = [b.h, c.h];
    document.getElementById('btn-refresh-workspace').click();
    await t.until(() => workspaceFiles.has('c.txt') && getActiveTab()?.path === 'b.txt');
    t.assert(
      !workspaceFiles.has('a.txt') && workspaceFiles.has('c.txt') && getActiveTab().path === 'b.txt',
      'refresh failed',
    );
    children = [];
    await loadDirectory(dir, ++workspaceRequest);
    t.assert(workspaceFiles.size === 0 && openTabs.length === 0, 'empty refresh stale');
  },
  workspace_refresh_cancel: async () => {
    const a = t.file('a');
    let children = [a.h];
    const dir = {
      kind: 'directory',
      name: 'root',
      async *entries() {
        for (const h of children) yield [h.name, h];
      },
    };
    await loadDirectory(dir, ++workspaceRequest);
    const tab = getActiveTab();
    t.edit(tab, 'draft');
    children = [];
    const p = loadDirectory(dir, ++workspaceRequest);
    await t.confirm(false);
    await p;
    t.assert(
      getActiveTab() === tab && tab.isDirty && workspaceFiles.has('a.txt'),
      'refresh cancel lost draft',
    );
  },
  enumeration_failure: async () => {
    await t.ws([t.entry('a.txt', 'a')]);
    const a = getActiveTab();
    const dir = {
      kind: 'directory',
      name: 'broken',
      async *entries() {
        throw Error('denied');
      },
    };
    await loadDirectory(dir, ++workspaceRequest);
    t.assert(
      getActiveTab() === a && workspaceFiles.has('a.txt') && t.notice().includes('denied'),
      'failed enumeration replaced workspace',
    );
  },
  oversize_before_read: async () => {
    let read = false;
    await t.ws([
      {
        rawPath: 'root/big.txt',
        size: MAX_FILE_BYTES + 1,
        loadBytes: async () => {
          read = true;
          return t.bytes('x');
        },
      },
    ]);
    t.assert(!read && openTabs.length === 0 && t.notice().includes('上限'), 'oversize loaded');
    let called = false;
    try {
      await readFileBytes({
        size: MAX_FILE_BYTES + 1,
        arrayBuffer: async () => {
          called = true;
        },
      });
    } catch (_) {}
    t.assert(!called, 'oversize buffer allocated');
  },
  tab_count_limit: async () => {
    const entries = Array.from({ length: MAX_TABS + 1 }, (_, i) =>
      t.entry(`${String(i).padStart(2, '0')}.txt`, String(i)),
    );
    await t.ws(entries);
    for (let i = 1; i < entries.length; i++) await openFile(`${String(i).padStart(2, '0')}.txt`);
    t.assert(openTabs.length === MAX_TABS && t.notice().includes('上限'), 'tab count unbounded');
  },
  csv_cell_cap_full_source: async () => {
    const row = Array(100).fill('x').join(','),
      text = Array(2001).fill(row).join('\n');
    await t.ws([t.entry('data.csv', text)]);
    const a = getActiveTab();
    t.assert(
      a.renderedWrapEl.querySelectorAll('td,th').length <= MAX_TABLE_CELLS &&
        a.tabularStats.rowCount === 2001,
      'cell cap wrong',
    );
    await t.fillCsv(a);
    t.assert(a.renderedWrapEl.querySelector('.csv-more-bar button').disabled, 'cap not communicated');
    a.headerEl.querySelector('button[aria-label="ソース表示"]').click();
    await t.until(() => Boolean(a.renderedWrapEl.querySelector('pre')));
    t.assert(a.renderedWrapEl.querySelector('pre').textContent === text, 'full source unavailable');
  },
  zip_valid_archive: async () => {
    const z = new window.JSZip();
    z.file('root/README.txt', 'zip hello');
    z.file('root/sub/b.txt', 'zip b');
    const b = await z.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
    t.assert(inspectZip(b) >= 2, 'valid ZIP rejected');
    await ingestZipFile(new File([b], 'test.zip'));
    await openFile('README.txt');
    t.assert(getActiveTab()?.draftText === 'zip hello', 'ZIP read failed: ' + t.notice());
    await closeAllTabs();
    await openFile('README.txt');
    t.assert(getActiveTab().draftText === 'zip hello', 'ZIP reopen failed');
  },
  zip_rejected_replacement: async () => {
    const zip = new window.JSZip();
    zip.file('a.txt', 'original');
    zip.file('b.txt', 'second');
    const bytes = await zip.generateAsync({ type: 'uint8array' });
    await ingestZipFile(new File([bytes], 'original.zip'));
    t.assert(!(await t.ws([])), 'empty replacement was accepted');
    await openFile('b.txt');
    t.assert(getActiveTab()?.draftText === 'second', 'rejected replacement broke ZIP reads');
  },
  zip_crc_mismatch: async () => {
    const zip = new window.JSZip();
    zip.file('original.txt', 'original');
    const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'STORE' });
    const view = new DataView(bytes.buffer);
    const dataOffset = 30 + view.getUint16(26, true) + view.getUint16(28, true);
    bytes[dataOffset] = 88;
    await ingestZipFile(new File([bytes], 'broken.zip'));
    t.assert(!getActiveTab() && t.notice().includes('CRC32'), 'corrupted ZIP content was displayed');
  },
  reload_blocks_save: async () => {
    const f = t.file('old');
    await t.ws([f.entry, t.entry('other.txt', 'other')], { writable: true });
    const tab = getActiveTab();
    t.edit(tab, 'draft');
    const pending = reloadTab(tab);
    await t.until(() => !confirmBarEl.classList.contains('hidden'));
    await saveTabToDisk(tab);
    t.assert(f.state.writes === 0 && tab.isDirty, 'saved during reload');
    const wrapper = tab.headerEl.querySelector('.reload-tooltip');
    t.assert(wrapper.tabIndex === 0, 'disabled reload reason not focusable');
    await openFile('other.txt');
    t.assert(wrapper.tabIndex === -1, 'inactive reload reason focusable');
    await openFile(tab.path);
    t.assert(wrapper.tabIndex === 0, 'active reload reason focus not restored');
    resolveInlineConfirm(false);
    await pending;
    await saveTabToDisk(tab);
    t.assert(t.text(f.state.bytes) === 'draft', 'save did not recover after reload cancellation');
  },
  reload_noneditable_controls: async () => {
    for (const [name, content] of [
      ['a.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>'],
      ['a.pdf', 'pdf'],
    ]) {
      const f = t.file(content, { name });
      await t.ws([f.entry, t.entry('other.txt', 'other')], { writable: true });
      await openFile(name);
      const tab = getActiveTab();
      const reload = tab.bodyEl.querySelector('[aria-label="再読み込み"]');
      const wrapper = reload.parentElement;
      const gate = t.gate();
      const getFile = f.h.getFile;
      f.h.getFile = async () => {
        await gate.promise;
        return getFile();
      };
      const pending = reloadTab(tab);
      t.assert(
        reload.disabled && wrapper.tabIndex === 0 && reload.dataset.tooltip.includes('再読み込み中'),
        'noneditable reload state not shown',
      );
      await openFile('other.txt');
      t.assert(wrapper.tabIndex === -1, 'inactive noneditable reload focusable');
      gate.resolve();
      await pending;
      t.assert(!tab.disposed && !reload.disabled, 'cancelled noneditable reload not restored');
      await openFile(name);
      t.assert(!wrapper.hasAttribute('tabindex') && reload.tabIndex === 0, 'reload focus not restored');
    }
  },
  markdown_image_cache_cleanup: async () => {
    const pixel = Uint8Array.from(
      atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+Wk3sAAAAASUVORK5CYII='),
      (c) => c.charCodeAt(0),
    );
    await t.ws([
      t.entry('README.md', '![image](pixel.png)'),
      { rawPath: 'root/pixel.png', loadBytes: async () => pixel },
    ]);
    const tab = getActiveTab();
    t.assert(tab.blobUrls.size === 1 && tab.imageBytes === pixel.length, 'image not retained');
    t.edit(tab, '# No image');
    await exitEditMode(tab);
    t.assert(tab.blobUrls.size === 0 && tab.imageBytes === 0, 'stale image retained');
  },
  edit_tab_budget: async () => {
    await t.ws([t.entry('a.txt', 'a'), t.entry('b.txt', 'b'), t.entry('c.txt', 'c')]);
    const a = getActiveTab();
    await openFile('b.txt');
    const tab = getActiveTab();
    a.currentByteLength = MAX_TAB_BYTES - 1;
    t.edit(tab, 'new draft');
    await exitEditMode(tab);
    t.assert(tab.isDirty && tab.draftText === 'new draft', 'oversized draft lost');
    t.assert(tab.renderedWrapEl.textContent.includes('上限'), 'oversized preview rendered');
    await openFile('c.txt');
    t.assert(openTabs.length === 2, 'new tab bypassed budget');
  },
  toc_source_offsets: async () => {
    const text = '---\ntitle: example\n---\n\nFirst\n=====\n\n````md\n```\n# Not heading\n````\n\n## Second';
    await t.ws([t.entry('README.md', text)]);
    const tab = getActiveTab();
    enterEditMode(tab);
    const buttons = [...tocStickyEl.querySelectorAll('button')];
    t.assert(buttons.length === 2, 'source headings mismatch');
    buttons[1].click();
    t.assert(tab.textareaEl.selectionStart === text.indexOf('## Second'), 'wrong source offset');
  },
  tree_focus_and_identity: async () => {
    await t.ws([t.entry('a.txt', 'a'), t.entry('sub/b.txt', 'b')]);
    const btn = fileTreeEl.querySelector('[data-dir-key="sub"]');
    btn.focus();
    btn.click();
    t.assert(document.activeElement?.dataset.dirKey === 'sub', 'tree focus lost');
    const sibling = fileTreeEl.querySelector('[data-file-path="a.txt"]');
    document.activeElement.click();
    t.assert(fileTreeEl.querySelector('[data-file-path="a.txt"]') === sibling, 'unrelated tree rebuilt');
    const file = fileTreeEl.querySelector('[data-file-path="a.txt"]');
    await openFile('sub/b.txt');
    t.assert(fileTreeEl.querySelector('[data-file-path="a.txt"]') === file, 'tree rebuilt on tab switch');
  },
  markdown_parse_limits: async () => {
    const text = '# x\n\n'.repeat(50001);
    await t.ws([t.entry('README.md', text)]);
    const tab = getActiveTab();
    t.assert(
      tab.renderedWrapEl.querySelector('pre')?.textContent === text &&
        tab.renderedWrapEl.textContent.includes('上限'),
      'large Markdown did not fall back to full source',
    );
    enterEditMode(tab);
    t.assert(!tocStickyEl.querySelector('button'), 'oversized Markdown still produced a TOC');
  },
  large_workspace_tree: async () => {
    for (const count of [1000, 5000, 20000]) {
      const entries = Array.from({ length: count }, (_, i) =>
        t.entry(`file-${String(i).padStart(5, '0')}.txt`, 'sample'),
      );
      const start = performance.now();
      await t.ws(entries);
      const loaded = performance.now();
      if (window.__lfvPerfStrict) t.assert(loaded - start < 1200, 'tree load exceeded 1200ms');
      const first = fileTreeEl.querySelector('[data-file-path="file-00000.txt"]');
      t.assert(fileTreeEl.querySelectorAll('.tree-file-btn').length === count, 'tree entry count mismatch');
      t.assert(
        getComputedStyle(first).contentVisibility === 'auto',
        'off-screen tree row rendering is not deferred',
      );
      await openFile('file-00001.txt');
      const switched = performance.now();
      t.assert(fileTreeEl.querySelector('[data-file-path="file-00000.txt"]') === first, 'tree rebuilt');
      filterQuery = 'file-00001.txt';
      await renderTree();
      const filtered = performance.now();
      t.assert(fileTreeEl.querySelectorAll('.tree-file-btn').length === 1, 'filter failed');
      filterQuery = '';
      await renderTree();
      const cleared = performance.now();
      t.assert(fileTreeEl.querySelectorAll('.tree-file-btn').length === count, 'filter clear lost entries');
      if (window.__lfvPerfStrict) {
        t.assert(switched - loaded < 200, 'file switch exceeded 200ms');
        t.assert(filtered - switched < 200, 'narrow filter exceeded 200ms');
        t.assert(cleared - filtered < 1200, 'clear filter exceeded 1200ms');
      }
      console.log(
        `LFV_PERF count=${count} load=${(loaded - start).toFixed(1)}ms switch=${(switched - loaded).toFixed(1)}ms filter=${(filtered - switched).toFixed(1)}ms clear=${(cleared - filtered).toFixed(1)}ms`,
      );
    }
  },
  large_tree_filter_cancellation: async () => {
    const entries = Array.from({ length: 5000 }, (_, i) =>
      t.entry('group/file-' + String(i).padStart(5, '0') + '.txt', 'sample'),
    );
    await t.ws(entries);
    filterQuery = 'file-00001.txt';
    await renderTree();
    t.assert(fileTreeEl.querySelectorAll('.tree-file-btn').length === 1, 'narrow filter failed');
    filterQuery = 'file-';
    const broad = renderTree();
    filterQuery = 'file-00002.txt';
    await renderTree();
    await broad;
    t.assert(
      fileTreeEl.querySelectorAll('.tree-file-btn').length === 1 &&
        treeFileButtons.has('group/file-00002.txt'),
      'superseded filter overwrote current results',
    );
    filterQuery = '';
    await renderTree();
    t.assert(fileTreeEl.querySelectorAll('.tree-file-btn').length === 5000, 'clearing filter lost files');
  },
  tree_focus_during_rebuild: async () => {
    const entries = Array.from({ length: 5000 }, (_, i) => t.entry('group/file-' + i + '.txt', 'sample'));
    await t.ws(entries);
    fileTreeEl.querySelector('.tree-file-btn').focus();
    filterQuery = 'file-';
    const rendering = renderTree();
    filterInputEl.focus();
    await rendering;
    t.assert(document.activeElement === filterInputEl, 'tree restored outdated focus');
  },
  directory_heavy_search_yields: async () => {
    const entries = Array.from({ length: 200 }, (_, i) =>
      t.entry('group' + i + '/a/b/c/d/e/file.txt', 'sample'),
    );
    await t.ws(entries);
    filterQuery = 'file.txt';
    let done = false;
    const rendering = renderTree().then(() => {
      done = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    t.assert(!done, 'directory-heavy search did not yield');
    await rendering;
    t.assert(
      fileTreeEl.querySelectorAll('.tree-file-btn').length === 200,
      'directory-heavy search lost files',
    );
  },
  nested_tree_expansion_yields: async () => {
    const entries = Array.from({ length: 5000 }, (_, i) =>
      t.entry('parent/child/file-' + i + '.txt', 'sample'),
    );
    entries.push(t.entry('sibling.txt', 'sibling'));
    await t.ws(entries);
    await renderTree();
    const sibling = treeFileButtons.get('sibling.txt');
    const parent = treeDirButtons.get('parent');
    expandedDirs.delete('parent');
    treeRevision++;
    updateTreeDirectory(parent);
    await renderTree();
    const closed = treeDirButtons.get('parent');
    expandedDirs.add('parent');
    treeRevision++;
    updateTreeDirectory(closed);
    let done = false;
    const started = performance.now();
    const rendering = renderTree().then(() => {
      done = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    t.assert(!done, 'nested tree was rebuilt synchronously');
    await rendering;
    t.assert(fileTreeEl.querySelectorAll('.tree-file-btn').length === 5001, 'nested files missing');
    t.assert(treeFileButtons.get('sibling.txt') === sibling, 'unrelated subtree was rebuilt');
    const expandMs = performance.now() - started;
    const collapseStart = performance.now();
    treeDirButtons.get('parent').click();
    await renderTree();
    const collapseMs = performance.now() - collapseStart;
    console.log(
      'LFV_PERF nested-expand=' + expandMs.toFixed(1) + 'ms collapse=' + collapseMs.toFixed(1) + 'ms',
    );
    if (window.__lfvPerfStrict) t.assert(expandMs < 1200 && collapseMs < 500, 'nested tree exceeded budget');
  },
  incremental_tree_and_tabs: async () => {
    const entries = Array.from({ length: 1000 }, (_, i) => t.entry(`file-${i}.txt`, 'sample'));
    await t.ws(entries);
    const a = getActiveTab();
    await openFile('file-1.txt');
    await openFile('file-2.txt');
    const aButton = fileTreeEl.querySelector(`[data-file-path="${a.path}"]`);
    const aTab = tabStripEl.querySelector(`[data-tab-id="${a.id}"]`);
    const inactive = findTabByPath('file-1.txt').panelEl;
    let scans = 0;
    const treeQuery = fileTreeEl.querySelectorAll;
    const panelQuery = inactive.querySelectorAll;
    fileTreeEl.querySelectorAll = (...args) => {
      scans++;
      return treeQuery.apply(fileTreeEl, args);
    };
    inactive.querySelectorAll = (...args) => {
      scans++;
      return panelQuery.apply(inactive, args);
    };
    try {
      activateTab(a.id);
    } finally {
      fileTreeEl.querySelectorAll = treeQuery;
      inactive.querySelectorAll = panelQuery;
    }
    t.assert(scans === 0, 'unchanged tree or inactive panel was scanned');
    t.assert(aButton.getAttribute('aria-current') === 'page', 'active tree item missing');
    t.assert(tabStripEl.querySelector(`[data-tab-id="${a.id}"]`) === aTab, 'tab bar rebuilt');
    filterInputEl.value = 'file-1.txt';
    filterInputEl.dispatchEvent(new Event('input'));
    t.assert(treeFileButtons.size === 1000, 'search did not debounce');
    await t.until(() => treeFileButtons.size === 1);
    filterInputEl.value = '';
    filterInputEl.dispatchEvent(new Event('input'));
    await t.until(() => treeFileButtons.size === 1000);
  },
  csv_render_yields: async () => {
    const text = Array(1000).fill(Array(100).fill('x').join(',')).join('\n');
    await t.ws([t.entry('a.txt', 'a'), t.entry('wide.csv', text)]);
    let complete = false;
    const pending = openFile('wide.csv').then(() => {
      complete = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    t.assert(!complete, 'wide table was built in one task');
    await pending;
    const table = getActiveTab().renderedWrapEl.querySelector('table');
    t.assert(
      getActiveTab().renderedWrapEl.querySelectorAll('td,th').length === 5100,
      'initial wide CSV exceeded its cell budget',
    );
    await t.fillCsv(getActiveTab());
    t.assert(getActiveTab().renderedWrapEl.querySelectorAll('td,th').length === 100000, 'table incomplete');
    t.assert(
      table.classList.contains('csv-table-fixed') && getComputedStyle(table).tableLayout === 'fixed',
      'large CSV did not use fixed table layout',
    );
  },
  unchanged_preview_reused: async () => {
    await t.ws([t.entry('README.md', '# Heading\n\nBody')]);
    const tab = getActiveTab();
    const heading = tab.headings[0];
    enterEditMode(tab);
    await exitEditMode(tab);
    t.assert(tab.headings[0] === heading, 'unchanged Markdown was rendered again');
  },
  csv_edit_undo_restores_append: async () => {
    const text = ['header,value', ...Array(1300).fill('a,b')].join('\n');
    await t.ws([t.entry('a.csv', text)]);
    const tab = getActiveTab();
    t.edit(tab, text + 'x');
    t.edit(tab, text);
    await exitEditMode(tab);
    const table = tab.renderedWrapEl.querySelector('table');
    const before = table.tBodies[0].rows.length;
    const more = tab.renderedWrapEl.querySelector('.csv-more-bar button');
    more.click();
    await t.until(() => table.tBodies[0].rows.length > before);
    t.assert(
      table.tBodies[0].rows.length === 1300 && !tab.renderedWrapEl.querySelector('.csv-more-bar'),
      'undo disabled CSV append',
    );
  },
  committed_image_tab_capacity_and_reopen: async () => {
    const started = t.gate();
    const release = t.gate();
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"/>';
    const fillers = Array.from({ length: MAX_TABS - 3 }, (_, i) => 'file-' + i + '.txt');
    let reads = 0;
    await t.ws(
      [
        t.entry('a.txt', 'a'),
        ...fillers.map((name) => t.entry(name, 'x')),
        t.entry('image.md', '![pixel](pixel.svg)'),
        t.entry('z.txt', 'z'),
        {
          rawPath: 'root/pixel.svg',
          size: t.bytes(svg).length,
          loadBytes: async () => {
            if (++reads === 1) {
              started.resolve();
              await release.promise;
            }
            return t.bytes(svg);
          },
        },
      ],
      { preferredRelPath: 'a.txt' },
    );
    for (const name of fillers) await openFile(name);
    const pending = openFile('image.md');
    try {
      await started.promise;
      const old = findTabByPath('image.md');
      t.assert(openTabs.length === MAX_TABS - 1 && old, 'image tab not committed');
      await openFile('z.txt');
      t.assert(openTabs.length === MAX_TABS && findTabByPath('z.txt'), 'committed tab counted twice');
      await closeTab(old.id);
      await openFile('image.md');
      const replacement = findTabByPath('image.md');
      t.assert(
        replacement && replacement !== old && replacement.blobUrls.has('pixel.svg') && reads === 2,
        'closed image tab could not reopen during stale read',
      );
      t.assert(openTabs.length === MAX_TABS, 'reopened tab count incorrect');
    } finally {
      release.resolve();
      await pending;
    }
    t.assert(
      activeLoads === 0 && pendingReadBytes === 0 && pendingOpenPromises.size === 0,
      'image tab retained loading state',
    );
  },
  markdown_image_concurrency: async () => {
    const gates = Array.from({ length: MAX_PENDING_LOADS + 2 }, () => t.gate());
    const names = gates.map((_, i) => 'doc-' + i + '.md');
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"/>';
    let reads = 0;
    let inFlight = 0;
    let peak = 0;
    await t.ws([
      ...names.map((name) => t.entry(name, '# Original')),
      {
        rawPath: 'root/pixel.svg',
        size: t.bytes(svg).length,
        loadBytes: async () => {
          const gate = gates[reads++];
          inFlight++;
          peak = Math.max(peak, inFlight);
          try {
            await gate.promise;
            return t.bytes(svg);
          } finally {
            inFlight--;
          }
        },
      },
    ]);
    for (const name of names) await openFile(name);
    const tabs = names.map((name) => findTabByPath(name));
    const renders = tabs.map((tab) => {
      t.edit(tab, '![pixel](pixel.svg)');
      return exitEditMode(tab);
    });
    try {
      await t.until(() => reads >= MAX_PENDING_LOADS && loadCapacityWaiters.size === 2);
      t.assert(reads === MAX_PENDING_LOADS, 'image concurrency limit exceeded');
      const cancelled = tabs[tabs.length - 1];
      t.edit(cancelled, '# Original');
      await exitEditMode(cancelled);
      await t.until(() => loadCapacityWaiters.size === 1);
      gates[0].resolve();
      await t.until(() => reads === MAX_PENDING_LOADS + 1);
      t.assert(peak === MAX_PENDING_LOADS, 'queued image exceeded concurrency limit');
    } finally {
      for (const gate of gates) gate.resolve();
      await Promise.all(renders);
    }
    t.assert(
      reads === MAX_PENDING_LOADS + 1 &&
        activeLoads === 0 &&
        pendingReadBytes === 0 &&
        loadCapacityWaiters.size === 0,
      'image concurrency slot leaked or cancelled read started',
    );
    t.assert(tabs[tabs.length - 1].blobUrls.size === 0, 'cancelled image retained URL');
  },
  csv_cancelled_append: async () => {
    const text = Array(1000).fill(Array(100).fill('cell').join(',')).join('\n');
    await t.ws([t.entry('a.csv', text)]);
    const tab = getActiveTab();
    const oldTable = tab.renderedWrapEl.querySelector('table');
    const before = oldTable.tBodies[0].rows.length;
    const more = tab.renderedWrapEl.querySelector('.csv-more-bar button');
    more.click();
    tab.csvShowingSource = true;
    await renderEditableTabView(tab);
    await new Promise((resolve) => setTimeout(resolve, 20));
    t.assert(
      oldTable.tBodies[0].rows.length === before && !tab.renderedWrapEl.querySelector('table'),
      'obsolete batch committed',
    );
    t.assert(tab.renderedWrapEl.querySelector('pre').textContent === text, 'source changed');
    t.assert(availablePreviewElements(null) === MAX_PREVIEW_ELEMENTS, 'cancelled batch retained reservation');
  },
  csv_long_header_wrap: async () => {
    const header = ['VERY_LONG_COLUMN_HEADER'.repeat(8), ...Array(11).fill('column')].join(',');
    await t.ws([t.entry('a.csv', header + '\n' + Array(12).fill('value').join(','))]);
    const th = getActiveTab().renderedWrapEl.querySelector('th');
    t.assert(th.textContent === header.split(',')[0], 'header text lost');
    const range = document.createRange();
    range.selectNodeContents(th);
    const bounds = th.getBoundingClientRect();
    for (const rect of range.getClientRects())
      t.assert(rect.right <= bounds.right + 1, 'header overlaps next column');
  },
  edit_exit_parser_failure: async () => {
    await t.ws([t.entry('a.md', '# Before')]);
    const tab = getActiveTab();
    t.edit(tab, '# Latest');
    const marked = window.marked;
    try {
      window.marked = {
        ...marked,
        parse() {
          throw new Error('test parse failure');
        },
      };
      await exitEditMode(tab);
      t.assert(
        !tab.isEditing && !tab.panelEl.classList.contains('is-editing'),
        'editor state remained active',
      );
      t.assert(
        tab.headerEl.querySelector('[aria-label="編集"]') &&
          tab.renderedWrapEl.querySelector('pre')?.textContent === '# Latest',
        'view controls or source missing',
      );
      t.assert(tab.isDirty && tab.previewBudgetFallback, 'draft or retry lost');
    } finally {
      window.marked = marked;
    }
    await renderEditableTabView(tab);
    t.assert(tab.renderedWrapEl.querySelector('h1')?.textContent === 'Latest', 'retry failed');
  },
  image_waits_for_read_capacity: async () => {
    const gate1 = t.gate();
    const gate2 = t.gate();
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"/>';
    let imageReads = 0;
    await t.ws(
      [
        t.entry('a.txt', 'other'),
        { ...t.entry('b.txt', 'b', gate1.promise), size: MAX_FILE_BYTES },
        { ...t.entry('c.txt', 'c', gate2.promise), size: MAX_FILE_BYTES - 1024 },
        t.entry('d.md', '![pixel](pixel.svg)'),
        t.entry('e.md', '![pixel](pixel.svg)'),
        {
          rawPath: 'root/pixel.svg',
          size: 2048,
          loadBytes: async () => {
            imageReads++;
            return t.bytes(svg);
          },
        },
      ],
      { preferredRelPath: 'a.txt' },
    );
    const b = openFile('b.txt');
    const c = openFile('c.txt');
    await t.until(() => activeLoads === 2);
    const d = openFile('d.md');
    await t.until(() => loadCapacityWaiters.size === 1);
    t.assert(imageReads === 0 && getActiveTab().path === 'd.md', 'image did not wait after tab commitment');
    const dTab = getActiveTab();
    const e = openFile('e.md');
    await t.until(() => loadCapacityWaiters.size === 2);
    await closeTab(getActiveTab().id);
    await e;
    t.assert(loadCapacityWaiters.size === 1 && imageReads === 0, 'closed image wait retained capacity');
    gate1.resolve();
    await d;
    t.assert(
      imageReads === 1 && dTab.blobUrls.has('pixel.svg'),
      'image did not retry after capacity returned',
    );
    gate2.resolve();
    await Promise.all([b, c]);
    t.assert(pendingReadBytes === 0 && loadCapacityWaiters.size === 0, 'capacity leaked');
  },
  reload_closed_tab_cancels: async () => {
    const f = t.file('initial', { name: 'a.txt' });
    await t.ws([f.entry], { writable: true });
    const tab = getActiveTab();
    const started = t.gate();
    const release = t.gate();
    const original = f.h.getFile;
    f.h.getFile = async () => {
      started.resolve();
      await release.promise;
      return original();
    };
    const loading = reloadTab(tab);
    await started.promise;
    const signal = tab.reloadController.signal;
    await closeTab(tab.id);
    t.assert(signal.aborted, 'closed tab did not cancel reload');
    release.resolve();
    await loading;
    t.assert(
      !getActiveTab() && activeLoads === 0 && pendingReadBytes === 0,
      'closed reload retained resources',
    );
  },
  inactive_table_width_and_focus: async () => {
    const text = ['header,header2', 'CSV_SENTINEL_8472,b', ...Array(1498).fill('a,b')].join('\n');
    await t.ws([t.entry('a.csv', text), t.entry('b.txt', 'other')]);
    const tab = getActiveTab();
    const width = tab.panelEl.getBoundingClientRect().width;
    const more = tab.renderedWrapEl.querySelector('.csv-more-bar button');
    t.assert(more && more.tabIndex === 0, 'active CSV control not focusable');
    await openFile('b.txt');
    t.assert(tab.panelEl.getBoundingClientRect().width === width, 'inactive table width changed');
    t.assert(
      more.tabIndex === -1 && document.body.innerText.includes('CSV_SENTINEL_8472'),
      'inactive CSV focus or DOM lost',
    );
    await openFile('a.csv');
    t.assert(
      more.tabIndex === 0 && tab.panelEl.getBoundingClientRect().width === width,
      'focus not restored',
    );
    await openFile('b.txt');
  },
  tree_model_entry_cap: async () => {
    await t.ws([t.entry('old.txt', 'old')]);
    const previous = getActiveTab();
    const entries = Array.from({ length: 1000 }, (_, i) =>
      t.entry(`d${i}/${Array(52).fill('d').join('/')}/a.txt`, 'x'),
    );
    t.assert(!(await t.ws(entries)), 'generated directories bypassed tree limit');
    t.assert(getActiveTab() === previous && workspaceFiles.has('old.txt'), 'workspace was discarded');
  },
  inactive_scroll_focus: async () => {
    const header = Array.from({ length: 40 }, (_, i) => 'column-' + i).join(',');
    const row = Array(40).fill('value').join(',');
    await t.ws([t.entry('wide.csv', header + '\n' + row), t.entry('other.txt', 'other')]);
    await setTabMode('multi');
    await openFile('wide.csv');
    const tab = getActiveTab();
    await openFile('other.txt');
    const scroll = tab.renderedWrapEl.querySelector('.csv-table-wrap');
    t.assert(
      scroll && scroll.tabIndex === -1,
      'inactive CSV scroller remains focusable: found=' +
        Boolean(scroll) +
        ', tabindex=' +
        (scroll ? scroll.getAttribute('tabindex') : 'missing') +
        ', panelInactive=' +
        tab.panelEl.classList.contains('is-inactive') +
        ', mode=' +
        tabMode +
        ', tabs=' +
        openTabs.length +
        ', active=' +
        (getActiveTab()?.path || 'none') +
        ', kind=' +
        tab.kind +
        ', editable=' +
        tab.editable,
    );
    const sentinel = document.createElement('button');
    sentinel.type = 'button';
    sentinel.textContent = 'keyboard test sentinel';
    sentinel.tabIndex = 0;
    scroll.parentNode.insertBefore(sentinel, scroll);
    window.__lfvFocusTest = { sentinel, scroll };
  },
  toc_large_render_completes: async () => {
    await t.ws([t.entry('README.md', '# Heading\n\n'.repeat(1200))]);
    await t.until(() => tocStickyEl.querySelectorAll('.toc-btn').length === 1000);
    t.assert(tocStickyEl.textContent.includes('先頭1,000件'), 'large TOC truncation label missing');
  },
  toc_cache_reuse: async () => {
    await t.ws([t.entry('README.md', '# One\n\n## Two')]);
    const tab = getActiveTab();
    tab.editableHeadingCache = null;
    const first = getEditableHeadings(tab, tab.draftText);
    const second = getEditableHeadings(tab, tab.draftText);
    t.assert(first.length === 2 && first === second, 'heading parse result was not reused');
  },
  markdown_render_yields: async () => {
    await t.ws([t.entry('README.md', '# Small')]);
    const tab = getActiveTab();
    tab.draftText = '# Heading\n\n'.repeat(20000);
    tab.editableHeadingCache = null;
    let yielded = false;
    const timer = new Promise((resolve) =>
      setTimeout(() => {
        yielded = true;
        resolve();
      }, 0),
    );
    let completed = false;
    let afterSanitize = false;
    const sanitized = t.gate();
    const sanitize = window.DOMPurify.sanitize;
    window.DOMPurify.sanitize = (...args) => {
      const result = sanitize(...args);
      setTimeout(() => {
        afterSanitize = !completed;
        sanitized.resolve();
      }, 0);
      return result;
    };
    try {
      const rendering = renderMarkdownBodyInto(
        tab,
        workspaceFiles.get(tab.path),
        tab.draftText,
        tab.renderedWrapEl,
        () => true,
      ).then(() => {
        completed = true;
      });
      await timer;
      t.assert(yielded && !completed, 'Markdown rendering did not yield to the event loop');
      await sanitized.promise;
      t.assert(afterSanitize, 'Markdown did not yield after sanitization');
      await rendering;
    } finally {
      window.DOMPurify.sanitize = sanitize;
    }
    t.assert(tab.headings.length === 20000, 'Markdown heading output was incomplete');
  },
  cancelled_single_read_releases_capacity: async () => {
    await t.ws([
      t.entry('a.txt', 'a'),
      t.entry('c.txt', 'c'),
      {
        rawPath: 'root/b.txt',
        size: 1,
        loadBytes: (signal) =>
          new Promise((resolve, reject) => {
            signal.addEventListener('abort', () => reject(new DOMException('cancelled', 'AbortError')), {
              once: true,
            });
          }),
      },
    ]);
    await setTabMode('single');
    const pending = openFile('b.txt');
    await t.until(() => pendingReadBytes > 0);
    await openFile('c.txt');
    await pending;
    t.assert(
      getActiveTab().path === 'c.txt' && pendingReadBytes === 0 && activeLoads === 0,
      'cancelled read retained capacity',
    );
  },
  latest_selection_waits_for_capacity: async () => {
    const gates = Array.from({ length: 4 }, () => t.gate());
    await t.ws([
      t.entry('a.txt', 'a'),
      ...gates.map((gate, i) => t.entry('b' + i + '.txt', 'b', gate.promise)),
      t.entry('z.txt', 'latest'),
    ]);
    await setTabMode('single');
    const pending = gates.map((_, i) => openFile('b' + i + '.txt'));
    await t.until(() => activeLoads === MAX_PENDING_LOADS);
    const latest = openFile('z.txt');
    gates[0].resolve();
    await latest;
    for (const gate of gates) gate.resolve();
    await Promise.all(pending);
    t.assert(
      getActiveTab().path === 'z.txt' && activeLoads === 0 && pendingReadBytes === 0,
      'latest selection lost at capacity',
    );
  },
  reload_preview_budget: async () => {
    const text = 'paragraph\n\n'.repeat(45000);
    const a = t.file(text, { name: 'a.md' });
    await t.ws([a.entry, ...['b.md', 'c.md', 'd.md'].map((name) => t.entry(name, text))], { writable: true });
    for (const name of ['b.md', 'c.md', 'd.md', 'a.md']) await openFile(name);
    const old = getActiveTab();
    await reloadTab(old);
    t.assert(
      old.disposed &&
        !getActiveTab().previewBudgetFallback &&
        getActiveTab().renderedWrapEl.querySelectorAll('p').length === 45000,
      'reload degraded preview',
    );
  },
  stale_draft_render: async () => {
    await t.ws([t.entry('README.md', '# Original')]);
    const tab = getActiveTab();
    enterEditMode(tab);
    t.edit(tab, '# Old\n\n'.repeat(12000));
    const rendering = renderEditableTabView(tab);
    t.edit(tab, '# Latest');
    t.assert(!(await rendering), 'superseded draft was committed');
    t.assert(
      tab.renderedWrapEl.querySelector('h1')?.textContent === 'Original',
      'last complete preview was lost',
    );
    await exitEditMode(tab);
    t.assert(
      tab.previewText === '# Latest' && tab.headings[0].textContent === 'Latest',
      'latest draft was lost',
    );
  },
  markdown_image_reuse: async () => {
    const pixel = Uint8Array.from(
      atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+Wk3sAAAAASUVORK5CYII='),
      (c) => c.charCodeAt(0),
    );
    let reads = 0;
    await t.ws([
      t.entry('README.md', '![pixel](pixel.png)'),
      {
        rawPath: 'root/pixel.png',
        loadBytes: async () => {
          reads++;
          return pixel;
        },
      },
    ]);
    const tab = getActiveTab();
    const url = tab.blobUrls.get('pixel.png');
    t.edit(tab, '![pixel](pixel.png)\n\nnew text');
    await exitEditMode(tab);
    t.assert(reads === 1 && tab.blobUrls.get('pixel.png') === url, 'unchanged image was reloaded');
    t.edit(tab, '# No image');
    await exitEditMode(tab);
    t.assert(tab.blobUrls.size === 0 && totalReservedImagePixels === 0, 'removed reference retained image');
  },
  cancelled_mounted_image_read: async () => {
    const started = t.gate();
    const release = t.gate();
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"/>';
    await t.ws([
      t.entry('README.md', '# Original'),
      {
        rawPath: 'root/pixel.svg',
        size: t.bytes(svg).length,
        loadBytes: async () => {
          started.resolve();
          await release.promise;
          return t.bytes(svg);
        },
      },
    ]);
    const tab = getActiveTab();
    t.edit(tab, '# Old\n\n![pixel](pixel.svg)');
    const rendering = renderEditableTabView(tab);
    await started.promise;
    t.edit(tab, '# New');
    release.resolve();
    t.assert(!(await rendering), 'obsolete mounted image rendering succeeded');
    t.assert(
      !tab.renderedWrapEl.querySelector('img:not([src])') && tab.blobUrls.size === 0,
      'cancelled image retained incomplete DOM',
    );
    await exitEditMode(tab);
    t.assert(tab.previewText === '# New' && tab.headings[0].textContent === 'New', 'latest preview missing');
  },
  reused_image_budget_and_stale_error: async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"/>';
    await t.ws([
      t.entry('README.md', '![pixel](pixel.svg)'),
      t.entry('pixel.svg', svg),
      t.entry('z.txt', 'z'),
    ]);
    const tab = getActiveTab();
    const old = tab.renderedWrapEl.querySelector('img');
    const url = tab.blobUrls.get('pixel.svg');
    t.edit(tab, '![pixel](pixel.svg)\nchanged');
    await exitEditMode(tab);
    old.dispatchEvent(new Event('error'));
    t.assert(
      tab.blobUrls.get('pixel.svg') === url && tab.renderedWrapEl.querySelector('img'),
      'stale image event released current URL',
    );
    await openFile('z.txt');
    const other = getActiveTab();
    other.currentByteLength = MAX_TAB_BYTES - tab.currentByteLength - tab.imageBytes;
    await openFile('README.md');
    t.edit(tab, tab.draftText + ' more text');
    await exitEditMode(tab);
    t.assert(
      retainedTabBytes() <= MAX_TAB_BYTES && !tab.blobUrls.has('pixel.svg'),
      'reused image exceeded aggregate bytes',
    );
  },
  svg_intrinsic_dimensions: async () => {
    const svg = (attrs, body = '') =>
      new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" ' + attrs + '>' + body + '</svg>');
    t.assert(
      rasterImagePixels(svg('width="20" height="10" viewBox="0 0 100000 100000"'), 'svg') === 200,
      'viewBox was counted as pixels',
    );
    t.assert(rasterImagePixels(svg('viewBox="0 0 20 10"'), 'svg') === 45000, 'viewBox-only sizing rejected');
    t.assert(
      rasterImagePixels(svg('width="20" height="10"', '<path style="fill:red;stroke:blue"/>'), 'svg') === 200,
      'safe inline style rejected',
    );
    t.assert(
      rasterImagePixels(
        svg('width="20" height="10"', '<defs><path id="p"/></defs><use href="#p"/>'),
        'svg',
      ) === 200,
      'simple use rejected',
    );
    for (const fill of ['url(#g)', "url('#g')", 'url(&quot;#g&quot;)', 'url( #g )']) {
      t.assert(
        rasterImagePixels(
          svg('width="20" height="10"', '<linearGradient id="g"/><rect fill="' + fill + '"/>'),
          'svg',
        ) === 200,
        'local gradient rejected: ' + fill,
      );
    }
    for (const input of [
      svg('width="20" height="10"', '<rect fill="url(https://example.invalid/g.svg#g)"/>'),
      svg('width="20" height="10"', '<rect fill="url(&quot;https://example.invalid/g.svg#g&quot;)"/>'),
      svg('width="20" height="10"', '<g id="p"><use href="#p"/></g>'),
      svg('width="20" height="10"', '<linearGradient id="a" href="#b"/><linearGradient id="b" href="#a"/>'),
      svg(
        'width="300" height="300"',
        '<defs><path id="p" d="M0 0 ' +
          'L100 100 '.repeat(1000) +
          '"/></defs>' +
          '<use href="#p"/>'.repeat(500),
      ),
      svg('width="20" height="10"', '<filter id="f"><feGaussianBlur stdDeviation="100"/></filter>'),
      svg('width="20" height="10" style="width:100000px"'),
      svg('width="20" height="10"', '<style>svg { width: 100000px }</style>'),
      svg('width="20" height="10"', '<image href="https://example.invalid/x"/>'),
      svg('width="20" height="10"', '<g>'),
    ])
      t.assert(rasterImagePixels(input, 'svg') === null, 'unsafe or indeterminate SVG accepted');
  },
  image_error_releases_reservation: async () => {
    const broken = Uint8Array.from(
      atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+Wk3sAAAAASUVORK5CYII='),
      (c) => c.charCodeAt(0),
    );
    t.assert(rasterImagePixels(broken, 'png') === 1, 'fixture does not pass header validation');
    await t.ws([
      t.entry('README.md', '![broken](broken.png)'),
      { rawPath: 'root/broken.png', loadBytes: async () => broken },
    ]);
    const tab = getActiveTab();
    const img = tab.renderedWrapEl.querySelector('img');
    t.assert(img && tab.blobUrls.size === 1, 'image was not reserved before error');
    // Exercise the application's error listener, independent of decoder tolerance.
    img.dispatchEvent(new Event('error'));
    await t.until(() => tab.renderedWrapEl.textContent.includes('[画像を表示できません'));
    t.assert(
      tab.blobUrls.size === 0 &&
        tab.imageBytes === 0 &&
        !imagePixelReservations.has(tab) &&
        totalReservedImagePixels === 0,
      'failed image retained reservation',
    );
  },
  image_reload_reservation: async () => {
    const pixel = Uint8Array.from(
      atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+Wk3sAAAAASUVORK5CYII='),
      (c) => c.charCodeAt(0),
    );
    const file = t.file(pixel, { name: 'pixel.png' });
    await t.ws([file.entry], { writable: true });
    const oldTab = getActiveTab();
    await t.until(() => oldTab.bodyEl.querySelector('img')?.naturalWidth === 1);
    t.assert(totalReservedImagePixels === 1, 'initial image reservation incorrect');
    await reloadTab(oldTab);
    const replacement = getActiveTab();
    await t.until(() => replacement.bodyEl.querySelector('img')?.naturalWidth === 1);
    t.assert(
      totalReservedImagePixels === 1 && imagePixelReservations.size === 1,
      'reload double-counted image pixels',
    );
  },
  image_reload_aggregate_limit: async () => {
    const source =
      '<svg xmlns="http://www.w3.org/2000/svg" width="4000" height="4000"><rect width="4000" height="4000" fill="red"/></svg>';
    const first = t.file(source, { name: 'a.svg' });
    const second = t.file(source, { name: 'b.svg' });
    await t.ws([first.entry, second.entry], { writable: true });
    await openFile('b.svg');
    const old = getActiveTab();
    await t.until(() => old.bodyEl.querySelector('img')?.naturalWidth === 4000);
    t.assert(totalReservedImagePixels === MAX_TOTAL_IMAGE_PIXELS, 'aggregate limit fixture invalid');
    await reloadTab(old);
    const replacement = getActiveTab();
    await t.until(() => replacement.bodyEl.querySelector('img')?.naturalWidth === 4000);
    t.assert(
      old.disposed &&
        totalReservedImagePixels === MAX_TOTAL_IMAGE_PIXELS &&
        imagePixelReservations.size === 2,
      'reload lost image at aggregate limit',
    );
  },
  resource_lifecycle: async () => {
    const pixel = Uint8Array.from(
      atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+Wk3sAAAAASUVORK5CYII='),
      (c) => c.charCodeAt(0),
    );
    const entries = [t.entry('index.txt', 'start')];
    entries.push(...Array.from({ length: 20 }, (_, i) => t.entry('doc-' + i + '.md', '![pixel](pixel.png)')));
    entries.push({ rawPath: 'root/pixel.png', loadBytes: async () => pixel });
    await t.ws(entries);
    closeAllTabsInternal();
    syncWorkspaceChrome();
    t.assert(totalReservedImagePixels === 0, 'initial workspace image reservation was not released');
    const detached = await createTab(workspaceFiles.get('doc-0.md'));
    t.assert(
      detached.pendingImageLoads.length === 1 && detached.blobUrls.size === 0,
      'image decoded before commit',
    );
    revokeTabResources(detached);
    t.assert(
      detached.pendingImageLoads.length === 0 && totalReservedImagePixels === 0,
      'uncommitted image retained',
    );
    for (let i = 0; i < 20; i++) {
      await openFile('doc-' + i + '.md');
      const tab = getActiveTab();
      await t.until(() => tab.blobUrls.size === 1 && tab.panelEl.querySelector('img')?.naturalWidth === 1);
      await closeTab(tab.id);
      t.assert(
        totalReservedImagePixels === 0 && imagePixelReservations.size === 0,
        'image reservation leaked after close',
      );
    }
  },
  performance_profile: async () => {
    const frames = () =>
      new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const longTasks = [];
    const observer = new PerformanceObserver((list) => {
      longTasks.push(...list.getEntries().map((entry) => entry.duration));
    });
    observer.observe({ type: 'longtask', buffered: false });
    const measure = async (name, action) => {
      const start = performance.now();
      const taskStart = longTasks.length;
      await action();
      await frames();
      await new Promise((resolve) => setTimeout(resolve, 0));
      const elapsed = performance.now() - start;
      const tasks = longTasks.slice(taskStart);
      console.log(
        'LFV_PERF operation=' +
          name +
          ' elapsed=' +
          elapsed.toFixed(1) +
          'ms longtasks=' +
          tasks.length +
          ' max=' +
          Math.max(0, ...tasks).toFixed(1) +
          'ms',
      );
      return elapsed;
    };
    try {
      const markdown = '# Heading\n\nParagraph **bold** [link](a.txt)\n\n'.repeat(1000);
      const csv = Array(600).fill(Array(100).fill('value').join(',')).join('\n');
      const markdownMs = await measure('markdown-render', () =>
        t.ws([t.entry('a.md', markdown), t.entry('b.csv', csv), t.entry('a.txt', 'sample')]),
      );
      if (window.__lfvPerfStrict) t.assert(markdownMs < 500, 'Markdown render exceeded budget');
      const csvMs = await measure('csv-render', () => openFile('b.csv'));
      t.assert(
        csvMs < (window.__lfvPerfStrict ? 350 : 500),
        'CSV initial render exceeded budget: ' + csvMs.toFixed(1) + 'ms',
      );
      const csvTable = getActiveTab().renderedWrapEl.querySelector('table');
      const more = getActiveTab().renderedWrapEl.querySelector('.csv-more-bar button');
      const rowsBefore = csvTable.tBodies[0].rows.length;
      const csvBatchMs = await measure('csv-more-batch', async () => {
        more.click();
        await t.until(() => csvTable.tBodies[0].rows.length > rowsBefore);
      });
      t.assert(
        csvBatchMs < (window.__lfvPerfStrict ? 350 : 500),
        'CSV batch exceeded budget: ' + csvBatchMs.toFixed(1) + 'ms',
      );
      const switchMs = await measure('multi-tab-switch', () => openFile('a.md'));
      t.assert(
        switchMs < (window.__lfvPerfStrict ? 300 : 500),
        'tab switch exceeded budget: ' + switchMs.toFixed(1) + 'ms',
      );
      await measure('markdown-scroll', () => {
        mainScrollEl.scrollTop = mainScrollEl.scrollHeight;
      });
      const tab = getActiveTab();
      enterEditMode(tab);
      await frames();
      const mirrorStart = performance.now();
      await measure('edit-input', () => t.edit(tab, markdown + '\nnew'));
      await t.until(() => tab.previewText === tab.draftText);
      const mirrorMs = performance.now() - mirrorStart;
      console.log('LFV_PERF mirror-complete=' + mirrorMs.toFixed(1) + 'ms');
      if (window.__lfvPerfStrict) t.assert(mirrorMs < 1500, 'mirror update exceeded budget');
      await measure('edit-exit', () => exitEditMode(tab));
      await measure('close-all', () => {
        closeAllTabsInternal();
        syncWorkspaceChrome();
      });
      t.assert(
        tabPanelsEl.children.length === 0 && availablePreviewElements(null) === MAX_PREVIEW_ELEMENTS,
        'closed previews retained',
      );
      const maxLongTask = Math.max(0, ...longTasks);
      t.assert(
        maxLongTask < (window.__lfvPerfStrict ? 300 : 750),
        'long task exceeded budget: ' + maxLongTask.toFixed(1) + 'ms',
      );
      console.log('LFV_PERF longtasks=' + longTasks.length + ' max=' + maxLongTask.toFixed(1) + 'ms');
    } finally {
      observer.disconnect();
    }
  },
  full_csv_performance: async () => {
    const frames = () =>
      new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const measure = async (name, action) => {
      const start = performance.now();
      await action();
      await frames();
      const elapsed = performance.now() - start;
      console.log('LFV_PERF full_csv=' + name + ' elapsed=' + elapsed.toFixed(1) + 'ms');
      return elapsed;
    };
    const text = Array(1000).fill(Array(100).fill('cell').join(',')).join('\n');
    await t.ws([t.entry('a.txt', 'other'), t.entry('b.csv', text)]);
    await openFile('b.csv');
    const tab = getActiveTab();
    await window.__lfvPerfMetrics?.('full-csv-before');
    const fillMs = await measure('fill', () => t.fillCsv(tab));
    await window.__lfvPerfMetrics?.('full-csv-fill');
    if (window.__lfvPerfStrict) t.assert(fillMs < 5000, 'full CSV fill exceeded budget');
    t.assert(
      tab.renderedWrapEl.querySelectorAll('td,th').length === MAX_TABLE_CELLS,
      'full table incomplete',
    );
    const away = await measure('switch-away', () => openFile('a.txt'));
    await window.__lfvPerfMetrics?.('full-csv-away');
    const back = await measure('switch-back', () => openFile('b.csv'));
    await window.__lfvPerfMetrics?.('full-csv-back');
    const scroll = await measure('scroll', () => {
      mainScrollEl.scrollTop = mainScrollEl.scrollHeight;
      const wrap = tab.renderedWrapEl.querySelector('.csv-table-wrap');
      wrap.scrollLeft = wrap.scrollWidth;
    });
    await window.__lfvPerfMetrics?.('full-csv-scroll');
    if (window.__lfvPerfStrict) {
      t.assert(away < 750 && back < 750 && scroll < 350, 'full CSV operation exceeded budget');
    }
  },
  aggregate_preview_performance: async () => {
    const markdown = 'paragraph\n\n'.repeat(45000);
    const file = t.file(markdown, { name: 'a.md' });
    await t.ws([file.entry, ...['b.md', 'c.md', 'd.md'].map((name) => t.entry(name, markdown))], {
      writable: true,
      preferredRelPath: 'a.md',
    });
    for (const name of ['b.md', 'c.md', 'd.md']) await openFile(name);
    t.assert(availablePreviewElements(null) < 25000, 'aggregate fixture below target');
    const frames = () =>
      new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const start = performance.now();
    await openFile('a.md');
    await frames();
    const switched = performance.now() - start;
    const tab = getActiveTab();
    const editStart = performance.now();
    t.edit(tab, markdown + '\nlatest');
    await exitEditMode(tab);
    await frames();
    const edited = performance.now() - editStart;
    t.assert(
      tab.previewText === tab.draftText && !tab.previewBudgetFallback,
      'aggregate preview edit failed',
    );
    const reloadStart = performance.now();
    const reloading = reloadTab(tab);
    await t.confirm(true);
    await reloading;
    await frames();
    const reloaded = performance.now() - reloadStart;
    t.assert(
      tab.disposed && getActiveTab().renderedWrapEl.querySelectorAll('p').length === 45000,
      'aggregate reload lost preview',
    );
    console.log(
      'LFV_PERF aggregate-switch=' +
        switched.toFixed(1) +
        'ms edit=' +
        edited.toFixed(1) +
        'ms reload=' +
        reloaded.toFixed(1) +
        'ms',
    );
    if (window.__lfvPerfStrict)
      t.assert(switched < 1500 && edited < 4000 && reloaded < 4000, 'aggregate operations exceeded budget');
  },
  memory_lifecycle: async () => {
    const content = '# Heading\n\nparagraph\n\n'.repeat(500) + '![pixel](pixel.svg)';
    const file = t.file(content, { name: 'a.md' });
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"/>';
    await t.ws(
      [file.entry, t.entry('b.csv', Array(100).fill('a,b,c').join('\n')), t.entry('pixel.svg', svg)],
      { writable: true },
    );
    const a = getActiveTab();
    t.assert(a.blobUrls.size === 1 && totalReservedImagePixels === 4, 'memory image fixture not loaded');
    t.assert(window.DOMPurify.removed.length === 0, 'sanitizer retained diagnostic DOM');
    await openFile('b.csv');
    await openFile('a.md');
    t.edit(a, content + '\nnew');
    await exitEditMode(a);
    const reloading = reloadTab(a);
    await t.confirm(true);
    await reloading;
    closeAllTabsInternal();
    syncWorkspaceChrome();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    t.assert(
      tabPanelsEl.children.length === 0 &&
        availablePreviewElements(null) === MAX_PREVIEW_ELEMENTS &&
        totalReservedImagePixels === 0 &&
        pendingReadBytes === 0 &&
        window.DOMPurify.removed.length === 0,
      'lifecycle resources retained',
    );
  },
  image_pixel_budget: async () => {
    const png = Uint8Array.from(
      atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+Wk3sAAAAASUVORK5CYII='),
      (c) => c.charCodeAt(0),
    );
    const view = new DataView(png.buffer);
    view.setUint32(16, 10000);
    view.setUint32(20, 10000);
    t.assert(rasterImagePixels(png, 'png') === 100000000, 'oversize fixture invalid');
    await t.ws([
      t.entry('README.md', '![large](large.png)'),
      { rawPath: 'root/large.png', loadBytes: async () => png },
    ]);
    const markdown = getActiveTab();
    t.assert(markdown.blobUrls.size === 0 && !markdown.renderedWrapEl.querySelector('img'), 'image decoded');
    await openFile('large.png');
    t.assert(getActiveTab().blobUrls.size === 0 && imagePixelReservations.size === 0, 'oversize reserved');
  },
  binary_metadata_only: async () => {
    let read = false;
    await t.ws([
      {
        rawPath: 'root/a.pdf',
        size: 1024,
        metadataOnly: true,
        loadBytes: async () => {
          read = true;
          return new Uint8Array(1024);
        },
      },
    ]);
    t.assert(!read && getActiveTab().kind === 'binary', 'metadata-only file was read');
  },
  repeated_markdown_headings: async () => {
    const text = '# x\n\n'.repeat(20000);
    await t.ws([t.entry('README.md', text)]);
    const tab = getActiveTab();
    const ids = new Set(tab.headings.map((heading) => heading.id));
    t.assert(ids.size === 20000, 'heading IDs collided or headings were lost');
    t.assert(tab.headings[19999].id.endsWith('-20000'), 'wrong heading suffix');
  },
  aggregate_csv_budget: async () => {
    const row = Array(100).fill('x').join(',');
    const text = Array(980).fill(row).join('\n');
    await t.ws(['a.csv', 'b.csv', 'c.csv'].map((name) => t.entry(name, text)));
    await t.fillCsv(getActiveTab());
    await openFile('b.csv');
    await t.fillCsv(getActiveTab());
    await openFile('c.csv');
    const tab = getActiveTab();
    t.assert(
      tab.previewBudgetFallback && tab.renderedWrapEl.querySelector('pre').textContent === text,
      'CSV fallback lost source',
    );
    const toggle = () =>
      [...tab.headerEl.querySelectorAll('button')].find((btn) => btn.textContent === 'テーブル表示');
    toggle().click();
    await t.until(() => tab.previewBudgetFallback && toggle());
    t.assert(!tab.renderedWrapEl.querySelector('table'), 'CSV toggle bypassed limit');
    t.edit(tab, text + '\nx');
    await exitEditMode(tab);
    t.assert(tab.isDirty && tab.draftText === text + '\nx', 'draft lost');
    await closeTab(findTabByPath('a.csv').id);
    toggle().click();
    await t.until(() => !tab.previewBudgetFallback && tab.renderedWrapEl.querySelector('table'));
    t.assert(tab.isDirty && tab.draftText === text + '\nx', 'retry lost draft');
    t.assert(
      tabPanelsEl.querySelectorAll('.rendered-wrap *').length <= MAX_PREVIEW_ELEMENTS + 10,
      'aggregate elements exceeded',
    );
  },
  aggregate_csv_more_budget: async () => {
    const wide = Array(700).fill(Array(100).fill('x').join(',')).join('\n');
    const narrow = Array(2001).fill(Array(40).fill('y').join(',')).join('\n');
    await t.ws([t.entry('a.csv', wide), t.entry('b.csv', wide), t.entry('c.csv', narrow)]);
    await t.fillCsv(getActiveTab());
    await openFile('b.csv');
    await t.fillCsv(getActiveTab());
    await openFile('c.csv');
    const tab = getActiveTab();
    const more = tab.renderedWrapEl.querySelector('.csv-more-bar button');
    t.assert(more && !more.disabled, 'initial progressive table missing');
    await t.fillCsv(tab);
    t.assert(
      tab.previewBudgetFallback && tab.renderedWrapEl.querySelector('pre').textContent === narrow,
      'progressive display bypassed limit',
    );
  },
  pending_preview_budget_release: async () => {
    const text = Array(980).fill(Array(100).fill('x').join(',')).join('\n');
    await t.ws(['a.csv', 'b.csv', 'c.csv'].map((name) => t.entry(name, text)));
    await t.fillCsv(getActiveTab());
    const base = availablePreviewElements(null);
    const detached = await createTab(workspaceFiles.get('b.csv'));
    await t.fillCsv(detached);
    t.assert(availablePreviewElements(null) < base, 'detached preview was not reserved');
    const blocked = await createTab(workspaceFiles.get('c.csv'));
    t.assert(blocked.previewBudgetFallback, 'pending preview bypassed budget');
    revokeTabResources(detached);
    revokeTabResources(blocked);
    t.assert(availablePreviewElements(null) === base, 'cancelled preview leaked capacity');
    await openFile('c.csv');
    t.assert(!getActiveTab().previewBudgetFallback, 'released capacity was not reusable');
  },
  aggregate_markdown_budget: async () => {
    const text = 'paragraph\n\n'.repeat(45000);
    await t.ws(['a.md', 'b.md', 'c.md', 'd.md', 'e.md'].map((name) => t.entry(name, text)));
    for (const name of ['b.md', 'c.md', 'd.md', 'e.md']) await openFile(name);
    const tab = getActiveTab();
    t.assert(
      tab.previewBudgetFallback && tab.renderedWrapEl.querySelector('pre').textContent === text,
      'Markdown fallback lost source',
    );
    t.assert(
      tabPanelsEl.querySelectorAll('.rendered-wrap *').length <= MAX_PREVIEW_ELEMENTS + 10,
      'aggregate Markdown elements exceeded',
    );
    await closeTab(findTabByPath('a.md').id);
    [...tab.headerEl.querySelectorAll('button')]
      .find((btn) => btn.textContent === 'プレビュー再試行')
      .click();
    await t.until(
      () => !tab.previewBudgetFallback && tab.renderedWrapEl.querySelectorAll('p').length === 45000,
    );
  },
  csv_parse_limits: async () => {
    const text = '\n'.repeat(100001);
    await t.ws([t.entry('large.csv', text)]);
    t.assert(
      getActiveTab().renderedWrapEl.querySelector('pre')?.textContent === text &&
        getActiveTab().renderedWrapEl.textContent.includes('上限'),
      'oversized CSV did not fall back to full source',
    );
  },
  zip_metadata_traversal: async () => {
    const z = new window.JSZip();
    z.file('a.txt', 'small');
    const b = await z.generateAsync({ type: 'uint8array' }),
      v = new DataView(b.buffer),
      c = v.getUint32(b.length - 22 + 16, true);
    v.setUint32(c + 24, MAX_FILE_BYTES + 1, true);
    let denied = false;
    try {
      inspectZip(b);
    } catch (_) {
      denied = true;
    }
    t.assert(denied, 'oversize ZIP accepted');
    const m = new window.JSZip();
    m.file('../bad.txt', 'bad');
    const bad = await m.generateAsync({ type: 'uint8array' });
    denied = false;
    try {
      inspectZip(bad);
    } catch (_) {
      denied = true;
    }
    t.assert(denied, 'traversal allowed');
  },
  zip_actual_expansion_limit: async () => {
    let paused = false;
    const c = {};
    const stream = {
      on(n, cb) {
        c[n] = cb;
        return this;
      },
      pause() {
        paused = true;
        return this;
      },
      resume() {
        c.data(new Uint8Array(MAX_FILE_BYTES));
        c.data(new Uint8Array(1));
        return this;
      },
    };
    let denied = false;
    try {
      await readZipEntry({ internalStream: () => stream }, { size: MAX_FILE_BYTES, crc32: 0 });
    } catch (_) {
      denied = true;
    }
    t.assert(denied && paused, 'expansion cap failed');
  },
  dom_retention_focus: async () => {
    await t.ws([t.entry('a.txt', 'SENTINEL_A_123'), t.entry('b.txt', 'SENTINEL_B_456')]);
    const a = getActiveTab();
    await openFile('b.txt');
    t.assert(
      document.body.innerText.includes('SENTINEL_A_123') &&
        document.body.innerText.includes('SENTINEL_B_456'),
      'background missing',
    );
    t.assert(
      a.panelEl.classList.contains('is-inactive') &&
        !a.panelEl.hasAttribute('aria-hidden') &&
        !a.panelEl.hasAttribute('inert'),
      'DOM retention changed',
    );
    t.assert(
      [...a.panelEl.querySelectorAll('button')].every((el) => el.tabIndex === -1),
      'inactive focusable',
    );
    await closeTab(a.id);
    t.assert(!document.body.innerText.includes('SENTINEL_A_123'), 'closed content retained');
  },
  readonly_draft: async () => {
    await t.ws([t.entry('a.txt', 'a')]);
    const a = getActiveTab();
    t.edit(a, 'draft');
    await saveTabToDisk(a);
    await exitEditMode(a);
    t.assert(
      a.isDirty && a.savedText === 'a' && a.renderedWrapEl.textContent === 'draft',
      'readonly draft lost',
    );
  },
  markdown_sanitization_and_local_image: async () => {
    const md =
      '# Heading\n\n**bold**\n\n[local](a.txt)\n\n![remote](https://example.invalid/img.png)\n\n![local](pixel.png)\n\n<div class="hidden" style="position:fixed;inset:0" id="app" data-file-path="a.txt">untrusted UI</div>\n\n<img src="x" onerror="window.bad=1" srcset="https://example.invalid/a.png">\n\n<script>window.bad=1</script>\n\n<a href="javascript:window.bad=1">bad</a>\n\n<a href=" JavaScript:window.bad=1 ">bad mixed case</a>\n\n<a href="data:text/plain,blocked">bad data</a>\n\n<a href="vbscript:blocked">bad vbscript</a>\n\n```js\nconst value = 1;\n```';
    const b = Uint8Array.from(
      atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+Wk3sAAAAASUVORK5CYII='),
      (c) => c.charCodeAt(0),
    );
    await t.ws([
      t.entry('README.md', md),
      t.entry('a.txt', 'a'),
      { rawPath: 'root/pixel.png', loadBytes: async () => b },
    ]);
    const body = getActiveTab().renderedWrapEl;
    t.assert(
      body.querySelector('h1')?.textContent === 'Heading' &&
        body.querySelector('strong')?.textContent === 'bold',
      'Markdown failed',
    );
    t.assert(
      !body.querySelector('[style],[onerror],[srcset],[id="app"],[data-file-path],.hidden,script') &&
        !window.bad,
      'unsafe DOM retained',
    );
    t.assert(body.textContent.includes('外部画像は読み込みません'), 'external image allowed');
    t.assert(
      [...body.querySelectorAll('img')].every((i) => !i.getAttribute('src') || i.src.startsWith('blob:')) &&
        body.querySelector('img[src^="blob:"]'),
      'local image broken',
    );
    t.assert(
      ![...body.querySelectorAll('a')].some((a) => {
        const href = a.getAttribute('href')?.trim().toLowerCase();
        return href?.startsWith('javascript:') || href?.startsWith('data:') || href?.startsWith('vbscript:');
      }),
      'unsafe URL scheme',
    );
    t.assert(body.querySelector('.md-pre-copy'), 'code copy missing');
    body.querySelector('a').click();
    await t.until(() => getActiveTab().path === 'a.txt');
  },
  markdown_line_breaks: async () => {
    const text =
      '# 見出し\n\n一行目\n二行目\n\n別の段落\n\n- 項目\n\n| A |\n| --- |\n| B |\n\n```\ncode 1\ncode 2\n```';
    await t.ws([t.entry('README.md', text)]);
    const tab = getActiveTab();
    const preview = tab.renderedWrapEl;
    const paragraph = preview.querySelector('.md-body p');
    t.assert(
      paragraph?.querySelectorAll('br').length === 1 && paragraph.innerText === '一行目\n二行目',
      'Markdown line break missing',
    );
    t.assert(
      preview.querySelectorAll('.md-body p').length === 2 &&
        preview.querySelector('h1')?.textContent === '見出し' &&
        preview.querySelector('li')?.textContent === '項目' &&
        preview.querySelector('td')?.textContent === 'B' &&
        preview.querySelector('pre code')?.textContent.trimEnd() === 'code 1\ncode 2',
      'Markdown block rendering changed',
    );
    const draft = '変更後の一行目\n変更後の二行目';
    t.edit(tab, draft);
    await t.until(() => tab.previewText === draft);
    t.assert(preview.querySelector('.md-body p br'), 'live mirror line break missing');
    await exitEditMode(tab);
    t.assert(
      preview.querySelector('.md-body p')?.innerText === draft &&
        tab.savedText === text &&
        tab.draftText === draft,
      'view mode line break or source changed',
    );
  },
  markdown_edit_mirror_focus: async () => {
    await t.ws([
      t.entry('README.md', '# Header\n\n[example](https://example.invalid)\n\n```js\nx\n```'),
      t.entry('a.txt', 'a'),
    ]);
    const a = getActiveTab();
    t.edit(a, '# Updated\n\n[example](https://example.invalid)\n\nNEW_SENTINEL');
    await openFile('a.txt');
    await t.until(() => a.renderedWrapEl.textContent.includes('NEW_SENTINEL'));
    t.assert(document.body.innerText.includes('NEW_SENTINEL'), 'live mirror absent');
    t.assert(
      [...a.panelEl.querySelectorAll('button,a,[tabindex],textarea')].every(
        (e) => e.disabled || e.tabIndex === -1,
      ),
      'inactive rerender focusable',
    );
    await openFile('README.md');
    t.assert(
      [...a.renderedWrapEl.querySelectorAll('button,a,[tabindex]')].every((e) => e.tabIndex === -1),
      'editing mirror focusable',
    );
    await exitEditMode(a);
    t.assert(a.renderedWrapEl.querySelector('a').tabIndex >= 0, 'focus not restored');
  },
  csv_empty_and_malformed: async () => {
    t.assert(JSON.stringify(parseDelimitedTable('h\n""', ',')) === '[["h"],[""]]', 'empty quoted row lost');
    t.assert(JSON.stringify(parseDelimitedTable('h\n\n', ',')) === '[["h"],[""]]', 'empty record lost');
    await t.ws([t.entry('bad.csv', 'h\n"abc')]);
    t.assert(
      getActiveTab().renderedWrapEl.textContent.includes('解析できない') &&
        getActiveTab().renderedWrapEl.querySelector('pre').textContent === 'h\n"abc',
      'malformed CSV did not fall back',
    );
  },
  yaml_frontmatter: () => {
    const f = parseFrontmatter('---\ntags: ["a,b", c]\n日本語: |\n  multi\n  line\n---\n# Body');
    t.assert(
      f.fields[0].value[0] === 'a,b' && f.fields[1].key === '日本語' && f.body === '# Body',
      'YAML value corrupted',
    );
    const bad = parseFrontmatter('---\na: &x [1]\nb: *x\n---\n# Body');
    t.assert(bad.error && bad.body === '# Body', 'YAML alias allowed');
  },
  read_permission_picker: async () => {
    let mode;
    window.showDirectoryPicker = async (opts) => {
      mode = opts.mode;
      return {
        name: 'root',
        async *entries() {
          const f = t.file('hello');
          yield [f.h.name, f.h];
        },
      };
    };
    document.getElementById('btn-sidebar-open').click();
    await t.until(() => getActiveTab()?.draftText === 'hello');
    t.assert(mode === 'read', 'unnecessary write permission');
  },
  public_repo_paths: async () => {
    const entries = [
      t.entry('.github/workflows/ci.yml', 'name: test'),
      t.entry('.agents/skills/example/SKILL.md', '# Skill'),
      t.entry('.env', 'secret'),
      t.entry('.prettierrc.json', '{}'),
      t.entry('README.txt', 'readme'),
    ];
    await t.ws(entries);
    t.assert(
      !workspaceFiles.has('.github/workflows/ci.yml') && !workspaceFiles.has('.prettierrc.json'),
      'developer files visible without opt-in',
    );
    developerFilesEl.checked = true;
    await t.ws(entries);
    t.assert(
      workspaceFiles.has('.github/workflows/ci.yml') &&
        workspaceFiles.has('.agents/skills/example/SKILL.md') &&
        workspaceFiles.has('.prettierrc.json') &&
        !workspaceFiles.has('.env'),
      'developer paths not available or secret included',
    );
  },
  relative_link_scope: async () => {
    await t.ws([
      t.entry('sub/README.md', '# Readme'),
      t.entry('file.txt', 'root target'),
      t.entry('sub/local.txt', 'local'),
    ]);
    t.assert(resolveWorkspacePath('sub/README.md', 'file.txt') === null, 'ambiguous root fallback');
    t.assert(
      resolveWorkspacePath('sub/README.md', '../file.txt').path === 'file.txt',
      'relative parent broken',
    );
    t.assert(resolveWorkspacePath('sub/README.md', '/file.txt').path === 'file.txt', 'root link broken');
    t.assert(resolveWorkspacePath('sub/README.md', '/../file.txt') === null, 'root traversal accepted');
  },
  mobile_drawer_focus: async () => {
    if (!window.matchMedia('(max-width: 819px)').matches) return;
    const sidebar = document.getElementById('sidebar');
    t.assert(sidebar.inert, 'closed drawer focusable');
    document.getElementById('btn-mobile-menu').click();
    t.assert(!sidebar.inert && sidebar.contains(document.activeElement), 'drawer focus not moved');
    document.getElementById('drawer-backdrop').click();
    t.assert(sidebar.inert && document.activeElement.id === 'btn-mobile-menu', 'drawer focus not restored');
  },
  download_draft: async () => {
    await t.ws([t.entry('a.txt', 'old')]);
    const a = getActiveTab();
    t.edit(a, 'new');
    let blob, name;
    const originalUrl = URL.createObjectURL,
      originalClick = HTMLAnchorElement.prototype.click;
    try {
      URL.createObjectURL = (b) => {
        blob = b;
        return 'blob:diagnostic';
      };
      HTMLAnchorElement.prototype.click = function () {
        name = this.download;
      };
      downloadDraft(a);
      t.assert(
        name === 'a.txt' && (await blob.text()) === 'new' && a.isDirty && a.savedText === 'old',
        'download changed disk state or bytes',
      );
    } finally {
      URL.createObjectURL = originalUrl;
      HTMLAnchorElement.prototype.click = originalClick;
    }
  },
  file_type_icons: async () => {
    const cases = [
      ['README.md', '# Sample', 'text'],
      ['data.csv', 'a\n1', 'table'],
      ['app.js', 'let value = 1;', 'code'],
      ['sub/photo.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>', 'image'],
      ['manual.pdf', 'pdf', 'pdf'],
      ['report.docx', 'doc', 'text'],
      ['sheet.xlsx', 'xls', 'table'],
      ['slides.pptx', 'ppt', 'slides'],
      ['archive.zip', 'zip', 'zip'],
      ['sound.mp3', 'mp3', 'audio'],
      ['video.mp4', 'mp4', 'video'],
      ['unknown.bin', 'bin', 'file'],
    ];
    await t.ws(cases.map(([name, content]) => t.entry(name, content)));
    const expected = (icon) => {
      const template = document.createElement('template');
      template.innerHTML = iconSvg(icon, 'tree-icon');
      return template.content.querySelector('path').getAttribute('d');
    };
    const pathOf = (element) => element.querySelector('svg.tree-icon path').getAttribute('d');
    const folder = fileTreeEl.querySelector('[data-dir-key="sub"]');
    t.assert(folder.querySelectorAll('svg').length === 2, 'folder icon missing');
    const folderPath = () =>
      fileTreeEl.querySelector('[data-dir-key="sub"] svg:last-of-type path').getAttribute('d');
    t.assert(folderPath() === expected('folder'), 'open folder icon wrong');
    folder.click();
    t.assert(folderPath() === expected('folderClosed'), 'closed folder icon wrong');
    fileTreeEl.querySelector('[data-dir-key="sub"]').click();
    t.assert(folderPath() === expected('folder'), 'reopened folder icon wrong');
    for (const [name, , icon] of cases) {
      const treeFile = fileTreeEl.querySelector('[data-file-path="' + name + '"]');
      t.assert(pathOf(treeFile) === expected(icon), 'wrong tree icon: ' + name);
      await openFile(name);
      const tab = tabStripEl.querySelector('.tab-item.is-active .tab-select-btn');
      t.assert(pathOf(tab) === expected(icon), 'wrong tab icon: ' + name);
    }
  },
  clipboard_failure: async () => {
    const desc = Object.getOwnPropertyDescriptor(navigator, 'clipboard'),
      original = document.execCommand;
    try {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async () => {
            throw Error('denied');
          },
        },
      });
      document.execCommand = () => false;
      const file = t.file('text');
      await t.ws([file.entry]);
      const tab = getActiveTab();
      const reload = tab.headerEl.querySelector('[aria-label="再読み込み"]');
      t.assert(
        reload?.dataset.tooltip.includes('再読み込み') && reload.querySelector('svg'),
        'reload icon missing',
      );
      const btn = tab.headerEl.querySelector('[aria-label="コピー"]');
      const icon = btn.querySelector('svg path').getAttribute('d');
      await copyText('text', btn);
      t.assert(
        btn.dataset.tooltip === 'コピー' &&
          btn.querySelector('svg path').getAttribute('d') === icon &&
          t.notice().includes('できません'),
        'copy failure reported as success',
      );
      let copiedText = '';
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (text) => {
            copiedText = text;
          },
        },
      });
      btn.click();
      await t.until(() => btn.classList.contains('is-copied'));
      t.assert(
        copiedText === 'text' &&
          btn.dataset.tooltip === 'コピー済み' &&
          btn.querySelector('svg path').getAttribute('d') !== icon &&
          btn.getAttribute('aria-label') === 'コピー' &&
          copyStatusEl.textContent === 'コピー済み',
        'copy success icon or text incorrect',
      );
      await t.until(() => !btn.classList.contains('is-copied'));
      t.assert(
        btn.dataset.tooltip === 'コピー' && btn.querySelector('svg path').getAttribute('d') === icon,
        'copy icon not restored',
      );
      await copyText('text', btn);
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async () => {
            throw Error('denied');
          },
        },
      });
      await copyText('text', btn);
      t.assert(
        !btn.classList.contains('is-copied') &&
          !copyStatusEl.textContent &&
          t.notice().includes('できません'),
        'previous success retained after failed copy',
      );
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (text) => {
            copiedText = text;
          },
        },
      });
      const svg = '<svg xmlns="http://www.w3.org/2000/svg"/>';
      await t.ws([t.entry('README.md', '# Sample\n\n```js\nlet x = 1;\n```'), t.entry('icon.svg', svg)]);
      const md = getActiveTab();
      const codeCopy = md.renderedWrapEl.querySelector('.md-pre-copy');
      const fileCopy = md.headerEl.querySelector('[aria-label="コピー"]');
      codeCopy.click();
      await t.until(() => !clipboardBusy && copiedText.trim() === 'let x = 1;');
      const older = t.gate();
      const writes = [];
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: (text) => {
            writes.push(text);
            return text === 'older' ? older.promise : Promise.resolve();
          },
        },
      });
      const oldCopy = copyText('older', codeCopy);
      t.assert(!codeCopy.classList.contains('is-copied'), 'previous success not cleared');
      const blockedCopy = await copyText('newer', fileCopy);
      t.assert(
        !blockedCopy &&
          writes.join(',') === 'older' &&
          !fileCopy.classList.contains('is-copied') &&
          t.notice().includes('再試行'),
        'overlapping copy not blocked',
      );
      older.resolve();
      t.assert((await oldCopy) && codeCopy.classList.contains('is-copied'), 'first copy did not complete');
      t.assert(!noticeBannerEl.classList.contains('hidden'), 'retry notice dismissed before retry');
      const retriedCopy = await copyText('newer', fileCopy);
      t.assert(
        retriedCopy &&
          writes.join(',') === 'older,newer' &&
          noticeBannerEl.classList.contains('hidden') &&
          fileCopy.classList.contains('is-copied') &&
          !codeCopy.classList.contains('is-copied'),
        'retry did not copy or clear older success',
      );
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async () => {
            throw Error('denied');
          },
        },
      });
      await copyText('failed', codeCopy);
      t.assert(
        !fileCopy.classList.contains('is-copied') && !codeCopy.classList.contains('is-copied'),
        'previous button success retained',
      );
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (text) => {
            copiedText = text;
          },
        },
      });
      t.edit(md, 'new draft');
      md.headerEl.querySelector('[aria-label="コピー"]').click();
      await t.until(() => !clipboardBusy && copiedText === 'new draft');
      await openFile('icon.svg');
      getActiveTab().bodyEl.querySelector('[aria-label="コピー"]').click();
      await t.until(() => copiedText === svg);
    } finally {
      if (desc) Object.defineProperty(navigator, 'clipboard', desc);
      else delete navigator.clipboard;
      document.execCommand = original;
    }
  },
};
Object.defineProperty(window, '__lfvRegression', { value: Object.freeze(regressionCases) });
