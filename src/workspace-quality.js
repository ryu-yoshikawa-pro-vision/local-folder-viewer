import { readFileBytes, decodeTextMetadata } from './file-system.js';
import { inspectSyntax, supportsSyntax, syntaxContentHash, syntaxEvidence } from './syntax-validation.js';
import { inspectLint, lintProfilesFor, LINT_PROFILES } from './lint-validation.js';
import { inspectReferences, referenceEvidenceItem, supportsReferences } from './reference-validation.js';

export const MAX_BATCH_FILES = 100;
const MAX_BATCH_FILE_BYTES = 64 * 1024;
const MAX_BATCH_BYTES = 4 * 1024 * 1024;
const MAX_REPORT_DETAILS = 5;
export const BATCH_SCOPE =
  '一括検証は保存・整形・自動修正を行いません。下書きは対象外。参照先は読み込み済み一覧だけで照合し、実行・型・環境適合性は検証しません。';

const unsupported = { status: 'NOT RUN', code: 'UNSUPPORTED', message: 'このファイル形式は対象外' };
const notRead = { status: 'NOT RUN', code: 'NOT_READ', message: '本文未取得のため未実施' };
function limitDetails(items) {
  return items?.slice(0, MAX_REPORT_DETAILS);
}

function workspaceLintProfile(ext, selected) {
  // .mjs fixes the module grammar, not the choice of browser or Node globals.
  if (ext === 'mjs' && selected === 'browser') return 'browser-module';
  if (ext === 'mjs' && selected === 'commonjs') return 'node';
  const supported = lintProfilesFor(ext);
  return supported.includes(selected) ? selected : supported[0];
}

/**
 * Read at most one selected workspace entry at a time. Never mutate a handle or retain source text.
 * @param {Map<string, WorkspaceFile>} files
 * @param {string} jsProfile
 * @param {AbortSignal} signal
 * @param {(done: number, total: number) => void} [onProgress]
 */
export async function inspectWorkspace(files, jsProfile, signal, onProgress = () => {}) {
  if (!lintProfilesFor('js').includes(jsProfile)) throw new Error('未対応のLint環境です。');
  const startedAt = new Date().toISOString();
  const selected = [];
  let eligible = 0;
  for (const entry of files.values()) {
    if (!supportsSyntax(entry.ext) && !supportsReferences(entry.ext) && !lintProfilesFor(entry.ext).length)
      continue;
    eligible++;
    if (selected.length < MAX_BATCH_FILES) selected.push(entry);
  }

  let attemptedBytes = 0;
  const rows = [];
  onProgress(0, selected.length);
  for (const entry of selected) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    signal.throwIfAborted();
    const { path, ext } = entry;
    const row = {
      path,
      contentSha256: null,
      read: { status: 'NOT RUN', code: 'READ_NOT_RUN', message: '' },
      syntax: notRead,
      lint: notRead,
      references: notRead,
    };
    let bytes;
    try {
      const file = entry.fileHandle ? await entry.fileHandle.getFile() : null;
      signal.throwIfAborted();
      const size = file?.size ?? entry.size;
      if (!Number.isSafeInteger(size) || size < 0 || size > MAX_BATCH_FILE_BYTES)
        row.read = { status: 'NOT RUN', code: 'FILE_LIMIT', message: '64 KiB超過またはサイズ不明' };
      else if (attemptedBytes + size > MAX_BATCH_BYTES)
        row.read = { status: 'NOT RUN', code: 'TOTAL_LIMIT', message: '合計4 MiBの読み込み上限' };
      else {
        attemptedBytes += size;
        bytes = file ? await readFileBytes(file, signal) : await entry.loadBytes(signal);
        signal.throwIfAborted();
        if (bytes.byteLength !== size) {
          bytes = null;
          row.read = { status: 'ERROR', code: 'SIZE_CHANGED', message: '読み込み時にサイズが変化' };
        }
      }
    } catch {
      signal.throwIfAborted();
      row.read = { status: 'ERROR', code: 'READ_ERROR', message: 'ファイルを読み込めない' };
    }
    if (bytes) {
      const { text, encoding } = decodeTextMetadata(bytes);
      if (encoding.startsWith('不明') || text.includes('\0'))
        row.read = {
          status: 'NOT RUN',
          code: 'ENCODING',
          message: '文字コードが不明、またはテキストではない',
        };
      else {
        row.read = { status: 'PASS', code: 'READ', message: encoding };
        const profile = workspaceLintProfile(ext, jsProfile);
        const requested = ext === 'js' ? LINT_PROFILES[jsProfile].sourceType : 'auto';
        const syntax = supportsSyntax(ext) ? await inspectSyntax(text, ext, requested, signal) : null;
        const lint = profile ? await inspectLint(text, ext, profile, signal) : null;
        const references = supportsReferences(ext) ? inspectReferences(text, path, ext, files) : null;
        row.contentSha256 = syntax?.contentHash ?? lint?.contentHash ?? (await syntaxContentHash(text));
        signal.throwIfAborted();
        row.syntax = syntax
          ? { ...syntaxEvidence(syntax), diagnostics: limitDetails(syntax.diagnostics) }
          : unsupported;
        row.lint = lint
          ? { ...lint, diagnostics: limitDetails('diagnostics' in lint ? lint.diagnostics : undefined) }
          : unsupported;
        row.references = references
          ? {
              ...references,
              code: 'REFERENCE_CHECK',
              listedReferenceCount: references.references.length,
              references: references.references.slice(0, MAX_REPORT_DETAILS).map(referenceEvidenceItem),
            }
          : unsupported;
      }
    }
    rows.push(row);
    onProgress(rows.length, selected.length);
  }
  signal.throwIfAborted();
  return {
    schemaVersion: 1,
    scope: BATCH_SCOPE,
    source:
      '読み込み済みファイル。フォルダハンドルは検査時に取得。下書きは除外。全件同時刻のスナップショットではありません。',
    checkedAt: new Date().toISOString(),
    startedAt,
    jsProfile,
    limits: {
      files: MAX_BATCH_FILES,
      fileBytes: MAX_BATCH_FILE_BYTES,
      totalBytes: MAX_BATCH_BYTES,
      detailPerCheck: MAX_REPORT_DETAILS,
    },
    eligible,
    unsupported: files.size - eligible,
    omittedByFileCount: eligible - selected.length,
    attemptedBytes,
    rows,
  };
}
