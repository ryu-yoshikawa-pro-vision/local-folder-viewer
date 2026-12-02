import { parseDocument } from 'yaml';

/** Only parse bounded YAML metadata. Refuse aliases, custom tags and duplicate keys. */
export function parseFrontmatter(rawText) {
  const normalized = String(rawText || '').replace(/^\uFEFF/, '');
  const match = normalized.match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/);
  if (!match) return { fields: null, body: normalized, error: null };
  try {
    if (match[1].length > 65536) throw new Error('メタデータが上限を超えています');
    const doc = parseDocument(match[1], { uniqueKeys: true, schema: 'core' });
    if (doc.errors.length || doc.warnings.length) throw new Error('非対応または不正なYAML');
    const data = doc.toJS({ maxAliasCount: 0, mapAsMap: true });
    if (!(data instanceof Map)) throw new Error('マッピングではありません');
    const display = (value) =>
      typeof value === 'string'
        ? value
        : (JSON.stringify(value, (_key, item) => (item instanceof Map ? Object.fromEntries(item) : item)) ??
          String(value));
    const fields = Array.from(data, ([key, value]) => ({
      key: display(key),
      value: Array.isArray(value) ? value.map(display) : display(value),
    }));
    return { fields, body: normalized.slice(match[0].length), error: null };
  } catch (_) {
    // Show the original metadata verbatim rather than silently dropping or misinterpreting it.
    return { fields: null, body: normalized.slice(match[0].length), error: match[0] };
  }
}
