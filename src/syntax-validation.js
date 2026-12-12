import { parse } from 'acorn';
import { parseDocument } from 'yaml';
import { inspectDelimitedTable } from './delimited.js';

/**
 * @typedef {{ status: 'PASS' | 'FAIL' | 'WARNING' | 'NOT RUN' | 'ERROR',
 *   check: string, message: string, table?: ReturnType<typeof inspectDelimitedTable> }} SyntaxResult
 */

const JS_EXTENSIONS = new Set(['js', 'mjs', 'cjs', 'gs']);
const MAX_JS_CHARS = 256 * 1024;

/** Validate text without executing it. No filesystem, network or project configuration is consulted.
 * @param {string} text
 * @param {string} ext
 * @returns {SyntaxResult}
 */
export function validateSyntax(text, ext) {
  if (JS_EXTENSIONS.has(ext)) {
    const check = 'JavaScript構文';
    if (text.length > MAX_JS_CHARS)
      return { status: 'NOT RUN', check, message: '256 Ki文字の解析上限を超えています。' };
    const modes = ext === 'mjs' ? ['module'] : ext === 'js' ? ['module', 'script'] : ['script'];
    let failure = '';
    for (const mode of modes) {
      try {
        parse(text, {
          ecmaVersion: 'latest',
          sourceType: mode === 'module' ? 'module' : 'script',
          allowReturnOutsideFunction: ext === 'cjs',
        });
        return { status: 'PASS', check, message: '構文解析成功 (' + mode + ')。実行・型・参照は未検証。' };
      } catch (error) {
        if (!(error instanceof SyntaxError))
          return { status: 'ERROR', check, message: '構文解析器が処理を完了できませんでした。' };
        failure = failure || error.message.slice(0, 300);
      }
    }
    return { status: 'FAIL', check, message: failure };
  }
  if (ext === 'json') {
    const check = 'JSON構文';
    try {
      JSON.parse(text);
      return { status: 'PASS', check, message: 'JSONの構文は正常です。' };
    } catch (_) {
      return { status: 'FAIL', check, message: 'JSONの構文が不正です。' };
    }
  }
  if (ext === 'yaml' || ext === 'yml') {
    const check = 'YAML構文';
    if (text.length > 65536)
      return { status: 'NOT RUN', check, message: '大容量のためYAML構文を検証していません。' };
    try {
      const doc = parseDocument(text, { uniqueKeys: true, schema: 'core' });
      if (doc.errors.length)
        return { status: 'FAIL', check, message: 'YAMLの構文または形式に警告があります。' };
      if (doc.warnings.length)
        return { status: 'WARNING', check, message: 'YAMLの構文または形式に警告があります。' };
      return { status: 'PASS', check, message: 'YAMLの構文は正常です。' };
    } catch (_) {
      return { status: 'ERROR', check, message: 'YAMLを解析できません。' };
    }
  }
  if (ext === 'csv' || ext === 'tsv') {
    const check = 'CSV/TSV構造';
    try {
      const table = inspectDelimitedTable(text, ext === 'tsv' ? '\t' : ',');
      return table.ragged
        ? { status: 'WARNING', check, message: '行ごとの列数が一致しません。', table }
        : { status: 'PASS', check, message: '解析成功。列数は一致しています。', table };
    } catch (_) {
      return { status: 'ERROR', check, message: 'CSV/TSVを解析できません。構文または解析上限を確認してください。' };
    }
  }
  return { status: 'NOT RUN', check: '構文検査', message: 'この拡張子の構文検査には対応していません。' };
}

/** @param {SyntaxResult} result */
export function formatSyntaxResult(result) {
  return result.status + ' — ' + result.check + ': ' + result.message;
}
