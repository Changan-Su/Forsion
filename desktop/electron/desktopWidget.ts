/**
 * macOS 系统桌面小组件(WidgetKit 扩展,打包见 build/widget-macos.cjs)的快照写入。
 *
 * 扩展只读一个快照文件 widget-snapshot.json = {widgetId?, title?, lines, updatedAt}:
 *  ① 先让包里的助手 forsion-widget-helper 写 App Group 容器(Developer ID 签名才写得进;主进程自己 mkdir 那里一律 EPERM);
 *  ② 助手失败(ad-hoc 包 / 助手缺失 / 超时)→ 退回直接写扩展自身容器 ~/Library/Containers/<扩展 id>/Data/。
 *     那个目录要扩展先跑过一次(用户把小组件放上桌面)才存在;不存在就跳过记日志,**不自己造**(造出来的不是系统认的容器)。
 *  写完调助手 reloadAllTimelines。写失败不清旧快照(原子改名,半截文件不会顶掉旧的)。
 * 快照只留几行文字 + 标题 + 小组件 id + 时间,别的字段一律丢掉(这份文件在应用沙盒外、别的进程读得到)。
 * 纯逻辑与 IO 经 deps 注入,node 可测(desktopWidget.test.ts)。
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export interface DesktopWidgetSnapshot {
  widgetId?: string
  title?: string
  lines: string[]
  updatedAt: string
}

export type DesktopWidgetWriteResult =
  | { ok: true; via: 'group' | 'container' }
  | { ok: false; reason: 'platform' | 'not-bundled' | 'bad-snapshot' | 'container-missing' | 'write-failed' }

export const SNAPSHOT_FILE = 'widget-snapshot.json'
const APPEX = 'ForsionWidget.appex'
const HELPER = 'forsion-widget-helper'
const MAX_LINES = 10
const MAX_LINE = 200
const MAX_TITLE = 80
const HELPER_TIMEOUT_MS = 5000

const clean = (s: string, max: number): string => s.replace(/\s+/g, ' ').trim().slice(0, max)

/** 只收白名单字段;lines 里非字符串 / 空行丢掉,最多 10 行、每行 200 字。不是对象或没有 lines 数组 → null。 */
export function sanitizeSnapshot(raw: unknown, now: Date = new Date()): DesktopWidgetSnapshot | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  if (!Array.isArray(r.lines)) return null
  const lines = r.lines.filter((l): l is string => typeof l === 'string').map((l) => clean(l, MAX_LINE)).filter(Boolean).slice(0, MAX_LINES)
  const out: DesktopWidgetSnapshot = { lines, updatedAt: now.toISOString() }
  if (typeof r.title === 'string' && clean(r.title, MAX_TITLE)) out.title = clean(r.title, MAX_TITLE)
  // 与 deep link 的 isSafeId(path, 128) 同口径:扩展把它拼进 forsion://widget/<id>
  if (typeof r.widgetId === 'string' && /^[A-Za-z0-9_:-]{1,128}$/.test(r.widgetId)) out.widgetId = r.widgetId
  // 调用方给的时间只认过去的合法时间(数据产生的时刻);缺 / 非法 / 将来 → 现在
  if (typeof r.updatedAt === 'string') {
    const t = Date.parse(r.updatedAt)
    if (Number.isFinite(t) && t <= now.getTime()) out.updatedAt = new Date(t).toISOString()
  }
  return out
}

/** 打包后的主程序在 <App>.app/Contents/MacOS/<名字>;扩展和助手都相对它找。 */
export function widgetBundlePaths(execPath: string): { infoPlist: string; helper: string } {
  const contents = path.dirname(path.dirname(execPath))
  return {
    infoPlist: path.join(contents, 'PlugIns', APPEX, 'Contents', 'Info.plist'),
    helper: path.join(contents, 'MacOS', HELPER),
  }
}

/** 扩展 Info.plist(build/widget-macos.cjs 写的 XML)里取扩展 id 与 App Group。缺哪个都 → null。 */
export function parseAppexInfo(xml: string): { extId: string; group: string } | null {
  const get = (key: string): string | undefined => xml.match(new RegExp(`<key>${key}</key>\\s*<string>([^<]+)</string>`))?.[1]?.trim()
  const extId = get('CFBundleIdentifier')
  const group = get('ForsionAppGroup')
  if (!extId || !group || !/^[A-Za-z0-9.-]+$/.test(extId)) return null
  return { extId, group }
}

export interface DesktopWidgetDeps {
  platform: NodeJS.Platform
  execPath: string
  /** 真实主目录(不跟 HOME):扩展容器在用户真主目录下。 */
  home: string
  readFile(p: string): string | null
  isDir(p: string): boolean
  /** 同目录临时文件 + 改名;失败要抛错且不动旧文件。 */
  writeFileAtomic(p: string, data: string): void
  /** 跑助手;退出码 0 = 成功。超时 / 起不来按失败。 */
  runHelper(helper: string, args: string[], stdin?: string): Promise<boolean>
  log(msg: string): void
}

function writeFileAtomic(p: string, data: string): void {
  const tmp = path.join(path.dirname(p), `.${path.basename(p)}.${process.pid}.${Date.now()}.tmp`)
  try {
    fs.writeFileSync(tmp, data)
    fs.renameSync(tmp, p)
  } catch (error) {
    try { fs.unlinkSync(tmp) } catch { /* 临时文件本就没写成 */ }
    throw error
  }
}

function runHelper(helper: string, args: string[], stdin?: string): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false
    const finish = (ok: boolean): void => { if (!done) { done = true; clearTimeout(timer); resolve(ok) } }
    let child: ReturnType<typeof spawn>
    try { child = spawn(helper, args, { stdio: ['pipe', 'ignore', 'ignore'] }) } catch { finish(false); return }
    const timer = setTimeout(() => { child.kill(); finish(false) }, HELPER_TIMEOUT_MS)
    child.on('error', () => finish(false))
    child.on('exit', (code) => finish(code === 0))
    child.stdin?.on('error', () => { /* 助手提前退出时的 EPIPE,结果看退出码 */ })
    child.stdin?.end(stdin ?? '')
  })
}

export function defaultDesktopWidgetDeps(): DesktopWidgetDeps {
  return {
    platform: process.platform,
    execPath: process.execPath,
    home: os.userInfo().homedir,
    readFile: (p) => { try { return fs.readFileSync(p, 'utf8') } catch { return null } },
    isDir: (p) => { try { return fs.statSync(p).isDirectory() } catch { return false } },
    writeFileAtomic,
    runHelper,
    log: (msg) => console.log(`[desktop-widget] ${msg}`),
  }
}

let chain: Promise<unknown> = Promise.resolve()

/** 写一份快照给系统桌面小组件。串行执行(后一次等前一次写完),不抛错,结果见返回值。 */
export function writeDesktopWidgetSnapshot(snap: unknown, deps: DesktopWidgetDeps = defaultDesktopWidgetDeps()): Promise<DesktopWidgetWriteResult> {
  const next = chain.then(() => writeOnce(snap, deps), () => writeOnce(snap, deps))
  chain = next.catch(() => {})
  return next
}

async function writeOnce(snap: unknown, deps: DesktopWidgetDeps): Promise<DesktopWidgetWriteResult> {
  if (deps.platform !== 'darwin') return { ok: false, reason: 'platform' }
  const paths = widgetBundlePaths(deps.execPath)
  const plist = deps.readFile(paths.infoPlist)
  const info = plist === null ? null : parseAppexInfo(plist)
  if (!info) return { ok: false, reason: 'not-bundled' } // dev / 单品 / 没 swiftc 打的包:没有扩展
  const clean = sanitizeSnapshot(snap)
  if (!clean) return { ok: false, reason: 'bad-snapshot' }
  const json = JSON.stringify(clean)
  let via: 'group' | 'container'
  if (await deps.runHelper(paths.helper, ['write', info.group], json)) {
    via = 'group'
  } else {
    const dir = path.join(deps.home, 'Library', 'Containers', info.extId, 'Data')
    if (!deps.isDir(dir)) {
      deps.log(`App Group 写不进,扩展容器还不存在(小组件没放上过桌面)→ 跳过:${dir}`)
      return { ok: false, reason: 'container-missing' }
    }
    try {
      deps.writeFileAtomic(path.join(dir, SNAPSHOT_FILE), json)
      via = 'container'
    } catch (error) {
      deps.log(`写扩展容器失败,旧快照保留:${(error as Error).message}`)
      return { ok: false, reason: 'write-failed' }
    }
  }
  if (!(await deps.runHelper(paths.helper, ['reload']))) deps.log('reloadAllTimelines 失败(小组件按自己的周期刷新)')
  return { ok: true, via }
}
