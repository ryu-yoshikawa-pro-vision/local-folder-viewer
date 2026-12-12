import { Linter } from 'eslint/universal';
import { lintConfig, lintProfilesFor, LINT_PROFILES, LINT_RULES } from './lint-profile.js';
import { syntaxContentHash } from './syntax-validation.js';

export { supportsLint, lintProfilesFor, LINT_PROFILES } from './lint-profile.js';
export const MAX_LINT_CHARS = 64 * 1024;
const MAX_DIAGNOSTICS = 200;
const scope = '固定ルールによる単一ファイルLint。実行・型・参照・プロジェクト設定・外部変更は未検証。';

/** @param {string} text @param {string} ext @param {string} profile @param {AbortSignal} [signal] */
export async function inspectLint(text, ext, profile, signal) {
  const common = {
    engine: 'ESLint ' + Linter.version,
    profile,
    ecmaVersion: 2022,
    checkedAt: new Date().toISOString(),
    scope,
    rules: { ...LINT_RULES, ...(profile === 'gas' ? { 'no-undef': 'warn' } : {}) },
    hashScope: 'normalized text UTF-8',
  };
  if (!lintProfilesFor(ext).includes(profile))
    return { ...common, status: 'NOT RUN', code: 'UNSUPPORTED', message: '未対応の形式・環境です。' };
  if (text.length > MAX_LINT_CHARS)
    return {
      ...common,
      status: 'NOT RUN',
      code: 'INPUT_LIMIT',
      message: '入力の64 Ki文字上限を超えています。',
    };
  signal?.throwIfAborted();
  await new Promise((resolve) => setTimeout(resolve, 0));
  signal?.throwIfAborted();
  const start = performance.now();
  let result;
  try {
    const messages = new Linter({ cwd: '/' }).verify(text, lintConfig(profile), { allowInlineConfig: false });
    const errors = messages.filter((item) => item.severity === 2).length;
    const warnings = messages.filter((item) => item.severity === 1).length;
    const fatal = messages.some((item) => item.fatal);
    result = {
      status: errors ? 'FAIL' : warnings ? 'WARNING' : 'PASS',
      code: fatal ? 'PARSE_ERROR' : 'LINT_RESULT',
      message: 'エラー ' + errors + '件 / 警告 ' + warnings + '件',
      errors,
      warnings,
      diagnosticCount: messages.length,
      diagnostics: messages.slice(0, MAX_DIAGNOSTICS).map((item) => ({
        ruleId: item.ruleId,
        severity: item.severity === 2 ? 'error' : 'warning',
        line: item.line,
        column: item.column,
        message: item.message.slice(0, 500),
        fatal: Boolean(item.fatal),
        fixable: Boolean(item.fix),
      })),
    };
  } catch (_) {
    result = { status: 'ERROR', code: 'LINTER_ERROR', message: 'Lintを完了できませんでした。' };
  }
  const durationMs = Math.round(performance.now() - start);
  signal?.throwIfAborted();
  const contentHash = await syntaxContentHash(text);
  signal?.throwIfAborted();
  return { ...common, ...result, durationMs, contentHash };
}

export function formatLintEvidence(result) {
  return [
    result.status + ' [' + result.code + '] ' + result.message,
    '解析器: ' + result.engine + ' / ES2022',
    '環境: ' + (LINT_PROFILES[result.profile]?.label || result.profile),
    ...(result.profile === 'gas'
      ? ['GASの別ファイル宣言・トリガー・公開関数は未解決のため警告が出る場合があります。']
      : []),
    ...(result.diagnostics || []).map(
      (item) =>
        item.severity +
        ' [' +
        (item.ruleId || 'parse') +
        '] ' +
        (item.line ? item.line + '行 ' + item.column + '列: ' : '') +
        item.message,
    ),
    ...(result.diagnosticCount > MAX_DIAGNOSTICS
      ? ['全' + result.diagnosticCount + '件（先頭' + MAX_DIAGNOSTICS + '件表示）']
      : []),
    '検証日時: ' + result.checkedAt,
    '解析時間: ' + (result.durationMs == null ? '取得不可' : result.durationMs + ' ms'),
    'SHA-256 (正規化本文 UTF-8): ' + (result.contentHash || '取得不可・対象外'),
    result.scope,
  ].join('\n');
}
