import { normPath, relPath } from './assets'
import { resolveVaultPath } from './vaultPath'
import { isPdfLinkInner } from './pdfLink'

/** Resolve Markdown attachment destinations that have a unique pre-move identity. */
export function markdownAttachmentTarget(files: readonly string[]) {
  const paths = new Set(files)
  const bare = new Map<string, string | null>()
  for (const file of files) {
    if (file.split('/').some(part => part.startsWith('.') || part === 'node_modules')) continue
    const name = file.split('/').at(-1)!.toLowerCase()
    bare.set(name, bare.has(name) ? null : file)
  }
  return (href: string, page: string): string | null => {
    let name: string
    try { name = decodeURIComponent(href.split(/[?#]/)[0]) } catch { return null }
    if (!name || name.startsWith('/') || name.includes('\\')) return null
    if (!name.includes('/')) return bare.get(name.toLowerCase()) ?? null
    const dir = page.split('/').slice(0, -1).join('/')
    const relative = normPath(`${dir}/${name}`)
    const rooted = normPath(name)
    if (paths.has(relative)) return relative !== rooted && paths.has(rooted) ? null : relative
    return paths.has(rooted) ? rooted : null
  }
}

/** List only non-page files. Paths here are never treated as documents to read or rewrite. */
export function fileRenameTargets(
  filesBefore: readonly string[], nextPath: (path: string) => string,
) {
  const origins = filesBefore.map(path => path.replace(/\\/g, '/'))
  const files = origins.map(nextPath)
  if (!origins.some((path, i) => path !== files[i])) return undefined

  const unsafe = /[:\\%<>\[\]#|\r\n]/
  const leaf = (p: string) => p.slice(p.lastIndexOf('/') + 1)
  const dir = (p: string) => p.slice(0, Math.max(0, p.lastIndexOf('/')))
  function index(paths: readonly string[]) {
    const exact = new Set(paths)
    const byName = new Map<string, string[]>()
    // A basename collision has different winners for a link and an embed, and across hosts.
    const bare = new Map<string, string | null>()
    for (const path of paths) {
      const name = leaf(path).toLowerCase()
      bare.set(name, bare.has(name) ? null : path)
      const matches = byName.get(name) ?? []
      matches.push(path)
      byName.set(name, matches)
    }
    return (target: string, page: string, embed: boolean): string | null => {
      const qualified = target.includes('/')
      const candidates = new Set<string>()
      const names = [target]
      // Excalidraw and registered compound document types allow omission of the final .md.
      if (!/\.md$/i.test(target) && /\.[\w-]+$/.test(target)) names.push(target + '.md')
      // PDF embeds receive a vault path from the same source-relative resolver as PDF links.
      if (!embed || isPdfLinkInner(target)) {
        for (const name of names) {
          const match = resolveVaultPath(name, byName.get(leaf(name).toLowerCase()) ?? [], page)
          if (match) return match
        }
        return null
      }
      for (const name of names) {
        if (qualified) {
          if (exact.has(name)) candidates.add(name)
          const local = normPath(dir(page) + '/' + name)
          if (exact.has(local)) candidates.add(local)
        } else {
          const hit = bare.get(name.toLowerCase())
          if (hit === null) return null
          if (hit) candidates.add(hit)
        }
      }
      return candidates.size === 1 ? [...candidates][0] : null
    }
  }
  const before = index(origins)
  const after = index(files)
  return (target: string, src: string, dst: string, embed: boolean, pageClaims: (candidate: string) => boolean): string | null => {
    if (!/\.[\w-]+$/.test(target) || unsafe.test(target) || target.startsWith('/')) return null
    const old = before(target, src, embed)
    if (!old) return null
    const next = nextPath(old)
    if (after(target, dst, embed) === next && !pageClaims(target)) return null
    const omitMd = !/\.md$/i.test(target) && /\.md$/i.test(old)
    const spell = (path: string) => omitMd ? path.replace(/\.md$/i, '') : path
    const candidates: string[] = []
    if (!target.includes('/')) candidates.push(spell(leaf(next)))
    candidates.push(spell(next))
    if (embed && target.includes('/') && normPath(dir(src) + '/' + target) === spell(old)) {
      const rel = relPath(dir(dst), spell(next))
      const relative = rel.includes('/') ? rel : './' + rel
      if (target.startsWith('.')) candidates.unshift(relative)
      else candidates.push(relative)
    }
    return candidates.find(path => !unsafe.test(path) && !pageClaims(path) && after(path, dst, embed) === next) ?? null
  }
}
