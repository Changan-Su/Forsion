import { promises as fs, type BigIntStats } from 'node:fs'
import { createHash } from 'node:crypto'
import { forsionHomeDir } from '../../forsionHome'
import path from 'node:path'
import type { EntryReceipt, EntryTransfer } from '@amadeus-shared/ipc'
import { fileRenameTargets, markdownAttachmentTarget } from '@amadeus-shared/fileRenameTargets'
import { rewriteNoteRefs } from '@amadeus-shared/rewriteNoteRefs'
import { rebaseFileRefs } from '@amadeus-shared/assets'
import { publishNew } from './publishNew'
import type { VaultManager } from './vaultManager'

type Pair = [string, string]
const fold = (s: string) => s.normalize('NFC').toLowerCase()
const fd = (s: string) => s.replace(/\.md$/i, '.fd')
const valid = (p: string) => p.split('/').every(n => n && !n.startsWith('.') && !/[:\\\0]|[. ]$/.test(n) && fold(n) !== 'node_modules')
async function stat(p: string) {
  try { return await fs.lstat(p, { bigint: true }) }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e }
}

const fingerprint = (s: BigIntStats) => [s.dev, s.ino, s.birthtimeNs, s.mtimeNs, s.size].join(':')
const journal = (root: string) => path.join(forsionHomeDir(), 'pending-note-moves', createHash('sha256').update(root).digest('hex') + '.json')
async function checked(root: string, p: string) {
  let current = root
  for (const part of p.split('/').filter(Boolean)) {
    current = path.join(current, part)
    const s = await fs.lstat(current)
    if (!s.isFile() && !s.isDirectory()) throw Error('Unsupported entry')
  }
  return fs.lstat(current, { bigint: true })
}

// Only reverse a split pair when both halves still have their recorded identities.
// An ambiguous state keeps its journal and blocks another paired cut.
export async function recoverNoteMove(vault: VaultManager, root: string,
  replay?: (pairs: Record<string, string>, pages: string[], folder: Pair, files: string[], unchanged: (p: string) => Promise<boolean>) => Promise<void>) {
  const file = journal(root)
  if (!await stat(file)) return
  const { source, to, stamp, snapshots } = JSON.parse(await fs.readFile(file, 'utf8'))
  if (!valid(source) || !valid(to) || !/\.md$/i.test(source) || !/\.md$/i.test(to)) throw Error('Invalid recovery record')
  const location = async (p: string, q: string) => {
    const old = await stat(path.join(root, p)), next = await stat(path.join(root, q))
    if (!!old === !!next) throw Error('Ambiguous recovery')
    return old ? p : q
  }
  const page = await location(source, to)
  const child = await location(fd(source), fd(to))
  if (page === to && child === fd(source)) {
    const pair = [await checked(root, page), await checked(root, child)]
    await checked(root, path.posix.dirname(source) === '.' ? '' : path.posix.dirname(source))
    if (vault.getRoot() !== root || stamp !== pair.map(fingerprint).join('/')) throw Error('Entry changed during recovery')
    await vault.moveEntry(to, source, 'Name conflict')
  } else if (fd(page) !== child) throw Error('Incomplete recovery')
  if (page === to && snapshots) {
    if (!replay || vault.getRoot() !== root) throw Error('Pending references')
    const before = (p: string) => p === to ? source : p.startsWith(fd(to) + '/') ? fd(source) + p.slice(fd(to).length) : p
    const pages = await vault.listPages()
    const pairs = Object.fromEntries(pages.filter(p => before(p) !== p).map(p => [before(p), p]))
    // Rebuild from the live vault. Never use journal paths as write targets or
    // rebase pages twice after an interruption halfway through propagation.
    await replay(pairs, pages.map(before), [fd(source), fd(to)], (await vault.listFiles(true)).map(before),
      async p => vault.getRoot() === root && snapshots[before(p)] === fingerprint(await checked(root, p)))
  }
  await fs.unlink(file)
}

// Called inside the same per-vault structure queue as rename and trash.
export async function transferEntry(
  vault: VaultManager, request: EntryTransfer,
  lock: <T>(paths: string[], fn: () => Promise<T>) => Promise<T>,
  propagate: (pairs: Record<string, string>, pages: string[], folder: Pair | undefined, files: string[]) => Promise<void>,
  rebuild: () => Promise<unknown>,
): Promise<EntryReceipt> {
  const { source, mode, root, dest = '' } = request
  if (!root || vault.getRoot() !== root || !valid(source) || (dest && !valid(dest)) || !['inspect','copy','cut'].includes(mode)) throw Error('Invalid vault transfer')
  const abs = (p: string) => path.join(root, p)
  const check = (p: string) => checked(root, p)
  const inspect = async () => {
    const s = await check(source)
    const folder = s.isDirectory()
    if (folder && /\.fd$/i.test(source)) throw Error('Select the parent note')
    const child = !folder && /\.md$/i.test(source) ? await stat(abs(fd(source))) : undefined
    if (child && !child.isDirectory()) throw Error('Invalid child folder')
    const stamp = [s, child].map(i => i && fingerprint(i)).join('/')
    return { stamp, folder, children: !!child }
  }
  const info = await inspect()
  const receipt: EntryReceipt = { ...info, paths: [] }
  if (mode === 'inspect') return receipt
  const { folder, children } = info
  const tree = folder ? source : children ? fd(source) : null
  const note = !folder && /\.md$/i.test(source)
  if (tree && (fold(dest) + '/').startsWith(fold(tree) + '/')) throw Error('Recursive destination')
  if (info.stamp !== request.stamp || !(await check(dest)).isDirectory()) throw Error('Entry changed')
  const name = path.posix.basename(source)
  const ext = folder ? '' : name.match(/\.(?:dashboard|excalidraw|notebook|mindmap)\.md$/i)?.[0] ?? path.posix.extname(name)
  const prefix = dest ? dest + '/' : ''
  let to = prefix + name
  if (mode === 'cut' && source === to) throw Error('Already here')
  for (let i = 2; await stat(abs(to)) || (note && await stat(abs(fd(to)))); i++) {
    if (request.skip || i > 9999) throw Error('Name conflict')
    to = prefix + name.slice(0, name.length - ext.length) + ' (' + i + ')' + ext
  }
  const parts: Pair[] = [[source, to]]
  if (children) parts.push([fd(source), fd(to)])
  const subtree = tree ? parts[parts.length - 1] : undefined
  const mapped = (p: string) => p === source ? to : subtree && (p === subtree[0] || p.startsWith(subtree[0] + '/')) ? subtree[1] + p.slice(subtree[0].length) : p
  const pages = await vault.listPages()
  const files = await vault.listFiles(true)
  const pairs = new Map(pages.filter(p => mapped(p) !== p).map(p => [p, mapped(p)]))
  if (!folder) pairs.set(source, to)
  const directories: string[] = [], leaves: string[] = []
  async function collect(p: string) {
    const s = await check(p)
    if (!s.isDirectory()) {
      if (mode === 'copy' && /\.db$/i.test(p)) throw Error('Database identity cannot be duplicated')
      leaves.push(p)
      return
    }
    directories.push(p)
    for (const n of await fs.readdir(abs(p))) {
      if (!valid(n)) throw Error('Unsupported hidden entry')
      await collect(p + '/' + n)
    }
  }
  for (const [p] of parts) await collect(p)
  await lock(parts.flat(), async () => {
    if (vault.getRoot() !== root || (await inspect()).stamp !== request.stamp || !(await check(dest)).isDirectory()) throw Error('Entry changed')
    if (mode === 'cut') {
      if (children) {
        const record = journal(root)
        await fs.mkdir(path.dirname(record), { recursive: true })
        const snapshots: Record<string, string> = Object.create(null)
        for (const p of pages) snapshots[p] = fingerprint(await check(p))
        if (vault.getRoot() !== root || (await inspect()).stamp !== request.stamp) throw Error('Entry changed')
        await fs.writeFile(record, JSON.stringify({ source, to, stamp: info.stamp, snapshots }), { flag: 'wx', flush: true, mode: 0o600 })
      }
      try {
        for (const pair of parts) {
          await vault.moveEntry(...pair, 'Name conflict')
          receipt.paths.push(pair)
        }
      } catch (error) {
        const first = receipt.paths[0]
        if (!first) {
          if (children) await fs.unlink(journal(root))
          throw error
        }
        try { await recoverNoteMove(vault, root) }
        catch {
          if (await stat(abs(source)) || !await stat(abs(to))) throw error
          receipt.warning = 'rollback'
          return
        }
        throw error
      }
      return
    }
    const planned = new Set(leaves.map(mapped))
    const made = new Map<string, bigint>(), created = new Map<string, string>()
    const stage = await fs.mkdtemp(path.join(abs(dest), '.note-copy-'))
    const temporary = path.join(stage, 'file')
    const plan = { pairs, pagesBefore: pages, pagesAfter: [...pages, ...pages.filter(p => pairs.has(p)).map(mapped)].sort(),
      fileTarget: fileRenameTargets(files, mapped), attachmentTarget: markdownAttachmentTarget(files) }
    try {
      for (const d of directories) {
        await fs.mkdir(abs(mapped(d)))
        made.set(mapped(d), (await check(mapped(d))).ino)
      }
      for (const p of leaves) {
        const target = mapped(p)
        if (vault.isPagePath(p)) {
          const raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await fs.readFile(abs(p)))
          const links = rewriteNoteRefs(raw, p, target, plan)
          const next = await rebaseFileRefs(links, p, target, mapped, f => planned.has(f) || vault.pathExists(f))
          await fs.writeFile(temporary, next, { flag: 'wx' })
        } else await fs.copyFile(abs(p), temporary)
        const identity = fingerprint(await fs.lstat(temporary, { bigint: true }))
        await check(path.posix.dirname(target) === '.' ? '' : path.posix.dirname(target))
        const linked = await publishNew(temporary, abs(target))
        created.set(target, linked ? identity : fingerprint(await fs.lstat(abs(target), { bigint: true })))
        await fs.unlink(temporary)
      }
    } catch (error) {
      let incomplete = false
      for (const [p, id] of created) {
        try {
          if (fingerprint(await check(p)) === id) await fs.unlink(abs(p))
          else incomplete = true
        } catch { incomplete = true }
      }
      for (const [d, ino] of [...made].reverse()) {
        try {
          if ((await check(d)).ino === ino) await fs.rmdir(abs(d))
          else incomplete = true
        } catch { incomplete = true }
      }
      if (incomplete) throw Error('Incomplete copy cleanup')
      throw error
    } finally {
      await fs.unlink(temporary).catch(() => {})
      await fs.rmdir(stage).catch(() => {})
    }
    receipt.paths = parts
    vault.reportCopiedFiles([...created.keys()])
  })
  // Structural commit precedes index and reference maintenance. Never resume an
  // editor on the old path just because one of these subsequent writes failed.
  try {
    if (mode === 'cut' && receipt.warning !== 'rollback') {
      await propagate(Object.fromEntries(pairs), pages, subtree, files)
      if (children) await fs.unlink(journal(root)).catch(() => { receipt.warning = 'journal' })
    }
    await rebuild()
  } catch { receipt.warning ??= 'references' }
  return receipt
}
