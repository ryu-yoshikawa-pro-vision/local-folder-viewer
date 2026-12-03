import {
  EXT_TO_HLJS,
  LARGE_CODE_BYTES,
  LARGE_CODE_LINES,
  CSV_INITIAL_ROWS,
  CSV_INITIAL_CELLS,
  CSV_BATCH_ROWS,
  CSV_BATCH_CELLS,
  MAX_TABLE_CELLS,
  MAX_PREVIEW_ELEMENTS,
} from './constants.js';
import { countLines } from './utils.js';
import { parseDelimitedTable } from './delimited.js';

// Reservations include detached panels being loaded. Plain text fallbacks contain only a few elements.
/** @type {Map<{disposed: boolean}, number>} */
const previewElements = new Map();

export function availablePreviewElements(tab) {
  let used = 0;
  for (const [owner, count] of previewElements) {
    if (owner !== tab) used += count;
  }
  return Math.max(0, MAX_PREVIEW_ELEMENTS - used);
}

export function releasePreviewElements(tab) {
  previewElements.delete(tab);
}

export function transferPreviewElements(from, to) {
  const count = previewElements.get(from);
  previewElements.delete(from);
  previewElements.delete(to);
  if (count !== undefined) previewElements.set(to, count);
}

export function reservePreviewElements(tab, count) {
  if (tab.disposed || count > availablePreviewElements(tab)) return false;
  previewElements.set(tab, count);
  return true;
}

export function renderPreviewBudgetFallback(tab, text, byteLength, container) {
  releasePreviewElements(tab);
  tab.previewBudgetFallback = true;
  tab.headings = [];
  const note = document.createElement('p');
  note.className = 'subtle-note';
  note.textContent =
    '全タブの描画上限に達したため全文ソースを表示します。ほかのタブを閉じると再試行できます。';
  container.replaceChildren(note, buildSourceCodeBlock(text, byteLength, '').frag);
}

/** @param {TabRecord | null} tab */
export function buildSourceCodeBlock(text, byteLength, ext, tab = null) {
  const lineCount = countLines(text);
  const lang = EXT_TO_HLJS[ext] || '';
  const omitHighlight = byteLength > LARGE_CODE_BYTES || lineCount > LARGE_CODE_LINES;

  const frag = document.createDocumentFragment();

  if (omitHighlight && lang) {
    const note = document.createElement('p');
    note.className = 'subtle-note';
    note.textContent = '大容量ファイルのためハイライトを省略しています。';
    frag.appendChild(note);
  }

  const pre = document.createElement('pre');
  pre.className = 'source-pre';
  const code = document.createElement('code');
  code.className = 'hljs';

  if (!omitHighlight && window.hljs && lang && window.hljs.getLanguage(lang)) {
    try {
      const html = window.hljs.highlight(text, {
        language: lang,
        ignoreIllegals: true,
      }).value;
      if (tab && (html.match(/<span\b/g) || []).length + 2 > availablePreviewElements(tab)) {
        tab.previewBudgetFallback = true;
        code.textContent = text;
      } else {
        code.innerHTML = html;
      }
    } catch (_) {
      code.textContent = text;
    }
  } else {
    code.textContent = text;
  }

  pre.appendChild(code);
  frag.appendChild(pre);
  if (tab && (tab.previewBudgetFallback || !reservePreviewElements(tab, frag.querySelectorAll('*').length))) {
    releasePreviewElements(tab);
    tab.previewBudgetFallback = true;
    code.textContent = text;
    const note = document.createElement('p');
    note.className = 'subtle-note';
    note.textContent = '全タブの描画上限に達したためハイライトを省略しています。';
    frag.prepend(note);
  }
  return { frag, lineCount };
}

export async function renderTabularBodyInto(
  tab,
  entry,
  text,
  byteLength,
  container,
  onBudgetFallback,
  isCurrent = () => !tab.disposed,
) {
  container.textContent = '';
  tab.headings = [];
  const seq = tab.renderSeq;
  const valid = () => !tab.disposed && seq === tab.renderSeq && isCurrent();
  if (tab.csvShowingSource && tab.tabularStats && tab.tabularStatsText === text) {
    container.appendChild(buildSourceCodeBlock(text, byteLength, entry.ext).frag);
    return;
  }

  const delimiter = entry.ext === 'tsv' ? '\t' : ',';
  let rows;
  try {
    rows = parseDelimitedTable(text, delimiter);
  } catch (err) {
    tab.tabularStats = null;
    const note = document.createElement('p');
    note.textContent = `区切りデータを解析できないためソースを表示します: ${err.message}`;
    container.append(note, buildSourceCodeBlock(text, byteLength, entry.ext).frag);
    return;
  }
  let colCount = 0;
  for (const r of rows) {
    if (r.length > colCount) colCount = r.length;
  }
  tab.tabularStats = { rowCount: rows.length, colCount };
  tab.tabularStatsText = text;
  if (tab.csvShowingSource) {
    container.appendChild(buildSourceCodeBlock(text, byteLength, entry.ext).frag);
    return;
  }

  if (rows.length === 0 || colCount === 0) {
    const emptyNote = document.createElement('p');
    emptyNote.className = 'subtle-note';
    emptyNote.textContent = 'データが空です。';
    container.appendChild(emptyNote);
    return;
  }

  const headerCells = rows[0];
  let dataRows = rows.slice(1);
  const dataRowCount = dataRows.length;
  rows = null;
  const maxRows = Math.min(dataRowCount, Math.max(0, Math.floor(MAX_TABLE_CELLS / colCount) - 1));
  const initialRows = Math.min(
    CSV_INITIAL_ROWS,
    maxRows,
    Math.max(1, Math.floor(CSV_INITIAL_CELLS / colCount)),
  );
  const batchRows = Math.max(1, Math.min(CSV_BATCH_ROWS, Math.floor(CSV_BATCH_CELLS / colCount)));
  // Reserve the table, header, body, row/cell elements and optional more bar before creating DOM.
  const elementCount = (count) => 5 + colCount + count * (colCount + 1) + (count < dataRowCount ? 3 : 0);
  if (!reservePreviewElements(tab, elementCount(initialRows))) {
    renderPreviewBudgetFallback(tab, text, byteLength, container);
    return;
  }

  const tableWrap = document.createElement('div');
  tableWrap.className = 'csv-table-wrap';

  const table = document.createElement('table');
  table.className = 'csv-table';
  if (colCount >= 12 || maxRows * colCount >= 20000) {
    table.classList.add('csv-table-fixed');
    table.style.setProperty('--csv-table-min-width', `${colCount * 88}px`);
  }

  const thead = document.createElement('thead');
  const headTr = document.createElement('tr');
  for (let c = 0; c < colCount; c++) {
    const th = document.createElement('th');
    th.scope = 'col';
    th.textContent = c < headerCells.length ? headerCells[c] : '';
    headTr.appendChild(th);
  }
  thead.appendChild(headTr);
  table.appendChild(thead);

  const tbody = document.createElement('tbody');
  table.appendChild(tbody);
  tableWrap.appendChild(table);
  container.appendChild(tableWrap);

  let renderedRows = 0;

  const appendBatch = async (limit) => {
    if (!valid() || !dataRows) return false;
    const end = Math.min(renderedRows + limit, maxRows);
    if (!reservePreviewElements(tab, elementCount(end))) {
      renderPreviewBudgetFallback(tab, text, byteLength, container);
      onBudgetFallback();
      return false;
    }
    const frag = document.createDocumentFragment();
    let chunkCells = 0;
    let chunkStart = performance.now();
    for (let r = renderedRows; r < end; r++) {
      const tr = document.createElement('tr');
      const cells = dataRows[r];
      for (let c = 0; c < colCount; c++) {
        const td = document.createElement('td');
        td.textContent = c < cells.length ? cells[c] : '';
        tr.appendChild(td);
      }
      frag.appendChild(tr);
      chunkCells += colCount;
      if (chunkCells >= 2048 || performance.now() - chunkStart >= 12) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        if (!valid()) return false;
        chunkCells = 0;
        chunkStart = performance.now();
      }
    }
    if (!valid()) return false;
    if (frag.childNodes.length) tbody.appendChild(frag);
    renderedRows = end;
    return true;
  };

  if (!(await appendBatch(initialRows))) return;

  if (renderedRows < dataRows.length) {
    const moreBar = document.createElement('div');
    moreBar.className = 'csv-more-bar';

    const moreNote = document.createElement('span');
    moreNote.className = 'subtle-note';
    moreNote.style.margin = '0';

    const moreBtn = document.createElement('button');
    moreBtn.type = 'button';
    moreBtn.className = 'btn-copy';

    let appending = false;
    const onMoreClick = async () => {
      if (appending || !dataRows) return;
      appending = true;
      try {
        if (await appendBatch(batchRows)) updateMoreUi();
      } finally {
        appending = false;
      }
    };
    const updateMoreUi = () => {
      const rem = dataRowCount - renderedRows;
      if (rem <= 0) {
        moreBtn.removeEventListener('click', onMoreClick);
        moreBar.remove();
        dataRows = null;
        return;
      }
      moreNote.textContent = `${renderedRows.toLocaleString()} / ${dataRowCount.toLocaleString()} データ行を表示中`;
      if (renderedRows >= maxRows) {
        moreNote.textContent += '（描画上限。全文はソース表示で確認できます）';
        moreBtn.disabled = true;
        moreBtn.removeEventListener('click', onMoreClick);
        dataRows = null;
      }
      moreBtn.textContent = `さらに表示（残り ${rem.toLocaleString()} 行）`;
    };
    moreBtn.addEventListener('click', onMoreClick);
    updateMoreUi();
    moreBar.appendChild(moreNote);
    moreBar.appendChild(moreBtn);
    container.appendChild(moreBar);
  }
}

export function renderSourceBodyInto(tab, entry, text, byteLength, container) {
  container.textContent = '';
  tab.headings = [];
  const { frag, lineCount } = buildSourceCodeBlock(text, byteLength, entry.ext, tab);
  tab.sourceLineCount = lineCount;
  container.appendChild(frag);
}
