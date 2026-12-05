import { diffChars, diffLines } from 'diff';

const MAX_DIFF_LINES = 100000;
const PAGE_SIZE = 100;

function splitLines(text) {
  return text.match(/[^\n]*\n|[^\n]+$/g) || [];
}

/** Compare complete source, including whitespace and the final newline. */
export async function buildReplacementDiff(before, after) {
  if (
    before.split('\n', MAX_DIFF_LINES + 1).length > MAX_DIFF_LINES ||
    after.split('\n', MAX_DIFF_LINES + 1).length > MAX_DIFF_LINES
  )
    throw new Error('差分の行数が上限を超えています。');
  /** @type {Promise<{value: string, added?: boolean, removed?: boolean}[] | undefined>} */
  const computation = new Promise((resolve) => {
    diffLines(before, after, { timeout: 1500, maxEditLength: 20000, callback: resolve });
  });
  const parts = await computation;
  if (!parts) throw new Error('差分の計算上限を超えました。保存できません。');
  const groups = [];
  let oldLine = 1;
  let newLine = 1;
  let added = 0;
  let removed = 0;
  for (const part of parts) {
    const lines = splitLines(part.value);
    if (!part.added && !part.removed) {
      groups.push({ oldLine, newLine, old: lines, next: lines, equal: true });
      oldLine += lines.length;
      newLine += lines.length;
      continue;
    }
    let group = groups.at(-1);
    if (!group || group.equal) {
      group = { oldLine, newLine, old: [], next: [], equal: false };
      groups.push(group);
    }
    if (part.removed) {
      for (const line of lines) group.old.push(line);
      oldLine += lines.length;
      removed += lines.length;
    } else {
      for (const line of lines) group.next.push(line);
      newLine += lines.length;
      added += lines.length;
    }
  }
  const pages = [];
  const allPages = [];
  groups.forEach((group, index) => {
    const length = Math.max(group.old.length, group.next.length);
    for (let offset = 0; offset < length; offset += PAGE_SIZE) {
      const page = { index, offset };
      allPages.push(page);
      if (!group.equal) pages.push(page);
    }
  });
  return { groups, pages, allPages, added, removed, oldCount: oldLine - 1, newCount: newLine - 1 };
}

/** Full-context unified diff. Never parses or applies an uploaded patch. */
export function replacementPatch(diff, path) {
  const name = path.replace(/[\r\n\t\u2028\u2029]/g, '?');
  if (!diff.pages.length) return '';
  const lines = [
    '--- a/' + name + '\n',
    '+++ b/' + name + '\n',
    '@@ -' +
      (diff.oldCount ? 1 : 0) +
      ',' +
      diff.oldCount +
      ' +' +
      (diff.newCount ? 1 : 0) +
      ',' +
      diff.newCount +
      ' @@\n',
  ];
  const append = (prefix, values) => {
    for (const value of values) {
      lines.push(prefix + value);
      if (!value.endsWith('\n')) lines.push('\n\\ No newline at end of file\n');
    }
  };
  for (const group of diff.groups) {
    if (group.equal) append(' ', group.old);
    else {
      append('-', group.old);
      append('+', group.next);
    }
  }
  return lines.join('');
}

export function replacementPage(diff, index, context, includeUnchanged = false) {
  const page = (includeUnchanged ? diff.allPages : diff.pages)[index];
  const group = diff.groups[page.index];
  const rows = [];
  const push = (old, next, oldLine, newLine, equal) => rows.push({ old, next, oldLine, newLine, equal });
  const previous = diff.groups[page.index - 1];
  if (context && !includeUnchanged && page.offset === 0 && previous?.equal) {
    const start = Math.max(0, previous.old.length - 3);
    for (let i = start; i < previous.old.length; i++)
      push(previous.old[i], previous.next[i], previous.oldLine + i, previous.newLine + i, true);
  }
  const end = Math.min(page.offset + PAGE_SIZE, Math.max(group.old.length, group.next.length));
  for (let i = page.offset; i < end; i++)
    push(group.old[i], group.next[i], group.oldLine + i, group.newLine + i, group.equal);
  const following = diff.groups[page.index + 1];
  if (
    context &&
    !includeUnchanged &&
    end === Math.max(group.old.length, group.next.length) &&
    following?.equal
  ) {
    for (let i = 0; i < Math.min(3, following.old.length); i++)
      push(following.old[i], following.next[i], following.oldLine + i, following.newLine + i, true);
  }
  return rows;
}

/** Character highlighting is optional; line content remains complete on timeout. */
export function replacementCharacters(before, after) {
  if (before === undefined || after === undefined || before.length + after.length > 1000) return null;
  const parts = diffChars(before, after, { timeout: 2, maxEditLength: 200 });
  return parts && parts.length <= 50 ? parts : null;
}
