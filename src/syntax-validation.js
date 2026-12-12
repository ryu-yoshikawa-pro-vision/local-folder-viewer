import { parse, version } from 'acorn';
import { parseDocument } from 'yaml';
import { DelimitedError, inspectDelimitedTable } from './delimited.js';

/**
 * @typedef {{ status: 'PASS' | 'FAIL' | 'WARNING' | 'NOT RUN' | 'ERROR',
 *   check: string, code: string, message: string, mode?: string,
 *   line?: number, column?: number, table?: ReturnType<typeof inspectDelimitedTable> }} SyntaxResult
 */

const JS_EXTENSIONS = new Set(['js', 'mjs', 'cjs', 'gs']);
const MAX_JS_CHARS = 256 * 1024;
const MAX_JSON_CHARS = 1024 * 1024;
const MAX_TABLE_CHARS = 2 * 1024 * 1024;
export const SYNTAX_SCOPE = '構文・表構造のみ。実行・Lint・型・参照・対象環境への適合性・外部変更は未検証。';

function locationAt(text, offset) {
  if (!Number.isInteger(offset) || offset < 0 || offset > text.length) return {};
  const lines = text.slice(0, offset).split(/\r\n|\r|\n/);
  return { line: lines.length, column: lines.at(-1).length + 1 };
}

/** @param {string} text @param {string} ext @param {string} mode @returns {SyntaxResult} */
function validateJavaScript(text, ext, mode) {
  const check = 'JavaScript構文';
  if (text.length > MAX_JS_CHARS)
    return { status: 'NOT RUN', check, code: 'INPUT_LIMIT', message: '256 Ki文字の解析上限を超えています。' };
  /** @type {('module' | 'script' | 'commonjs')[]} */
  let modes = ['script'];
  if (ext === 'mjs') modes = ['module'];
  else if (ext === 'cjs') modes = ['commonjs'];
  else if (ext === 'js') {
    if (mode === 'module' || mode === 'script' || mode === 'commonjs') modes = [mode];
    else modes = ['module', 'script', 'commonjs'];
  }
  const passed = [];
  let failure;
  for (const sourceType of modes) {
    try {
      parse(text, { ecmaVersion: 2022, sourceType });
      passed.push(sourceType);
    } catch (error) {
      // Acorn 8.19.0 converts stack exhaustion to a SyntaxError; it is not a grammar failure.
      if (error instanceof SyntaxError && error.message.startsWith('Not enough stack space to parse input'))
        return {
          status: 'NOT RUN',
          check,
          code: 'PARSER_STACK_LIMIT',
          message: '解析器のスタック上限に達したため、構文の正否を判定できません。',
        };
      if (!(error instanceof SyntaxError))
        return {
          status: 'ERROR',
          check,
          code: 'PARSER_ERROR',
          message: '構文解析器が処理を完了できませんでした。',
        };
      const loc = /** @type {SyntaxError & { loc?: {line: number, column: number} }} */ (error).loc;
      failure ||= {
        message: error.message.slice(0, 300),
        ...(loc ? { line: loc.line, column: loc.column + 1 } : {}),
      };
    }
  }
  if (!passed.length) return { status: 'FAIL', check, code: 'JS_SYNTAX', mode: modes.join('/'), ...failure };
  if (passed.length !== modes.length)
    return {
      status: 'WARNING',
      check,
      code: 'JS_MODE_AMBIGUOUS',
      mode: passed.join('/'),
      message: '一部の実行形式でのみ解析成功。実行形式を確認してください。',
    };
  return {
    status: 'PASS',
    check,
    code: 'SYNTAX_OK',
    mode: ext === 'cjs' ? 'commonjs' : ext === 'gs' ? 'GAS/script' : passed.join('/'),
    message: 'ECMAScript 2022構文解析成功。対象環境の対応状況は未検証。',
  };
}

/** Validate text without executing it or reading project configuration.
 * @param {string} text
 * @param {string} ext
 * @param {string} [mode]
 * @returns {SyntaxResult}
 */
export function validateSyntax(text, ext, mode = 'auto') {
  if (JS_EXTENSIONS.has(ext)) return validateJavaScript(text, ext, mode);
  if (ext === 'json') {
    const check = 'JSON構文';
    if (text.length > MAX_JSON_CHARS)
      return { status: 'NOT RUN', check, code: 'INPUT_LIMIT', message: '1 Mi文字の解析上限を超えています。' };
    try {
      JSON.parse(text);
      return { status: 'PASS', check, code: 'SYNTAX_OK', message: 'JSONの構文は正常です。' };
    } catch (error) {
      if (!(error instanceof SyntaxError))
        return { status: 'ERROR', check, code: 'PARSER_ERROR', message: 'JSON解析器の異常です。' };
      const offset = /position (\d+)/i.exec(error.message);
      return {
        status: 'FAIL',
        check,
        code: 'JSON_SYNTAX',
        message: 'JSONの構文が不正です。',
        ...locationAt(text, offset ? Number(offset[1]) : NaN),
      };
    }
  }
  if (ext === 'yaml' || ext === 'yml') {
    const check = 'YAML構文';
    if (text.length > 65536)
      return {
        status: 'NOT RUN',
        check,
        code: 'INPUT_LIMIT',
        message: '大容量のためYAML構文を検証していません。',
      };
    try {
      const doc = parseDocument(text, { uniqueKeys: true, schema: 'core' });
      const issue = doc.errors[0] || doc.warnings[0];
      if (issue) {
        const loc = issue.linePos?.[0];
        return {
          status: doc.errors.length ? 'FAIL' : 'WARNING',
          check,
          code: 'YAML_' + issue.code,
          message: 'YAMLの構文または形式に警告があります。',
          ...(loc ? { line: loc.line, column: loc.col } : {}),
        };
      }
      if (!text.trim())
        return {
          status: 'WARNING',
          check,
          code: 'EMPTY_INPUT',
          message: '空のYAMLです。内容の妥当性は未検証。',
        };
      return { status: 'PASS', check, code: 'SYNTAX_OK', message: 'YAMLの構文は正常です。' };
    } catch (_) {
      return { status: 'ERROR', check, code: 'PARSER_ERROR', message: 'YAMLを解析できません。' };
    }
  }
  if (ext === 'csv' || ext === 'tsv') {
    const check = 'CSV/TSV構造';
    if (text.length > MAX_TABLE_CHARS)
      return { status: 'NOT RUN', check, code: 'INPUT_LIMIT', message: '2 Mi文字の解析上限を超えています。' };
    try {
      const table = inspectDelimitedTable(text, ext === 'tsv' ? '\t' : ',');
      if (!table.header)
        return { status: 'WARNING', check, code: 'EMPTY_INPUT', message: '空の表です。', table };
      return table.ragged
        ? { status: 'WARNING', check, code: 'RAGGED_ROWS', message: '行ごとの列数が一致しません。', table }
        : { status: 'PASS', check, code: 'SYNTAX_OK', message: '解析成功。列数は一致しています。', table };
    } catch (error) {
      if (error instanceof DelimitedError)
        return {
          status: error.code === 'LIMIT' ? 'NOT RUN' : 'FAIL',
          check,
          code: error.code === 'LIMIT' ? 'INPUT_LIMIT' : 'TABLE_SYNTAX',
          message: error.message,
          ...locationAt(text, error.offset),
        };
      return { status: 'ERROR', check, code: 'PARSER_ERROR', message: 'CSV/TSV解析器の異常です。' };
    }
  }
  return { status: 'NOT RUN', check: '構文検査', code: 'UNSUPPORTED', message: 'この拡張子には未対応です。' };
}

/** Hash exactly the UTF-8 encoded normalized text, or explicitly mark unavailable. */
export async function syntaxContentHash(text) {
  try {
    if (!globalThis.crypto?.subtle) return null;
    const bytes = new TextEncoder().encode(text);
    if (new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes) !== text) return null;
    const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  } catch (_) {
    return null;
  }
}

/** Yield before synchronous parsing; abort is cooperative, not a hard parsing timeout. */
export async function inspectSyntax(text, ext, mode = 'auto', signal = undefined) {
  signal?.throwIfAborted();
  await new Promise((resolve) => setTimeout(resolve, 0));
  signal?.throwIfAborted();
  const started = performance.now();
  const result = validateSyntax(text, ext, mode);
  const durationMs = Math.round(performance.now() - started);
  signal?.throwIfAborted();
  const contentHash = await syntaxContentHash(text);
  signal?.throwIfAborted();
  return { ...result, durationMs, contentHash, checkedAt: new Date().toISOString() };
}

/** @param {SyntaxResult} result */
export function formatSyntaxResult(result) {
  const position = result.line ? ' / ' + result.line + '行 ' + result.column + '列' : '';
  return result.status + ' — ' + result.check + ' [' + result.code + ']' + position + ': ' + result.message;
}

/** Text evidence intentionally omits CSV header values and original source. */
export function formatSyntaxEvidence(result) {
  return [
    formatSyntaxResult(result),
    '解析モード: ' + (result.mode || '該当なし'),
    '解析器: ' + (result.check === 'JavaScript構文' ? 'Acorn ' + version + ' / ES2022' : result.check),
    '検証日時: ' + result.checkedAt,
    '解析時間: ' + result.durationMs + ' ms',
    'SHA-256 (正規化本文 UTF-8): ' + (result.contentHash || '取得不可'),
    SYNTAX_SCOPE,
  ].join('\n');
}
