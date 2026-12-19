/**
 * macOS 系统桌面小组件(WidgetKit 扩展,打包见 build/widget-macos.cjs)的快照写入。
 *
 * 扩展读一个快照文件 widget-snapshot.json = {widgetId?, title?, lines, updatedAt},两处都读、取 updatedAt 新的那份:
 *  ① 包里的助手 forsion-widget-helper 写 App Group 容器(Developer ID 签名才写得进;主进程自己 mkdir 那里一律 EPERM);
 *  ② 主进程直接写扩展自身容器 ~/Library/Containers/<扩展 id>/Data/(ad-hoc 包只有这条;两条都写,
 *     免得某一次助手失败后扩展还认 group 里的旧快照,或 ad-hoc 助手写进了扩展读不到的 group)。
 *     那个目录要扩展先跑过一次(用户把小组件放上桌面)才存在;不存在就跳过,**不自己造**(造出来的不是系统认的容器)。
 *  写成一处即算成功,随后调助手 reloadAllTimelines。写失败不清旧快照(独占新建的临时文件 + 改名)。
 * 快照只留几行文字 + 标题 + 小组件 id + 时间,别的字段一律丢掉(这份文件在应用沙盒外、别的进程读得到)。
 * 纯逻辑与 IO 经 deps 注入,node 可测(desktopWidget.test.ts)。
 */
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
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
  | { ok: true; via: 'group' | 'container' | 'both' }
  | { ok: false; reason: 'platform' | 'not-bundled' | 'bad-snapshot' | 'container-missing' | 'write-failed' | 'superseded' }

export const SNAPSHOT_FILE = 'widget-snapshot.json'
const APPEX = 'ForsionWidget.appex'
const HELPER = 'forsion-widget-helper'
const MAX_LINES = 10
const MAX_LINE = 200
const MAX_TITLE = 80
const HELPER_TIMEOUT_MS = 5000
/** 主页卡 id 的形态(deep link 同口径):`plugin:<插件>/<卡>` 带一个斜杠,builtin:* / w_* 不带。 */
export const WIDGET_ID_RE = /^[A-Za-z0-9_:-]+(?:\/[A-Za-z0-9_:-]+)?$/

/** 按码点截断并丢掉落单的代理项:按 UTF-16 截会把 emoji 劈成半个,扩展的 JSON 解码器整份拒收。 */
function clean(s: string, max: number): string {
  const whole = s.slice(0, max * 4).replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
  return Array.from(whole.replace(/\s+/g, ' ').trim()).slice(0, max).join('')
}

/** 只收白名单字段;lines 里非字符串 / 空行丢掉,最多 10 行、每行 200 字。不是对象或没有 lines 数组 → null。 */
export function sanitizeSnapshot(raw: unknown, now: Date = new Date()): DesktopWidgetSnapshot | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  if (!Array.isArray(r.lines)) return null
  const lines = r.lines.slice(0, MAX_LINES * 4).filter((l): l is string => typeof l === 'string').map((l) => clean(l, MAX_LINE)).filter(Boolean).slice(0, MAX_LINES)
  const out: DesktopWidgetSnapshot = { lines, updatedAt: now.toISOString() }
  if (typeof r.title === 'string' && clean(r.title, MAX_TITLE)) out.title = clean(r.title, MAX_TITLE)
  // 扩展把它编码后拼进 forsion://widget/<id>,点按落到主页的 [data-home-id=id]
  if (typeof r.widgetId === 'string' && r.widgetId.length <= 128 && WIDGET_ID_RE.test(r.widgetId)) out.widgetId = r.widgetId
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

/** 扩展 Info.plist(build/widget-macos.cjs 写的 XML)里取扩展 id。没有 / 形态不对 → null。 */
export function parseAppexInfo(xml: string): { extId: string } | null {
  const extId = xml.match(/<key>CFBundleIdentifier<\/key>\s*<string>([^<]+)<\/string>/)?.[1]?.trim()
  if (!extId || !/^[A-Za-z0-9.-]+$/.test(extId)) return null
  return { extId }
}

export interface DesktopWidgetDeps {
  platform: NodeJS.Platform
  execPath: string
  /** 真实主目录(不跟 HOME):扩展容器在用户真主目录下。 */
  home: string
  readFile(p: string): string | null
  isDir(p: string): boolean
  /** 独占新建的临时文件 + 改名;失败要抛错且不动旧文件。 */
  writeFileAtomic(p: string, data: string): void
  /** 跑助手;退出码 0 = 成功。超时 / 起不来按失败(超时会等它真退出再回)。 */
  runHelper(helper: string, args: string[], stdin?: string): Promise<boolean>
  log(msg: string): void
}

export function writeFileAtomic(p: string, data: string): void {
  // 随机名 + 'wx':撞上已有的同名文件(哪怕是指向旧快照的链接)就失败,绝不先截断旧快照
  const tmp = path.join(path.dirname(p), `.${path.basename(p)}.${randomBytes(8).toString('hex')}.tmp`)
  try {
    fs.writeFileSync(tmp, data, { flag: 'wx', mode: 0o600 })
    fs.renameSync(tmp, p)
  } catch (error) {
    try { fs.unlinkSync(tmp) } catch { /* 临时文件本就没写成 */ }
    throw error
  }
}

function runHelper(helper: string, args: string[], stdin?: string): Promise<boolean> {
  return new Promise((resolve) => {
    let timer: NodeJS.Timeout | undefined
    let done = false
    const finish = (ok: boolean): void => { if (!done) { done = true; if (timer) clearTimeout(timer); resolve(ok) } }
    let child: ReturnType<typeof spawn>
    try { child = spawn(helper, args, { stdio: ['pipe', 'ignore', 'ignore'] }) } catch { finish(false); return }
    let timedOut = false
    timer = setTimeout(() => {
      // 超时:杀掉并等它真退出再回失败 —— 不让下一次写和还没死的这次并行
      timedOut = true
      child.kill('SIGKILL')
    }, HELPER_TIMEOUT_MS)
    child.on('error', () => finish(false))
    child.on('exit', (code) => finish(!timedOut && code === 0))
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

// 只留最新:正在写时又来的请求只保留最后一份,前面没轮上的直接作废(报 superseded),不排长队。
let running: Promise<void> | null = null
let pending: { snap: unknown; deps: DesktopWidgetDeps; settle: Array<(r: DesktopWidgetWriteResult) => void> } | null = null

/** 写一份快照给系统桌面小组件。同一时刻只跑一次,积压的只写最新那份;不抛错,结果见返回值。 */
export function writeDesktopWidgetSnapshot(snap: unknown, deps: DesktopWidgetDeps = defaultDesktopWidgetDeps()): Promise<DesktopWidgetWriteResult> {
  return new Promise((resolve) => {
    if (pending) for (const s of pending.settle.splice(0)) s({ ok: false, reason: 'superseded' })
    pending = { snap, deps, settle: [resolve] }
    if (!running) running = drain()
  })
}

/** 清掉桌面上的内容(清数据 / 换账号):写一份空快照,扩展显示「打开 Forsion 后更新」。 */
export function clearDesktopWidgetSnapshot(deps?: DesktopWidgetDeps): Promise<DesktopWidgetWriteResult> {
  return writeDesktopWidgetSnapshot({ lines: [] }, deps)
}

async function drain(): Promise<void> {
  while (pending) {
    const job = pending
    pending = null
    let result: DesktopWidgetWriteResult
    try { result = await writeOnce(job.snap, job.deps) } catch (error) {
      job.deps.log(`写快照异常:${(error as Error).message}`)
      result = { ok: false, reason: 'write-failed' }
    }
    for (const s of job.settle) s(result)
  }
  running = null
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
  // 助手自己从扩展 Info.plist 认 group,不收调用方给的
  const group = await deps.runHelper(paths.helper, ['write'], json)
  let container = false
  const dir = path.join(deps.home, 'Library', 'Containers', info.extId, 'Data')
  if (deps.isDir(dir)) {
    try {
      deps.writeFileAtomic(path.join(dir, SNAPSHOT_FILE), json)
      container = true
    } catch (error) {
      deps.log(`写扩展容器失败,旧快照保留:${(error as Error).message}`)
    }
  } else if (!group) {
    deps.log(`App Group 写不进,扩展容器还不存在(小组件没放上过桌面)→ 跳过:${dir}`)
    return { ok: false, reason: 'container-missing' }
  }
  if (!group && !container) return { ok: false, reason: 'write-failed' }
  if (!(await deps.runHelper(paths.helper, ['reload']))) deps.log('reloadAllTimelines 失败(小组件按自己的周期刷新)')
  return { ok: true, via: group && container ? 'both' : group ? 'group' : 'container' }
}
