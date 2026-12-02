export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatBreadcrumbHtml(relPath) {
  const parts = relPath.split('/');
  const last = parts.pop();
  const prefix = parts.length > 0 ? `${escapeHtml(parts.join('/'))}/` : '';
  return `${prefix}<strong>${escapeHtml(last)}</strong>`;
}

export function slugifyBase(text, index) {
  return (
    String(text || '')
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, '')
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '') || `heading-${index + 1}`
  );
}

export function slugifyScopedHeading(tabId, text, index, usedIds, nextSuffix) {
  const rawSlug = slugifyBase(text, index);
  const prefix = `${tabId}-${rawSlug}`;
  let id = prefix;
  let n = nextSuffix.get(prefix) || 2;
  while (usedIds.has(id)) {
    id = `${prefix}-${n++}`;
  }
  nextSuffix.set(prefix, n);
  usedIds.add(id);
  return { id, rawSlug };
}

export function countLines(text) {
  if (!text) return 1;
  let count = 1;
  let pos = -1;
  while ((pos = text.indexOf('\n', pos + 1)) !== -1) {
    count++;
  }
  return count;
}

export function computeByteLength(text, eol, hadBom) {
  const newlineExtra = eol === '\r\n' ? countLines(text) - 1 : 0;
  return new TextEncoder().encode(text).byteLength + newlineExtra + (hadBom ? 3 : 0);
}
