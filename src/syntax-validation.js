import { parse, version } from 'acorn';
import { parseAllDocuments, parseDocument } from 'yaml';
import { DelimitedError, inspectDelimitedTable } from './delimited.js';

/**
 * @typedef {{ status: 'PASS' | 'FAIL' | 'WARNING' | 'NOT RUN' | 'ERROR',
 *   check: string, code: string, message: string, mode?: string,
 *   line?: number, column?: number, edition?: 'latest' | 2022, modes?: ModeResult[], diagnostics?: {code: string, message: string, line?: number, column?: number, document: number, severity: string}[], diagnosticCount?: number, table?: ReturnType<typeof inspectDelimitedTable> }} SyntaxResult
 */

const JS_EXTENSIONS = new Set(['js', 'mjs', 'cjs', 'gs']);
export const supportsSyntax = (ext) =>
  JS_EXTENSIONS.has(ext) || ['json', 'yaml', 'yml', 'csv', 'tsv'].includes(ext);
const MAX_JS_CHARS = 256 * 1024;
const MAX_JSON_CHARS = 1024 * 1024;
const MAX_TABLE_CHARS = 2 * 1024 * 1024;
export const SYNTAX_SCOPE = '構文・表構造のみ。実行・Lint・型・参照・対象環境への適合性・外部変更は未検証。';

function locationAt(text, offset) {
  if (!Number.isInteger(offset) || offset < 0 || offset > text.length) return {};
  const lines = text.slice(0, offset).split(/\r\n|\r|\n/);
  return { line: lines.length, column: lines.at(-1).length + 1 };
}

/** @typedef {{mode: string, status: SyntaxResult['status'], code: string, message: string, line?: number, column?: number}} ModeResult */

/** @param {ModeResult[]} modes @param {string} requested @param {'latest' | 2022} edition @returns {SyntaxResult} */
export function summarizeModes(modes, requested, edition) {
  const selected = requested === 'auto' ? modes : modes.filter((item) => item.mode === requested);
  const passed = selected.filter((item) => item.status === 'PASS');
  const failed = selected.find((item) => item.status === 'FAIL');
  const incomplete =
    selected.find((item) => item.status === 'ERROR') || selected.find((item) => item.status === 'NOT RUN');
  const common = { check: 'JavaScript構文', mode: requested, edition, modes: selected };
  if (!selected.length)
    return {
      ...common,
      status: 'NOT RUN',
      code: 'MODE_UNAVAILABLE',
      message: '指定形式の解析結果がありません。',
    };
  if (incomplete) return { ...common, ...incomplete, mode: requested, message: incomplete.message };
  if (!passed.length && failed) return { ...common, ...failed, mode: requested };
  if (passed.length !== selected.length)
    return {
      ...common,
      status: 'WARNING',
      code: 'JS_MODE_AMBIGUOUS',
      message: '一部の実行形式でのみ解析成功。実行形式を確認してください。',
    };
  return {
    ...common,
    status: 'PASS',
    code: 'SYNTAX_OK',
    message: '指定文法の構文解析成功。対象環境の対応状況は未検証。',
  };
}

/** @param {string} text @param {string} ext @param {string} mode @param {'latest' | 2022} edition @returns {SyntaxResult} */
function validateJavaScript(text, ext, mode, edition) {
  const check = 'JavaScript構文';
  if (text.length > MAX_JS_CHARS)
    return {
      status: 'NOT RUN',
      check,
      code: 'INPUT_LIMIT',
      edition,
      mode: ext === 'mjs' ? 'module' : ext === 'cjs' ? 'commonjs' : ext === 'gs' ? 'script' : mode,
      message: '256 Ki文字の解析上限を超えています。',
    };
  /** @type {('module' | 'script' | 'commonjs')[]} */
  let modes = ['script'];
  if (ext === 'mjs') modes = ['module'];
  else if (ext === 'cjs') modes = ['commonjs'];
  else if (ext === 'js') {
    if (mode === 'module' || mode === 'script' || mode === 'commonjs') modes = [mode];
    else modes = ['module', 'script', 'commonjs'];
  }
  /** @type {ModeResult[]} */
  const results = [];
  for (const sourceType of modes) {
    try {
      parse(text, { ecmaVersion: edition, sourceType });
      results.push({ mode: sourceType, status: 'PASS', code: 'SYNTAX_OK', message: '解析成功' });
    } catch (error) {
      if (error instanceof SyntaxError && error.message.startsWith('Not enough stack space to parse input')) {
        results.push({
          mode: sourceType,
          status: 'NOT RUN',
          code: 'PARSER_STACK_LIMIT',
          message: '解析器のスタック上限に達しました。',
        });
      } else if (error instanceof SyntaxError) {
        const loc = /** @type {SyntaxError & { loc?: {line: number, column: number} }} */ (error).loc;
        results.push({
          mode: sourceType,
          status: 'FAIL',
          code: 'JS_SYNTAX',
          message: error.message.replace(/ \(\d+:\d+\)$/, '').slice(0, 300),
          ...(loc ? { line: loc.line, column: loc.column + 1 } : {}),
        });
      } else {
        results.push({
          mode: sourceType,
          status: 'ERROR',
          code: 'PARSER_ERROR',
          message: '構文解析器が処理を完了できませんでした。',
        });
      }
    }
  }
  return summarizeModes(results, modes.length === 1 ? modes[0] : 'auto', edition);
}

/** Validate text without executing it or reading project configuration.
 * @param {string} text
 * @param {string} ext
 * @param {string} [mode]
 * @param {'latest' | 2022} [edition]
 * @returns {SyntaxResult}
 */
export function validateSyntax(text, ext, mode = 'auto', edition = 'latest') {
  if (JS_EXTENSIONS.has(ext)) return validateJavaScript(text, ext, mode, edition);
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
      const options = { uniqueKeys: true, schema: 'core' };
      const stream = parseAllDocuments(text, options);
      // Directive-only streams may carry errors without emitting a document.
      const docs = stream.length ? stream : [parseDocument(text, options)];
      const errors = docs.flatMap((doc, i) =>
        doc.errors.map((issue) => ({ issue, document: i + 1, severity: 'FAIL' })),
      );
      const warnings = docs.flatMap((doc, i) =>
        doc.warnings.map((issue) => ({ issue, document: i + 1, severity: 'WARNING' })),
      );
      // The composer can attach trailing directives to the last document without
      // reporting the missing following document. Inspect only the unconsumed suffix.
      const last = stream.at(-1);
      const end = last?.range?.[2];
      const tail = end === undefined ? null : /(?:^|\n)(%[^\r\n]*)/.exec(text.slice(end));
      if (tail) {
        const offset = end + tail.index + tail[0].indexOf('%');
        const loc = locationAt(text, offset);
        if (!errors.length)
          return {
            status: 'FAIL',
            check,
            code: 'YAML_MISSING_CHAR',
            message: '末尾のディレクティブに続く文書開始マーカーがありません。',
            ...loc,
          };
      }
      const issues = [...errors, ...warnings];
      if (issues.length) {
        const diagnostics = issues.slice(0, 20).map(({ issue, document, severity }) => {
          const loc = issue.linePos?.[0];
          return {
            code: 'YAML_' + issue.code,
            message: issue.message.split('\n')[0].slice(0, 300),
            document,
            severity,
            ...(loc ? { line: loc.line, column: loc.col } : {}),
          };
        });
        return {
          status: errors.length ? 'FAIL' : 'WARNING',
          check,
          ...diagnostics[0],
          diagnostics,
          diagnosticCount: issues.length,
        };
      }
      if (
        !docs.length ||
        docs.every((doc) => doc.contents == null || doc.contents.range?.[0] === doc.contents.range?.[1])
      )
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
/** @param {string} text @param {string} ext @param {string} [mode] @param {AbortSignal} [signal] @param {'latest' | 2022} [edition] */
export async function inspectSyntax(text, ext, mode = 'auto', signal = undefined, edition = 'latest') {
  signal?.throwIfAborted();
  await new Promise((resolve) => setTimeout(resolve, 0));
  signal?.throwIfAborted();
  let durationMs = 0;
  const measure = (/** @type {string} */ selected) => {
    const started = performance.now();
    const result = validateSyntax(text, ext, selected, edition);
    durationMs += performance.now() - started;
    return result;
  };
  let result;
  if (ext === 'js' && mode === 'auto' && text.length >= 64 * 1024 && text.length <= MAX_JS_CHARS) {
    /** @type {ModeResult[]} */
    const modes = [];
    for (const selected of ['module', 'script', 'commonjs']) {
      if (modes.length) {
        // Let UI input and cancellation run between independent parses.
        await new Promise((resolve) => setTimeout(resolve, 0));
        signal?.throwIfAborted();
      }
      modes.push(...(measure(selected).modes ?? []));
    }
    result = summarizeModes(modes, 'auto', edition);
  } else result = measure(mode);
  signal?.throwIfAborted();
  const contentHash =
    result.code === 'UNSUPPORTED' || result.code === 'INPUT_LIMIT' ? null : await syntaxContentHash(text);
  signal?.throwIfAborted();
  return { ...result, durationMs: Math.round(durationMs), contentHash, checkedAt: new Date().toISOString() };
}

/** @param {SyntaxResult} result */
export function formatSyntaxResult(result) {
  const position = result.line ? ' / ' + result.line + '行 ' + result.column + '列' : '';
  return result.status + ' — ' + result.check + ' [' + result.code + ']' + position + ': ' + result.message;
}

/** Derive one explicit mode from the already evaluated automatic result. */
export function reuseSyntaxMode(result, mode) {
  if (!result.modes?.some((item) => item.mode === mode)) return null;
  const derived = { ...result, ...summarizeModes(result.modes, mode, result.edition), reused: true };
  if (!derived.modes[0].line) {
    delete derived.line;
    delete derived.column;
  }
  return derived;
}

/** Keep only bounded diagnostics, never CSV headers or source text in the exported evidence. */
export function syntaxEvidence(result) {
  const evidence = { ...result };
  delete evidence.table;
  return {
    ...evidence,
    parser: result.check === 'JavaScript構文' ? 'Acorn ' + version : result.check,
    hashScope: 'normalized text UTF-8',
    scope: SYNTAX_SCOPE,
  };
}

/** Text evidence intentionally omits CSV header values and original source. */
export function formatSyntaxEvidence(result) {
  const evidence = syntaxEvidence(result);
  return [
    formatSyntaxResult(result),
    ...(result.status === 'FAIL' && !result.line ? ['位置情報: 取得不可'] : []),
    '解析モード: ' + (result.mode || '該当なし'),
    '解析器: ' +
      evidence.parser +
      (result.edition ? ' / ' + (result.edition === 'latest' ? '搭載版の最新文法' : 'ES2022') : ''),
    ...(result.modes || []).map(
      (item) =>
        item.mode +
        ': ' +
        item.status +
        ' [' +
        item.code +
        '] ' +
        (item.line ? item.line + '行 ' + item.column + '列: ' : '') +
        item.message,
    ),
    ...(result.diagnostics || []).map(
      (item) =>
        '文書 ' +
        item.document +
        ': ' +
        item.severity +
        ' [' +
        item.code +
        '] ' +
        (item.line ? item.line + '行 ' + item.column + '列: ' : '') +
        item.message,
    ),
    ...(result.diagnosticCount > 20 ? ['診断件数: ' + result.diagnosticCount + '（先頭20件）'] : []),
    '検証日時: ' + result.checkedAt,
    '解析時間: ' +
      (result.durationMs == null ? '取得不可' : result.durationMs + ' ms') +
      (result.reused ? '（元の解析結果を再利用）' : ''),
    'SHA-256 (正規化本文 UTF-8): ' +
      (result.contentHash ||
        (['UNSUPPORTED', 'INPUT_LIMIT'].includes(result.code) ? '省略（解析対象外）' : '取得不可')),
    SYNTAX_SCOPE,
  ].join('\n');
}

/** Convert a one-based UTF-16 diagnostic position to a textarea offset. */
export function syntaxOffset(text, line, column, javascript = false) {
  if (!Number.isInteger(line) || !Number.isInteger(column) || line < 1 || column < 1) return null;
  const breaks = javascript ? /\r\n|[\n\r\u2028\u2029]/g : /\r\n|[\r\n]/g;
  let start = 0;
  for (let n = 1; n < line; n++) {
    if (!breaks.exec(text)) return null;
    start = breaks.lastIndex;
  }
  const next = breaks.exec(text);
  return Math.min(start + column - 1, next ? next.index : text.length);
}
