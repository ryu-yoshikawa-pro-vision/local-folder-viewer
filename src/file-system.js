import {
  IGNORED_DIRS,
  IGNORED_FILES,
  ALLOWED_DOTFILES,
  ALLOWED_DOTDIRS,
  MAX_ZIP_EXPANDED_BYTES,
  MAX_FILE_BYTES,
  MAX_FILES,
} from './constants.js';

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function getExt(filename) {
  const lower = filename.toLowerCase();
  if (lower === 'dockerfile') return 'dockerfile';
  if (lower === 'makefile') return 'makefile';
  const dot = lower.lastIndexOf('.');
  return dot > 0 ? lower.slice(dot + 1) : '';
}

export function isIgnoredDirName(name, includeDeveloperFiles = false) {
  return (
    !name ||
    IGNORED_DIRS.has(name) ||
    (name.startsWith('.') && !(includeDeveloperFiles && ALLOWED_DOTDIRS.has(name)))
  );
}

export function isIgnoredFileName(name, includeDeveloperFiles = false) {
  if (!name || IGNORED_FILES.has(name)) return true;
  if (name.startsWith('.')) {
    const lower = name.toLowerCase();
    return (
      !['.gitignore', '.env.example', '.editorconfig'].includes(lower) &&
      !(includeDeveloperFiles && ALLOWED_DOTFILES.has(lower))
    );
  }
  if (name === 'settings.local.json') return true;
  return false;
}

export function normalizePathSegments(rawPath) {
  const cleaned = String(rawPath || '').replace(/\\/g, '/');
  const stack = [];
  for (const part of cleaned.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (stack.length > 0) stack.pop();
    } else {
      stack.push(part);
    }
  }
  return stack;
}

export function shouldSkipPathSegments(segments, includeDeveloperFiles = false) {
  if (segments.length === 0) return true;
  for (let i = 0; i < segments.length - 1; i++) {
    if (isIgnoredDirName(segments[i], includeDeveloperFiles)) return true;
  }
  return isIgnoredFileName(segments[segments.length - 1], includeDeveloperFiles);
}

export function assertSize(size, limit, label) {
  if (!Number.isSafeInteger(size) || size < 0 || size > limit) {
    throw new Error(`${label}が上限（${formatBytes(limit)}）を超えています。`);
  }
}

export async function readFileBytes(file, signal = undefined) {
  assertSize(file.size, MAX_FILE_BYTES, 'ファイルサイズ');
  signal?.throwIfAborted();
  if (!signal || typeof FileReader === 'undefined' || !(file instanceof Blob)) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    signal?.throwIfAborted();
    return bytes;
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    const abort = () => reader.abort();
    const cleanup = () => signal.removeEventListener('abort', abort);
    reader.onload = () => {
      cleanup();
      resolve(new Uint8Array(/** @type {ArrayBuffer} */ (reader.result)));
    };
    reader.onerror = () => {
      cleanup();
      reject(reader.error);
    };
    reader.onabort = () => {
      cleanup();
      reject(new DOMException('ファイル読み込みがキャンセルされました。', 'AbortError'));
    };
    signal.addEventListener('abort', abort, { once: true });
    reader.readAsArrayBuffer(file);
  });
}

export function bytesEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function hasNullByte(bytes, limit = 8192) {
  const end = Math.min(bytes.length, limit);
  for (let i = 0; i < end; i++) {
    if (bytes[i] === 0) return true;
  }
  return false;
}

export function decodeTextMetadata(bytes) {
  const utf8Bom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  let encoding = 'UTF-8';
  let rawText;
  let hadBom = utf8Bom;
  let safe = true;
  try {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) {
      encoding = 'UTF-16LE';
      rawText = new TextDecoder('utf-16le', { fatal: true }).decode(bytes);
      safe = false;
    } else if (bytes[0] === 0xfe && bytes[1] === 0xff) {
      encoding = 'UTF-16BE';
      rawText = new TextDecoder('utf-16be', { fatal: true }).decode(bytes);
      safe = false;
    } else {
      rawText = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    }
  } catch (_) {
    safe = false;
    hadBom = false;
    try {
      rawText = new TextDecoder('shift-jis', { fatal: true }).decode(bytes);
      encoding = 'Shift_JIS（推定）';
    } catch (_) {
      rawText = new TextDecoder('utf-8').decode(bytes);
      encoding = '不明（置換文字を含む可能性）';
    }
  }
  let hasCrLf = false;
  let hasLf = false;
  let hasCr = false;
  for (let i = 0; i < rawText.length; i++) {
    if (rawText[i] === '\r') {
      if (rawText[i + 1] === '\n') {
        hasCrLf = true;
        i++;
      } else hasCr = true;
    } else if (rawText[i] === '\n') hasLf = true;
  }
  const eol = hasCrLf ? '\r\n' : '\n';
  const mixedEol = hasCr || (hasCrLf && hasLf);
  // TextDecoder already strips a leading BOM. Never strip a second U+FEFF.
  const text = hasCrLf || hasCr ? rawText.replace(/\r\n|\r/g, '\n') : rawText;
  const hasControlBytes = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text);
  const canSave =
    safe && !mixedEol && !hasControlBytes && bytesEqual(bytes, encodeTextForDisk(text, eol, hadBom));
  return { text, hadBom, eol, encoding, mixedEol, canSave };
}

export function encodeTextForDisk(normalizedText, eol, hadBom) {
  const targetText = eol === '\r\n' ? normalizedText.replace(/\n/g, '\r\n') : normalizedText;
  const bodyBytes = new TextEncoder().encode(targetText);
  if (!hadBom) return bodyBytes;
  const out = new Uint8Array(bodyBytes.length + 3);
  out[0] = 0xef;
  out[1] = 0xbb;
  out[2] = 0xbf;
  out.set(bodyBytes, 3);
  return out;
}

const CRC32_TABLE = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  return value >>> 0;
});

function updateCrc32(crc, bytes) {
  for (const byte of bytes) crc = (crc >>> 8) ^ CRC32_TABLE[(crc ^ byte) & 0xff];
  return crc >>> 0;
}

function decodeZipName(view, bytes, pos, nameBytes, extraLength) {
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
  if (view.getUint16(pos + 8, true) & 0x800) return decoder.decode(nameBytes);
  const end = pos + 46 + nameBytes.length + extraLength;
  let cursor = pos + 46 + nameBytes.length;
  let unicodeName = null;
  while (cursor < end) {
    if (cursor + 4 > end) throw new Error('ZIP追加フィールドが不正です。');
    const tag = view.getUint16(cursor, true);
    const length = view.getUint16(cursor + 2, true);
    cursor += 4;
    if (cursor + length > end) throw new Error('ZIP追加フィールドが不正です。');
    if (tag === 0x7075 && length >= 5 && bytes[cursor] === 1) {
      const crc = (updateCrc32(0xffffffff, nameBytes) ^ 0xffffffff) >>> 0;
      if (crc === view.getUint32(cursor + 1, true))
        unicodeName = decoder.decode(bytes.subarray(cursor + 5, cursor + length));
    }
    cursor += length;
  }
  return unicodeName ?? decoder.decode(nameBytes);
}

/** @typedef {{size: number, crc32: number}} ZipIntegrity */

/** @param {Uint8Array} bytes @param {Map<string, ZipIntegrity>} metadata */
export function inspectZip(bytes, metadata = new Map()) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50 && i + 22 + view.getUint16(i + 20, true) === bytes.length) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error('ZIP中央ディレクトリが見つかりません。');
  const count = view.getUint16(end + 10, true);
  const size = view.getUint32(end + 12, true);
  const offset = view.getUint32(end + 16, true);
  if (
    view.getUint16(end + 4, true) ||
    view.getUint16(end + 6, true) ||
    count !== view.getUint16(end + 8, true) ||
    count === 65535 ||
    count > MAX_FILES ||
    offset + size !== end
  )
    throw new Error('非対応のZIP形式または項目数です。');
  let pos = offset;
  let total = 0;
  const names = new Set();
  for (let i = 0; i < count; i++) {
    if (pos + 46 > end || view.getUint32(pos, true) !== 0x02014b50)
      throw new Error('ZIP中央ディレクトリが不正です。');
    const expanded = view.getUint32(pos + 24, true);
    const compressed = view.getUint32(pos + 20, true);
    const nameLength = view.getUint16(pos + 28, true);
    const extraLength = view.getUint16(pos + 30, true);
    const commentLength = view.getUint16(pos + 32, true);
    const localOffset = view.getUint32(pos + 42, true);
    if (
      view.getUint16(pos + 8, true) & 1 ||
      localOffset + 30 > offset ||
      compressed > bytes.length ||
      view.getUint32(localOffset, true) !== 0x04034b50
    )
      throw new Error('暗号化または不正なZIPです。');
    if (pos + 46 + nameLength + extraLength + commentLength > end)
      throw new Error('ZIP中央ディレクトリが不正です。');
    const localNameLength = view.getUint16(localOffset + 26, true);
    const localExtraLength = view.getUint16(localOffset + 28, true);
    const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
    if (dataOffset + compressed > offset || localNameLength !== nameLength)
      throw new Error('ZIPローカルヘッダーが不正です。');
    const centralName = bytes.subarray(pos + 46, pos + 46 + nameLength);
    if (!bytesEqual(centralName, bytes.subarray(localOffset + 30, localOffset + 30 + localNameLength)))
      throw new Error('ZIPファイル名が一致しません。');
    const nameKey = Array.from(centralName, (b) => String.fromCharCode(b)).join('');
    if (
      names.has(nameKey) ||
      nameKey.startsWith('/') ||
      nameKey.includes('\\') ||
      nameKey.split('/').includes('..') ||
      /^[a-z]:/i.test(nameKey)
    )
      throw new Error('ZIP内に重複または不正なパスがあります。');
    names.add(nameKey);
    const name = decodeZipName(view, bytes, pos, centralName, extraLength);
    if (
      metadata.has(name) ||
      !name ||
      name.startsWith('/') ||
      name.includes('\\') ||
      name.split('/').includes('..') ||
      /^[a-z]:/i.test(name)
    )
      throw new Error('ZIP内に重複または不正なパスがあります。');
    const crc32 = view.getUint32(pos + 16, true);
    if (expanded === 0 && crc32 !== 0) throw new Error('ZIPの空ファイルのCRC32が不正です。');
    metadata.set(name, { size: expanded, crc32 });
    assertSize(expanded, MAX_FILE_BYTES, 'ZIP内ファイルの展開サイズ');
    total += expanded;
    assertSize(total, MAX_ZIP_EXPANDED_BYTES, 'ZIP展開サイズ合計');
    pos += 46 + nameLength + extraLength + commentLength;
    if (pos > end) throw new Error('ZIP中央ディレクトリが不正です。');
  }
  if (pos !== end) throw new Error('ZIP中央ディレクトリのサイズが一致しません。');
  return count;
}

/** @param {{internalStream(type: 'uint8array'): ZipStream}} zipObj @param {ZipIntegrity} expected */
export function readZipEntry(zipObj, expected, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('ZIP読み込みがキャンセルされました。', 'AbortError'));
      return;
    }
    const chunks = [];
    let size = 0;
    let done = false;
    let crc = 0xffffffff;
    if (!expected || !Number.isSafeInteger(expected.size) || expected.size < 0)
      throw new Error('ZIPの検証情報がありません。');
    const stream = zipObj.internalStream('uint8array');
    const cleanup = () => signal?.removeEventListener('abort', abort);
    const finishError = (err) => {
      if (done) return;
      done = true;
      cleanup();
      try {
        stream.pause();
      } catch (_) {}
      reject(err);
    };
    const abort = () => finishError(new DOMException('ZIP読み込みがキャンセルされました。', 'AbortError'));
    signal?.addEventListener('abort', abort, { once: true });
    stream.on('data', (chunk) => {
      if (done) return;
      size += chunk.byteLength;
      if (size > MAX_FILE_BYTES || size > expected.size) {
        finishError(new Error('ZIPの実展開サイズが上限を超えました。'));
        return;
      }
      crc = updateCrc32(crc, chunk);
      chunks.push(chunk);
    });
    stream.on('error', (err) => finishError(err));
    stream.on('end', () => {
      if (done) return;
      done = true;
      cleanup();
      if (size !== expected.size || (crc ^ 0xffffffff) >>> 0 !== expected.crc32) {
        reject(new Error('ZIP内ファイルのサイズまたはCRC32が一致しません。'));
        return;
      }
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      resolve(bytes);
    });
    if (signal?.aborted) abort();
    else stream.resume();
  });
}

export function decodeTextBytes(bytes) {
  return decodeTextMetadata(bytes).text;
}

/** Download a validated byte sequence without changing the workspace. */
export function downloadBytes(bytes, name) {
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  (document.querySelector('dialog[open]') || document.body).appendChild(a);
  try {
    a.click();
  } finally {
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
}
