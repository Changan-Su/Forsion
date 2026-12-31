/**
 * ctx.net.download 的主进程半边:把一个 https 文件边下边写进当前本机智库,不经内存攒整份(ctx.net.request 上限 10 MB)。
 *
 * 联网:白名单、https / 443、连接时的 DNS 闸、逐跳重判重定向全在 pluginNet.ts 的 followHops,这里不另写。
 *
 * 写盘(测试在 pluginNetDownload.test.ts):
 *  · 路径来自渲染层,按不可信输入收:必须落在当前智库里,途中的符号链接也不许把它带出去。
 *  · 先写智库根目录里的临时文件,收完、fsync 之后才建目标目录、用 link 一步变成目标文件;目标已经存在就是 net_exists,绝不覆盖。
 *    临时文件不放目标目录:下载要好几分钟,用户中途给那个文件夹改名,临时文件会跟着走,清理时就找不到了。
 *    (智库里某个文件夹另挂了一个卷时,link 和 rename 都过不去,按 net_write_failed 报。)
 *  · 没成功就什么都不留:临时文件删掉,自己新建的空目录也收回。正常返回失败时已经清理完。
 *  · 进程中途没了来不及清理的,下次打开这个智库、或下次下载时由 sweep 清。
 *  · 智库换了、窗口没了、插件停用了:断开连接,按失败清理。退出应用前也停掉、等清理完(stopAll),不然进程先没了,临时文件会留下。
 */
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { renameAtomic } from './amadeus/fs/renameAtomic'
import { WINDOWS_DEVICE } from './windowsDeviceName'
import { followHops, NetError, netFailure, PLUGIN_ID, type NetHopResponse, type PluginNetDeps, type PluginNetErrorCode } from './pluginNet'

export type PluginNetDownloadResult =
  | { ok: true; path: string; bytes: number; contentType: string | null }
  | { ok: false; code: PluginNetErrorCode; message: string; status?: number; aborted?: true }

/** 没给 maxBytes 时的上限。 */
export const DOWNLOAD_DEFAULT_MAX_BYTES = 1024 ** 3
/** maxBytes 再大也按这个算。 */
export const DOWNLOAD_MAX_BYTES = 5 * 1024 ** 3
/** 这么久没有新数据(含等响应头)就算断了。总时长不限。 */
export const DOWNLOAD_IDLE_MS = 60_000
export const DOWNLOADS_PER_PLUGIN = 3
export const DOWNLOADS_TOTAL = 6
const PROGRESS_EVERY_MS = 200

/** 退出应用时最多等这么久收拾没下完的。 */
const QUIT_WAIT_MS = 3000

/** 结尾 `.tmp-<数>-<数>-<数>`:文件监听和智库同步都跳过这个形状;点开头,文件树也不列。 */
const TEMP_NAME = /^\.forsion-download\.tmp-\d+-\d+-\d+$/
/** 临时文件这么久没动过才当成没人要的。正在下的每 DOWNLOAD_IDLE_MS 之内必有写入,所以碰不到别的 Forsion(另一台电脑经网盘共用这个智库)正在下的。 */
export const DOWNLOAD_STALE_MS = 10 * 60_000

export interface DownloadVault {
  /** 当前本机智库的根;没有打开、或此刻不许这个窗口往里写(在线智库、正在换库)→ null。 */
  root(owner: number): string | null
  /** 库内相对路径 → 绝对路径和规范写法;跑出智库 → 抛。 */
  resolve(rel: string): { abs: string; rel: string }
  /** 经过符号链接之后还在不在智库里。 */
  resolvesInside(root: string, abs: string): Promise<boolean>
  /** 拿这条路径的写锁跑 fn,期间不许换库。root(owner) 的核对和登记之间没有 await。 */
  publish(owner: number, root: string, rel: string, fn: () => Promise<void>): Promise<void>
  /** 文件已经在库里了:通知同步、别的窗口。 */
  committed(rel: string, bytes: number): void
}
export interface DownloadDeps extends PluginNetDeps {
  vault: DownloadVault
  idleMs?: number
  /** 测试替换:写盘的那几步。 */
  io?: Partial<Pick<typeof fs, 'open' | 'link' | 'rename'>>
  platform?: NodeJS.Platform
  warn?(msg: string): void
}

type StopReason = 'cancelled' | 'vault' | 'idle'
interface Job { owner: number; id: string; pluginId: string; root: string; stop(reason: StopReason): void }

const codeOf = (e: unknown): string | undefined => (e as NodeJS.ErrnoException | null)?.code
const missing = (e: unknown): boolean => codeOf(e) === 'ENOENT' || codeOf(e) === 'ENOTDIR'
const exists = (): NetError => new NetError('net_exists', 'something already exists at this path')
/** 路径本身存不了(名字太长、路径中间是个文件):只跟这一个文件有关,不是磁盘出了问题。 */
const BAD_PATH = new Set(['ENAMETOOLONG', 'ENOTDIR', 'EINVAL', 'EILSEQ'])
function invalidWindowsName(name: string): boolean {
  return name.length > 255 || /[<>:"|?*\x00-\x1f]|[. ]$/.test(name) || WINDOWS_DEVICE.test(name)
}
function writeFailure(e: unknown): NetError {
  if (e instanceof NetError) return e
  const code = codeOf(e)
  if (code && BAD_PATH.has(code)) return new NetError('net_bad_request', `this path cannot hold a file (${code})`)
  if (code === 'ENOSPC' || code === 'EDQUOT') return new NetError('net_write_failed', 'the disk is full')
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') return new NetError('net_write_failed', `no permission to write in the vault (${code})`)
  return new NetError('net_write_failed', code ? `the file could not be saved (${code})` : e instanceof Error ? e.message.slice(0, 300) : 'the file could not be saved')
}
export const VAULT_GONE = 'the vault was closed or switched'

/** 把写完的临时文件一步变成目标文件。目标已经存在 → net_exists,绝不覆盖。临时文件由调用方删。(ctx.handoff 也用它) */
export async function linkIntoPlace(temp: string, abs: string, io: Pick<typeof fs, 'open' | 'link' | 'rename'> = fs): Promise<void> {
  try { await io.link(temp, abs); return } catch (e) {
    if (codeOf(e) === 'EEXIST') throw exists()
    if (missing(e)) throw e
  }
  // 这个卷不支持硬链接(exFAT、部分网络盘,各系统报的错误码不一样):先独占建一个空的占住名字,再把临时文件换上去
  let placeholder: fs.FileHandle
  try { placeholder = await io.open(abs, 'wx') } catch (e) { throw codeOf(e) === 'EEXIST' ? exists() : e }
  let mine: bigint | null = null
  const untouched = (now: { ino: bigint; size: bigint } | null): boolean => !!now && (mine === null || now.ino === mine) && now.size === 0n
  try {
    mine = (await placeholder.stat({ bigint: true }).finally(() => placeholder.close())).ino
    if (!untouched(await fs.lstat(abs, { bigint: true }))) throw exists() // 占位的这一下被别的程序写了 / 换了
    await io.rename(temp, abs)
  } catch (e) {
    if (untouched(await fs.lstat(abs, { bigint: true }).catch(() => null))) await fs.rm(abs, { force: true }).catch(() => {})
    throw e
  }
}

export function createPluginDownloads(deps: DownloadDeps) {
  const io = { open: fs.open, link: fs.link, rename: fs.rename, ...deps.io }
  const windows = (deps.platform ?? process.platform) === 'win32'
  const jobs = new Map<string, Job>()
  /** 还没返回的 run:返回了就是清理完了。 */
  const running = new Set<Promise<unknown>>()
  /** 这个进程正在写的临时文件。电脑睡了半小时再醒,它们的修改时间也会很旧。 */
  const live = new Set<string>()
  let seq = 0
  /** 「放进库里」一次只做一个:一个没放成、正收回自己新建的空目录时,别的不会正要往那个目录里放。 */
  let placing: Promise<unknown> = Promise.resolve()

  async function run(owner: number, id: unknown, pluginId: unknown, url: unknown, rel: unknown, init: unknown,
    onProgress: (p: { bytes: number; total: number | null }) => void): Promise<PluginNetDownloadResult> {
    const refuse = (code: PluginNetErrorCode, message: string): PluginNetDownloadResult => ({ ok: false, code, message })
    if (typeof pluginId !== 'string' || !PLUGIN_ID.test(pluginId)) return refuse('net_bad_request', 'invalid plugin id')
    if (typeof id !== 'string' || !id || id.length > 64 || jobs.has(`${owner}:${id}`)) return refuse('net_bad_request', 'invalid download id')
    const max = maxBytesOf(init)
    if (max === null) return refuse('net_bad_request', 'maxBytes must be a positive number')
    if (typeof rel !== 'string' || !rel || rel.length > 4096 || rel.includes('\0') || /[\\/]$/.test(rel)) return refuse('net_bad_request', 'path must name a file inside the vault')
    if (jobs.size >= DOWNLOADS_TOTAL || [...jobs.values()].filter((j) => j.pluginId === pluginId).length >= DOWNLOADS_PER_PLUGIN) {
      return refuse('net_failed', `too many downloads at once (at most ${DOWNLOADS_PER_PLUGIN} per plugin)`)
    }
    const root = deps.vault.root(owner)
    if (!root) return refuse('net_write_failed', 'no local vault is open')
    let target: { abs: string; rel: string }
    try { target = deps.vault.resolve(rel) } catch { return refuse('net_bad_request', 'path leads outside the vault') }
    if (target.abs === root) return refuse('net_bad_request', 'path must name a file inside the vault')
    if (windows && target.rel.split('/').some(invalidWindowsName)) {
      return refuse('net_bad_request', 'path contains an invalid Windows file or folder name')
    }

    const ctl = new AbortController()
    let reason: StopReason | null = null
    let current: NetHopResponse | null = null
    /** 正在等的那一步的 reject。 */
    let interrupt: ((e: Error) => void) | null = null
    const job: Job = {
      owner, id, pluginId, root,
      stop: (r) => {
        if (reason) return
        reason = r
        ctl.abort()
        current?.discard()
        interrupt?.(new Error(r))
      },
    }
    jobs.set(`${owner}:${id}`, job)
    // 等网络的每一步都停得下来,传输层没理会 abort 也一样。不能写成 Promise.race([p, 一个长寿的 promise]):
    // 每次 race 都在后者身上挂一份结果,整个文件会一块块留在内存里
    const orStop = <T,>(p: Promise<T>): Promise<T> => new Promise<T>((resolve, reject) => {
      p.then(resolve, reject)
      if (reason) reject(new Error(reason))
      interrupt = reject
    })
    let idle: ReturnType<typeof setTimeout> | undefined
    const idleMs = deps.idleMs ?? DOWNLOAD_IDLE_MS
    const waiting = (): void => { clearTimeout(idle); idle = setTimeout(() => job.stop('idle'), idleMs) }
    const state = { blocked: false }
    const temp = path.join(root, `.forsion-download.tmp-${process.pid}-${Date.now()}-${seq++}`)
    let created = false
    live.add(temp)
    try {
      await sweep(root)
      await assertFree(root, target)
      const patterns = (await deps.patternsFor(pluginId).catch(() => null)) ?? []
      let res: NetHopResponse
      try {
        waiting()
        ;({ res } = await orStop(followHops({
          rawUrl: url, method: 'GET', headers: { accept: '*/*' }, body: null, patterns, signal: ctl.signal, state, wholeFile: true, onHop: waiting,
        }, deps)))
        clearTimeout(idle)
      } catch (e) { throw netFailure(e, state) }
      current = res
      if (reason) throw new Error(reason)
      // 206 是一段、204 / 205 没有正文,都不是整份文件
      if (res.status < 200 || res.status > 299 || [204, 205, 206].includes(res.status)) {
        throw new NetError('net_failed', `the server answered HTTP ${res.status}`, res.status)
      }
      const length = res.headers['content-length']
      const total = length !== undefined && /^\d+$/.test(length) ? Number(length) : null
      const tooLarge = (): NetError => new NetError('net_too_large', `the file is larger than ${max} bytes`)
      if (total !== null && total > max) throw tooLarge()

      const handle = await io.open(temp, 'wx').catch((e) => { throw writeFailure(e) })
      created = true
      let bytes = 0
      try {
        const chunks = res.body[Symbol.asyncIterator]()
        let told = 0
        for (;;) {
          let next: IteratorResult<Uint8Array>
          waiting()
          try { next = await orStop(chunks.next()) } catch (e) { throw netFailure(e, state) }
          clearTimeout(idle) // 写盘慢不算网络断
          if (next.done) break
          bytes += next.value.byteLength
          if (bytes > max) throw tooLarge()
          await handle.writeFile(next.value).catch((e) => { throw writeFailure(e) })
          if (reason) throw new Error(reason)
          const now = Date.now()
          if (now - told >= PROGRESS_EVERY_MS) { told = now; onProgress({ bytes, total }) }
        }
        if (total !== null && bytes !== total) throw new NetError('net_failed', `the connection ended early (${bytes} of ${total} bytes)`)
        await handle.sync().catch((e) => { throw writeFailure(e) })
      } finally { await handle.close().catch(() => {}) }
      if (reason) throw new Error(reason)
      onProgress({ bytes, total })

      try {
        await deps.vault.publish(owner, root, target.rel, () => {
          const turn = placing.then(() => putInPlace(root, temp, target.abs, () => { if (reason) throw new Error(reason) }))
          placing = turn.catch(() => {})
          return turn
        })
      } catch (e) { throw writeFailure(e) }
      try { deps.vault.committed(target.rel, bytes) } catch (e) { deps.warn?.(`[plugin-net] ${target.rel}: saved, but announcing it failed: ${String(e)}`) }
      return { ok: true, path: target.rel, bytes, contentType: res.headers['content-type'] ?? null }
    } catch (e) {
      const stoppedBy = reason as StopReason | null
      if (stoppedBy === 'cancelled') return { ok: false, code: 'net_failed', message: 'the download was cancelled', aborted: true }
      if (stoppedBy === 'vault') return refuse('net_write_failed', VAULT_GONE)
      if (stoppedBy === 'idle') return refuse('net_timeout', `no data for ${Math.round(idleMs / 1000)} seconds`)
      const failure = netFailure(e, state)
      return { ok: false, code: failure.code, message: failure.message, ...(failure.status !== undefined ? { status: failure.status } : {}) }
    } finally {
      clearTimeout(idle)
      current?.discard()
      // 没删掉(杀毒软件占着)也不改结果:sweep 会再来
      if (created) await fs.rm(temp, { force: true, maxRetries: 3, retryDelay: 100 }).catch((e) => deps.warn?.(`[plugin-net] temporary file not removed yet: ${String(e)}`))
      live.delete(temp)
      jobs.delete(`${owner}:${id}`)
    }
  }

  /** 经过符号链接也没出智库。智库根自己不在了(外接盘拔了)也在这里报错:不能让后面的 mkdir 在原处凭空建一个假的根。 */
  async function assertInside(root: string, abs: string): Promise<void> {
    if (!(await deps.vault.resolvesInside(root, abs))) throw new NetError('net_bad_request', 'path leads outside the vault')
  }

  /** 目标路径上什么都没有才往下走。读不出来 = 不知道,按失败算,不当成没有。 */
  async function assertFree(root: string, { abs, rel }: { abs: string; rel: string }): Promise<void> {
    try {
      await assertInside(root, abs)
      if (windows) {
        // Windows 查 note.md/x 时可能报 ENOENT。联网前查清已有的父路径是不是目录。
        let parent = root
        for (const part of rel.split('/').slice(0, -1)) {
          parent = path.join(parent, part)
          const info = await fs.stat(parent).catch((e) => { if (codeOf(e) === 'ENOENT') return null; throw e })
          if (!info) break
          if (!info.isDirectory()) throw new NetError('net_bad_request', 'a parent path is not a directory')
        }
      }
      const found = await fs.lstat(abs).catch((e) => { if (codeOf(e) === 'ENOENT') return null; throw e })
      if (found) throw exists()
    } catch (e) { throw writeFailure(e) }
  }

  /** assertWanted:已经取消就抛。过了最后一次检查才到的取消算晚了,文件照样进库,调用按成功返回。 */
  async function putInPlace(root: string, temp: string, abs: string, assertWanted: () => void): Promise<void> {
    assertWanted()
    await assertInside(root, abs) // 建目录之前判:下载已经过了很久,途中的目录可能变了
    const dir = path.dirname(abs)
    const first = await fs.mkdir(dir, { recursive: true })
    try {
      // 等 Windows 文件锁释放时，别的程序可能已写入目标。每次重试都要重新检查路径并独占创建目标文件。
      await renameAtomic(temp, abs, deps.platform, async () => {
        await assertInside(root, abs)
        assertWanted()
        await linkIntoPlace(temp, abs, io)
      })
    } catch (e) {
      // 收回自己新建的目录;rmdir 只删得掉空的,里面有了别人的东西就停
      // Windows 上 mkdir 返回的路径带 \\?\ 前缀,两边都转成那种写法再比长度
      const long = (p: string): number => path.toNamespacedPath(p).length
      if (first) for (let d = dir; long(d) >= long(first); d = path.dirname(d)) if (!(await fs.rmdir(d).then(() => true, () => false))) break
      throw e
    }
  }

  /** 清掉这个智库里没人要的临时文件(上次进程中途没了留下的)。清不掉只记一句,不挡别的事。 */
  async function sweep(root: string): Promise<void> {
    const report = (e: unknown): void => { if (!missing(e)) deps.warn?.(`[plugin-net] unfinished downloads not cleaned up yet: ${String(e)}`) }
    const names = await fs.readdir(root).catch((e) => { report(e); return [] })
    for (const name of names) {
      if (!TEMP_NAME.test(name)) continue
      const abs = path.join(root, name)
      if (live.has(abs)) continue
      try {
        const st = await fs.lstat(abs)
        if (st.isFile() && Date.now() - st.mtimeMs > DOWNLOAD_STALE_MS) await fs.rm(abs, { force: true })
      } catch (e) { report(e) }
    }
  }

  const stopWhere = (match: (j: Job) => boolean, reason: StopReason): void => { for (const j of [...jobs.values()]) if (match(j)) j.stop(reason) }
  return {
    run: (...args: Parameters<typeof run>): Promise<PluginNetDownloadResult> => {
      const p = run(...args)
      const settled = (): void => { running.delete(p) }
      running.add(p)
      p.then(settled, settled)
      return p
    },
    sweep,
    /** 退出应用:全停,等清理完(最多 waitMs)。没有在下的 → null。 */
    stopAll: (waitMs = QUIT_WAIT_MS): Promise<void> | null => {
      if (!jobs.size) return null
      stopWhere(() => true, 'cancelled')
      let timer: ReturnType<typeof setTimeout> | undefined
      return Promise.race([
        Promise.allSettled([...running]),
        new Promise((resolve) => { timer = setTimeout(resolve, waitMs) }),
      ]).then(() => clearTimeout(timer))
    },
    /** 只能停自己窗口开的下载。换库途中由渲染层来停的,reason 给 'vault'。 */
    cancel: (owner: number, id: unknown, reason: 'cancelled' | 'vault' = 'cancelled'): void => stopWhere((j) => j.owner === owner && j.id === id, reason),
    /** 窗口关了 / 重载了。 */
    cancelOwner: (owner: number): void => stopWhere((j) => j.owner === owner, 'cancelled'),
    /** 智库根变了:不属于新根的全停。 */
    vaultChanged: (root: string | null): void => stopWhere((j) => j.root !== root, 'vault'),
  }
}

/** 没给 → 缺省;不是正数 → null。 */
function maxBytesOf(init: unknown): number | null {
  const raw = init && typeof init === 'object' ? (init as { maxBytes?: unknown }).maxBytes : undefined
  if (raw == null) return DOWNLOAD_DEFAULT_MAX_BYTES
  const n = typeof raw === 'number' ? Math.floor(raw) : NaN
  return n > 0 ? Math.min(n, DOWNLOAD_MAX_BYTES) : null
}
