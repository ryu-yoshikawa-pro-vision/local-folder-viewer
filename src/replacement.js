import { prepareReplacement } from './replacement-validation.js';
import { replacementCharacters, replacementPage, replacementPatch } from './diff.js';

/** @param {HTMLElement} cell */
function renderLine(cell, value, line, equal, side, characters) {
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
      span.textContent = part.value.replace(/\n$/, '');
      code.append(span);
    }
  } else code.append(value.replace(/\n$/, ''));
  if (!value.endsWith('\n')) code.append(' ⟨末尾改行なし⟩');
}

let activeSession = false;
let pendingPreparation = false;

/**
 * One modal session owns the candidate. The caller owns the target and saving.
 * @param {TabRecord} target
 * @param {{valid: () => boolean, writable: boolean, check: () => Promise<boolean>, save: (text: string) => Promise<boolean>, copy: (text: string) => Promise<boolean>}} actions
 */
export function showReplacementReview(target, actions) {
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
  const unified = /** @type {HTMLInputElement} */ (get('unified'));
  const context = /** @type {HTMLInputElement} */ (get('context'));
  const all = /** @type {HTMLInputElement} */ (get('all'));
  const copy = /** @type {HTMLButtonElement} */ (get('copy'));
  const review = /** @type {HTMLButtonElement} */ (get('review'));
  const cancel = /** @type {HTMLButtonElement} */ (get('cancel'));
  const output = get('output');
  const status = get('status');
  const feedback = get('feedback');
  const warningList = get('warnings');
  const listeners = new AbortController();
  const reading = new AbortController();
  let candidate = null;
  let page = 0;
  let busy = false;
  let loading = false;
  let validDisk = false;
  const trigger = /** @type {HTMLElement | null} */ (document.activeElement);

  const on = (element, type, listener) =>
    element.addEventListener(type, listener, { signal: listeners.signal });
  const pageCount = () => (all.checked ? candidate?.diff.allPages.length : candidate?.diff.pages.length) || 0;
  function sync() {
    const ready = Boolean(candidate?.diff.pages.length && !busy && !loading && validDisk && actions.valid());
    save.disabled = !ready || !approved.checked || !actions.writable;
    download.disabled = !ready || !approved.checked;
    approved.disabled = !ready;
    previous.disabled = !ready || page === 0;
    next.disabled = !ready || page >= pageCount() - 1;
    copy.disabled = review.disabled = !ready;
    unified.disabled = all.disabled = !ready;
    context.disabled = !ready || all.checked;
    input.disabled = busy || loading;
    cancel.disabled = busy;
  }
  function render() {
    output.replaceChildren();
    if (!candidate?.diff.pages.length) return;
    const d = candidate.diff;
    get('position').textContent = page + 1 + ' / ' + pageCount();
    output.classList.toggle('replacement-unified', unified.checked);
    for (const row of replacementPage(d, page, context.checked, all.checked)) {
      const group = document.createElement('div');
      group.className = 'replacement-row';
      const chars = row.equal ? null : replacementCharacters(row.old, row.next);
      for (const side of ['old', 'next']) {
        if (unified.checked && side === 'next' && row.equal) continue;
        if (unified.checked && row[side] === undefined) continue;
        const cell = document.createElement('div');
        cell.className = 'replacement-cell';
        renderLine(cell, row[side], side === 'old' ? row.oldLine : row.newLine, row.equal, side, chars);
        group.append(cell);
      }
      output.append(group);
    }
    output.scrollTop = 0;
    sync();
  }
  async function load(file) {
    if (busy || loading || !file) return;
    if (pendingPreparation) {
      feedback.textContent = '直前の差分計算が終了してから再度選択してください。';
      return;
    }
    pendingPreparation = true;
    loading = true;
    candidate = null;
    validDisk = false;
    page = 0;
    approved.checked = false;
    output.replaceChildren();
    warningList.replaceChildren();
    feedback.textContent = '';
    get('position').textContent = '';
    get('source').textContent = file.name;
    status.textContent = '読み込み・差分計算中…';
    sync();
    try {
      const prepared = await prepareReplacement(file, target, reading.signal);
      if (reading.signal.aborted) return;
      if (!actions.valid()) throw new Error('対象の状態が変更されました。');
      const disk = await actions.check();
      if (reading.signal.aborted || !dialog.open) return;
      if (!disk || !actions.valid())
        throw new Error('外部変更または対象の変更を検出しました。再読み込みしてください。');
      candidate = prepared;
      validDisk = true;
      const d = candidate.diff;
      const format = target.canSave
        ? target.encoding + (target.hadBom ? ' BOM / ' : ' / ') + (target.eol === '\r\n' ? 'CRLF' : 'LF')
        : 'UTF-8 / LF（別名）';
      status.textContent = d.pages.length
        ? '追加 ' + d.added + ' 行 / 削除 ' + d.removed + ' 行。出力形式：' + format
        : '変更はありません。';
      for (const warning of candidate.warnings) {
        const li = document.createElement('li');
        li.textContent = warning;
        warningList.append(li);
      }
      render();
    } catch (error) {
      candidate = null;
      validDisk = false;
      if (!reading.signal.aborted && dialog.open) status.textContent = error.message;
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
    output.replaceChildren();
    warningList.replaceChildren();
    get('source').textContent = '';
    get('target').textContent = '';
    status.textContent = '';
    feedback.textContent = '';
    get('position').textContent = '';
    input.value = '';
    approved.checked = false;
    if (trigger?.isConnected) trigger.focus();
  }
  get('target').textContent = target.path;
  get('source').textContent = '未選択';
  get('access').textContent = actions.writable
    ? '上書き保存可能（保存時に権限を確認）'
    : '読み取り専用：別名でダウンロードできます。';
  status.textContent = '修正後のファイル全文を選択してください。';
  approved.checked = false;
  unified.checked = matchMedia('(max-width: 819px)').matches;
  context.checked = true;
  all.checked = false;
  sync();
  on(input, 'change', () => {
    const file = input.files?.[0];
    input.value = '';
    load(file);
  });
  for (const type of ['dragenter', 'dragover', 'dragleave', 'drop']) {
    on(dialog, type, (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (type === 'drop' && !busy && !loading) {
        const files = event.dataTransfer?.files;
        if (files?.length === 1) load(files[0]);
        else feedback.textContent = 'ファイルを1つ選択してください。';
      }
    });
  }
  on(approved, 'change', sync);
  on(unified, 'change', render);
  on(context, 'change', render);
  on(all, 'change', () => {
    page = 0;
    render();
  });
  on(previous, 'click', () => {
    if (page > 0) page--;
    render();
  });
  on(next, 'click', () => {
    if (candidate && page + 1 < pageCount()) page++;
    render();
  });
  const copyReview = async (includePrompt) => {
    if (!candidate || !actions.valid()) return;
    const current = candidate;
    const patch = replacementPatch(current.diff, target.path);
    const prompt =
      '依頼内容と次の差分を比較し、不要な変更・省略・構文・セキュリティ上の問題を指摘してください。' +
      '未確認事項は明記し、保存可能・修正必要・判断不能のいずれかを示してください。\n対象: ' +
      target.path +
      '\n警告: ' +
      (current.warnings.join(' / ') || 'なし') +
      '\n\n';
    const result = await actions.copy(includePrompt ? prompt + patch : patch);
    if (dialog.open && !reading.signal.aborted && candidate === current)
      feedback.textContent = result ? 'コピーしました。' : 'クリップボードにコピーできませんでした。';
  };
  on(copy, 'click', () => copyReview(false));
  on(review, 'click', () => copyReview(true));
  on(download, 'click', () => {
    if (download.disabled || !candidate || !actions.valid()) return;
    const url = URL.createObjectURL(new Blob([candidate.bytes], { type: 'application/octet-stream' }));
    const link = document.createElement('a');
    link.href = url;
    const dot = target.name.lastIndexOf('.');
    link.download = !target.canSave
      ? target.name + '.replacement.utf8.txt'
      : dot > 0
        ? target.name.slice(0, dot) + '.replacement' + target.name.slice(dot)
        : target.name + '.replacement';
    dialog.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  });
  on(save, 'click', async () => {
    if (save.disabled || !candidate || !actions.valid()) return;
    busy = true;
    sync();
    feedback.textContent = '保存中…';
    try {
      if (await actions.save(candidate.text)) dialog.close();
      else {
        feedback.textContent =
          '保存できませんでした。元ファイルの状態・権限を確認してください。候補は保持しています。';
        approved.checked = false;
      }
    } catch (error) {
      feedback.textContent = '保存に失敗しました: ' + error.message;
      approved.checked = false;
    } finally {
      busy = false;
      if (dialog.open) sync();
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
}
