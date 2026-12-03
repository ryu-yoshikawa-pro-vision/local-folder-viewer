function pixels(width, height, multiplier = 1) {
  const value = width * height * multiplier;
  return Number.isSafeInteger(width) &&
    Number.isSafeInteger(height) &&
    width > 0 &&
    height > 0 &&
    Number.isSafeInteger(value) &&
    value > 0
    ? value
    : null;
}
function skipGifSubBlocks(bytes, start) {
  let pos = start;
  while (pos < bytes.length) {
    const size = bytes[pos++];
    if (size === 0) return pos;
    if (pos + size > bytes.length) return null;
    pos += size;
  }
  return null;
}
function gifPixels(bytes, view) {
  if (bytes.length < 13) return null;
  const width = view.getUint16(6, true),
    height = view.getUint16(8, true),
    packed = bytes[10];
  let pos = 13;
  if (packed & 0x80) pos += 3 * (1 << ((packed & 7) + 1));
  if (pos > bytes.length) return null;
  let frames = 0,
    ended = false;
  while (pos < bytes.length) {
    const marker = bytes[pos++];
    if (marker === 0x3b) {
      ended = true;
      break;
    }
    if (marker === 0x21) {
      if (pos >= bytes.length) return null;
      pos = skipGifSubBlocks(bytes, pos + 1);
      if (pos === null) return null;
      continue;
    }
    if (marker !== 0x2c || pos + 9 > bytes.length) return null;
    const localPacked = bytes[pos + 8];
    pos += 9;
    if (localPacked & 0x80) pos += 3 * (1 << ((localPacked & 7) + 1));
    if (pos >= bytes.length) return null;
    pos++;
    pos = skipGifSubBlocks(bytes, pos);
    if (pos === null) return null;
    frames++;
  }
  return ended && frames > 0 ? pixels(width, height, frames) : null;
}
function webpPixels(bytes, view, matches) {
  if (bytes.length < 20 || !matches(0, 'RIFF') || !matches(8, 'WEBP')) return null;
  const riffEnd = view.getUint32(4, true) + 8;
  if (riffEnd < 20 || riffEnd > bytes.length) return null;
  let width = 0,
    height = 0,
    animated = false,
    frames = 0;
  for (let pos = 12; pos + 8 <= riffEnd;) {
    const type = String.fromCharCode(bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]);
    const size = view.getUint32(pos + 4, true),
      data = pos + 8;
    if (data + size > riffEnd) return null;
    if (type === 'VP8X' && size >= 10) {
      animated = Boolean(bytes[data] & 2);
      const u24 = (offset) => bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);
      width = u24(data + 4) + 1;
      height = u24(data + 7) + 1;
    } else if (type === 'VP8L' && size >= 5 && bytes[data] === 0x2f) {
      const bits = view.getUint32(data + 1, true);
      width = (bits & 0x3fff) + 1;
      height = ((bits >>> 14) & 0x3fff) + 1;
    } else if (
      type === 'VP8 ' &&
      size >= 10 &&
      bytes[data + 3] === 0x9d &&
      bytes[data + 4] === 0x01 &&
      bytes[data + 5] === 0x2a
    ) {
      width = view.getUint16(data + 6, true) & 0x3fff;
      height = view.getUint16(data + 8, true) & 0x3fff;
    } else if (type === 'ANMF') frames++;
    pos = data + size + (size & 1);
  }
  if (!width || !height) return null;
  if (animated || frames) return frames > 0 ? pixels(width, height, frames) : null;
  return pixels(width, height);
}
function avifPixels(bytes, view, matches) {
  if (bytes.length < 16 || !matches(4, 'ftyp')) return null;
  const ftypSize = view.getUint32(0);
  if (ftypSize < 16 || ftypSize > bytes.length || (ftypSize - 16) % 4 !== 0) return null;
  const brands = [String.fromCharCode(...bytes.subarray(8, 12))];
  for (let pos = 16; pos + 4 <= ftypSize; pos += 4)
    brands.push(String.fromCharCode(...bytes.subarray(pos, pos + 4)));
  if (brands.includes('avis') || !brands.includes('avif')) return null;
  let maxPixels = 0;
  function scan(start, end, depth) {
    if (depth > 4) return false;
    for (let pos = start; pos + 8 <= end;) {
      let size = view.getUint32(pos);
      const type = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]);
      let header = 8;
      if (size === 1) {
        if (pos + 16 > end) return null;
        const large = view.getBigUint64(pos + 8);
        if (large > BigInt(Number.MAX_SAFE_INTEGER)) return null;
        size = Number(large);
        header = 16;
      } else if (size === 0) size = end - pos;
      if (size < header || pos + size > end) return null;
      const boxEnd = pos + size,
        dataStart = pos + header;
      if (type === 'ispe') {
        if (size < header + 12) return false;
        const value = pixels(view.getUint32(dataStart + 4), view.getUint32(dataStart + 8));
        if (value === null) return false;
        maxPixels = Math.max(maxPixels, value);
      } else if (type === 'meta' && size >= header + 4) {
        if (!scan(dataStart + 4, boxEnd, depth + 1)) return false;
      } else if (type === 'iprp' || type === 'ipco') {
        if (!scan(dataStart, boxEnd, depth + 1)) return false;
      }
      pos = boxEnd;
    }
    return true;
  }
  return scan(0, bytes.length, 0) && maxPixels > 0 ? maxPixels : null;
}
function svgPixels(bytes) {
  let source;
  try {
    source = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (_) {
    return null;
  }
  const root = source.match(/<svg\b([^>]*)>/i);
  if (
    !root ||
    /<!DOCTYPE|<!ENTITY|<(?:script|foreignObject|animate|animateMotion|animateTransform|set)\b/i.test(source)
  )
    return null;
  let elements = 0;
  const tagPattern = /<([a-z][\w:-]*)\b/gi;
  while (tagPattern.exec(source)) if (++elements > 10000) return null;
  if (/\bon[a-z]+\s*=|\b(?:href|xlink:href)\s*=\s*["'](?!#)|url\(\s*["']?(?!#)|@import\b/i.test(source))
    return null;
  const attribute = (name) => {
    const match = root[1].match(new RegExp('(?:^|\\s)' + name + '\\s*=\\s*[\'"]([^\'"]+)[\'"]', 'i'));
    return match ? match[1].trim() : null;
  };
  const length = (value) => {
    if (!value) return null;
    const match = value.match(/^([+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)(px|pt|pc|in|cm|mm|q)?$/i);
    if (!match) return null;
    const factors = { px: 1, pt: 96 / 72, pc: 16, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, q: 96 / 101.6 };
    return Math.ceil(Number(match[1]) * (factors[(match[2] || 'px').toLowerCase()] || 1));
  };
  const viewBox = attribute('viewBox')
    ?.split(/[\s,]+/)
    .map(Number);
  const boxWidth =
    viewBox?.length === 4 && viewBox.every(Number.isFinite) && viewBox[2] > 0 ? Math.ceil(viewBox[2]) : null;
  const boxHeight =
    viewBox?.length === 4 && viewBox.every(Number.isFinite) && viewBox[3] > 0 ? Math.ceil(viewBox[3]) : null;
  return pixels(
    length(attribute('width')) || boxWidth || 300,
    length(attribute('height')) || boxHeight || 150,
  );
}
export function rasterImagePixels(bytes, ext) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 2) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const has = (offset, length) => offset >= 0 && offset + length <= bytes.length;
  const matches = (offset, ascii) =>
    has(offset, ascii.length) && [...ascii].every((ch, i) => bytes[offset + i] === ch.charCodeAt(0));
  if (ext === 'svg') return svgPixels(bytes);
  if (ext === 'avif') return avifPixels(bytes, view, matches);
  if (ext === 'png' && has(0, 24) && bytes[0] === 0x89 && matches(1, 'PNG') && matches(12, 'IHDR'))
    return pixels(view.getUint32(16), view.getUint32(20));
  if (ext === 'gif' && has(0, 10) && matches(0, 'GIF')) return gifPixels(bytes, view);
  if (ext === 'bmp' && has(0, 26) && matches(0, 'BM')) {
    const size = view.getUint32(14, true);
    if (size === 12) return pixels(view.getUint16(18, true), view.getUint16(20, true));
    if (size >= 40) return pixels(view.getInt32(18, true), Math.abs(view.getInt32(22, true)));
  }
  if (ext === 'ico' && has(0, 6) && view.getUint16(0, true) === 0 && view.getUint16(2, true) === 1) {
    const count = view.getUint16(4, true);
    if (!has(6, count * 16)) return null;
    let max = 0;
    for (let i = 0; i < count; i++) {
      const pos = 6 + i * 16;
      max = Math.max(max, (bytes[pos] || 256) * (bytes[pos + 1] || 256));
    }
    return max || null;
  }
  if ((ext === 'jpg' || ext === 'jpeg') && has(0, 2) && view.getUint16(0) === 0xffd8) {
    let pos = 2;
    while (has(pos, 4) && bytes[pos] === 0xff) {
      while (pos < bytes.length && bytes[pos] === 0xff) pos++;
      const marker = bytes[pos++];
      if (marker === 0xda || marker === 0xd9 || !has(pos, 2)) break;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      const size = view.getUint16(pos);
      if (size < 2 || !has(pos, size)) break;
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker) && size >= 7)
        return pixels(view.getUint16(pos + 5), view.getUint16(pos + 3));
      pos += size;
    }
  }
  if (ext === 'webp') return webpPixels(bytes, view, matches);
  return null;
}
