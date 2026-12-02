/** CSV/TSV: preserve empty records and reject malformed quoted fields. */
export function parseDelimitedTable(text, delimiter) {
  const rows = [];
  if (!text) return rows;
  let row = [],
    field = '',
    quoted = false,
    closedQuote = false,
    started = false;
  const pushField = () => {
    row.push(field);
    field = '';
    closedQuote = false;
    started = false;
  };
  const pushRow = () => {
    pushField();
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
