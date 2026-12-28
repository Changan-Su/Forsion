const zlib = require('zlib')

/** 一张画:天空渐变、一颗落日、海面的横纹。hue 不同就是不同的一张。 */
function painting(w, h, hue) {
  const crc = (buf) => { let c = ~0; for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)) } return ~c >>> 0 }
  const chunk = (type, data) => { const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8); out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc(body), body.length + 4); return out }
  const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t)
  const [sky, glow, sea] = [[[58, 84, 128], [244, 168, 112], [28, 60, 92]], [[96, 72, 120], [250, 196, 150], [52, 44, 84]], [[46, 110, 118], [240, 222, 170], [18, 66, 76]]][hue % 3]
  const raw = Buffer.alloc((w * 3 + 1) * h), line = Math.round(h * .62)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let c = y < line ? mix(sky, glow, (y / line) ** 1.6) : mix(glow, sea, Math.min(1, (y - line) / (h * .16)))
    const d = Math.hypot(x - w * (.36 + .12 * hue), y - line + h * .08)
    if (y < line && d < h * .1) c = [255, 236, 206]
    if (y >= line && Math.abs(x - w * (.36 + .12 * hue)) < h * .09 && Math.sin(y * .5) > .2) c = mix(c, [255, 226, 190], .55)
    const at = y * (w * 3 + 1) + 1 + x * 3
    raw[at] = c[0]; raw[at + 1] = c[1]; raw[at + 2] = c[2]
  }
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

module.exports = { painting }
