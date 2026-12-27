/**
 * 内容拓展的主进程入口(插件拓展第 3 期 C7)。渲染层只说「哪个条目、放进哪个文件夹」,其余都在这里判:
 *  - 服务端说它是内容拓展(装的时候现读条目详情;读不出 = 不装),它就永远不走插件安装:不进插件目录、不执行、
 *    不登记挂接表、不体检。反过来,插件安装那条路遇到服务端标成内容的条目一律拒(assertNotContentAddon)。
 *  - 下载走商店的 downloadMarketPackage(过审包哈希的校验在那里,#1118;服务端不给哈希时本机整包检查照样兜住)。
 *  - 本机把契约的整包检查完整再做一遍(addonContent.ts),检查读到的字节就是写进智库的字节(marketContent.ts)。
 *  - 只认这台当前打开的本机智库;在线智库、没有智库时说清楚,不做部分动作。渲染层把它看到的那个智库(realpath)一起带来:
 *    排队等着的、下载中途换了智库的,一律不动(vault-changed)。
 * 只有用户点了才动文件;安装记录读不出 = 不知道,不放也不删。
 */
import type { IpcMainInvokeEvent } from 'electron'
import type { DownloadProgress } from './marketInstall'
import { readContentPackage, type ContentProblem } from './addonContent'
import { ContentError, copyFolderFor, createContentLedger, folderState, placeContent, planRemoval, recordFiles, removeContent, safeFolder, sameRecord, vaultRealRoot, voidUnder, type ContentRecord, type TrashIfSame } from './marketContent'
import { createSerialQueue } from './configWrite'
import JSZip from 'jszip'
import { planZipFiles } from '../shared/marketPackage'
import { declaresExtends } from '../shared/amadeus/ipc'

type Report = (phase: 'resolve' | 'download' | 'install', progress?: DownloadProgress) => void
export interface MarketContentDeps {
  isTrusted(e: IpcMainInvokeEvent): boolean
  /** 当前打开的本机智库根;没有 = null。 */
  vaultRoot(): string | null
  /** 当前打开的是在线智库(文件不在这台的盘上)。 */
  onlineVault(): boolean
  /** 有条件地进这个智库的回收站(每个文件还是那个摘要才挪)。`root` = 核对时的智库根(realpath):现在打开的不是它就别动。 */
  trash(items: Parameters<TrashIfSame>[0], root: string): ReturnType<TrashIfSame>
  /**
   * 服务端对这个条目的拓展种类(按条目现在那一版问:服务端只给当前版本的详情带种类,问旧版本得不到);读不出 = null。
   * 「服务端说它是内容」管它的每一版:旧版本的包若带代码,内容那条路的整包检查照样拒。
   */
  kind(itemId: string): Promise<{ kind: string | null } | null>
  /** 商店的下载(含过审包哈希的校验与包的版本 / 平台要求)。 */
  download(itemId: string, report: Report, version?: string): Promise<{ info: { type: string; version?: string }; buf: Buffer }>
  ledgerFile: string
  /** 本机「插件拓展」开关(启动时定的那个):关着不放。 */
  addonsOn?: () => boolean
  /** 只给台架:第几个文件写之前假装失败(0 = 不)。打包后的应用恒为 0。 */
  failAt?: () => number
  log?: (line: string) => void
}

import type { ContentFailCode, ContentInstallResult, ContentRemovePlan, ContentRemoveResult, ContentStateAnswer } from '../shared/marketContent'

const ITEM_ID = /^[A-Za-z0-9_-]{1,128}$/
const versionOf = (v: unknown): string | null => (typeof v === 'string' && v.trim() && v.length <= 64 ? v.trim() : null)

/** 服务端认得的、带代码的拓展种类(服务端 addons.ts 的 AddonKind 去掉 content)。 */
const CODE_ADDON_KINDS: ReadonlySet<string> = new Set(['feature', 'adapter'])

/** 插件安装那条路的闸:包是拓展(写了 extends),而服务端把这个条目标成内容 → 拒;读不出种类 → 也拒(不知道就不当代码装)。 */
export async function assertNotContentAddon(buf: Buffer, itemId: string, kind: MarketContentDeps['kind']): Promise<void> {
  let manifest: unknown = null
  try {
    const zip = await JSZip.loadAsync(buf)
    const entry = planZipFiles(Object.values(zip.files), ['manifest.json']).find((f) => f.rel === 'manifest.json')
    manifest = entry ? JSON.parse(await zip.files[entry.name].async('string')) : null
  } catch { return } // 包的好坏 checkMarketPackage 判过
  if (!manifest || typeof manifest !== 'object' || !declaresExtends(manifest as { extends?: unknown })) return
  const k = await kind(itemId)
  // 服务端答了、却没说种类({ kind: null },详情里没有 addon 那一格)同样是不知道:不放行(12-12 返修 E 第二轮第 4 条);
  // 说了个不认识的种类也是不知道 —— 只放行认得的非内容种类(第三轮)
  if (!k || typeof k.kind !== 'string') throw new Error('resolve: add-on kind unreadable')
  if (k.kind === 'content') throw new Error('install: content add-on')
  if (!CODE_ADDON_KINDS.has(k.kind)) throw new Error('resolve: add-on kind unreadable')
}

/** 更新检查(marketPluginUpdates.ts `addonKindOf`,后续小包 G ⑨)用它自己 lookup 到的条目详情(和 kind() 读的是同一个
 *  `/api/market/items/:id`)判种类:'code' = 认得的带代码种类(feature / adapter);'not-code' = 内容、没说(没有 addon 那一格)、不认识的;
 *  来源条目不问(同手动安装的种类闸)= undefined。 */
export function storeItemAddonKind(item: { id: string; addon?: { kind?: unknown } | null }, isSource: (id: string) => boolean): 'code' | 'not-code' | undefined {
  if (isSource(item.id)) return undefined
  const kind = item.addon && typeof item.addon === 'object' ? item.addon.kind : undefined
  return typeof kind === 'string' && CODE_ADDON_KINDS.has(kind) ? 'code' : 'not-code'
}

export function registerMarketContentIpc(ipc: { handle(channel: string, fn: (e: IpcMainInvokeEvent, ...args: any[]) => unknown): void }, deps: MarketContentDeps) {
  const ledger = createContentLedger(deps.ledgerFile)
  const queue = createSerialQueue() // 放 / 退 / 记一次一件
  const guard = (e: IpcMainInvokeEvent): void => { if (!deps.isTrusted(e)) throw new Error('Untrusted sender') }
  /** 当前智库(realpath);在线 / 没有 = 说清楚是哪种。 */
  const vault = async (): Promise<{ root: string } | { none: 'online-vault' | 'no-vault' }> => {
    if (deps.onlineVault()) return { none: 'online-vault' }
    const root = await vaultRealRoot(deps.vaultRoot())
    return root ? { root } : { none: 'no-vault' }
  }
  const fail = (code: ContentFailCode, problems?: ContentProblem[], more?: number): ContentInstallResult => ({ ok: false, code, ...(problems?.length ? { problems } : {}), ...(more ? { more } : {}) })
  /** 渲染层看到的智库还是现在这个:不是(或没说)= 换过了。 */
  const sameVault = (v: { root: string } | { none: string }, expected: unknown): v is { root: string } => 'root' in v && typeof expected === 'string' && expected === v.root

  // 这几个条目在这个智库里的样子:记录、文件夹在不在、哪一版不再提示
  ipc.handle('market:contentState', async (e, items: unknown): Promise<ContentStateAnswer> => {
    guard(e)
    const v = await vault()
    const list = (Array.isArray(items) ? items : []).slice(0, 200).flatMap((x) => {
      const it = x as { itemId?: unknown; folder?: unknown }
      const folder = safeFolder(it?.folder)
      return typeof it?.itemId === 'string' && ITEM_ID.test(it.itemId) && folder ? [{ itemId: it.itemId, folder }] : []
    })
    if ('none' in v) return { vault: null, reason: v.none, ledger: true, items: {} }
    const read = await ledger.read(v.root)
    const out: ContentStateAnswer['items'] = {}
    for (const { itemId, folder } of list) {
      const records = (read?.records ?? []).filter((r) => r.itemId === itemId)
      out[itemId] = {
        records: await Promise.all(records.map(async (r) => ({ folder: r.folder, version: r.version, files: r.files.length, bytes: r.files.reduce((n, f) => n + f.bytes, 0), present: await folderState(v.root, r.folder) }))),
        folder: await folderState(v.root, folder),
        dismissed: read?.dismissed.find((d) => d.itemId === itemId)?.version ?? null,
        ...(read?.unclear.has(itemId) ? { unclear: true as const } : {}),
      }
    }
    return { vault: { name: v.root.split(/[\\/]/).filter(Boolean).pop() ?? v.root, root: v.root, configured: deps.vaultRoot() ?? v.root }, ledger: !!read, items: out }
  })

  ipc.handle('market:contentInstall', async (e, itemId: unknown, opts: { folder?: unknown; version?: unknown; copy?: unknown; vault?: unknown } = {}) => queue(async (): Promise<ContentInstallResult> => {
    guard(e)
    if (typeof itemId !== 'string' || !ITEM_ID.test(itemId)) throw new Error('install: bad item')
    const version = versionOf(opts?.version) ?? undefined
    let lastSent = 0
    const report: Report = (phase, p) => {
      const now = Date.now()
      if (phase === 'download' && p && p.received > 0 && now - lastSent < 120) return
      lastSent = now
      if (!e.sender.isDestroyed()) e.sender.send('market:installProgress', { id: itemId, phase, ...p })
    }
    if (deps.addonsOn && !deps.addonsOn()) return fail('addons-off')
    const folder = safeFolder(opts?.folder)
    if (!folder) return fail('bad-folder')
    const v = await vault()
    if ('none' in v) return fail(v.none)
    if (!sameVault(v, opts?.vault)) return fail('vault-changed') // 点的时候看的是别的智库(排队时换了)
    if (!(await ledger.readable())) return fail('ledger-unreadable') // 放了也记不下,以后退不掉
    report('resolve')
    // 服务端说它是内容拓展才装;读不出 = 不装
    const k = await deps.kind(itemId)
    if (!k) throw new Error('resolve: add-on kind unreadable')
    if (k.kind !== 'content') return fail('not-content')
    const { info, buf } = await deps.download(itemId, report, version)
    if (info.type !== 'amadeus-plugin') return fail('not-content')
    report('install')
    const pkg = await readContentPackage(buf)
    if (!pkg.ok) return fail(pkg.refused, pkg.problems, pkg.more)
    const got = versionOf(pkg.manifest.version) ?? versionOf(info.version)
    // 下载要一会儿:这段时间里换了智库(或切成在线智库)就不放
    if (!sameVault(await vault(), v.root)) return fail('vault-changed')
    try {
      const target = opts?.copy === true ? await copyFolderFor(v.root, folder, got) : folder
      const failAt = deps.failAt?.() ?? 0
      const record: ContentRecord = { vault: v.root, itemId, folder: target, version: got, installedAt: Date.now(), files: recordFiles(pkg.files) }
      await placeContent(v.root, target, pkg.files, {
        onStaging: (dir) => deps.log?.(`[market-content] staging ${dir}`),
        beforeWrite: failAt > 0 ? (i) => { if (i === failAt) throw new Error('install: injected failure (test)') } : undefined,
        // 记录先写(预写):写不下就不放。那个文件夹(和它里面)的旧记录作废 —— 那里刚才还是空的,旧记录说的东西早不在了
        commit: async () => {
          if (!sameVault(await vault(), v.root)) throw new ContentError('vault-changed')
          await ledger.update((d) => { d.records = voidUnder(d.records, v.root, target); d.records.push({ ...record, pending: true }) })
        },
        rollback: () => ledger.update((d) => { d.records = d.records.filter((x) => !sameRecord(x, record)) }),
      })
      // 改名成功:记录转正。写不下 = 这一份留成「已经在了」(没记录,退订时不动它),不当失败报
      await ledger.update((d) => { for (const x of d.records) if (sameRecord(x, record)) delete (x as ContentRecord).pending }).catch(() => {})
      return { ok: true, folder: target, files: pkg.files.length, bytes: pkg.bytes, sizes: pkg.files.map((f) => ({ path: f.rel, bytes: f.bytes.length })), version: got }
    } catch (err) {
      if (err instanceof ContentError) return fail(err.code, err.problems)
      throw err
    }
  }))

  // 退订前看一眼:每份(另存的新版也算一份)有几个没改过的、几个改过的。记录读不出 = unknown,一个文件都不动
  ipc.handle('market:contentRemovePlan', async (e, itemId: unknown, expected?: unknown): Promise<ContentRemovePlan> => {
    guard(e)
    if (typeof itemId !== 'string' || !ITEM_ID.test(itemId)) throw new Error('bad item')
    const v = await vault()
    if ('none' in v) return { vault: false, reason: v.none, records: [] }
    if (!sameVault(v, expected)) return { vault: false, reason: 'vault-changed', records: [] }
    const read = await ledger.read(v.root)
    if (!read || read.unclear.has(itemId)) return { vault: true, unknown: true, records: [] }
    const records = []
    for (const r of read.records.filter((x) => x.itemId === itemId)) {
      const p = await planRemoval(v.root, r)
      records.push({ folder: r.folder, version: r.version, total: r.files.length, unchanged: p.unchanged.length, modified: p.modified.length + p.unknown.length, missing: p.missing.length, extra: p.extra })
    }
    return { vault: true, records }
  })

  ipc.handle('market:contentRemove', async (e, itemId: unknown, expected?: unknown) => queue(async (): Promise<ContentRemoveResult> => {
    guard(e)
    if (typeof itemId !== 'string' || !ITEM_ID.test(itemId)) throw new Error('bad item')
    const v = await vault()
    if ('none' in v) return { vault: false, reason: v.none, trashed: 0, kept: 0, folders: [] }
    if (!sameVault(v, expected)) return { vault: false, reason: 'vault-changed', trashed: 0, kept: 0, folders: [] } // 确认框看的是别的智库
    const read = await ledger.read(v.root)
    if (!read || read.unclear.has(itemId)) return { vault: true, unknown: true, trashed: 0, kept: 0, folders: [] }
    let trashed = 0, kept = 0
    const done: ContentRecord[] = []
    for (const r of read.records.filter((x) => x.itemId === itemId)) {
      const res = await removeContent(v.root, r, (items) => deps.trash(items, v.root))
      trashed += res.trashed; kept += res.kept
      done.push(r)
      // 一份退完就把它的记录摘掉(后面哪一份出错,前面退完的不会再被当成「还在」)
      await ledger.update((d) => { d.records = d.records.filter((x) => !sameRecord(x, r)) })
    }
    return { vault: true, trashed, kept, folders: done.map((r) => r.folder) }
  }))

  // 「不管」:这个智库里这一版不再提示(更新的版本出来再提)
  ipc.handle('market:contentDismiss', async (e, itemId: unknown, version: unknown) => queue(async () => {
    guard(e)
    const ver = versionOf(version)
    if (typeof itemId !== 'string' || !ITEM_ID.test(itemId) || !ver) throw new Error('bad item')
    const v = await vault()
    if ('none' in v) return false
    await ledger.update((d) => {
      d.dismissed = d.dismissed.filter((x) => { const y = x as { vault?: unknown; itemId?: unknown }; return !(y?.vault === v.root && y.itemId === itemId) })
      d.dismissed.push({ vault: v.root, itemId, version: ver })
    })
    return true
  }))
}
