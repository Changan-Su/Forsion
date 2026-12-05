/**
 * 库内路径的 glob(插件拓展第 3 步:`ctx.base.files(glob)` 与 `ctx.base.on('file:<glob>')` 共用)。
 * 只认这几样:`**` 跨目录(`**\/` 可以是零段)、`*` 一段里任意字符、`?` 一个字符、`{a,b}` 二选一;别的字符按字面比。
 * 比的是 `/` 分隔的库相对路径,整条匹配、区分大小写(和主进程给的清单同一个口径)。
 */

/** 插件给的库内路径 → `/` 分隔,去掉开头的 `/`、空段和 `.`,`a/../b` 折成 `b`(和主进程落盘的路径同一个口径;
 *  开头多出来的 `..` 留着,那种路径主进程会拒写,不会报)。不 trim:首尾空格在 mac 上是文件名的一部分(12-05 Codex 终审)。 */
export function normalizeVaultPath(raw: string): string {
  const out: string[] = []
  for (const part of String(raw).replace(/\\/g, '/').split('/')) {
    if (!part || part === '.') continue
    if (part === '..' && out.length && out[out.length - 1] !== '..') out.pop()
    else out.push(part)
  }
  return out.join('/')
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
