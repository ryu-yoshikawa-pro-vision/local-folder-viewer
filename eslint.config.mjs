import js from '@eslint/js';
import globals from 'globals';

export default [
  { ignores: ['dist/**', 'test-build/**', 'test-results/**', 'playwright-report/**', 'node_modules/**'] },
  {
    files: ['src/**/*.js'],
    ...js.configs.recommended,
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: globals.browser,
    },
    rules: {
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-unused-vars': ['error', { caughtErrors: 'none', argsIgnorePattern: '^_' }],
      // Explicit legacy clipboard fallback, otherwise no dynamic source execution.
      'no-eval': 'error',
      'no-implied-eval': 'error',
      'no-new-func': 'error',
      'no-control-regex': 'off', // Detecting control bytes is intentional.
    },
  },
  {
    files: ['scripts/*.mjs', 'playwright.config.js', 'tests/*.spec.js', 'tests/*.test.js'],
    ...js.configs.recommended,
    languageOptions: { ecmaVersion: 2022, globals: { ...globals.node, ...globals.browser } },
    rules: {
      'no-unused-vars': ['error', { caughtErrors: 'none' }],
      'no-empty': ['error', { allowEmptyCatch: true }],
    },
  },
];
