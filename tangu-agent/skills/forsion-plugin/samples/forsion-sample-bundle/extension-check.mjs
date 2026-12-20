// Shared with the skill's checker. Keep this file with check.mjs when copying the template.
const POINT = /^[a-z0-9][a-z0-9._-]{0,63}$/
const COMMAND = /^[A-Za-z0-9][\w.:-]{0,127}$/
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/
// Public classes from tools/plugin-contract.json. The copied template also runs without the skill.
const HOST_CLASSES = new Set(['btn', 'primary', 'ghost', 'sm', 'danger', 'ctx-menu', 'ctx-menu-scroll',
  'ctx-separator', 'ctx-shortcut', 'ctx-head', 'empty-state', 'empty-title'])
const BUILD_SUFFIX = /(?:[-_][a-f\d]{6,}|[-_](?=[a-z\d]{5,}$)(?=[a-z\d]*\d)[a-z\d]+|__[a-z\d_-]{5,}|_[a-z\d]{5,}_\d+)$/i

// Require a stable class on the actual marked element, even when it also uses host controls.
export function stableClasses(id, classes) {
  const own = classes.filter(c => c && !HOST_CLASSES.has(c))
  return own.length > 0 && own.every(c => c.startsWith(id + '-') && c.length > id.length + 1 && !BUILD_SUFFIX.test(c.slice(id.length)))
}

function checkBases(m, errors) {
  // Keep in step with gatePluginManifest, sanitizeExtends and sanitizeAddonUses in desktop/shared/amadeus/ipc.ts.
  const addon = m.extends != null
  const api = m.apiVersion === undefined ? 1 : m.apiVersion
  if (api !== (addon ? 2 : 1)) errors.push('apiVersion must be 2 for add-ons and 1 for plugins / 拓展用 2，普通插件用 1')
  const bases = !addon ? [] : Array.isArray(m.extends) ? m.extends : [m.extends]
  if (addon && (!bases.length || bases.length > 2)) errors.push('extends needs one or two bases / 只能指定一或两个原插件')
  const ids = new Set()
  let needsVersion = m.deep !== undefined
  for (const [i, base] of bases.entries()) {
    const id = typeof base?.id === 'string' ? base.id.trim() : ''
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(id) || id === m.id || ids.has(id)) {
      errors.push(`extends[${i}].id must be a distinct external plugin id / 原插件 ID 无效、重复或指向自己`)
    }
    ids.add(id)
    const uses = base?.uses
    if (uses === undefined) continue
    if (!uses || typeof uses !== 'object' || Array.isArray(uses)) {
      errors.push(`extends[${i}].uses must be an object / 依赖须为对象`)
      continue
    }
    for (const [key, pattern] of [['points', POINT], ['replace', COMMAND]]) {
      const list = uses[key]
      if (list === undefined) continue
      if (!Array.isArray(list) || list.length) needsVersion = true
      // Report names the host would silently drop, counting distinct entries just as it does.
      if (!Array.isArray(list) || list.some(n => typeof n !== 'string' || !pattern.test(n)) || new Set(list).size > 32) {
        errors.push(`extends[${i}].uses.${key} must list up to 32 distinct valid names / 请用数组列出最多 32 个有效名称`)
      }
    }
  }
  if (m.deep !== undefined && !validDeep(m, bases)) {
    errors.push('Invalid deep declaration. Check capabilities, target, expression and samples / 请核对深改权限、目标、表达式和样例')
  }
  if (needsVersion && !(typeof m.minAppVersion === 'string' && VERSION.test(m.minAppVersion.trim()))) {
    errors.push('uses.points, uses.replace or deep requires minAppVersion (major.minor.patch) / 请在清单顶层填写最低应用版本')
  }
}

// Standalone subset of desktop/shared/addonDeep.ts. Only the host can match source hashes and run trials.
function validDeep(manifest, bases) {
  const exact = (v, keys) => v && typeof v === 'object' && !Array.isArray(v) &&
    Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k))
  const both = v => Array.isArray(v) && v.includes('internals') && v.includes('internals-raw')
  const digest = v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v)
  const identifier = v => typeof v === 'string' && /^[A-Za-z_$][\w$]{0,127}$/.test(v) && v !== 'Math'
  let count = 0
  function expression(e, depth = 0) {
    if (++count > 64 || depth > 12) return false
    if (Number.isFinite(e) || e === 'originalDays') return true
    if (!Array.isArray(e)) return false
    const unary = ['round', 'floor', 'ceil'].includes(e[0])
    if (!unary && !['add', 'sub', 'mul', 'div', 'min', 'max'].includes(e[0])) return false
    return e.length === (unary ? 2 : 3) && e.slice(1).every(x => expression(x, depth + 1))
  }
  const d = manifest.deep
  if (!exact(d, ['requires', 'target', 'replace', 'samples']) || bases.length !== 1 ||
      !both(d.requires) || d.requires.length !== 2 || !both(manifest.capabilities)) return false
  const t = d.target
  if (!exact(t, ['id', 'version', 'main', 'sha256', 'selector']) || t.id !== bases[0]?.id ||
      typeof t.version !== 'string' || !t.version || t.version.length > 40 || t.version !== t.version.trim() ||
      typeof t.main !== 'string' || t.main.length > 120 || !/^(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.js$/.test(t.main) ||
      !digest(t.sha256)) return false
  const s = t.selector
  return exact(s, ['kind', 'name', 'parameter', 'bodySha256']) &&
    ['topLevelConstArrow', 'topLevelFunction'].includes(s.kind) && identifier(s.name) && identifier(s.parameter) &&
    digest(s.bodySha256) && expression(d.replace) && Array.isArray(d.samples) &&
    d.samples.length > 0 && d.samples.length <= 64 &&
    d.samples.every(x => exact(x, ['input', 'before', 'after']) && Object.values(x).every(Number.isFinite))
}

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
    if (item?.version !== undefined) {
      if (item.kind !== 'data') notes.push(`${at}.version is ignored outside data positions / 非数据位置会忽略版本号`)
      else if (!Number.isSafeInteger(item.version) || item.version < 1) errors.push(`${at}.version must be a positive integer / 数据版本须为正整数`)
    }
  }
  checkBases(manifest, errors)

  // Hints only. A compiled view can also get its classes and markers from helpers.
  src = src.replace(/^\s*\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')
  if (/\bregisterView\s*\??\.?\s*\(/.test(src)) {
    const classes = new Map()
    const markers = []
    let uncertain = false
    for (const [, el, value] of src.matchAll(/([\w$]+)\.(?:className\s*=|classList\.add\(|setAttribute\(\s*['"]class['"]\s*,)\s*['"`]([^'"`]+)['"`]/g)) {
      classes.set(el, [...(classes.get(el) ?? []), ...value.split(/\s+/)])
    }
    for (const [, el, key] of src.matchAll(/([\w$]+)\.(?:dataset\.ext\s*=|setAttribute\(\s*['"]data-ext['"]\s*,)\s*['"`]([\w.-]+)['"`]/g)) {
      markers.push(key)
      if (!stableClasses(manifest.id, classes.get(el) ?? [])) uncertain = true
    }
    for (const [tag] of src.matchAll(/<[a-z][^>]*>/gi)) {
      const marker = /\sdata-ext\s*=\s*["']([\w.-]+)["']/.exec(tag)?.[1]
      if (!marker) continue
      markers.push(marker)
      const value = /\sclass\s*=\s*["']([^"']+)["']/.exec(tag)?.[1]
      if (!stableClasses(manifest.id, value?.split(/\s+/) ?? [])) uncertain = true
    }
    const missing = ['toolbar', 'list', 'detail'].filter(key => new RegExp(`\\b${key}\\b`, 'i').test(src) && !markers.includes(key))
    if (uncertain || !markers.length || missing.length) {
      notes.push(`Extension note / 拓展提示 — Check every marked element for stable ${manifest.id}- classes without build hashes. Keep host classes such as .btn / 请逐个核对记号元素的自有类名前缀和构建随机串`)
    }
    if (!markers.length || missing.length) {
      notes.push(`Extension note / 拓展提示 — Keep fixed data-ext markers on key elements / 给常用位置留固定记号 (${missing.join(', ') || 'data-ext="toolbar"'})`)
    }
  }
  return { errors, notes }
}
