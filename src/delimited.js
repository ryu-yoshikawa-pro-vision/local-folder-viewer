import { MAX_CSV_PARSED_CELLS, MAX_CSV_ROWS, MAX_CSV_COLUMNS } from './constants.js';

export class DelimitedError extends Error {
  constructor(code, message, offset) {
    super(message);
    this.code = code;
    this.offset = offset;
  }
}

/** CSV/TSV: preserve empty records and reject malformed quoted fields. */
function scanDelimitedTable(text, delimiter, onRow) {
  if (!text) return;
  let rowCount = 0;
  let row = [],
    field = '',
    quoted = false,
    closedQuote = false,
    started = false;
  let cells = 0;
  let offset = 0;
  const pushField = () => {
    if (++cells > MAX_CSV_PARSED_CELLS || row.length >= MAX_CSV_COLUMNS)
      throw new DelimitedError('LIMIT', '解析セル数または列数が上限を超えています。', offset);
    row.push(field);
    field = '';
    closedQuote = false;
    started = false;
  };
  const pushRow = () => {
    pushField();
    if (rowCount >= MAX_CSV_ROWS)
      throw new DelimitedError('LIMIT', '解析行数が上限を超えています。', offset);
    rowCount++;
    onRow(row);
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    offset = i;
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
      if (closedQuote || ch === '"') throw new DelimitedError('SYNTAX', '引用符の位置が不正です', i);
      field += ch;
      started = true;
    }
  }
  offset = text.length;
  if (quoted) throw new DelimitedError('SYNTAX', '引用符が閉じられていません', offset);
  if (started || closedQuote || row.length) pushRow();
}

export function parseDelimitedTable(text, delimiter) {
  const rows = [];
  scanDelimitedTable(text, delimiter, (row) => rows.push(row));
  return rows;
}

/** Validate the same CSV/TSV grammar and limits without retaining every cell. */
export function inspectDelimitedTable(text, delimiter) {
  let header;
  let ragged = false;
  scanDelimitedTable(text, delimiter, (row) => {
    if (!header) header = row;
    else if (row.length !== header.length) ragged = true;
  });
  return { header, ragged };
}
