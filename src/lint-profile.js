import globals from 'globals';

export const LINT_RULES = Object.freeze({
  'no-undef': 'error',
  'no-unused-vars': 'warn',
  'no-unreachable': 'error',
  'no-dupe-keys': 'error',
  'no-duplicate-case': 'error',
  'no-cond-assign': 'error',
  'no-constant-condition': 'warn',
  'no-func-assign': 'error',
  'no-import-assign': 'error',
  'no-unsafe-finally': 'error',
  'use-isnan': 'error',
  'valid-typeof': 'error',
  eqeqeq: 'warn',
  'no-var': 'warn',
  'prefer-const': 'warn',
  'no-eval': 'warn',
  'no-implied-eval': 'warn',
  'no-new-func': 'warn',
  'no-debugger': 'warn',
});

const gasGlobals = Object.fromEntries(
  (
    'SpreadsheetApp DocumentApp SlidesApp FormApp DriveApp GmailApp MailApp CalendarApp ContactsApp ' +
    'UrlFetchApp Utilities Logger Session PropertiesService CacheService LockService ScriptApp HtmlService ' +
    'ContentService Browser LanguageApp Maps Charts Jdbc XmlService console BigQuery Drive ' +
    'Sheets Docs Slides Gmail Calendar AdminDirectory People Tasks'
  )
    .split(' ')
    .map((name) => [name, 'readonly']),
);

/** @type {Record<string, {label: string, sourceType: 'script' | 'module' | 'commonjs', globals: Record<string, boolean | string>}>} */
export const LINT_PROFILES = {
  script: { label: '標準 JavaScript（script）', sourceType: 'script', globals: {} },
  module: { label: '標準 JavaScript（module）', sourceType: 'module', globals: {} },
  browser: { label: 'Browser（script）', sourceType: 'script', globals: globals.browser },
  'browser-module': { label: 'Browser（module）', sourceType: 'module', globals: globals.browser },
  node: { label: 'Node.js（ES Modules）', sourceType: 'module', globals: globals.nodeBuiltin },
  commonjs: { label: 'Node.js（CommonJS）', sourceType: 'commonjs', globals: globals.node },
  gas: { label: 'Google Apps Script', sourceType: 'script', globals: gasGlobals },
};

export const supportsLint = (ext) => ['js', 'mjs', 'cjs', 'gs'].includes(ext);
export function lintProfilesFor(ext) {
  if (ext === 'gs') return ['gas'];
  if (ext === 'mjs') return ['module', 'browser-module', 'node'];
  if (ext === 'cjs') return ['commonjs'];
  return supportsLint(ext) ? Object.keys(LINT_PROFILES) : [];
}

/** Only application-owned profiles, fixed rules and ES2022 are accepted.
 * @returns {import('eslint').Linter.Config}
 */
export function lintConfig(profile) {
  if (!Object.hasOwn(LINT_PROFILES, profile)) throw new Error('未対応のLint環境です。');
  const selected = LINT_PROFILES[profile];
  return {
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: selected.sourceType,
      globals: selected.globals,
    },
    linterOptions: { noInlineConfig: true },
    rules: { ...LINT_RULES, ...(profile === 'gas' ? { 'no-undef': 'warn' } : {}) },
  };
}
