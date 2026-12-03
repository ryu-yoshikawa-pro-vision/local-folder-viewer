// Bound metadata loops independently of the encoded file-size limit.
const MAX_METADATA_RECORDS = 100000;
const MAX_SVG_SOURCE_CHARS = 1024 * 1024;

function pngPixels(bytes, view, matches) {
  if (
    bytes.length < 45 ||
    !matches(1, 'PNG') ||
    bytes[0] !== 0x89 ||
    view.getUint32(4) !== 0x0d0a1a0a ||
    view.getUint32(8) !== 13 ||
    !matches(12, 'IHDR')
  )
    return null;
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  let frameCount = 0;
  let declaredFrames = null;
  let seenData = false;
  let records = 0;
  for (let pos = 8; pos + 12 <= bytes.length;) {
    if (++records > MAX_METADATA_RECORDS) return null;
    const size = view.getUint32(pos);
    const data = pos + 8;
    if (size > bytes.length - data - 4) return null;
    if (matches(pos + 4, 'acTL')) {
      if (declaredFrames !== null || seenData || size !== 8) return null;
      declaredFrames = view.getUint32(data);
      if (!declaredFrames) return null;
    } else if (matches(pos + 4, 'fcTL')) {
      if (!declaredFrames || size !== 26 || ++frameCount > declaredFrames) return null;
      const w = view.getUint32(data + 4),
        h = view.getUint32(data + 8);
      const x = view.getUint32(data + 12),
        y = view.getUint32(data + 16);
      if (!w || !h || x + w > width || y + h > height) return null;
    } else if (matches(pos + 4, 'IDAT')) {
      seenData = true;
    } else if (matches(pos + 4, 'fdAT')) {
      if (!declaredFrames || !frameCount || !seenData || size < 4) return null;
    } else if (matches(pos + 4, 'IEND')) {
      if (size || !seenData || (declaredFrames !== null && declaredFrames !== frameCount)) return null;
      return pixels(width, height, declaredFrames || 1);
    }
    pos = data + size + 4;
  }
  return null;
}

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
function skipGifSubBlocks(bytes, start, budget) {
  let pos = start;
  while (pos < bytes.length) {
    if (++budget.records > MAX_METADATA_RECORDS) return null;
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
  const budget = { records: 0 };
  let frames = 0,
    ended = false;
  while (pos < bytes.length) {
    if (++budget.records > MAX_METADATA_RECORDS) return null;
    const marker = bytes[pos++];
    if (marker === 0x3b) {
      ended = true;
      break;
    }
    if (marker === 0x21) {
      if (pos >= bytes.length) return null;
      pos = skipGifSubBlocks(bytes, pos + 1, budget);
      if (pos === null) return null;
      continue;
    }
    if (marker !== 0x2c || pos + 9 > bytes.length) return null;
    const left = view.getUint16(pos, true);
    const top = view.getUint16(pos + 2, true);
    const frameWidth = view.getUint16(pos + 4, true);
    const frameHeight = view.getUint16(pos + 6, true);
    if (!frameWidth || !frameHeight || left + frameWidth > width || top + frameHeight > height) return null;
    const localPacked = bytes[pos + 8];
    pos += 9;
    if (localPacked & 0x80) pos += 3 * (1 << ((localPacked & 7) + 1));
    if (pos >= bytes.length) return null;
    pos++;
    pos = skipGifSubBlocks(bytes, pos, budget);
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
  let records = 0;
  for (let pos = 12; pos + 8 <= riffEnd;) {
    if (++records > MAX_METADATA_RECORDS) return null;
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
  if (ftypSize > 16 + MAX_METADATA_RECORDS * 4 || matches(8, 'avis')) return null;
  let isAvif = matches(8, 'avif');
  for (let pos = 16; pos + 4 <= ftypSize; pos += 4) {
    if (matches(pos, 'avis')) return null;
    if (matches(pos, 'avif')) isAvif = true;
  }
  if (!isAvif) return null;
  let records = 0;
  let maxPixels = 0;
  function scan(start, end, depth) {
    if (depth > 4) return false;
    for (let pos = start; pos + 8 <= end;) {
      if (++records > MAX_METADATA_RECORDS) return false;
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
  // XML parsing is performed in a detached document. Never mount the parsed SVG.
  // CSS and external resources can change intrinsic sizing; refuse these when sizing is not provable.
  if (
    source.length > MAX_SVG_SOURCE_CHARS ||
    /<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(source) ||
    typeof DOMParser === 'undefined'
  )
    return null;
  const doc = new DOMParser().parseFromString(source, 'image/svg+xml');
  const root = doc.documentElement;
  if (
    root.localName !== 'svg' ||
    root.namespaceURI !== 'http://www.w3.org/2000/svg' ||
    doc.getElementsByTagName('parsererror').length
  )
    return null;
  const elements = doc.getElementsByTagName('*');
  if (elements.length > 10000) return null;
  const ids = new Map();
  const uses = [];
  const gradients = [];
  const geometryLength = (el) =>
    (el.getAttribute('d')?.length || 0) + (el.getAttribute('points')?.length || 0);
  let expandedGeometry = 0;
  const safeStyle =
    /^(fill|fill-opacity|fill-rule|stroke|stroke-width|stroke-opacity|stroke-linecap|stroke-linejoin|stroke-miterlimit|stroke-dasharray|stroke-dashoffset|opacity|color|stop-color|stop-opacity|font-family|font-size|font-weight|font-style|text-anchor|display|visibility)$/i;
  for (const el of elements) {
    if (
      el.namespaceURI !== root.namespaceURI ||
      /^(script|foreignObject|animate|animateMotion|animateTransform|set|style|image|filter|pattern|mask|marker)$/i.test(
        el.localName,
      )
    )
      return null;
    const id = el.getAttribute('id');
    if (id) {
      if (ids.has(id)) return null;
      ids.set(id, el);
    }
    if (el.localName === 'use') uses.push(el);
    if (['linearGradient', 'radialGradient'].includes(el.localName)) gradients.push(el);
    expandedGeometry += geometryLength(el);
    for (const attr of el.attributes) {
      if (
        /^on/i.test(attr.localName) ||
        (attr.localName === 'href' && !attr.value.startsWith('#')) ||
        /url\((?!\s*(?:#[^\s"'()]+|"#[^"]+"|'#[^']+')\s*\))/i.test(attr.value)
      )
        return null;
      if (attr.localName === 'style') {
        // Accept common inline presentation properties, not sizing, filters, references or CSS escapes.
        for (const declaration of attr.value.split(';')) {
          if (!declaration.trim()) continue;
          const colon = declaration.indexOf(':');
          if (
            colon < 1 ||
            !safeStyle.test(declaration.slice(0, colon).trim()) ||
            /[\\{}@]|url\s*\(|var\s*\(/i.test(declaration.slice(colon + 1))
          )
            return null;
        }
      }
    }
  }
  const localTarget = (el) => {
    const href = el.getAttribute('href') || el.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
    return href?.startsWith('#') ? ids.get(href.slice(1)) : null;
  };
  // Reject cycles and excessive gradient inheritance; do not expand an arbitrary reference graph.
  for (const gradient of gradients) {
    const seen = new Set([gradient]);
    let current = gradient;
    while (current.hasAttribute('href') || current.hasAttributeNS('http://www.w3.org/1999/xlink', 'href')) {
      current = localTarget(current);
      if (
        !current ||
        !['linearGradient', 'radialGradient'].includes(current.localName) ||
        seen.has(current) ||
        seen.size >= 64
      )
        return null;
      seen.add(current);
    }
  }
  // Repeated use of a single long path can be expensive even with few elements.
  // Apply the existing source-length limit to expanded path/point attributes too.
  let expanded = elements.length;
  const costs = new Map();
  for (const use of uses) {
    const target = localTarget(use);
    if (!target || target.localName === 'use' || target.contains(use)) return null;
    let cost = costs.get(target);
    if (!cost) {
      const children = target.getElementsByTagName('*');
      if (target.querySelector('use')) return null;
      let geometry = geometryLength(target);
      for (const child of children) geometry += geometryLength(child);
      cost = { elements: 1 + children.length, geometry };
      costs.set(target, cost);
    }
    expanded += cost.elements;
    expandedGeometry += cost.geometry;
    if (expanded > 10000 || expandedGeometry > MAX_SVG_SOURCE_CHARS) return null;
  }
  const length = (value) => {
    if (!value) return null;
    const match = value.trim().match(/^([+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)(px|pt|pc|in|cm|mm|q)?$/i);
    if (!match) return null;
    const factors = { px: 1, pt: 96 / 72, pc: 16, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, q: 96 / 101.6 };
    return Math.ceil(Number(match[1]) * (factors[(match[2] || 'px').toLowerCase()] || 1));
  };
  // viewBox is a coordinate system and an intrinsic aspect ratio, not a pixel count.
  const widthAttr = root.getAttribute('width');
  const heightAttr = root.getAttribute('height');
  const width = length(widthAttr);
  const height = length(heightAttr);
  if (width !== null && height !== null) return pixels(width, height);
  const relative = (value) => value === null || /^\s*(?:auto|100%)\s*$/i.test(value);
  const box = root
    .getAttribute('viewBox')
    ?.trim()
    .split(/[\s,]+/)
    .map(Number);
  if (!box || box.length !== 4 || !box.every(Number.isFinite) || box[2] <= 0 || box[3] <= 0) return null;
  const ratio = box[2] / box[3];
  if (!Number.isFinite(ratio) || ratio <= 0) return null;
  if (relative(widthAttr) && relative(heightAttr)) {
    // CSS default object sizing: reserve the full 300x150 default rectangle.
    return pixels(300, 150);
  }
  if (width !== null && relative(heightAttr)) return pixels(width, Math.ceil(width / ratio));
  if (height !== null && relative(widthAttr)) return pixels(Math.ceil(height * ratio), height);
  return null;
}
export function rasterImagePixels(bytes, ext) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 2) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const has = (offset, length) => offset >= 0 && offset + length <= bytes.length;
  const matches = (offset, ascii) => {
    if (!has(offset, ascii.length)) return false;
    for (let i = 0; i < ascii.length; i++) {
      if (bytes[offset + i] !== ascii.charCodeAt(i)) return false;
    }
    return true;
  };
  if (ext === 'svg') return svgPixels(bytes);
  if (ext === 'avif') return avifPixels(bytes, view, matches);
  if (ext === 'png') return pngPixels(bytes, view, matches);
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
    const directoryEnd = 6 + count * 16;
    const inspected = new Map();
    let inspectedBytes = 0;
    for (let i = 0; i < count; i++) {
      const pos = 6 + i * 16;
      const width = bytes[pos] || 256;
      const height = bytes[pos + 1] || 256;
      const size = view.getUint32(pos + 8, true);
      const offset = view.getUint32(pos + 12, true);
      if (!size || offset < directoryEnd || !has(offset, size)) return null;
      const key = offset + ':' + size;
      let dimensions = inspected.get(key);
      if (!dimensions) {
        inspectedBytes += size;
        if (inspectedBytes > bytes.length - directoryEnd) return null;
        const payload = bytes.subarray(offset, offset + size);
        const dib = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
        if (size >= 24 && matches(offset + 1, 'PNG') && bytes[offset] === 0x89) {
          const w = dib.getUint32(16);
          const h = dib.getUint32(20);
          if (rasterImagePixels(payload, 'png') !== pixels(w, h)) return null;
          if (!pixels(w, h)) return null;
          dimensions = [w, h];
        } else if (size >= 12) {
          const headerSize = dib.getUint32(0, true);
          if (headerSize === 12) {
            dimensions = [dib.getUint16(4, true), dib.getUint16(6, true) / 2];
          } else if ([40, 52, 56, 108, 124].includes(headerSize) && size >= headerSize) {
            dimensions = [dib.getInt32(4, true), dib.getInt32(8, true) / 2];
          } else return null;
        } else return null;
        inspected.set(key, dimensions);
      }
      if (dimensions[0] !== width || dimensions[1] !== height) return null;
      max = Math.max(max, width * height);
    }
    return max || null;
  }
  if ((ext === 'jpg' || ext === 'jpeg') && has(0, 2) && view.getUint16(0) === 0xffd8) {
    let pos = 2;
    let records = 0;
    while (has(pos, 4) && bytes[pos] === 0xff) {
      if (++records > MAX_METADATA_RECORDS) return null;
      while (pos < bytes.length && bytes[pos] === 0xff) {
        if (++records > MAX_METADATA_RECORDS) return null;
        pos++;
      }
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
