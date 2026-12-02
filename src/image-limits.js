// Inspect common raster headers before passing the compressed image to the browser.
// Unknown or malformed headers must not be treated as proof that an image is small.
export function rasterImagePixels(bytes, ext) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const has = (offset, length) => offset >= 0 && offset + length <= bytes.length;
  const matches = (offset, ascii) =>
    has(offset, ascii.length) && [...ascii].every((ch, i) => bytes[offset + i] === ch.charCodeAt(0));
  const pixels = (width, height) => (width > 0 && height > 0 ? width * height : null);
  if (ext === 'png' && has(0, 24) && bytes[0] === 0x89 && matches(1, 'PNG') && matches(12, 'IHDR'))
    return pixels(view.getUint32(16), view.getUint32(20));
  if (ext === 'gif' && has(0, 10) && matches(0, 'GIF'))
    return pixels(view.getUint16(6, true), view.getUint16(8, true));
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
  if (ext === 'webp' && has(0, 20) && matches(0, 'RIFF') && matches(8, 'WEBP')) {
    if (matches(12, 'VP8X') && has(20, 10)) {
      const uint24 = (offset) => bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);
      return pixels(uint24(24) + 1, uint24(27) + 1);
    }
    if (matches(12, 'VP8L') && has(20, 5) && bytes[20] === 0x2f) {
      const bits = view.getUint32(21, true);
      return pixels((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
    }
    if (
      matches(12, 'VP8 ') &&
      has(20, 10) &&
      bytes[23] === 0x9d &&
      bytes[24] === 0x01 &&
      bytes[25] === 0x2a
    )
      return pixels(view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff);
  }
  return null;
}
