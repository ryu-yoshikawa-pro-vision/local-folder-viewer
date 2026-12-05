import { diffArrays, diffChars } from 'diff';

const MAX_DIFF_LINES = 100000;
const PAGE_SIZE = 100;
const PAGE_CHARS = 16000;
const LINE_CHARS = 4000;
const CONTEXT = 3;

function splitLines(text) {
  const lines = [];
  let start = 0;
  while (start < text.length) {
    if (lines.length === MAX_DIFF_LINES) throw new Error('差分の行数が上限を超えています。');
    const newline = text.indexOf('\n', start);
    const end = newline < 0 ? text.length : newline + 1;
    lines.push(text.slice(start, end));
    start = end;
  }
  return lines;
}

// Keep UTF-16 surrogate pairs intact when a very long line is displayed in pieces.
function chunkEnd(value, offset) {
  let end = Math.min(value.length, offset + LINE_CHARS);
  if (end < value.length && /[\ud800-\udbff]/.test(value[end - 1])) end--;
  return end;
}

function makePages(groups, mode) {
  const pages = [];
  let page = [];
  let count = 0;
  let chars = 0;
  function append(index, row, oldStart, oldEnd, newStart, newEnd) {
    const size = oldEnd - oldStart + newEnd - newStart;
    if (count >= PAGE_SIZE || (count && chars + size > PAGE_CHARS)) {
      pages.push(page);
      page = [];
      count = chars = 0;
    }
    const last = page.at(-1);
    // Ordinary consecutive rows use one range rather than one object per line.
    if (
      oldStart === 0 &&
      newStart === 0 &&
      oldEnd === (groups[index].old[row]?.length || 0) &&
      newEnd === (groups[index].next[row]?.length || 0) &&
      last?.index === index &&
      last.end === row &&
      last.oldStart === undefined
    ) {
      last.end++;
    } else if (
      oldStart === 0 &&
      newStart === 0 &&
      oldEnd === (groups[index].old[row]?.length || 0) &&
      newEnd === (groups[index].next[row]?.length || 0)
    ) {
      page.push({ index, start: row, end: row + 1 });
    } else {
      page.push({ index, start: row, end: row + 1, oldStart, oldEnd, newStart, newEnd });
    }
    count++;
    chars += size;
  }
  for (let index = 0; index < groups.length; index++) {
    const group = groups[index];
    const length = Math.max(group.old.length, group.next.length);
    if (group.equal && mode === 'changes') continue;
    for (let row = 0; row < length; row++) {
      if (
        group.equal &&
        mode === 'context' &&
        !(index > 0 && row < CONTEXT) &&
        !(index + 1 < groups.length && row >= length - CONTEXT)
      )
        continue;
      const old = group.old[row] || '';
      const next = group.next[row] || '';
      let a = 0;
      let b = 0;
      do {
        const ae = chunkEnd(old, a);
        const be = chunkEnd(next, b);
        append(index, row, a, ae, b, be);
        a = ae;
        b = be;
      } while (a < old.length || b < next.length);
    }
  }
  if (page.length) pages.push(page);
  return pages;
}

/** Complete line comparison. A bounded detailed search falls back to an exact, coarser replacement. */
export async function buildReplacementDiff(before, after, signal = undefined) {
  const old = splitLines(before);
  const next = splitLines(after);
  let prefix = 0;
  while (prefix < old.length && prefix < next.length && old[prefix] === next[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < old.length - prefix &&
    suffix < next.length - prefix &&
    old[old.length - 1 - suffix] === next[next.length - 1 - suffix]
  )
    suffix++;
  const groups = [];
  let oldLine = 1;
  let newLine = 1;
  let added = 0;
  let removed = 0;
  function add(oldRows, nextRows, equal) {
    if (!oldRows.length && !nextRows.length) return;
    groups.push({ oldLine, newLine, old: oldRows, next: nextRows, equal });
    oldLine += oldRows.length;
    newLine += nextRows.length;
    if (!equal) {
      added += nextRows.length;
      removed += oldRows.length;
    }
  }
  const leading = old.slice(0, prefix);
  add(leading, leading, true);
  const a = old.slice(prefix, old.length - suffix);
  const b = next.slice(prefix, next.length - suffix);
  let coarse = false;
  if (a.length && b.length) {
    // Yield before the bounded CPU search, not once per edit distance.
    await new Promise((resolve) => setTimeout(resolve, 0));
    signal?.throwIfAborted();
    const parts = diffArrays(a, b, { timeout: 30, maxEditLength: 1000 });
    if (!parts) {
      coarse = true;
      add(a, b, false);
    } else {
      let deleted = [];
      let inserted = [];
      for (const part of parts) {
        if (part.removed) deleted = part.value;
        else if (part.added) inserted = part.value;
        else {
          add(deleted, inserted, false);
          deleted = [];
          inserted = [];
          add(part.value, part.value, true);
        }
      }
      add(deleted, inserted, false);
    }
  } else add(a, b, false);
  const trailing = old.slice(old.length - suffix);
  add(trailing, trailing, true);
  signal?.throwIfAborted();
  const pages = makePages(groups, 'changes');
  return {
    groups,
    pages,
    coarse,
    added,
    removed,
    changes: groups.filter((group) => !group.equal).length,
    oldCount: old.length,
    newCount: next.length,
  };
}

// Build alternate views only when requested; all data comes from the same comparison.
export function replacementPages(diff, context, includeUnchanged = false) {
  return includeUnchanged
    ? makePages(diff.groups, 'all')
    : context
      ? makePages(diff.groups, 'context')
      : diff.pages;
}

/** Contextual unified diff from the already computed comparison. No second diff search. */
export function replacementPatch(diff, path, full = false) {
  if (!diff.pages.length) return '';
  const name = path.replace(/[\r\n\t\u2028\u2029]/g, '?');
  const lines = ['--- a/' + name + '\n', '+++ b/' + name + '\n'];
  let hunk = [];
  let oldStart = 1;
  let newStart = 1;
  let oldCount = 0;
  let newCount = 0;
  function append(prefix, values, oldLine, newLine) {
    if (!values.length) return;
    if (!hunk.length) {
      oldStart = oldLine;
      newStart = newLine;
    }
    if (prefix !== '+') oldCount += values.length;
    if (prefix !== '-') newCount += values.length;
    for (const value of values) {
      hunk.push(prefix + value);
      if (!value.endsWith('\n')) hunk.push('\n\\ No newline at end of file\n');
    }
  }
  function flush() {
    if (!hunk.length) return;
    lines.push(
      '@@ -' +
        (oldCount ? oldStart : oldStart - 1) +
        ',' +
        oldCount +
        ' +' +
        (newCount ? newStart : newStart - 1) +
        ',' +
        newCount +
        ' @@\n',
      hunk.join(''),
    );
    hunk = [];
    oldCount = newCount = 0;
  }
  for (let index = 0; index < diff.groups.length; index++) {
    const group = diff.groups[index];
    if (!group.equal) {
      append('-', group.old, group.oldLine, group.newLine);
      append('+', group.next, group.oldLine, group.newLine);
    } else if (full || (index > 0 && index + 1 < diff.groups.length && group.old.length <= CONTEXT * 2)) {
      append(' ', group.old, group.oldLine, group.newLine);
    } else {
      if (index > 0) append(' ', group.old.slice(0, CONTEXT), group.oldLine, group.newLine);
      flush();
      if (index + 1 < diff.groups.length) {
        const start = Math.max(0, group.old.length - CONTEXT);
        append(' ', group.old.slice(start), group.oldLine + start, group.newLine + start);
      }
    }
  }
  flush();
  return lines.join('');
}

export function replacementPage(diff, index, context, includeUnchanged = false, pages = undefined) {
  const page = (pages || replacementPages(diff, context, includeUnchanged))[index];
  const rows = [];
  for (const range of page || []) {
    const group = diff.groups[range.index];
    for (let i = range.start; i < range.end; i++) {
      const old = group.old[i];
      const next = group.next[i];
      const partial = range.oldStart !== undefined;
      const piece = (value, start, end) =>
        value === undefined || (partial && start === value.length && start > 0)
          ? undefined
          : partial
            ? value.slice(start, end)
            : value;
      rows.push({
        old: piece(old, range.oldStart, range.oldEnd),
        next: piece(next, range.newStart, range.newEnd),
        oldLine: group.oldLine + i,
        newLine: group.newLine + i,
        equal: group.equal,
        partial,
        oldContinues: partial && range.oldEnd < old?.length,
        newContinues: partial && range.newEnd < next?.length,
      });
    }
  }
  return rows;
}

/** Character highlighting is optional; line content remains complete on timeout. */
export function replacementCharacters(before, after) {
  if (before === undefined || after === undefined || before.length + after.length > 1000) return null;
  const parts = diffChars(before, after, { timeout: 2, maxEditLength: 200 });
  return parts && parts.length <= 50 ? parts : null;
}
