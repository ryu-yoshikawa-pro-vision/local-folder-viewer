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

// Project configuration, user-provided plugins and other option keys are never passed through.
function optionsFor({ tabWidth = standard.tabWidth, printWidth = standard.printWidth } = {}) {
  if (![2, 4].includes(tabWidth) || ![80, 110, 120].includes(printWidth))
    throw new Error('未対応の整形設定です。');
  return { ...standard, tabWidth, printWidth };
}

export async function describeFormat(ext, style) {
  const engine = await import('prettier/standalone');
  return {
    engine: 'Prettier ' + ('version' in engine ? engine.version : 'バージョン不明'),
    parser: parsers.get(ext),
    options: optionsFor(style),
  };
}

// Imports stay inline. With embedded formatting off, only the selected parser and printer are needed.
async function loadPlugins(parser) {
  switch (parser) {
    case 'babel':
    case 'babel-ts':
    case 'json':
      return Promise.all([import('prettier/plugins/babel'), import('prettier/plugins/estree')]);
    case 'html':
      return [await import('prettier/plugins/html')];
    case 'css':
    case 'less':
    case 'scss':
      return [await import('prettier/plugins/postcss')];
    case 'markdown':
      return [await import('prettier/plugins/markdown')];
    case 'yaml':
      return [await import('prettier/plugins/yaml')];
    case 'graphql':
      return [await import('prettier/plugins/graphql')];
    default:
      throw new Error('この拡張子の整形には未対応です。');
  }
}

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
 * @param {{tabWidth?: number, printWidth?: number}} [style]
 */
export async function formatSource(
  text,
  ext,
  settings = { requested: 'auto', grammar: 'latest' },
  style = {},
) {
  const parser = parsers.get(ext);
  if (!parser) throw new Error('この拡張子の整形には未対応です。');
  if (text.length > MAX_FORMAT_CHARS) throw new Error('整形入力の64 Ki文字上限を超えています。');
  const options = optionsFor(style);
  await new Promise((resolve) => setTimeout(resolve, 0));
  requireValid(text, ext, settings);
  const [prettier, plugins] = await Promise.all([import('prettier/standalone'), loadPlugins(parser)]);
  const output = await prettier.format(text, {
    ...options,
    parser,
    filepath: `source.${ext}`,
    plugins,
  });
  requireValid(output, ext, settings);
  return output;
}
