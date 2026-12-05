import { parseDocument } from 'yaml';
import { inspectDelimitedTable } from './delimited.js';
import { assertSize, decodeTextMetadata, getExt, readFileBytes } from './file-system.js';
import { computeByteLength } from './utils.js';
import { BINARY_EXTS, IMAGE_MIMES, textSizeLimit } from './constants.js';
import { buildReplacementDiff } from './diff.js';

export async function prepareReplacement(file, target, signal = undefined) {
  const limit = textSizeLimit(target.kind);
  assertSize(file.size, limit, '取り込みサイズ');
  const ext = getExt(file.name);
  if (BINARY_EXTS.has(ext) || Object.hasOwn(IMAGE_MIMES, ext))
    throw new Error('テキストファイルを選択してください。');
  const metadata = decodeTextMetadata(await readFileBytes(file, signal));
  if (!metadata.canSave || metadata.encoding !== 'UTF-8')
    throw new Error('UTF-8の統一改行テキストのみ取り込めます。');
  await new Promise((resolve) => setTimeout(resolve, 0));
  signal?.throwIfAborted();
  return prepareReplacementText(metadata.text, file.name, target, signal);
}

/** The caller supplies the previously round-trip validated, LF-normalized UTF-8 text. */
export async function prepareReplacementText(text, name, target, signal = undefined) {
  signal?.throwIfAborted();
  const limit = textSizeLimit(target.kind);
  const ext = getExt(name);
  const eol = target.canSave ? target.eol : '\n';
  const hadBom = Boolean(target.canSave && target.hadBom);
  // Without an output BOM, a literal leading U+FEFF would be read back as a BOM.
  if (!hadBom && text.startsWith('\ufeff')) throw new Error('元の形式に正確に変換できません。');
  const byteLength = computeByteLength(text, eol, hadBom);
  assertSize(byteLength, limit, '保存サイズ');
  const warnings = [];
  if (name !== target.name) warnings.push('取り込みファイル名が保存先と異なります。');
  if (ext !== target.ext) warnings.push('拡張子が保存先と異なります。');
  if (!text && target.savedText) warnings.push('空ファイルになります。すべての内容が削除されます。');
  if (target.savedText.length && text.length < target.savedText.length * 0.7)
    warnings.push('本文が30%以上短くなっています。省略がないか確認してください。');
  const trimmed = text.trim();
  if (/^(?:\x60{3}|~{3})[^\n]*\n/.test(trimmed) && /(?:\x60{3}|~{3})$/.test(trimmed))
    warnings.push('本文全体がコードフェンスで囲まれている可能性があります。');
  if (/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/.test(text))
    warnings.push('不可視文字や方向制御文字を含みます。');
  if (target.ext === 'json') {
    try {
      JSON.parse(text);
    } catch (_) {
      warnings.push('JSONの構文が不正です。');
    }
  }
  if (target.ext === 'yaml' || target.ext === 'yml') {
    if (text.length > 65536) warnings.push('大容量のためYAML構文を検証していません。');
    else {
      try {
        const doc = parseDocument(text, { uniqueKeys: true, schema: 'core' });
        if (doc.errors.length || doc.warnings.length) warnings.push('YAMLの構文または形式に警告があります。');
      } catch (_) {
        warnings.push('YAMLを解析できません。');
      }
    }
  }
  if (target.kind === 'tabular') {
    const delimiter = target.ext === 'tsv' ? '\t' : ',';
    let old;
    try {
      old = inspectDelimitedTable(target.savedText, delimiter);
    } catch (_) {
      warnings.push('元のCSV/TSVを解析できないため、列構成の比較は未実施です。');
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
    signal?.throwIfAborted();
    try {
      const next = inspectDelimitedTable(text, delimiter);
      if (next.ragged || (old && JSON.stringify(old.header) !== JSON.stringify(next.header)))
        warnings.push('表のヘッダーまたは列構成が変わっています。');
    } catch (_) {
      warnings.push('候補のCSV/TSVを解析できません。構文または解析上限を確認してください。');
    }
  }
  signal?.throwIfAborted();
  const diff = await buildReplacementDiff(target.savedText, text, signal);
  signal?.throwIfAborted();
  if (diff.oldCount && diff.removed >= Math.max(10, diff.oldCount * 0.3))
    warnings.push('変更前の行の30%以上が削除または置換されています。');
  if (diff.coarse)
    warnings.push('詳細差分の計算上限に達したため、変更範囲をまとめて削除・追加として表示します。');
  return {
    text,
    byteLength,
    eol,
    hadBom,
    diff,
    warnings,
    name,
  };
}
