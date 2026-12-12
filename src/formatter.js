import * as prettier from 'prettier/standalone';
import * as babel from 'prettier/plugins/babel';
import * as estree from 'prettier/plugins/estree';
import * as html from 'prettier/plugins/html';
import * as postcss from 'prettier/plugins/postcss';
import * as markdown from 'prettier/plugins/markdown';
import * as yaml from 'prettier/plugins/yaml';
import * as graphql from 'prettier/plugins/graphql';
import { validateSyntax, supportsSyntax } from './syntax-validation.js';

export const MAX_FORMAT_CHARS = 64 * 1024;
const parsers = new Map([
  ['js', 'babel'],
  ['mjs', 'babel'],
  ['cjs', 'babel'],
  ['gs', 'babel'],
  ['json', 'json'],
  ['html', 'html'],
  ['htm', 'html'],
  ['css', 'css'],
  ['scss', 'scss'],
  ['less', 'less'],
  ['jsx', 'babel'],
  ['ts', 'babel-ts'],
  ['tsx', 'babel-ts'],
  ['mts', 'babel-ts'],
  ['cts', 'babel-ts'],
  ['md', 'markdown'],
  ['markdown', 'markdown'],
  ['yaml', 'yaml'],
  ['yml', 'yaml'],
  ['graphql', 'graphql'],
  ['gql', 'graphql'],
]);
export const supportsFormat = (ext) => parsers.has(ext);

/** @type {import('prettier').Options} */
const standard = {
  singleQuote: true,
  trailingComma: 'all',
  tabWidth: 2,
  printWidth: 110,
  endOfLine: 'lf',
  semi: true,
  embeddedLanguageFormatting: 'off',
  htmlWhitespaceSensitivity: 'strict',
  proseWrap: 'preserve',
};

function requireValid(text, ext, settings) {
  if (!supportsSyntax(ext)) return;
  const result = validateSyntax(text, ext, settings.requested, settings.grammar);
  if (result.status !== 'PASS' && result.status !== 'WARNING')
    throw new Error('構文検査: ' + result.status + ' — ' + result.message);
}

/**
 * Generate a candidate only; never write a file or execute source/configuration.
 * @param {string} text LF-normalized text
 * @param {string} ext
 * @param {{requested: string, grammar: 'latest' | 2022}} settings
 */
export async function formatSource(text, ext, settings = { requested: 'auto', grammar: 'latest' }) {
  const parser = parsers.get(ext);
  if (!parser) throw new Error('この拡張子の整形には未対応です。');
  if (text.length > MAX_FORMAT_CHARS) throw new Error('整形入力の64 Ki文字上限を超えています。');
  await new Promise((resolve) => setTimeout(resolve, 0));
  requireValid(text, ext, settings);
  const output = await prettier.format(text, {
    ...standard,
    parser,
    filepath: `source.${ext}`,
    plugins: [babel, estree, html, postcss, markdown, yaml, graphql],
  });
  requireValid(output, ext, settings);
  return output;
}
