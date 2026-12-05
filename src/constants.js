export const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  '__MACOSX',
  '.next',
  'dist',
  'build',
  'coverage',
  '.Spotlight-V100',
  '.Trashes',
]);
export const IGNORED_FILES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini']);
export const ALLOWED_DOTFILES = new Set([
  '.gitignore',
  '.env.example',
  '.editorconfig',
  '.gitattributes',
  '.prettierignore',
  '.prettierrc',
  '.prettierrc.json',
  '.prettierrc.yaml',
  '.prettierrc.yml',
  '.markdownlint.json',
  '.markdownlint.yaml',
  '.markdownlint.yml',
  '.stylelintrc.json',
  '.htmlvalidate.json',
]);
export const ALLOWED_DOTDIRS = new Set(['.github', '.agents', '.claude']);

export const MARKDOWN_EXTS = new Set(['md', 'markdown', 'mdx']);
export const TABULAR_EXTS = new Set(['csv', 'tsv']);
export const CSV_INITIAL_ROWS = 1000;
export const CSV_INITIAL_CELLS = 5000;
export const CSV_BATCH_ROWS = 2000;
export const CSV_BATCH_CELLS = 10000;

export const IMAGE_MIMES = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  ico: 'image/x-icon',
  bmp: 'image/bmp',
  avif: 'image/avif',
};

export const ARCHIVE_EXTS = new Set(['zip', 'tar', 'gz', 'tgz', '7z', 'rar', 'bz2', 'xz']);
export const WORD_EXTS = new Set(['doc', 'docx']);
export const SPREADSHEET_EXTS = new Set(['xls', 'xlsx']);
export const PRESENTATION_EXTS = new Set(['ppt', 'pptx']);
export const AUDIO_EXTS = new Set(['mp3', 'wav', 'ogg', 'flac', 'm4a']);
export const VIDEO_EXTS = new Set(['mp4', 'webm', 'mov', 'avi', 'mkv']);

export const BINARY_EXTS = new Set([
  'pdf',
  ...ARCHIVE_EXTS,
  ...WORD_EXTS,
  ...SPREADSHEET_EXTS,
  ...PRESENTATION_EXTS,
  'exe',
  'dll',
  'so',
  'dylib',
  'wasm',
  'bin',
  'dmg',
  'iso',
  'woff',
  'woff2',
  'ttf',
  'otf',
  'eot',
  ...AUDIO_EXTS,
  ...VIDEO_EXTS,
  'sqlite',
  'db',
  'pyc',
  'class',
]);

// Explicit extension -> Highlight.js language map (never call highlightAuto)
export const EXT_TO_HLJS = {
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'javascript',
  json: 'json',
  jsonc: 'json',
  md: 'markdown',
  markdown: 'markdown',
  yml: 'yaml',
  yaml: 'yaml',
  html: 'xml',
  htm: 'xml',
  xml: 'xml',
  svg: 'xml',
  css: 'css',
  scss: 'scss',
  py: 'python',
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  sql: 'sql',
  diff: 'diff',
  patch: 'diff',
  ini: 'ini',
  toml: 'ini',
  conf: 'ini',
  java: 'java',
  go: 'go',
  rs: 'rust',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  hpp: 'cpp',
  cs: 'csharp',
  rb: 'ruby',
  php: 'php',
  dockerfile: 'dockerfile',
  makefile: 'makefile',
};

export const LARGE_CODE_BYTES = 250 * 1024;
export const LARGE_CODE_LINES = 5000;
export const MD_CODE_HIGHLIGHT_LIMIT = 200000;

export const MAX_TREE_ENTRIES = 50000;
export const MAX_MARKDOWN_NODES = 50000;
export const MAX_IMAGE_PIXELS = 16000000;
export const MAX_TOTAL_IMAGE_PIXELS = 32000000;
export const MAX_PREVIEW_ELEMENTS = 200000;
export const MAX_TOC_HEADINGS = 1000;
export const MAX_PATH_DEPTH = 64;
export const MAX_TABLE_CELLS = 100000;
export const MAX_CSV_PARSED_CELLS = 250000;
export const MAX_CSV_ROWS = 100000;
export const MAX_CSV_COLUMNS = 1000;
export const MAX_TAB_BYTES = 32 * 1024 * 1024;
export const MAX_PENDING_LOADS = 4;
export const MAX_TABS = 30;
export const MAX_ZIP_EXPANDED_BYTES = 128 * 1024 * 1024;
export const MAX_ZIP_BYTES = 32 * 1024 * 1024;
export const MAX_TABLE_BYTES = 2 * 1024 * 1024;
export const MAX_MARKDOWN_BYTES = 1024 * 1024;
export const MAX_TEXT_BYTES = 4 * 1024 * 1024;
export const MAX_FILE_BYTES = 16 * 1024 * 1024;
export const MAX_FILES = 20000;

export function textSizeLimit(kind) {
  return kind === 'markdown' ? MAX_MARKDOWN_BYTES : kind === 'tabular' ? MAX_TABLE_BYTES : MAX_TEXT_BYTES;
}
