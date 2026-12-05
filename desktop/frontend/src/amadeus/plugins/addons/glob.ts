/**
 * 库内路径的 glob(插件拓展第 3 步:`ctx.base.files(glob)` 与 `ctx.base.on('file:<glob>')` 共用)。
 * 只认这几样:`**` 跨目录(`**\/` 可以是零段)、`*` 一段里任意字符、`?` 一个字符、`{a,b}` 二选一;别的字符按字面比。
 * 比的是 `/` 分隔的库相对路径,整条匹配、区分大小写(和主进程给的清单同一个口径)。
 */

/** 插件给的库内路径 → `/` 分隔、去掉开头的 `./` 与 `/`。 */
export function normalizeVaultPath(raw: string): string {
  return String(raw).trim().replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/^\/+/, '')
}

const ESCAPE = /[.+^$()|[\]\\]/g

export function globToRegExp(glob: string): RegExp {
  const g = normalizeVaultPath(glob)
  let re = ''
  for (let i = 0; i < g.length;) {
    const c = g[i]
    if (c === '*') {
      if (g[i + 1] === '*') {
        if (g[i + 2] === '/') { re += '(?:.*/)?'; i += 3 } else { re += '.*'; i += 2 }
      } else { re += '[^/]*'; i++ }
    } else if (c === '?') {
      re += '[^/]'; i++
    } else if (c === '{') {
      const end = g.indexOf('}', i)
      if (end < 0) { re += '\\{'; i++; continue }
      re += `(?:${g.slice(i + 1, end).split(',').map((s) => s.replace(ESCAPE, '\\$&').replace(/[*?{}]/g, '\\$&')).join('|')})`
      i = end + 1
    } else {
      re += c.replace(ESCAPE, '\\$&').replace(/[{}]/g, '\\$&'); i++
    }
  }
  return new RegExp(`^${re}$`)
}
