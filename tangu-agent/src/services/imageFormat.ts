const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_IEND = Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
/**
 * 按真实字节核对格式(头 + 收尾结构):声明的 MIME 与字节对不上、或被截断的图不回灌 —— 坏图会让之后整轮模型请求
 * 被 provider 拒掉。不解码像素,只核结构:PNG 头 + IHDR + IEND 收尾;JPEG SOI + 末尾 EOI(容忍少量尾随填充);
 * GIF 头 + 结尾 0x3B;WebP 的 RIFF 长度字段与实际长度一致。宁可错拒(退回占位说明)也不送坏图。
 */
export function imageLooksComplete(mimeType: string, buf: Buffer): boolean {
  if (mimeType === 'image/png') {
    return buf.length >= 8 + 25 + 12 && buf.subarray(0, 8).equals(PNG_SIG) && buf.subarray(12, 16).toString('latin1') === 'IHDR'
      && buf.subarray(buf.length - 12).equals(PNG_IEND);
  }
  if (mimeType === 'image/jpeg') {
    if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) return false;
    const tail = buf.subarray(Math.max(2, buf.length - 64));
    for (let i = tail.length - 2; i >= 0; i--) if (tail[i] === 0xff && tail[i + 1] === 0xd9) return true;
    return false;
  }
  if (mimeType === 'image/gif') return buf.length > 13 && /^GIF8[79]a/.test(buf.subarray(0, 6).toString('latin1')) && buf[buf.length - 1] === 0x3b;
  if (mimeType === 'image/webp') {
    return buf.length >= 16 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP'
      && buf.readUInt32LE(4) + 8 === buf.length;
  }
  return false;
}

// Only accept uncompressed RGB bitmaps whose full row layout we can verify.
function completeBmp(buf: Buffer): boolean {
  if (buf.length < 26 || buf[0] !== 0x42 || buf[1] !== 0x4d ||
      buf.readUInt32LE(2) !== buf.length || buf.readUInt32LE(6) !== 0) return false;
  const offset = buf.readUInt32LE(10);
  const dib = buf.readUInt32LE(14);
  if (![12, 40, 52, 56, 108, 124].includes(dib) || offset < 14 + dib || offset >= buf.length) return false;

  const core = dib === 12;
  const width = core ? buf.readUInt16LE(18) : buf.readInt32LE(18);
  const height = core ? buf.readUInt16LE(20) : Math.abs(buf.readInt32LE(22));
  const planes = buf.readUInt16LE(core ? 22 : 26);
  const bits = buf.readUInt16LE(core ? 24 : 28);
  if (width <= 0 || !height || planes !== 1 || !(core ? [1, 4, 8, 24] : [1, 4, 8, 16, 24, 32]).includes(bits)) return false;
  if (!core && buf.readUInt32LE(30) !== 0) return false;

  const defaultColors = bits <= 8 ? 2 ** bits : 0;
  const colors = core ? defaultColors : buf.readUInt32LE(46) || defaultColors;
  if (defaultColors && colors > defaultColors) return false;
  if (offset < 14 + dib + colors * (core ? 3 : 4)) return false;
  const stride = Math.ceil(width * bits / 32) * 4;
  const pixels = stride * height;
  const declared = core ? 0 : buf.readUInt32LE(34);
  return pixels <= buf.length - offset && (!declared || declared === pixels);
}

// Used for local file previews. MCP continues to require an exact MIME match.
export function imageMimeFromBytes(buf: Buffer): string | null {
  for (const mime of ['image/png', 'image/jpeg', 'image/gif', 'image/webp']) {
    if (imageLooksComplete(mime, buf)) return mime;
  }
  return completeBmp(buf) ? 'image/bmp' : null;
}
