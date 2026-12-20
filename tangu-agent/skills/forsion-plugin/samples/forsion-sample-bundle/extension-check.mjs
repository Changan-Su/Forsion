// Shared with the skill's checker. Keep this file with check.mjs when copying the template.
const POINT = /^[a-z0-9][a-z0-9._-]{0,63}$/
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/

export function extensionCheck(manifest, src = '') {
  const errors = [], notes = []
  const points = manifest.extensionPoints
  const seen = new Set()
  if (points !== undefined && !Array.isArray(points)) errors.push('extensionPoints must be an array / 必须是数组')
  if (Array.isArray(points)) for (const [i, item] of points.entries()) {
    const at = `extensionPoints[${i}]`
    if (typeof item?.name !== 'string' || !POINT.test(item.name)) errors.push(`${at}.name must match / 名字须符合 [a-z0-9][a-z0-9._-]{0,63}`)
    else if (seen.has(item.name)) errors.push(`${at}.name duplicates / 名字重复 ${item.name}`)
    else seen.add(item.name)
    if (!['mount', 'menu', 'collection', 'data'].includes(item?.kind)) errors.push(`${at}.kind must be / 类型须为 mount, menu, collection or data`)
    if (item?.version !== undefined && (item.kind !== 'data' || !Number.isSafeInteger(item.version) || item.version < 1)) {
      errors.push(`${at}.version requires a positive integer on data only / 只有 data 可写正整数版本号`)
    }
  }
  const bases = Array.isArray(manifest.extends) ? manifest.extends : [manifest.extends]
  const needsVersion = manifest.deep !== undefined || bases.some(b => ['points', 'replace'].some(key => {
    const names = b?.uses?.[key]
    return names !== undefined && (!Array.isArray(names) || names.length > 0)
  }))
  if (needsVersion && !(typeof manifest.minAppVersion === 'string' && VERSION.test(manifest.minAppVersion.trim()))) {
    errors.push('uses.points, uses.replace or deep requires minAppVersion (major.minor.patch) / 请在清单顶层填写最低应用版本')
  }

  // Hints only. A compiled view can also get its classes and markers from helpers.
  src = src.replace(/^\s*\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')
  if (/\bregisterView\s*\??\.?\s*\(/.test(src)) {
    const classes = [...src.matchAll(/\b(?:class(?:Name)?\s*=|classList\.add\(|setAttribute\(\s*['"]class['"]\s*,)\s*['"`]([^'"`]+)['"`]/g)]
      .flatMap(m => m[1].split(/\s+/))
    if (!classes.some(c => c.startsWith(manifest.id + '-'))) {
      notes.push(`Extension note / 拓展提示 — Use stable ${manifest.id}- classes for your own elements. Keep host classes such as .btn / 自有类名加插件前缀，保留宿主公共类`)
    }
    const markers = [...src.matchAll(/(?:data-ext\s*=|dataset\.ext\s*=|setAttribute\(\s*['"]data-ext['"]\s*,)\s*['"`]([a-z0-9_.-]+)['"`]/g)].map(m => m[1])
    const missing = ['toolbar', 'list', 'detail'].filter(key => new RegExp(`\\b${key}\\b`, 'i').test(src) && !markers.includes(key))
    if (!markers.length || missing.length) {
      notes.push(`Extension note / 拓展提示 — Keep fixed data-ext markers on key elements / 给常用位置留固定记号 (${missing.join(', ') || 'data-ext="toolbar"'})`)
    }
  }
  return { errors, notes }
}
