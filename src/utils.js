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
  // ASCII needs no encoding or temporary byte buffer.
  if (!/[^\x00-\x7f]/.test(text)) return text.length + newlineExtra + (hadBom ? 3 : 0);
  let bytes = newlineExtra + (hadBom ? 3 : 0);
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code <= 0x7f) bytes++;
    else if (code <= 0x7ff) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i++;
      } else bytes += 3;
    } else bytes += 3;
  }
  return bytes;
}
