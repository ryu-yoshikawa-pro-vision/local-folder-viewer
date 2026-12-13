import { parse } from 'acorn';

export const MAX_REFERENCE_CHARS = 64 * 1024;
const MAX_REFERENCES = 200;
const extensions = new Set(['js', 'mjs', 'html', 'htm']);
export const supportsReferences = (ext) => extensions.has(ext);
export const REFERENCE_SCOPE =
  '読み込み済み一覧との照合のみ。外部・動的参照、CommonJS、パッケージやimport mapの解決、GASテンプレート、参照先の内容は検証しません。';

// Only the local review displays raw URLs. Evidence describes the path actually checked.
export function referenceEvidenceItem({ status, message, line, reference, target }) {
  const summary = { status, message, line };
  if (status !== 'PASS' && status !== 'FAIL') return summary;
  return { ...summary, reference: reference.split(/[?#]/, 1)[0], target };
}

export function resolveReference(path, reference, knownPaths, html = false) {
  const ref = html ? reference.trim() : reference;
  const outside = { status: 'NOT RUN', message: '外部・ルート相対・解決規則外のため対象外' };
  if (
    !ref ||
    /^[#/\\?]|^[a-z][a-z\d+.-]*:/i.test(ref) ||
    (!html && !ref.startsWith('./') && !ref.startsWith('../'))
  )
    return outside;
  const parts = path.split('/').slice(0, -1);
  const segments = ref.split(/[?#]/, 1)[0].split('/');
  for (const [index, raw] of segments.entries()) {
    let part;
    try {
      part = decodeURIComponent(raw);
    } catch {
      return { status: 'NOT RUN', message: '不正なパス表記' };
    }
    if (/[\/\\\u0000-\u001f]/.test(part)) return { status: 'NOT RUN', message: '不明確なパス表記' };
    if (!part || (index === segments.length - 1 && (part === '.' || part === '..')))
      return { status: 'NOT RUN', message: 'ディレクトリ・空パス区間は対象外' };
    if (part === '..') {
      if (!parts.length) return outside;
      parts.pop();
    } else if (part !== '.') parts.push(part);
  }
  const target = parts.join('/');
  return knownPaths.has(target)
    ? { status: 'PASS', target, message: '読み込み済み一覧に存在' }
    : { status: 'FAIL', target, message: '読み込み済み一覧に見つからない' };
}

/** @param {string} text @param {string} path @param {string} ext @param {{has(path: string): boolean}} knownPaths */
export function inspectReferences(text, path, ext, knownPaths) {
  const none = (message) => ({ status: 'NOT RUN', message, scope: REFERENCE_SCOPE, references: [] });
  if (!supportsReferences(ext)) return none('この形式の参照検査には未対応');
  if (text.length > MAX_REFERENCE_CHARS) return none('参照検査の64 Ki文字上限を超えています。');
  let found;
  const html = ext === 'html' || ext === 'htm';
  try {
    if (html) {
      if (text.includes('<?')) return none('テンプレートを展開しないため、参照検査は未実施');
      // Never connect these inert elements to a document or resolve a URL through a DOM property.
      const template = document.createElement('template');
      template.innerHTML = text;
      if (template.content.querySelector('base[href]')) return none('base hrefのあるHTMLは未対応');
      found = Array.from(
        template.content.querySelectorAll('script[src], link[rel~="stylesheet" i][href], img[src]'),
        (element) => ({ reference: element.getAttribute(element.localName === 'link' ? 'href' : 'src') }),
      );
    } else {
      const ast = parse(text, { ecmaVersion: 'latest', sourceType: 'module', locations: true });
      found = ast.body
        .filter((node) =>
          ['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration'].includes(node.type),
        )
        .flatMap((node) => {
          if (!('source' in node) || !node.source || !('value' in node.source)) return [];
          return [{ reference: String(node.source.value), line: node.loc.start.line }];
        });
    }
  } catch {
    return none('参照元を解析できませんでした。構文検査を確認してください。');
  }
  if (!found.length) return none('対象となる静的参照がありません。');
  const references = found.slice(0, MAX_REFERENCES).map((entry) => {
    if (entry.reference.length > 2048)
      return {
        ...entry,
        reference: entry.reference.slice(0, 120),
        status: 'NOT RUN',
        message: '参照が長すぎます。',
      };
    return { ...entry, ...resolveReference(path, entry.reference, knownPaths, html) };
  });
  const passed = references.some((item) => item.status === 'PASS');
  const failed = references.some((item) => item.status === 'FAIL');
  const limited = found.length > references.length;
  const omitted = limited || references.some((item) => item.status === 'NOT RUN');
  return {
    status: failed ? 'FAIL' : limited || (passed && omitted) ? 'WARNING' : passed ? 'PASS' : 'NOT RUN',
    message: `静的参照 ${references.length}/${found.length}件を列挙。読み込み対象外・除外ファイルは一覧に含まれません。`,
    scope: REFERENCE_SCOPE,
    references,
  };
}
