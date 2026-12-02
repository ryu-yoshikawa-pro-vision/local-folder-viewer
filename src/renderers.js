import {
  EXT_TO_HLJS,
  LARGE_CODE_BYTES,
  LARGE_CODE_LINES,
  CSV_INITIAL_ROWS,
  CSV_BATCH_ROWS,
  MAX_TABLE_CELLS,
} from './constants.js';
import { countLines } from './utils.js';
import { parseDelimitedTable } from './delimited.js';

export function buildSourceCodeBlock(text, byteLength, ext) {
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
      code.innerHTML = window.hljs.highlight(text, {
        language: lang,
        ignoreIllegals: true,
      }).value;
    } catch (_) {
      code.textContent = text;
    }
  } else {
    code.textContent = text;
  }

  pre.appendChild(code);
  frag.appendChild(pre);
  return { frag, lineCount };
}

export function renderTabularBodyInto(tab, entry, text, byteLength, container) {
  container.textContent = '';
  tab.headings = [];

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
  if (tab.csvShowingSource) {
    container.appendChild(buildSourceCodeBlock(text, byteLength, entry.ext).frag);
    return;
  }

  if (colCount > 1000) {
    const note = document.createElement('p');
    note.textContent = '列数が上限を超えたためソースを表示します。';
    container.appendChild(note);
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

  const tableWrap = document.createElement('div');
  tableWrap.className = 'csv-table-wrap';

  const table = document.createElement('table');
  table.className = 'csv-table';

  const thead = document.createElement('thead');
  const headTr = document.createElement('tr');
  const headerCells = rows[0];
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

  const dataRows = rows.slice(1);
  let renderedRows = 0;

  const appendBatch = (limit) => {
    const end = Math.min(
      renderedRows + limit,
      dataRows.length,
      Math.max(0, Math.floor(MAX_TABLE_CELLS / colCount) - 1),
    );
    const frag = document.createDocumentFragment();
    for (let r = renderedRows; r < end; r++) {
      const tr = document.createElement('tr');
      const cells = dataRows[r];
      for (let c = 0; c < colCount; c++) {
        const td = document.createElement('td');
        td.textContent = c < cells.length ? cells[c] : '';
        tr.appendChild(td);
      }
      frag.appendChild(tr);
    }
    tbody.appendChild(frag);
    renderedRows = end;
  };

  appendBatch(CSV_INITIAL_ROWS);

  if (renderedRows < dataRows.length) {
    const moreBar = document.createElement('div');
    moreBar.className = 'csv-more-bar';

    const moreNote = document.createElement('span');
    moreNote.className = 'subtle-note';
    moreNote.style.margin = '0';

    const moreBtn = document.createElement('button');
    moreBtn.type = 'button';
    moreBtn.className = 'btn-copy';

    const updateMoreUi = () => {
      const rem = dataRows.length - renderedRows;
      if (rem <= 0) {
        moreBar.remove();
        return;
      }
      moreNote.textContent = `${renderedRows.toLocaleString()} / ${dataRows.length.toLocaleString()} データ行を表示中`;
      if ((renderedRows + 2) * colCount > MAX_TABLE_CELLS) {
        moreNote.textContent += '（描画上限。全文はソース表示で確認できます）';
        moreBtn.disabled = true;
      }
      moreBtn.textContent = `さらに表示（残り ${rem.toLocaleString()} 行）`;
    };

    moreBtn.addEventListener('click', () => {
      appendBatch(CSV_BATCH_ROWS);
      updateMoreUi();
    });

    updateMoreUi();
    moreBar.appendChild(moreNote);
    moreBar.appendChild(moreBtn);
    container.appendChild(moreBar);
  }
}

export function renderSourceBodyInto(tab, entry, text, byteLength, container) {
  container.textContent = '';
  tab.headings = [];
  const { frag, lineCount } = buildSourceCodeBlock(text, byteLength, entry.ext);
  tab.sourceLineCount = lineCount;
  container.appendChild(frag);
}
