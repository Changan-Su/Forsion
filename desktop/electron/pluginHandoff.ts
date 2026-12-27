/**
 * ctx.handoff 的主进程半边:用户按下宿主画的那颗按钮之后,把一个插件交出来的几个文件拷进当前本机智库的一个新文件夹,
 * 再由收的那个插件写下用到它们的那份文档(Video Studio 的工程)。
 *
 * 从哪读:
 *  · 渲染层只说「哪条对话的哪张单子的第几条」或「智库里的哪个文件」。片子向本机引擎要:单子必须在那条对话的列表里,
 *    而且那条对话是交出方自己的模式(引擎的 forPlugin)。原片只读,不移动、不建链接。
 *  · 收的插件只拿得到标题和序号,拿不到来源路径。
 *
 * 往哪写(测试在 pluginHandoff.test.ts):
 *  · 每次都新建一个文件夹:mkdir 独占,名字被占就往后编号;读不出来按失败算,不当成没有。之后只往它里面写。
 *  · 每个文件先写进智库根目录里的临时文件,收完、fsync、字节数对得上之后才一步落名,绝不覆盖(同 pluginNetDownload.ts)。
 *  · 文档最后写:交出来的文件一个不少、都还是刚拷的那份,才落名。所以要么没有文档,要么文档用到的文件都在。
 *  · 全程钉住开始时的那个智库,换了就停。
 *
 * 没做完就收拾:只删这次自己写的。每写一样都记下它的设备号和 inode(文件再加大小和修改时间),删之前逐个核,对不上、删不掉的留着并报出来。
 * 进行中的这一份也写进 ~/.forsion/pending-plugin-handoffs;应用中途退出,下次启动照它收拾,用户回到那颗按钮时说一声。
 */
import { promises as fs, type BigIntStats } from 'node:fs'
import path from 'node:path'
import { DEVICE_NAME, HANDOFF_MAX_FILES, plainName, type HandoffCode, type HandoffInterrupted, type HandoffReply, type HandoffSource } from '../shared/pluginHandoff'
import { writePrivateJson } from './configWrite'
import { directoryId, removeCreatedDirectory, sameDirectory } from './pluginCreatedDirectory'
import { linkIntoPlace, type DownloadVault } from './pluginNetDownload'

export interface HandoffDeps {
  vault: DownloadVault
  /** 本机引擎的地址(和窗口里用的同一个);没在跑 → null。 */
  engine(): Promise<{ url: string; token: string } | null>
  /** 进行中的记录放哪个文件夹。 */
  pending: string
  fetch?: typeof fetch
  /** 测试替换:写盘的那几步。 */
  io?: Partial<Pick<typeof fs, 'open' | 'link' | 'rename'>>
  idleMs?: number
  warn?(msg: string): void
}

/** 这么久一个字节都没来就算断了。 */
const IDLE_MS = 60_000
/** 收拾不了的旧记录(外接盘再没接回来)、没人看的提示留多久。 */
const DAY_MS = 24 * 60 * 60_000
const KEEP_MS = 30 * DAY_MS

class HandoffError extends Error {
  constructor(readonly code: HandoffCode, message: string, readonly files?: number[]) { super(message) }
}
const codeOf = (e: unknown): string | undefined => (e as NodeJS.ErrnoException | null)?.code
const missing = (e: unknown): boolean => codeOf(e) === 'ENOENT' || codeOf(e) === 'ENOTDIR'
function failure(e: unknown): HandoffError {
  if (e instanceof HandoffError) return e
  const code = codeOf(e)
  if (code === 'net_exists') return new HandoffError('exists', 'something already exists at this path')
  if (code === 'ENOSPC' || code === 'EDQUOT') return new HandoffError('full', 'the disk is full')
  if (code && ['ENAMETOOLONG', 'EINVAL', 'EILSEQ'].includes(code)) return new HandoffError('bad_request', `this path cannot hold a file (${code})`)
  return new HandoffError('failed', code ?? (e as Error)?.name ?? 'unknown') // 系统的原话里带着完整路径,不往外给
}

/** 临时文件的名字。结尾这个形状文件监听和智库同步都跳过;点开头,文件树不列。 */
const TEMP_NAME = /^\.forsion-handoff\.tmp-\d+-\d+-\d+$/
/** 我们写下的一样东西,和认它用的记号。'temp' 按名字认:名字里有进程号和时刻,只有这里会起;它的 inode 不可靠(exFAT 上空文件一写就变)。 */
interface Mark { path: string; kind: 'folder' | 'temp' | 'file'; id: string }
const idOf = (st: BigIntStats, kind: Mark['kind']): string => kind === 'folder' ? directoryId(st) : kind === 'temp' ? '' : [st.dev, st.ino, st.size, st.mtimeNs].join(':')
const markOf = (at: string, kind: Mark['kind'], st: BigIntStats): Mark => ({ path: at, kind, id: idOf(st, kind) })
/** null = 不在了;undefined = 读不出来。 */
const look = (at: string): Promise<BigIntStats | null | undefined> => fs.lstat(at, { bigint: true }).catch((e) => (missing(e) ? null : undefined))
function same(st: BigIntStats | null | undefined, m: Mark, root: string): boolean {
  if (!st) return false
  if (m.kind === 'folder') return sameDirectory(st, m.id)
  return st.isFile() && idOf(st, m.kind) === m.id && (m.kind !== 'temp' || (path.dirname(m.path) === path.resolve(root) && TEMP_NAME.test(path.basename(m.path))))
}

/** 收回自己写的。文件夹只删得掉空的。返回可能还剩没剩东西;那个新文件夹自己不见了也算:多半是被用户挪走了,片子跟着它。 */
async function tidy(marks: readonly Mark[], folder: string | null, root: string, vault: DownloadVault): Promise<boolean> {
  const dir = folder && path.join(root, ...folder.split('/'))
  let left = false
  for (const m of [...marks].reverse()) {
    if (m.kind === 'folder') {
      const result = await removeCreatedDirectory(m.path, m.id, () => vault.resolvesInside(root, m.path))
      if (result === 'left' || (result === 'missing' && m.path === dir && marks.some((x) => x.kind === 'file'))) left = true
      continue
    }
    if (!(await vault.resolvesInside(root, m.path).catch(() => false))) { left = true; continue }
    const now = await look(m.path)
    if (now === null) continue
    if (!same(now, m, root)) { left = true; continue }
    await fs.rm(m.path, { maxRetries: 3, retryDelay: 100 }).catch((e) => { if (!missing(e)) left = true })
  }
  return left
}

/** 写在盘上的那一份。 */
interface Pending {
  id: string; pid: number; at: number; root: string; from: string; to: string; scope: string; titles: string[]
  folder: string | null; marks: Mark[]
  /** 文档正要落名:在了就是做完了。 */
  closing?: Mark
  /** 没做完、已经收拾过,等着告诉用户。 */
  cut?: { left: string | null }
}
interface Job extends Pending {
  owner: number
  sources: HandoffSource[]
  engines: string[]
  dir: Mark | null
  saved: Map<number, { rel: string; bytes: number; mark: Mark }>
  ctl: AbortController
  why: HandoffCode | null
  turn: Promise<unknown>
  ending: Promise<string | null> | null
}

const ID = /^[A-Za-z0-9_-]{1,64}$/
const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '')
/** 相对路径拆成一段一段,每段都得是普通名字。要写的(ours)还得是三个系统都能用的写法;智库里已有的文件在这台机器上叫什么都行。 */
function partsOf(rel: unknown, what: string, ours = true): string[] {
  const parts = typeof rel === 'string' && rel.length <= 1024 ? rel.split('/') : []
  const bad = ours || process.platform === 'win32' ? /[\\:*?"<>|\x00-\x1f]|[. ]$/ : /\x00/
  if (!parts.length || parts.some((p) => !p || p.startsWith('.') || bad.test(p) || (ours && DEVICE_NAME.test(p)))) throw new HandoffError('bad_request', `${what} must be a plain relative path`)
  return parts
}

export function createPluginHandoffs(deps: HandoffDeps) {
  const io = { open: fs.open, link: fs.link, rename: fs.rename, ...deps.io }
  const ask = deps.fetch ?? fetch
  const jobs = new Map<string, Job>()
  let seq = 0
  const fileOf = (id: string): string => path.join(deps.pending, `${id}.json`)
  const note = (j: Job): Promise<void> => {
    const { id, pid, at, root, from, to, scope, titles, folder, marks, closing } = j
    return writePrivateJson(fileOf(id), { id, pid, at, root, from, to, scope, titles, folder, marks, ...(closing ? { closing } : {}) } satisfies Pending)
  }
  const signalled = (j: Job): HandoffError => (j.ctl.signal.reason instanceof HandoffError ? j.ctl.signal.reason : new HandoffError(j.why ?? 'stopped', 'the handoff was stopped'))
  /** 等一步读。太久没动静就断开;停了也不接着等:断线的网络盘上一次读可能永远不回来。迟到的结果交给 late。 */
  async function patient<T>(j: Job, p: Promise<T>, late: (v: T) => void = () => {}): Promise<T> {
    const { signal } = j.ctl
    let timer: ReturnType<typeof setTimeout> | undefined, over = false
    let quit = (): void => {}
    p.then((v) => { if (over) late(v) }, () => {})
    try {
      return await Promise.race([p, new Promise<never>((_, no) => {
        quit = () => { over = true; no(signalled(j)) }
        if (signal.aborted) { quit(); return }
        signal.addEventListener('abort', quit)
        timer = setTimeout(() => j.ctl.abort(new HandoffError('failed', 'the file stopped arriving')), deps.idleMs ?? IDLE_MS)
      })])
    } finally { clearTimeout(timer); signal.removeEventListener('abort', quit) }
  }
  const wanted = (j: Job): void => { if (j.why) throw new HandoffError(j.why, 'the handoff was stopped') }
  const pluginsOf = (j: Job): string => `plugins=${encodeURIComponent(j.engines.join(','))}`

  // ── 读 ──
  async function engine(j: Job, at: string, init: RequestInit = {}): Promise<Response> {
    const e = await patient(j, deps.engine())
    if (!e) throw new HandoffError('failed', 'the local engine is not running')
    const r = await patient(j, ask(`${e.url}${at}?${pluginsOf(j)}`, { ...init, signal: j.ctl.signal, headers: { Authorization: `Bearer ${e.token}` } }))
    if (r.ok) return r
    await r.body?.cancel().catch(() => {})
    if (r.status === 404) throw new HandoffError('gone', 'the file is no longer on this computer')
    if (r.status === 401 || r.status === 403) throw new HandoffError('refused', 'this file belongs to another chat')
    throw new HandoffError('failed', `the local engine answered HTTP ${r.status}`)
  }
  const clipAt = (s: { video: string; clip: number }): string => `/agent/video-tickets/${encodeURIComponent(s.video)}/clips/${s.clip}`

  /** 智库里的一个普通文件。途中的符号链接也不许把它带出去。 */
  async function libraryFile(j: Job, rel: string): Promise<{ abs: string; st: BigIntStats }> {
    partsOf(rel, 'a library file', false)
    const { abs } = deps.vault.resolve(rel)
    if (!(await deps.vault.resolvesInside(j.root, abs))) throw new HandoffError('refused', 'this file is outside the library')
    const st = await look(abs)
    if (st === null) throw new HandoffError('gone', 'the file is no longer there')
    if (!st) throw new HandoffError('failed', 'the file cannot be read')
    if (!st.isFile()) throw new HandoffError('refused', 'only files can be handed over')
    return { abs, st }
  }

  /** 动手之前把每个来源看一遍:归不归交出方、还在不在。有一个不行就一个字节都不写。 */
  async function check(j: Job): Promise<void> {
    const lists = new Map<string, Promise<Array<{ id?: unknown; clips?: Array<{ index?: unknown; file?: unknown }> }>>>()
    const listOf = (sid: string) => lists.get(sid) ?? lists.set(sid, engine(j, `/agent/sessions/${encodeURIComponent(sid)}/video-tickets`)
      .then((r) => patient(j, r.json())).then((b: any) => { if (!Array.isArray(b?.tickets)) throw new HandoffError('failed', 'the local engine did not list the videos'); return b.tickets })
      .catch((e) => { throw e instanceof HandoffError && e.code === 'gone' ? new HandoffError('refused', 'there is no such chat') : e })).get(sid)!
    const bad: Array<{ i: number; e: HandoffError }> = []
    for (const [i, s] of j.sources.entries()) {
      try {
        if ('path' in s) { await patient(j, libraryFile(j, s.path)); continue }
        const clip = (await listOf(s.sessionId)).find((t) => t.id === s.video)?.clips?.find((c) => c.index === s.clip)
        if (!clip) throw new HandoffError('refused', 'this video is not in that chat')
        if (!clip.file) throw new HandoffError('gone', 'this video has not been filmed')
        await engine(j, clipAt(s), { method: 'HEAD' })
      } catch (e) { bad.push({ i, e: failure(e) }) }
      wanted(j)
      if (j.ctl.signal.aborted) throw new HandoffError(signalled(j).code, signalled(j).message, [i])
    }
    if (!bad.length) return
    const first = bad.find((b) => b.e.code !== 'gone') ?? bad[0] // 有别的毛病先说别的;只报和它同一类的那几个
    throw new HandoffError(first.e.code, first.e.message, bad.filter((b) => b.e.code === first.e.code).map((b) => b.i))
  }

  async function* chunksOf(handle: Awaited<ReturnType<typeof fs.open>>): AsyncGenerator<Uint8Array> {
    for (;;) {
      const { bytesRead, buffer } = await handle.read(Buffer.allocUnsafe(1 << 20), 0, 1 << 20, null)
      if (!bytesRead) return
      yield buffer.subarray(0, bytesRead)
    }
  }
  interface Reading { body: AsyncIterable<Uint8Array>; size: number | null; done(): Promise<void>; close(): Promise<void> }
  async function read(j: Job, s: HandoffSource): Promise<Reading> {
    if (!('path' in s)) {
      const r = await engine(j, clipAt(s)), length = r.headers.get('content-length')
      if (!r.body) throw new HandoffError('failed', 'the local engine sent no file')
      return { body: r.body as unknown as AsyncIterable<Uint8Array>, size: length && /^\d+$/.test(length) ? Number(length) : null, done: async () => {}, close: async () => {} }
    }
    const { abs } = await patient(j, libraryFile(j, s.path))
    const handle = await patient(j, fs.open(abs, 'r'), (h) => { void h.close().catch(() => {}) })
    // 停了就不等它关:卡住的那次读回来之前关不掉
    const close = async (): Promise<void> => { const closed = handle.close().catch(() => {}); if (!j.ctl.signal.aborted) await closed }
    try {
      const st = await patient(j, handle.stat({ bigint: true }))
      if (!st.isFile() || !(await patient(j, deps.vault.resolvesInside(j.root, abs)))) throw new HandoffError('refused', 'this file is outside the library')
      // 前后都从打开的这份上看:Windows 上按路径看到的设备号不一定一样
      const done = async (): Promise<void> => { if (idOf(await patient(j, handle.stat({ bigint: true })), 'file') !== idOf(st, 'file')) throw new HandoffError('changed', 'the file changed while it was being copied') }
      return { body: chunksOf(handle), size: Number(st.size), done, close }
    } catch (e) { await close(); throw e }
  }

  // ── 写 ──
  /** 写一份临时文件(收完、落盘、字节数对得上),再在 place 里落名。临时文件不留。 */
  async function put(j: Job, body: AsyncIterable<Uint8Array>, size: number | null, target: { abs: string; rel: string }, before: () => Promise<void>, opts: { closing?: true } = {}, after?: () => void): Promise<{ bytes: number; mark: Mark }> {
    const temp = path.join(j.root, `.forsion-handoff.tmp-${process.pid}-${Date.now()}-${seq++}`)
    const onTheWay: Mark = { path: temp, kind: 'temp', id: '' }
    j.marks.push(onTheWay)
    let bytes = 0
    try {
      let mark: Mark
      await note(j) // 先记名字再建:建了没记,就没人收它了
      const handle = await io.open(temp, 'wx')
      const chunks = body[Symbol.asyncIterator]()
      try {
        for (;;) {
          const next = await patient(j, chunks.next()) // 只算读的时候;写盘慢不算断
          if (next.done) break
          wanted(j)
          bytes += next.value.byteLength
          await handle.writeFile(next.value)
        }
        wanted(j)
        if (size !== null && bytes !== size) throw new HandoffError('failed', `only ${bytes} of ${size} bytes arrived`)
        await handle.sync()
        mark = markOf(target.abs, 'file', await handle.stat({ bigint: true }))
      } finally { void Promise.resolve(chunks.return?.()).catch(() => {}); await handle.close().catch(() => {}) }
      await deps.vault.publish(j.owner, j.root, target.rel, async () => {
        wanted(j)
        if (!(await deps.vault.resolvesInside(j.root, target.abs))) throw new HandoffError('bad_request', 'the path leads outside the library')
        await before()
        // 落名前先记下:落名之后、记账之前断电,下次也认得出是自己的
        if (opts.closing) j.closing = mark; else j.marks.push(mark)
        try { await note(j); await linkIntoPlace(temp, target.abs, io) } catch (e) {
          if (opts.closing) delete j.closing; else j.marks.splice(j.marks.indexOf(mark), 1)
          throw e
        }
        // 有的卷(exFAT)换个位置 inode 就变:以落名之后的为准
        const placed = await look(target.abs)
        if (placed) mark.id = idOf(placed, 'file')
        after?.()
      })
      return { bytes, mark }
    } finally {
      await fs.rm(temp, { force: true, maxRetries: 3, retryDelay: 100 }).then(() => { j.marks.splice(j.marks.indexOf(onTheWay), 1) }, (e) => deps.warn?.(`[handoff] temporary file not removed yet: ${String(e)}`))
    }
  }
  const folderStill = async (j: Job): Promise<void> => {
    if (!same(await look(j.dir!.path), j.dir!, j.root)) throw new HandoffError('changed', 'the new folder was moved or removed')
  }

  async function folder(j: Job, parent: unknown, name: unknown): Promise<{ path: string; name: string }> {
    if (j.dir) throw new HandoffError('bad_request', 'this handoff has its folder already')
    const up = partsOf(parent, 'the parent folder')
    const base = typeof name === 'string' ? plainName(name) : ''
    if (!base) throw new HandoffError('bad_request', 'the folder needs a name')
    return publishFolder(j, up, base)
  }
  async function publishFolder(j: Job, up: string[], base: string): Promise<{ path: string; name: string }> {
    let made: { path: string; name: string } | null = null
    await deps.vault.publish(j.owner, j.root, [...up, base].join('/'), async () => {
      wanted(j)
      let at = j.root
      // 先判再建:智库根不在(外接盘拔了)这里就抛,不在原处凭空建一个假的根;途中有符号链接通到外面也停在这里
      if (!(await deps.vault.resolvesInside(j.root, path.join(at, ...up, base)))) throw new HandoffError('bad_request', 'the path leads outside the library')
      for (const p of up) at = await step(j, path.join(at, p))
      for (let n = 1; !made; n++) {
        const own = n === 1 ? base : `${base} ${n}`, abs = path.join(at, own)
        try { await fs.mkdir(abs) } catch (e) { if (codeOf(e) === 'EEXIST' && n < 1000) continue; throw e }
        j.dir = markOf(abs, 'folder', await fs.lstat(abs, { bigint: true }))
        j.marks.push(j.dir)
        j.folder = [...up, own].join('/')
        made = { path: j.folder, name: own }
      }
      await note(j)
    })
    return made!
  }
  /** 往下走一层文件夹,没有就建(记成自己的)。 */
  async function step(j: Job, abs: string): Promise<string> {
    try { await fs.mkdir(abs); j.marks.push(markOf(abs, 'folder', await fs.lstat(abs, { bigint: true }))) } catch (e) {
      if (codeOf(e) !== 'EEXIST') throw e
      if (!(await fs.stat(abs)).isDirectory()) throw new HandoffError('exists', 'a file is in the way')
    }
    return abs
  }
  function within(j: Job, parts: string[]): { abs: string; rel: string } {
    if (!j.dir) throw new HandoffError('bad_request', 'make the folder first')
    return { abs: path.join(j.dir.path, ...parts), rel: `${j.folder}/${parts.join('/')}` }
  }

  async function save(j: Job, i: unknown, rel: unknown): Promise<{ path: string; bytes: number }> {
    if (typeof i !== 'number' || !j.sources[i]) throw new HandoffError('bad_request', 'there is no such file in this handoff')
    if (j.saved.has(i)) throw new HandoffError('bad_request', 'this file was saved already')
    const parts = partsOf(rel, 'the target'), target = within(j, parts)
    try {
      const from = await read(j, j.sources[i])
      try {
        const { bytes, mark } = await put(j, from.body, from.size, target, async () => {
          await from.done()
          await folderStill(j)
          let at = j.dir!.path
          for (const p of parts.slice(0, -1)) at = await step(j, path.join(at, p))
        })
        j.saved.set(i, { rel: target.rel, bytes, mark })
        await note(j)
        return { path: target.rel, bytes }
      } finally { await from.close() }
    } catch (e) {
      const f = j.ctl.signal.reason instanceof HandoffError ? j.ctl.signal.reason : failure(e)
      throw new HandoffError(j.why ?? f.code, f.message, [i])
    }
  }

  async function finish(j: Job, name: unknown, body: unknown): Promise<{ path: string }> {
    const parts = partsOf(name, 'the document name'), target = within(j, parts)
    if (parts.length > 1 || typeof body !== 'string' || !body) throw new HandoffError('bad_request', 'finish needs one file name and its text')
    const lacking = j.sources.flatMap((_, i) => (j.saved.has(i) ? [] : [i]))
    if (lacking.length) throw new HandoffError('unfinished', 'not every file was saved', lacking)
    const bytes = Buffer.from(body, 'utf8')
    await put(j, (async function* () { yield bytes })(), bytes.byteLength, target, async () => {
      await folderStill(j)
      const odd: number[] = []
      for (const [i, s] of j.saved) if (!same(await look(s.mark.path), s.mark, j.root)) odd.push(i)
      if (odd.length) throw new HandoffError('changed', 'a copied file was changed or removed', odd)
    }, { closing: true }, () => {
      // 文档在了:从这里起都算做成了。趁还没放开换库就说,晚了会说到新打开的那个库上
      jobs.delete(j.id)
      for (const f of [...j.saved.values(), { rel: target.rel, bytes: bytes.byteLength }]) {
        try { deps.vault.committed(f.rel, f.bytes) } catch (e) { deps.warn?.(`[handoff] ${f.rel}: saved, but announcing it failed: ${String(e)}`) }
      }
    })
    await fs.rm(fileOf(j.id), { force: true }).catch((e) => deps.warn?.(`[handoff] record not removed: ${String(e)}`))
    return { path: target.rel }
  }

  // ── 收拾 ──
  /** 停下来,等手上那一步退出来,再收回自己写的。只做一次。返回留下东西的那个文件夹。 */
  const end = (j: Job, why: HandoffCode, cut = false): Promise<string | null> => (j.ending ??= (async () => {
    if (!jobs.has(j.id)) return null
    j.why ??= why
    j.ctl.abort(new HandoffError(j.why, 'the handoff was stopped'))
    await j.turn
    if (!jobs.has(j.id)) return null // 停的时候文档已经落了名
    const left = (await tidy(j.marks, j.folder, j.root, deps.vault)) ? j.folder : null
    const { id, pid, at, root, from, to, scope, titles, folder: dir } = j
    await (cut ? writePrivateJson(fileOf(id), { id, pid, at, root, from, to, scope, titles, folder: dir, marks: [], cut: { left } } satisfies Pending) : fs.rm(fileOf(id), { force: true }))
      .catch((e) => deps.warn?.(`[handoff] record not updated: ${String(e)}`))
    return left
  })())
  const stopWhere = (match: (j: Job) => boolean, why: HandoffCode, cut = false): void => {
    for (const j of [...jobs.values()]) if (match(j)) void end(j, why, cut).catch(() => {}).then(() => { if (cut) jobs.delete(j.id) })
  }

  const running = (pid: number): boolean => { if (pid === process.pid) return false; try { process.kill(pid, 0); return true } catch (e) { return codeOf(e) === 'EPERM' } }
  const recordsIn = async (): Promise<string[]> => (await fs.readdir(deps.pending).catch(() => [] as string[])).filter((n) => n.endsWith('.json'))
  /** 上次没做完的:照记录收拾。记录读不出来、智库这会儿不在,就先放着。 */
  async function recover(): Promise<void> {
    for (const name of await recordsIn()) {
      const file = path.join(deps.pending, name)
      try {
        const age = Date.now() - (await fs.stat(file)).mtimeMs
        const p = await fs.readFile(file, 'utf8').then((s) => JSON.parse(s) as Pending).catch((e) => { if (age <= KEEP_MS) throw e; return null })
        if (p && jobs.has(p.id)) continue
        const home = p && Array.isArray(p.marks) && !p.cut && await look(p.root)
        if (!home) { if (age > KEEP_MS) await fs.rm(file, { force: true }); continue }
        if (running(p.pid) && age < DAY_MS) continue // 每一步都会改记录;一天没动的,那个进程号多半已经是别人的了
        if (p.closing) {
          // 文档在了就是做完了,片子一个都不动;不拿记号卡它:有的卷落名之后 inode 会变
          const doc = await look(p.closing.path)
          if (doc === undefined) continue
          if (doc && doc.size > 0n) { await tidy(p.marks.filter((m) => m.kind === 'temp'), null, p.root, deps.vault); await fs.rm(file, { force: true }); continue }
        }
        const left = (await tidy(p.marks, p.folder, p.root, deps.vault)) ? p.folder : null
        const { closing: _c, ...rest } = p
        await writePrivateJson(file, { ...rest, marks: [], cut: { left } } satisfies Pending)
      } catch (e) { deps.warn?.(`[handoff] unfinished record ${name} left alone: ${String(e)}`) }
    }
  }
  const recovered = recover()

  async function start(owner: number, id: unknown, raw: unknown): Promise<void> {
    const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
    const files = Array.isArray(r.files) ? r.files : []
    if (typeof id !== 'string' || !ID.test(id) || jobs.has(id) || !files.length || files.length > HANDOFF_MAX_FILES) throw new HandoffError('bad_request', `a handoff needs 1 to ${HANDOFF_MAX_FILES} files`)
    const sources = files.map((f): HandoffSource => {
      const s = f?.source
      if (typeof s?.path === 'string') return { path: s.path }
      if (typeof s?.sessionId === 'string' && typeof s.video === 'string' && s.sessionId && s.video && Number.isInteger(s.clip) && s.clip >= 0) return { sessionId: s.sessionId, video: s.video, clip: s.clip }
      throw new HandoffError('bad_request', 'a file is { sessionId, video, clip } or { path }')
    })
    if ([...jobs.values()].some((j) => j.owner === owner && !j.ending)) throw new HandoffError('busy', 'another handoff is running')
    const root = deps.vault.root(owner)
    if (!root) throw new HandoffError('no_library', 'no local library is open')
    const j: Job = {
      id, owner, pid: process.pid, at: Date.now(), root, from: text(r.from, 200), to: text(r.to, 200), scope: text(r.scope, 200),
      titles: files.map((f) => text(f.title, 120)), engines: (Array.isArray(r.engines) ? r.engines : []).filter((x): x is string => typeof x === 'string' && !!x),
      sources, folder: null, marks: [], dir: null, saved: new Map(), ctl: new AbortController(), why: null, turn: Promise.resolve(), ending: null,
    }
    jobs.set(id, j)
    const looked = check(j).then(() => note(j))
    j.turn = looked.catch(() => {})
    try { await looked } catch (e) { const f = failure(e); jobs.delete(id); await fs.rm(fileOf(id), { force: true }).catch(() => {}); throw j.why ? new HandoffError(j.why, f.message) : f }
  }

  /** 一条对话里的插件同一时刻只做一步,先来先做。 */
  function inTurn<T>(owner: number, id: unknown, fn: (j: Job) => Promise<T>): Promise<T> {
    const j = typeof id === 'string' ? jobs.get(id) : undefined
    if (!j || j.owner !== owner) return Promise.reject(new HandoffError('stopped', 'there is no such handoff'))
    const p = j.turn.then(() => { wanted(j); return fn(j) })
    j.turn = p.catch(() => {})
    return p
  }
  const reply = async <T extends object>(p: Promise<T | void>): Promise<HandoffReply<T>> => {
    try { return { ok: true, ...((await p) ?? {}) } as HandoffReply<T> } catch (e) { const f = failure(e); return { ok: false, code: f.code, message: f.message, ...(f.files ? { files: f.files } : {}) } }
  }

  return {
    async call(owner: number, op: unknown, ...a: unknown[]): Promise<unknown> {
      switch (op) {
        case 'start': return reply(start(owner, a[0], a[1]))
        case 'folder': return reply(inTurn(owner, a[0], (j) => folder(j, a[1], a[2])))
        case 'save': return reply(inTurn(owner, a[0], (j) => save(j, a[1], a[2])))
        case 'finish': return reply(inTurn(owner, a[0], (j) => finish(j, a[1], a[2])))
        case 'stop': {
          const j = typeof a[0] === 'string' ? jobs.get(a[0]) : undefined
          if (!j || j.owner !== owner) return { left: null }
          const left = await end(j, a[1] === 'library' ? 'library_changed' : 'stopped')
          if (a[1] !== 'library') jobs.delete(j.id) // 换库停的,等渲染层自己来收尾:它还要知道为什么停
          return { left }
        }
        case 'interrupted': return interrupted(a[0], a[1])
        default: return { ok: false, code: 'bad_request', message: 'unknown operation' }
      }
    },
    /** 窗口关了 / 重载了 / 崩了:收拾干净,留一条提示。 */
    ownerGone: (owner: number): void => stopWhere((j) => j.owner === owner, 'stopped', true),
    /** 智库根变了:不属于新根的全停。 */
    vaultChanged: (root: string | null): void => stopWhere((j) => j.root !== root, 'library_changed'),
    recovered,
  }

  async function interrupted(from: unknown, scope: unknown): Promise<HandoffInterrupted | null> {
    await recovered
    let newest: Pending | null = null
    for (const name of await recordsIn()) {
      const file = path.join(deps.pending, name)
      const p = await fs.readFile(file, 'utf8').then((s) => JSON.parse(s) as Pending).catch(() => null) // 读不出来:先放着
      if (!p?.cut || p.from !== from || p.scope !== scope) continue
      if (!newest || p.at > newest.at) newest = p
      await fs.rm(file, { force: true }).catch(() => {})
    }
    return newest && { to: newest.to, titles: newest.titles, left: newest.cut!.left }
  }
}
export type PluginHandoffs = ReturnType<typeof createPluginHandoffs>
