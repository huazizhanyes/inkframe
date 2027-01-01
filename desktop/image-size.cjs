// Shared by the renderer and main process. Inspect the header before creating a
// nativeImage or assigning an image URL (compressed bytes alone are not a bound).
function dimensions(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = i => view.getUint16(i);
  const u24 = i => bytes[i] + (bytes[i + 1] << 8) + (bytes[i + 2] << 16);
  const tag = i => String.fromCharCode(...bytes.subarray(i, i + 4));
  if (bytes.length >= 24 && tag(0) === '\x89PNG' && tag(12) === 'IHDR') {
    return [view.getUint32(16), view.getUint32(20)];
  }
  if (bytes.length >= 25 && tag(0) === 'RIFF' && tag(8) === 'WEBP') {
    if (bytes.length >= 30 && tag(12) === 'VP8X') return [1 + u24(24), 1 + u24(27)];
    if (tag(12) === 'VP8L' && bytes[20] === 0x2f) {
      const bits = view.getUint32(21, true);
      return [1 + (bits & 16383), 1 + ((bits >>> 14) & 16383)];
    }
    if (bytes.length >= 30 && tag(12) === 'VP8 ' && u24(23) === 0x2a019d) {
      return [view.getUint16(26, true) & 16383, view.getUint16(28, true) & 16383];
    }
  }
  if (bytes.length >= 4 && u16(0) === 0xffd8) {
    let i = 2;
    while (i < bytes.length && bytes[i] === 0xff) {
      while (bytes[i] === 0xff) i++;
      const marker = bytes[i++];
      if (marker === 0xda || marker === 0xd9 || i + 2 > bytes.length) break;
      if (marker === 1 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      const length = u16(i);
      if (length < 2 || i + length > bytes.length) break;
      if (length >= 8 && marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return [u16(i + 5), u16(i + 3)];
      }
      i += length;
    }
  }
  return [];
}

function checkImageSize(bytes) {
  const [width, height] = dimensions(bytes);
  if (!width || !height) throw new Error('图片无法解码，请检查图片是否完整。');
  if (width * height > 32 * 1024 * 1024 || Math.max(width, height) > 16384) {
    throw new Error(`图片尺寸过大（${width} × ${height}），请缩小至 33,554,432 像素以内，单边不超过 16,384 像素。`);
  }
}

module.exports = { checkImageSize, dimensions };
