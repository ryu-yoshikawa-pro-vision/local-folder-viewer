import { prepareReplacement, prepareReplacementText } from './replacement-validation.js';
import { formatSyntaxEvidence } from './syntax-validation.js';
import { replacementCharacters, replacementPage, replacementPages, replacementPatch } from './diff.js';
import { downloadBytes, encodeTextForDisk } from './file-system.js';

function visibleText(value, whitespace) {
  const visible = value.replace(
    /[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g,
    (char) => '⟦U+' + char.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0') + '⟧',
  );
  return whitespace
    ? visible
        .replace(
          /[·→↵]/g,
          (char) => '⟦U+' + char.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0') + '⟧',
        )
        .replace(/ /g, '·')
        .replace(/\t/g, '→\t')
        .replace(/\n/g, '↵')
    : visible;
}

/** @param {HTMLElement} cell */
function renderLine(cell, value, line, equal, side, characters, continues, whitespace) {
  if (value === undefined) return;
  const number = document.createElement('span');
  number.className = 'replacement-number';
  number.textContent = String(line);
  const code = document.createElement('code');
  cell.append(number, code);
  cell.classList.add(
    equal ? 'replacement-same' : side === 'old' ? 'replacement-removed' : 'replacement-added',
  );
  if (!equal) code.append(side === 'old' ? '− ' : '+ ');
  if (characters) {
    for (const part of characters) {
      if ((side === 'old' && part.added) || (side === 'next' && part.removed)) continue;
      const span = document.createElement('span');
      if (part.added || part.removed) span.className = 'replacement-character';
      span.textContent = visibleText(whitespace ? part.value : part.value.replace(/\n$/, ''), whitespace);
      code.append(span);
    }
  } else code.append(visibleText(whitespace ? value : value.replace(/\n$/, ''), whitespace));
  if (continues) code.append(' ⟨次の断片へ⟩');
  else if (!value.endsWith('\n')) code.append(' ⟨末尾改行なし⟩');
}

let activeSession = false;
let pendingPreparation = false;

/**
 * One modal session owns the candidate. The caller owns the target and saving.
 * @param {TabRecord} target
 * @param {{valid: () => boolean, syntaxSettings?: {requested: string, grammar: 'latest' | 2022}, generatedCandidate?: 'lint' | 'format' | null, displayPath: string, writable: () => boolean, check: (signal: AbortSignal) => Promise<boolean>, reload: () => Promise<TabRecord | null | undefined>, save: (candidate: Awaited<ReturnType<typeof prepareReplacement>>) => Promise<{ok: boolean, conflict: boolean, message: string}>, copy: (text: string) => Promise<boolean>}} actions
 * @param {File} [initialFile]
 */
export function showReplacementReview(target, actions, initialFile) {
  const dialog = /** @type {HTMLDialogElement} */ (document.getElementById('replacement-dialog'));
  if (dialog.open || activeSession) return;
  activeSession = true;
  const get = (id) => dialog.querySelector('#replacement-' + id);
  const input = /** @type {HTMLInputElement} */ (get('input'));
  const approved = /** @type {HTMLInputElement} */ (get('approved'));
  const save = /** @type {HTMLButtonElement} */ (get('save'));
  const download = /** @type {HTMLButtonElement} */ (get('download'));
  const previous = /** @type {HTMLButtonElement} */ (get('previous'));
  const next = /** @type {HTMLButtonElement} */ (get('next'));
  const first = /** @type {HTMLButtonElement} */ (get('first'));
  const last = /** @type {HTMLButtonElement} */ (get('last'));
  const pageInput = /** @type {HTMLInputElement} */ (get('page'));
  const mode = /** @type {HTMLSelectElement} */ (get('mode'));
  const pagination = get('pagination');
  const whitespace = /** @type {HTMLInputElement} */ (get('whitespace'));
  const unified = /** @type {HTMLInputElement} */ (get('unified'));
  const context = /** @type {HTMLInputElement} */ (get('context'));
  const all = /** @type {HTMLInputElement} */ (get('all'));
  const copy = /** @type {HTMLButtonElement} */ (get('copy'));
  const review = /** @type {HTMLButtonElement} */ (get('review'));
  const cancel = /** @type {HTMLButtonElement} */ (get('cancel'));
  const recompare = /** @type {HTMLButtonElement} */ (get('recompare'));
  const output = get('output');
  const status = get('status');
  const feedback = get('feedback');
  const warningList = get('warnings');
  const validationReport = get('validation');
  const approvalLabel = get('approval-label');
  const listeners = new AbortController();
  const reading = new AbortController();
  let candidate = null;
  let page = 0;
  let busy = false;
  let loading = false;
  let stale = false;
  let checkError = '';
  let pages = [];
  /** @type {HTMLDivElement[]} */
  let sections = [];
  /** @type {IntersectionObserver | null} */
  let observer = null;
  const trigger = /** @type {HTMLElement | null} */ (document.activeElement);

  const on = (element, type, listener) =>
    element.addEventListener(type, listener, { signal: listeners.signal });
  const generatedLabel =
    actions.generatedCandidate === 'lint'
      ? 'Lint修正候補'
      : actions.generatedCandidate === 'format'
        ? '整形候補'
        : '';
  const generated = Boolean(generatedLabel);
  const regenerate = `閉じて再読み込みし、${generatedLabel}を再生成してください。`;
  const pageCount = () => pages.length;
  function sync() {
    const available = Boolean(candidate && !busy && !loading);
    const ready = available && Boolean(candidate.diff.pages.length);
    const valid = actions.valid();
    save.disabled = !ready || !valid || stale || !approved.checked || !actions.writable();
    recompare.disabled = generated || !candidate || busy || loading || !valid || !stale;
    recompare.hidden = Boolean(generated || !stale);
    const warning = get('stale');
    warning.toggleAttribute('hidden', !candidate || (!stale && valid));
    warning.textContent = checkError || '元ファイルが変更されたため、現在の差分では保存できません。';
    const invalidGenerated = generated && (stale || !valid);
    download.disabled = !available || !approved.checked || invalidGenerated;
    approved.disabled = !available || invalidGenerated;
    approvalLabel.textContent =
      candidate && ['FAIL', 'ERROR', 'NOT RUN'].includes(candidate.validation.status)
        ? '保存先・すべての変更箇所・警告と、検証の不合格または未完了を確認しました。'
        : '保存先・すべての変更箇所・警告を確認しました。';
    previous.disabled = !ready || page === 0;
    next.disabled = !ready || page >= pageCount() - 1;
    first.disabled = previous.disabled;
    last.disabled = next.disabled;
    mode.disabled = whitespace.disabled = !ready;
    pagination.classList.toggle('hidden', mode.value === 'scroll');
    pageInput.disabled = !ready;
    pageInput.max = String(Math.max(1, pageCount()));
    pageInput.value = ready ? String(page + 1) : '';
    copy.disabled = review.disabled = !ready;
    unified.disabled = all.disabled = !ready;
    context.disabled = !ready || all.checked;
    input.disabled = Boolean(generated || busy || loading);
    cancel.disabled = busy;
  }
  function renderRows(index, highlightUntil = performance.now() + 8) {
    const fragment = document.createDocumentFragment();
    for (const row of replacementPage(candidate.diff, pages[index])) {
      const group = document.createElement('div');
      group.className = 'replacement-row';
      const chars =
        row.equal || row.partial || performance.now() >= highlightUntil
          ? null
          : replacementCharacters(row.old, row.next);
      for (const side of ['old', 'next']) {
        if (unified.checked && side === 'next' && row.equal) continue;
        if (unified.checked && row[side] === undefined) continue;
        const cell = document.createElement('div');
        cell.className = 'replacement-cell';
        renderLine(
          cell,
          row[side],
          side === 'old' ? row.oldLine : row.newLine,
          row.equal,
          side,
          chars,
          side === 'old' ? row.oldContinues : row.newContinues,
          whitespace.checked,
        );
        group.append(cell);
      }
      fragment.append(group);
    }
    return fragment;
  }
  function clearOutput() {
    observer?.disconnect();
    observer = null;
    sections = [];
    output.replaceChildren();
  }
  function visiblePage() {
    if (!sections.length) return page;
    const top = output.getBoundingClientRect().top + output.clientTop;
    const index = sections.findIndex((section) => section.getBoundingClientRect().bottom > top);
    return index < 0 ? sections.length - 1 : index;
  }
  // Keep only nearby pages mounted; measured heights preserve scroll positions after eviction.
  function renderScroll() {
    const fragment = document.createDocumentFragment();
    sections = pages.map((ranges, index) => {
      const section = document.createElement('div');
      section.dataset.page = String(index);
      section.setAttribute('aria-hidden', 'true');
      const rows = ranges.reduce((sum, range) => sum + range.end - range.start, 0);
      section.style.height = rows * 28 * (unified.checked ? 2 : 1) + 'px';
      fragment.append(section);
      return section;
    });
    output.append(fragment);
    function mount(section, highlightUntil) {
      if (section.childElementCount) return;
      section.style.height = '';
      section.removeAttribute('aria-hidden');
      section.append(renderRows(Number(section.dataset.page), highlightUntil));
    }
    const initial = sections[page];
    mount(initial, performance.now() + 8);
    const top = initial.getBoundingClientRect().top - output.getBoundingClientRect().top;
    output.scrollTop += top - output.clientTop;
    const current = new IntersectionObserver(
      (entries) => {
        if (observer !== current || reading.signal.aborted || !dialog.open) return;
        const anchor = sections[visiblePage()];
        const viewportTop = output.getBoundingClientRect().top + output.clientTop;
        const offset = viewportTop - anchor.getBoundingClientRect().top;
        const atEnd =
          output.scrollTop > 0 && output.scrollHeight - output.clientHeight - output.scrollTop <= 1;
        const highlightUntil = performance.now() + 8;
        for (const entry of entries) {
          const section = sections[Number(entry.target.getAttribute('data-page'))];
          if (entry.isIntersecting) mount(section, highlightUntil);
          else if (section.childElementCount) {
            section.style.height = section.getBoundingClientRect().height + 'px';
            section.replaceChildren();
            section.setAttribute('aria-hidden', 'true');
          }
        }
        // Keep the end reachable as estimates grow, or preserve the visible page and offset.
        if (atEnd) output.scrollTop = output.scrollHeight;
        else {
          const rect = anchor.getBoundingClientRect();
          const retainedOffset = Math.min(offset, Math.max(0, rect.height - 1));
          output.scrollTop += rect.top - viewportTop + retainedOffset;
        }
      },
      { root: output, rootMargin: '400px 0px' },
    );
    observer = current;
    for (const section of sections) current.observe(section);
  }
  function render() {
    clearOutput();
    if (!candidate?.diff.pages.length) return;
    get('position').textContent = page + 1 + ' / ' + pageCount();
    output.classList.toggle('replacement-unified', unified.checked);
    output.classList.toggle('replacement-scroll', mode.value === 'scroll');
    output.scrollTop = 0;
    if (mode.value === 'scroll') renderScroll();
    else output.append(renderRows(page));
    sync();
  }
  function rerenderView() {
    page = visiblePage();
    render();
  }
  function setView() {
    pages = candidate ? replacementPages(candidate.diff, context.checked, all.checked) : [];
    page = 0;
    render();
  }
  function showCandidate() {
    warningList.replaceChildren();
    if (!candidate) return;
    const d = candidate.diff;
    const format =
      'UTF-8' + (candidate.hadBom ? ' BOM / ' : ' / ') + (candidate.eol === '\r\n' ? 'CRLF' : 'LF');
    status.textContent = d.pages.length
      ? '追加 ' +
        d.added +
        ' 行 / 削除 ' +
        d.removed +
        ' 行 / 変更箇所 ' +
        d.changes +
        '。出力形式：' +
        format
      : '変更はありません。';
    status.textContent += ' / 構文検査: ' + candidate.validation.status;
    validationReport.textContent =
      '対象: 取り込み候補 / UTF-8 / LFに正規化\n出力形式: ' +
      format +
      '\n' +
      formatSyntaxEvidence(candidate.validation);
    for (const warning of candidate.warnings) {
      const li = document.createElement('li');
      li.textContent = warning;
      warningList.append(li);
    }
    setView();
  }
  async function checkBaseline() {
    checkError = '';
    try {
      stale = !(await actions.check(reading.signal));
    } catch (error) {
      if (reading.signal.aborted) throw error;
      stale = true;
      checkError = '元ファイルを確認できません: ' + error.message;
    }
  }
  async function load(file, retained = null) {
    if (busy || loading || (!file && !retained)) return;
    if (pendingPreparation) {
      feedback.textContent = '直前の差分計算が終了してから再度選択してください。';
      return;
    }
    pendingPreparation = true;
    loading = true;
    candidate = null;
    stale = false;
    checkError = '';
    pages = [];
    page = 0;
    approved.checked = false;
    clearOutput();
    warningList.replaceChildren();
    feedback.textContent = '';
    get('position').textContent = '';
    const source = retained ? retained.name : file.name;
    get('source').textContent = generated ? generatedLabel + ': ' + source : source;
    validationReport.textContent = '';
    status.textContent = '読み込み・検証・差分計算中…';
    sync();
    try {
      const prepared = retained
        ? await prepareReplacementText(
            retained.text,
            retained.name,
            target,
            reading.signal,
            actions.syntaxSettings,
          )
        : await prepareReplacement(file, target, reading.signal, actions.syntaxSettings);
      if (reading.signal.aborted) return;
      candidate = prepared;
      await checkBaseline();
      if (reading.signal.aborted || !dialog.open) return;
      if (!actions.valid()) {
        stale = true;
        checkError = '対象の状態が変更されました。';
      }
      if (stale)
        feedback.textContent =
          checkError ||
          (generated
            ? '外部変更を検出しました。' + regenerate
            : '外部変更を検出しました。再読み込みして再比較してください。');
      showCandidate();
    } catch (error) {
      if (reading.signal.aborted || !dialog.open) return;
      candidate = retained;
      stale = Boolean(retained);
      if (retained) {
        showCandidate();
        status.textContent += '（再比較失敗：古い差分）';
      } else status.textContent = error.message;
      if (retained) feedback.textContent = error.message;
    } finally {
      pendingPreparation = false;
      loading = false;
      if (!reading.signal.aborted && dialog.open) sync();
    }
  }
  function cleanup() {
    reading.abort();
    listeners.abort();
    activeSession = false;
    candidate = null;
    pages = [];
    clearOutput();
    warningList.replaceChildren();
    get('source').textContent = '';
    get('target').textContent = '';
    validationReport.textContent = '';
    status.textContent = '';
    feedback.textContent = '';
    get('position').textContent = '';
    input.value = '';
    approved.checked = false;
    if (trigger?.isConnected) trigger.focus();
  }
  input.closest('label')?.classList.toggle('hidden', generated);
  get('target').textContent = actions.displayPath;
  get('source').textContent = '未選択';
  get('access').textContent = actions.writable()
    ? '上書き保存可能（保存時に権限を確認）'
    : '読み取り専用：別名でダウンロードできます。';
  status.textContent = generated
    ? generatedLabel + 'を生成しました。変更内容を確認してください。'
    : '修正後のファイル全文を選択、またはドロップしてください。';
  get('settings').removeAttribute('open');
  get('evidence').removeAttribute('open');
  mode.value = 'page';
  approved.checked = false;
  unified.checked = matchMedia('(max-width: 819px)').matches;
  context.checked = true;
  all.checked = false;
  whitespace.checked = true;
  sync();
  on(input, 'change', () => {
    const file = input.files?.[0];
    input.value = '';
    if (!generated) load(file);
  });
  for (const type of ['dragenter', 'dragover', 'dragleave', 'drop']) {
    on(dialog, type, (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (type === 'drop' && !generated && !busy && !loading) {
        const files = event.dataTransfer?.files;
        if (files?.length === 1) load(files[0]);
        else feedback.textContent = 'ファイルを1つ選択してください。';
      }
    });
  }
  on(approved, 'change', sync);
  on(mode, 'change', rerenderView);
  on(unified, 'change', rerenderView);
  on(whitespace, 'change', rerenderView);
  const goToPage = (index) => {
    if (!candidate || !pageCount()) return;
    page = Math.max(0, Math.min(pageCount() - 1, index));
    render();
  };
  on(first, 'click', () => goToPage(0));
  on(last, 'click', () => goToPage(pageCount() - 1));
  on(pageInput, 'change', () => {
    const value = pageInput.valueAsNumber;
    if (Number.isFinite(value)) goToPage(Math.trunc(value) - 1);
    else pageInput.value = String(page + 1);
  });
  on(context, 'change', setView);
  on(all, 'change', setView);
  on(previous, 'click', () => {
    if (page > 0) page--;
    render();
  });
  on(next, 'click', () => {
    if (candidate && page + 1 < pageCount()) page++;
    render();
  });
  const copyReview = async (includePrompt) => {
    if (!candidate) return;
    const current = candidate;
    const patch = replacementPatch(current.diff, actions.displayPath, all.checked);
    const prompt =
      '依頼内容と次の差分を比較し、不要な変更・省略・構文・セキュリティ上の問題を指摘してください。' +
      '未確認事項は明記し、保存可能・修正必要・判断不能のいずれかを示してください。\n対象: ' +
      actions.displayPath +
      '\n構文検査: ' +
      '取り込み候補 / UTF-8 / LFに正規化\n' +
      formatSyntaxEvidence(current.validation) +
      '\n警告: ' +
      (current.warnings.join(' / ') || 'なし') +
      (checkError ? ' / ' + checkError : stale || !actions.valid() ? ' / 対象変更あり（古い差分）' : '') +
      '\n\n';
    const result = await actions.copy(includePrompt ? prompt + patch : patch);
    if (dialog.open && !reading.signal.aborted && candidate === current)
      feedback.textContent = result ? 'コピーしました。' : 'クリップボードにコピーできませんでした。';
  };
  on(copy, 'click', () => copyReview(false));
  on(review, 'click', () => copyReview(true));
  on(download, 'click', () => {
    if (download.disabled || !candidate) return;
    if (generated && !actions.valid()) return sync();
    const dot = target.name.lastIndexOf('.');
    const name = !target.canSave
      ? target.name + '.replacement.utf8.txt'
      : dot > 0
        ? target.name.slice(0, dot) + '.replacement' + target.name.slice(dot)
        : target.name + '.replacement';
    downloadBytes(encodeTextForDisk(candidate.text, candidate.eol, candidate.hadBom), name);
  });
  on(save, 'click', async () => {
    if (save.disabled || !candidate || !actions.valid()) return;
    busy = true;
    sync();
    feedback.textContent = '保存中…';
    try {
      const result = await actions.save(candidate);
      if (result.ok) dialog.close();
      else {
        approved.checked = false;
        if (result.conflict) {
          stale = true;
          checkError = '';
          feedback.textContent =
            result.message +
            (generated ? ' ' + regenerate : ' 候補は保持しています。再読み込みして再比較してください。');
        } else {
          await checkBaseline();
          feedback.textContent = result.message + ' 候補は保持しています。';
        }
      }
    } catch (error) {
      feedback.textContent = '保存に失敗しました: ' + error.message;
      approved.checked = false;
    } finally {
      busy = false;
      if (dialog.open) sync();
    }
  });
  on(recompare, 'click', async () => {
    if (recompare.disabled || !candidate) return;
    const retained = candidate;
    busy = true;
    approved.checked = false;
    sync();
    try {
      const refreshed = await actions.reload();
      if (!refreshed) {
        feedback.textContent = '再読み込みできませんでした。候補を別名で保存するか、再試行してください。';
        return;
      }
      target = refreshed;
      get('access').textContent = actions.writable()
        ? '上書き保存可能（保存時に権限を確認）'
        : '読み取り専用：別名でダウンロードできます。';
      busy = false;
      await load(null, retained);
    } catch (error) {
      feedback.textContent = '再比較に失敗しました: ' + error.message;
    } finally {
      busy = false;
      sync();
    }
  });
  on(cancel, 'click', () => {
    if (!busy) dialog.close();
  });
  on(dialog, 'cancel', (event) => {
    if (busy) event.preventDefault();
  });
  on(dialog, 'close', cleanup);
  dialog.showModal();
  if (initialFile) load(initialFile);
}
