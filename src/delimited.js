import { MAX_CSV_PARSED_CELLS, MAX_CSV_ROWS, MAX_CSV_COLUMNS } from './constants.js';

/** CSV/TSV: preserve empty records and reject malformed quoted fields. */
export function parseDelimitedTable(text, delimiter) {
  const rows = [];
  if (!text) return rows;
  let row = [],
    field = '',
    quoted = false,
    closedQuote = false,
    started = false;
  let cells = 0;
  const pushField = () => {
    if (++cells > MAX_CSV_PARSED_CELLS || row.length >= MAX_CSV_COLUMNS)
      throw new Error('解析セル数または列数が上限を超えています。');
    row.push(field);
    field = '';
    closedQuote = false;
    started = false;
  };
  const pushRow = () => {
    pushField();
    if (rows.length >= MAX_CSV_ROWS) throw new Error('解析行数が上限を超えています。');
    rows.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
          closedQuote = true;
        }
      } else field += ch;
    } else if (ch === delimiter) {
      pushField();
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      pushRow();
    } else if (ch === '"' && !started && !closedQuote) {
      quoted = true;
      started = true;
    } else {
      if (closedQuote || ch === '"') throw new Error('引用符の位置が不正です');
      field += ch;
      started = true;
    }
  }
  if (quoted) throw new Error('引用符が閉じられていません');
  if (started || closedQuote || row.length) pushRow();
  return rows;
}
