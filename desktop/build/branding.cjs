
/** Compile local artwork and text into a single-view desktop profile. No runtime file or URL lookups. */
const { lstatSync, readFileSync } = require('node:fs')
const { createHash } = require('node:crypto')
const { join } = require('node:path')

function localFile(file, max) {
  const stat = lstatSync(file)
  if (!stat.isFile() || stat.nlink !== 1 || stat.size < 1 || stat.size > max) throw new Error('Invalid branding file')
  return readFileSync(file)
}

function readBranding(dir, icon, plugin, spaceId) {
  const file = join(dir, 'branding.json')
  try { lstatSync(file) } catch (e) {
    if (e.code === 'ENOENT') return
    throw e
  }
  const { z } = require('zod')
  const text = z.string().min(1).max(240).refine(s => s === s.trim() && !/[\p{Cc}\p{Cf}<>]/u.test(s))
  const copy = z.strictObject({ zh: text, en: text })
  const palette = z.enum(['cream', 'ink', 'genesis2', 'teal', 'sage', 'zhi', 'lavender', 'coral'])
  const { iconSha256, ...config } = z.strictObject({
    version: z.literal(1),
    iconSha256: z.string().regex(/^[a-f0-9]{64}$/),
    skin: palette, background: palette,
    font: z.enum(['system', 'inter', 'noto-sans']),
    material: z.enum(['flat', 'raised']),
    motion: z.enum(['pulse', 'still']),
    navigation: z.enum(['side', 'top']),
    appearance: z.boolean(),
    attribution: z.enum(['splash', 'about']),
    about: copy, guide: z.array(copy).min(1).max(6), support: copy,
  }).parse(JSON.parse(localFile(file, 32768).toString('utf8')))

  const png = localFile(join(dir, 'logo.png'), 512 * 1024)
  // Windows selects a frame by display size. Pin the complete approved ICO, including
  // hand-tuned small frames, and use its largest frame verbatim for the renderer.
  if (createHash('sha256').update(icon).digest('hex') !== iconSha256) throw new Error('Unexpected product icon digest')
  const isPng = (bytes, size) => bytes.length >= 45 &&
    bytes.subarray(0, 16).toString('hex') === '89504e470d0a1a0a0000000d49484452' &&
    bytes.readUInt32BE(16) === size && bytes.readUInt32BE(20) === size &&
    bytes.subarray(-12).toString('hex') === '0000000049454e44ae426082'
  if (!isPng(png, 256)) throw new Error('Invalid product PNG')
  const count = icon.readUInt16LE(4)
  const sizes = new Set()
  if (count > 32 || icon.length < 6 + count * 16) throw new Error('Invalid product icon directory')
  for (let i = 0; i < count; i++) {
    const row = 6 + i * 16
    const start = icon.readUInt32LE(row + 12)
    const end = start + icon.readUInt32LE(row + 8)
    if (start < 6 + count * 16 || end <= start || end > icon.length) throw new Error('Invalid product icon frame')
    const size = icon[row] || 256
    const frame = icon.subarray(start, end)
    if (icon[row] !== icon[row + 1] || sizes.has(size) || !isPng(frame, size)) throw new Error('Invalid product icon size')
    sizes.add(size)
    if (size === 256 && !png.equals(frame)) throw new Error('Product icon and logo differ')
  }
  if (!sizes.has(256)) throw new Error('Missing product icon frame')

  const { layout } = JSON.parse(readFileSync(join(dir, 'plugin', 'spaces', spaceId, 'space.json'), 'utf8'))
  const entry = layout.main[0]
  if (layout.main.length !== 1 || ['left', 'right', 'bottom'].some(side => layout[side]?.length) ||
      Object.keys(entry).length !== 1 || !entry.type.startsWith('plugin:' + plugin.id + ':') ||
      !/^plugin:[a-z0-9-]+:[A-Za-z0-9_.-]{1,96}$/.test(entry.type)) {
    throw new Error('Branded products require one plain plugin view')
  }
  return { ...config, logo: 'data:image/png;base64,' + png.toString('base64'), view: entry.type }
}

module.exports = { readBranding }
