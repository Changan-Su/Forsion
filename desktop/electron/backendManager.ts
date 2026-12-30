/**
 * 内置 tangu-server 托管(方案 B):spawn `node dist/standalone/main.js` 子进程。
 *   - 空闲端口探测(listen(0))+ 失败重试
 *   - token:本地端点鉴权与云端凭据**分离**(设备能力 MCP 方案 §6.2-9,契约 C2):
 *     TANGU_LOCAL_TOKEN = 每次 App 启动随机生成的本机引擎令牌(渲染层 / unitWeb / MCP 桥都用它);
 *     TANGU_TOKEN = forsion_token,只用于引擎调云端(未登录则不传,引擎自己回退 auth.json);
 *     TANGU_REMOTE_MARK_SECRET = 远端来源标记密钥(unitWeb 盖 x-forsion-remote-mark,引擎验,契约 C1)。
 *     三者都走 env,不上进程列表。
 *   - /health 轮询就绪(每 300ms 一次,上限 HEALTH_TIMEOUT_MS)
 *   - stdout/stderr 环形缓冲 200 行(设置页可查看)
 *   - 意外退出指数退避自动重启(≤3 次),计划内关闭先给引擎 5s 落盘再强杀
 *   - 停引擎前先把「为什么停」原子写进 <TANGU_HOME>/shutdown-intent.json(中断任务续跑方案 B,contracts/shutdownIntent.ts):
 *     引擎收到关停请求时读它,把在途任务记成 interrupted(<原因>);意外退出不写(引擎下次启动推定 crash)。
 * dev:包根 dist/ 缺失 → 报错引导先 `npm run build`(回落 external 模式)。
 * 打包:extraResources 的 resources/tangu-server/(dist + node_modules 同级,Node 解析自然命中)。
 *   打包版不直接跑 standalone 入口,而是经引擎自己的启动器 dist/boot/launch.js:它决定跑安装包自带的 dist,
 *   还是 npm 热更新下来的那份(engineUpdates.ts);热更新的那份起不来时,这里把它停用并退回自带的。
 */
import { app } from 'electron'
import { spawn, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:net'
import { existsSync, readFileSync, realpathSync, statSync, writeFileSync, mkdirSync, chmodSync, renameSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, dirname } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import { forsionHomeDir, tanguDataDir, defaultWorkspaceDir, isDevMode } from './forsionHome'
import { loadTanguCreds } from './forsionAuth'
import { clipSourceDir } from './clipExtension'
import { amadeusConfigPath } from './amadeus/settings'
import { COMPUTER_HISTORY_DESKTOP_CONFIG_ENV, COMPUTER_HISTORY_DESKTOP_CONFIG_FILE } from '../shared/computerHistory'
import { REMOTE_LOCK_FILE, REMOTE_LOCK_FILE_ENV } from '../shared/remoteSafety' // P1-K2
import { composeEnginePath, pathKeyOf, withBundledGit } from './envPath'
import type { ShootClaim } from '../../tangu-agent/src/contracts/shootPermit'
import { signShootPermit } from './shootPermit'
import { SHUTDOWN_INTENT_FILE, type ShutdownIntentReason } from '../../tangu-agent/src/contracts/shutdownIntent'
import { accountSyncAllowed, isFolderUnit } from './hostRole'
import { FOLDER_UNIT_PATH_ENV } from './localUnits'
import { pathRelation } from './pathOverlap'

/**
 * How long a live engine process may take to answer /health before it is killed and started over on another port.
 * It must stay above the engine's own 30s limit for one MCP connection plus a slow module load: killing an engine that
 * is still starting throws its progress away, and on a busy machine every retry fails the same way. A process that
 * exits early (port taken, bad config) is noticed at once and does not wait for this.
 */
export const HEALTH_TIMEOUT_MS = 60_000

export type BackendState = 'stopped' | 'starting' | 'ready' | 'crashed'

/** 停引擎的原因(写进 shutdown-intent.json,引擎据此把在途任务记成 interrupted(<原因>))。意外退出没有原因、不写。
 *  engine_stop = 明说「这次停了别续」(只清桌面设置、保留引擎数据:续跑开关随设置一起没了,不能按缺省开去续)。
 *  契约 ShutdownIntentReason 由引擎那半补上 engine_stop;补上之前这里本地并一下,补上后这个并集就是原样。 */
export type EngineStopReason = ShutdownIntentReason | 'engine_stop'

/**
 * 把「为什么停」原子写进 `<dir>/shutdown-intent.json`(先写临时文件再 rename):引擎收到关停请求时同步读一次,
 * 来不及关停时下次启动按 pid 对上它。必须在请求关停**之前**同步落盘。
 * 写不进(磁盘满 / 只读)只记日志:没有意图 = 引擎按 engine_stop / crash 算,不当成计划内,不影响停引擎本身。
 */
export function writeShutdownIntent(dir: string, reason: EngineStopReason, pid: number, now = Date.now()): boolean {
  const file = join(dir, SHUTDOWN_INTENT_FILE)
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  try {
    mkdirSync(dir, { recursive: true })
    writeFileSync(tmp, JSON.stringify({ reason, pid, at: now }), 'utf8')
    renameSync(tmp, file)
    return true
  } catch (e) {
    try { rmSync(tmp, { force: true }) } catch { /* ignore */ }
    console.warn('[tangu-desktop] shutdown intent not written:', (e as Error)?.message || e)
    return false
  }
}

export interface EngineOverlayControl {
  /** 下一次拉起引擎,启动器会挑中的热更新版本;没有合格的 = null。 */
  active(): string | null
  /** 把一个版本记成坏的:启动器从此跳过它,更新器不再下它。 */
  demote(version: string, reason: string): void
}

export interface ManagedBackendSettings {
  cloudUrl: string
  requireSavedProviders?: boolean
  modelId?: string
  sandbox: 'auto' | 'docker' | 'none'
  browserEnabled?: boolean
  browserEngine?: 'auto' | 'chrome' | 'lightpanda'
  browserSearchEngine?: 'duckduckgo' | 'bing' | 'google' | 'baidu'
  browserAllowPrivateUrls?: boolean
  browserCommandTimeoutMs?: number
  /** Forsion/Tangu 默认工作区目录(~/Tangu 或用户自定义);注入后端作微信远程会话的 cwd。 */
  defaultWorkspaceDir?: string
  /** Python 来源:bundled=内置解释器(默认,免装/与用户 python 隔离);system=用系统 PATH 里的 python。 */
  pythonMode?: 'bundled' | 'system'
  /** 网络镜像:china=中国大陆镜像源(pip/npm/git 走清华/npmmirror/gitclone);default=直连。 */
  mirror?: 'default' | 'china'
}

/** 内置 Python 目录:打包=resources/python;dev=desktop/build/python(手动 `npm run fetch-python` 后才有)。 */
function bundledPythonDir(): string | null {
  const dir = app.isPackaged
    ? join(process.resourcesPath, 'python')
    : join(__dirname, '..', '..', 'build', 'python')
  return existsSync(dir) ? dir : null
}

/** 内置 Python 的 PATH 前置目录 + 解释器绝对路径;缺失内置 → null(回落系统 Python)。 */
export function resolveBundledPython(): { pathDirs: string[]; pythonBin: string } | null {
  const dir = bundledPythonDir()
  if (!dir) return null
  if (process.platform === 'win32') {
    const bin = join(dir, 'python.exe')
    return existsSync(bin) ? { pathDirs: [dir, join(dir, 'Scripts')], pythonBin: bin } : null
  }
  const bin = join(dir, 'bin', 'python3')
  return existsSync(bin) ? { pathDirs: [join(dir, 'bin')], pythonBin: bin } : null
}

/** 内置 Python 解释器绝对路径(供环境检测/设置显示);无内置 → null。 */
export function bundledPythonBin(): string | null {
  return resolveBundledPython()?.pythonBin ?? null
}

/** 内置 Node 目录:打包=resources/node;dev=desktop/build/node(手动 `npm run fetch-node` 后才有)。 */
function bundledNodeDir(): string | null {
  const dir = app.isPackaged
    ? join(process.resourcesPath, 'node')
    : join(__dirname, '..', '..', 'build', 'node')
  return existsSync(dir) ? dir : null
}

/** 内置 Node 的 PATH 目录 + node/npm 绝对路径;缺失内置 → null(回落系统 Node)。
 *  Windows 官方 zip 是平铺(node.exe / npm.cmd 都在根),类 Unix 在 bin/。 */
export function resolveBundledNode(): { pathDirs: string[]; nodeBin: string; npmBin: string } | null {
  const dir = bundledNodeDir()
  if (!dir) return null
  if (process.platform === 'win32') {
    const bin = join(dir, 'node.exe')
    return existsSync(bin) ? { pathDirs: [dir], nodeBin: bin, npmBin: join(dir, 'npm.cmd') } : null
  }
  const bin = join(dir, 'bin', 'node')
  return existsSync(bin) ? { pathDirs: [join(dir, 'bin')], nodeBin: bin, npmBin: join(dir, 'bin', 'npm') } : null
}

/** 内置 git(build/fetch-git.cjs):打包=resources/git;dev=desktop/build/git(`npm run fetch-git` 后才有)。
 *  Windows=MinGit 的 cmd/git.exe;mac=包装脚本 bin/git(exec path 只在包装里设)。Linux 不捆 → null。
 *  挂 PATH 的规则见 envPath.ts withBundledGit(只兜底;mac 仅在没有真 git 时前置)。 */
export function resolveBundledGit(): { pathDirs: string[]; gitBin: string } | null {
  const dir = app.isPackaged ? join(process.resourcesPath, 'git') : join(__dirname, '..', '..', 'build', 'git')
  const binDir = join(dir, process.platform === 'win32' ? 'cmd' : 'bin')
  const bin = join(binDir, process.platform === 'win32' ? 'git.exe' : 'git')
  return existsSync(bin) ? { pathDirs: [binDir], gitBin: bin } : null
}

/** 内置 bash(Windows 才有,build/fetch-git.cjs 在 MinGit 里放的 usr/bin/bash.exe):引擎 run_bash 用它跑命令,
 *  缺了(老包 / 捆包失败)引擎回落 cmd.exe(tangu-agent tools/hostShell.ts)。 */
export function resolveBundledBash(): string | null {
  if (process.platform !== 'win32') return null
  const dir = app.isPackaged ? join(process.resourcesPath, 'git') : join(__dirname, '..', '..', 'build', 'git')
  const bin = join(dir, 'usr', 'bin', 'bash.exe')
  return existsSync(bin) ? bin : null
}

/** 随包 LibreOffice 转换引擎(build/fetch-office.cjs)的入口模块;打包=resources/office,
 *  dev=desktop/build/office(`npm run fetch-office` 后才有)。布局与 fetch-office.cjs 的 kitEntry 一致。 */
export function resolveOfficeKit(): string | null {
  const root = app.isPackaged ? join(process.resourcesPath, 'office') : join(__dirname, '..', '..', 'build', 'office')
  const entry = join(root, 'node_modules', '@deepseek-ai', 'libreoffice-kit', 'lib', 'index.js')
  return existsSync(entry) ? entry : null
}

/** Rust image worker: packaged under the engine root, development builds next to tangu-agent. */
export function resolveBundledImageWorker(): string | null {
  const name = process.platform === 'win32' ? 'forsion-image-worker.exe' : 'forsion-image-worker'
  const roots = app.isPackaged
    ? [join(process.resourcesPath, 'tangu-server')]
    : [join(__dirname, '..', '..', '..', 'tangu-agent'), join(__dirname, '..', '..', 'tangu-agent')]
  for (const root of roots) {
    const binary = join(root, 'native', 'image-worker', 'target', 'release', name)
    if (existsSync(binary)) return binary
  }
  return null
}

export interface BackendStatus {
  state: BackendState
  url: string | null
  pid: number | null
  lastError: string | null
  /** dev 专用:dist 入口在子进程启动后被重建(tsc 重跑)→ 跑的是旧代码,提示重启。 */
  staleDist: boolean
}

/**
 * 通道回复 / TUI 的界面语言:Finder 启动的桌面没有 LANG,引擎继承空 env 只能猜 → 按系统界面语言注入 TANGU_LANG。
 * 引擎按 TANGU_LANG → LC_ALL → LC_MESSAGES → LANG 取**第一个可用值**(tui/i18n.detectZh、channels/messages.resolveChannelLocale),
 * 空 / C / POSIX / C.* 视为未设置。只有四个都不可用才注入:TANGU_LANG 排在最前,用户 shell 里设了 LANG=en_US 而系统界面是中文时,
 * 注入的 zh 会把用户的英文盖掉(Codex 评审 09-25)。「可用」口径必须与引擎那两处一致。
 */
/** 老版本种在默认笔记库根上的 Calendar.db 交给引擎镜像的条件:家目录和工作区**同进同退** —— 要么都是默认那台的、要么都被挪走了
 *  (台架的临时目录、文件夹 Unit 的 <文件夹>/home + <文件夹>/Forsion)。一边真一边假就会把台架的日历合进真的 human/ 和账号云端,
 *  或者反过来。比的是实际生效的目录,不看环境变量(安装版的工作区不认 FORSION_WORKSPACE_DIR,但文件夹 Unit 的认)。 */
export function defaultCalendarFor(o: { home: string; workspace: string; machineHome: string; machineWorkspace: string; real?: (p: string) => string }): string | null {
  const real = o.real ?? ((p: string): string => { try { return realpathSync(p) } catch { return p } })
  const ownHome = real(o.home) === real(o.machineHome)
  const ownWorkspace = real(o.workspace) === real(o.machineWorkspace)
  return ownHome === ownWorkspace ? join(o.workspace, 'Amadeus', 'Calendar.db') : null
}

/**
 * 按这一份的身份补的引擎环境变量(folderDir = 文件夹 Unit 的文件夹;默认那台 / 插件沙箱 = null):
 *  · 文件夹 Unit 不开 Forsion Clip / 浏览器扩展桥(47654 / 47655 是默认那台的);
 *  · 指向文件的几个变量(日历镜像、令牌文件、数据库、笔记库……)必须落在本文件夹里,不在就丢掉(空串 = 关,照留),
 *    日历随后由宿主按这一份重新算;
 *  · 不参加账号同步的那份(hostRole.accountSyncAllowed 为 false)设 FORSION_ACCOUNT_SYNC=off。引擎读自己的 .env 时不覆盖已有变量,盖不掉它。
 */
export function engineRoleEnv(env: NodeJS.ProcessEnv, folderDir: string | null, accountSync: boolean): void {
  if (!accountSync) env.FORSION_ACCOUNT_SYNC = 'off'
  if (folderDir === null) return
  env.TANGU_BROWSER_EXTENSION = '0'
  for (const k of FOLDER_UNIT_PATH_ENV) {
    const v = env[k]
    if (v && pathRelation(v, folderDir) !== 'inside') delete env[k]
  }
}

export function injectEngineLang(env: NodeJS.ProcessEnv, appLocale: string): void {
  const usable = (v: string | undefined): boolean => {
    const s = (v || '').trim()
    return !!s && s !== 'C' && s !== 'POSIX' && !s.startsWith('C.')
  }
  if (['TANGU_LANG', 'LC_ALL', 'LC_MESSAGES', 'LANG'].some((k) => usable(env[k]))) return
  env.TANGU_LANG = /^zh/i.test(appLocale) ? 'zh' : 'en'
}

// 500 行:导出会话日志会整份带走这段缓冲;200 行在微信/TG 轮询报错刷屏时只够几分钟。查看器是一次性取回的 <pre>,没有持续开销。
const LOG_CAP = 500

export class BackendManager {
  private child: ChildProcess | null = null
  private state: BackendState = 'stopped'
  private port = 0
  private lastError: string | null = null
  private logs: string[] = []
  private restartCount = 0
  private readyAt = 0
  private stopping = false
  private restartTimer: ReturnType<typeof setTimeout> | null = null
  /** 拉起链的代号:stop() 一律 +1,拉起链每个 await 之后核对,不一致就放弃 —— 被作废的链绝不再 spawn。 */
  private gen = 0
  /** 正在收尾的子进程(stop() 已摘下 this.child、还没退干净)。每个 stop() 都等它:后来的 stop/start 不能越过。 */
  private retiring: Promise<unknown> = Promise.resolve()
  private settings: ManagedBackendSettings | null = null
  private listeners = new Set<(st: BackendStatus) => void>()
  private spawnedEntry: string | null = null
  private spawnedAt = 0
  /** 引擎热更新的两个动作,由 main 注入(判定的实现在引擎包里,这里不直接碰):下一次拉起会用哪一版、把某一版停用。 */
  private overlay: EngineOverlayControl | null = null
  /** 这次拉起用的热更新版本;跑的是自带引擎 = null。 */
  private overlayVersion: string | null = null
  /** 当前这一版热更新就绪之后意外退出的次数。 */
  private overlayExits = 0
  /** 最近一次就绪时引擎在 /health 里报的版本号;没报 = null。 */
  private healthVersion: string | null = null
  private healthHostShutdown = false
  private healthProviderReload = false
  /** Overridden in tests only. */
  healthTimeoutMs = HEALTH_TIMEOUT_MS
  /** 本机引擎令牌(TANGU_LOCAL_TOKEN):每个 App 进程(= 每次启动)一枚,引擎重启沿用 —— 渲染层缓存的
   *  cfg.token 跨 ensureBackend 重启照样有效。与 forsion_token 无关,auth.json 续期 / 换号都不动它。 */
  private readonly localEngineToken = randomBytes(32).toString('hex')
  /** 远端来源标记密钥(TANGU_REMOTE_MARK_SECRET):同样每次启动一枚,只在主进程与引擎之间。 */
  private readonly remoteMark = randomBytes(32).toString('hex')
  /** 开拍凭证的钥匙(tangu-agent/src/contracts/shootPermit.ts)。每次拉起引擎换一把,同样只经 stdin 交。 */
  private shootKey: Buffer | null = null
  /** 电脑历史数据钥匙(hex)。经 stdin 私有通道交给引擎:每次拉起时发一次,钥匙后到(引导里才打开电脑历史)就当场补发 ——
   *  不走 env(要换就得重起引擎,会断掉在跑的会话;env 还会出现在 ps 里),不走 HTTP(本机令牌渲染层 / 设备页反代也有)。 */
  private computerHistoryKeyHex: string | null = null
  /** 「重启后自动接着做未完成的任务」的内存镜像(真源 = config.autoResumeInterrupted,缺省开)。每次拉起时读它 ——
   *  包括意外退出后的自动重启 —— 写进 TANGU_AUTO_RESUME;引擎只在启动时读,所以拨开关不用重启引擎(下次启动就按新值)。 */
  private autoResume = true

  setAutoResume(on: boolean): void {
    this.autoResume = on
  }

  /** 内置 skills.sh 来源开着 = 引擎可以把收录技能列给 Tangu(TANGU_MARKET_COLLECTED)。引擎只在启动时读;
   *  缺省关:没告诉引擎就不列 —— 老外壳里热更上来的新引擎同理,老外壳的卡片安装认不了 src_ 编号。 */
  private marketCollected = false

  setMarketCollected(on: boolean): void {
    this.marketCollected = on
  }

  /** 钥匙就绪:记下(之后每次拉起都带上),引擎在跑就当场发。 */
  setComputerHistoryKey(hex: string): void {
    if (hex === this.computerHistoryKeyHex) return
    this.computerHistoryKeyHex = hex
    if (this.child) this.sendHostMessage(this.child, { computerHistoryKey: hex })
  }

  /** 主进程 → 引擎的私有通道(引擎侧 tangu-agent/src/core/hostChannel.ts):一行一条 JSON。写不进(引擎刚退)就算了,
   *  下次拉起会重发。 */
  private sendHostMessage(child: ChildProcess, msg: Record<string, unknown>): boolean {
    const stdin = child.stdin
    if (!stdin || stdin.destroyed || !stdin.writable) return false
    try {
      stdin.write(`${JSON.stringify(msg)}\n`)
      return true
    } catch { return false }
  }

  /** A successful pipe write does not mean the engine installed the new table. */
  async reloadProviders(): Promise<boolean> {
    const child = this.child
    const output = child?.stdout
    if (!child || !output || !this.healthProviderReload || this.state !== 'ready') return false
    const id = randomBytes(16).toString('hex')
    const prefix = `\nTANGU_PROVIDERS ${id} `
    return new Promise<boolean>((resolve) => {
      let tail = ''
      const finish = (ok: boolean) => {
        clearTimeout(timer)
        output.off('data', read)
        child.off('exit', fail)
        child.stdin?.off('error', fail)
        resolve(ok)
      }
      const fail = () => finish(false)
      const read = (chunk: Buffer) => {
        const text = tail + String(chunk)
        if (text.includes(prefix + 'ok\n')) finish(true)
        else if (text.includes(prefix + 'failed\n')) fail()
        else tail = text.slice(-(prefix.length + 'failed'.length))
      }
      const timer = setTimeout(fail, 2000)
      output.on('data', read)
      child.once('exit', fail)
      child.stdin?.once('error', fail)
      if (!this.sendHostMessage(child, { reloadProviders: id })) fail()
    })
  }

  onStatus(cb: (st: BackendStatus) => void): () => void {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }

  private exitListeners = new Set<(exit: { code: number | null; signal: string | null; uptimeMs: number }) => void>()
  /** 引擎进程**意外**退出(不是 stop() 收尾)时回调一次,带退出码 / 信号与这条进程活了多久。遥测的 engine crash 用(telemetryHost.ts)。
   *  onStatus 替不了它:就绪后崩溃先报 starting(排重启),连续失败三次才到 crashed。 */
  onUnexpectedExit(cb: (exit: { code: number | null; signal: string | null; uptimeMs: number }) => void): () => void {
    this.exitListeners.add(cb)
    return () => this.exitListeners.delete(cb)
  }

  /** 正在跑的引擎自己在 /health 里报的版本号(还没就绪过 / 没报 = null)。 */
  engineVersion(): string | null {
    return this.healthVersion
  }

  /** dev:dist 入口 mtime 晚于子进程启动 → 包根重新 build 过,跑的是旧代码。 */
  private isDistStale(): boolean {
    if (app.isPackaged || !this.spawnedEntry || this.state !== 'ready') return false
    try {
      return statSync(this.spawnedEntry).mtimeMs > this.spawnedAt
    } catch {
      return false
    }
  }

  getStatus(): BackendStatus {
    return {
      state: this.state,
      url: this.state === 'ready' ? `http://127.0.0.1:${this.port}` : null,
      pid: this.child?.pid ?? null,
      lastError: this.lastError,
      staleDist: this.isDistStale(),
    }
  }

  /** Identity of this managed child, independent of pid/port reuse. */
  readyProcess(): object | null { return this.state === 'ready' ? this.child : null }

  /** 桌面 ↔ 托管引擎的本机令牌(= spawn 时的 TANGU_LOCAL_TOKEN):渲染层 cfg.token、unitWeb 的 /engine 反代、
   *  MCP 桥、主进程自己打引擎,全都用它。
   *
   *  它**不是** forsion_token,也不随 auth.json 变:以前两者是同一枚,于是 24h 滑动续期改写 auth.json 后
   *  (refreshAuthSliding 刻意不重启引擎),每请求现取的 /engine 反代把新串发给只认旧快照的引擎 →
   *  设备页 `/engine/agent/*` 整片 401(2026-09-03 实测)。本机令牌与云端凭据分离后,这一类「快照漂移」
   *  从结构上不存在了;顺带 forsion_token 不再下发渲染层、不再是本机端点的钥匙。 */
  getToken(): string {
    return this.localEngineToken
  }

  /** unitWeb 盖 x-forsion-remote-mark 用的密钥(与 spawn 时的 TANGU_REMOTE_MARK_SECRET 同一枚)。 */
  remoteMarkSecret(): string {
    return this.remoteMark
  }

  /** 签一张开拍凭证。托管引擎没在跑 = null。签出来的不能经普通 IPC 或 HTTP 回包给出去。 */
  signShoot(claim: ShootClaim): string | null {
    return this.state === 'ready' && this.shootKey ? signShootPermit(this.shootKey, claim) : null
  }

  /** 实时 forsion_token(~/.forsion/auth.json,登录态唯一真源);未登录 = null。只用于引擎调云端(TANGU_TOKEN)。 */
  private cloudToken(): string | null {
    return loadTanguCreds()?.token || null
  }

  /** 外部 agent 接 Forsion MCP 端点的稳定本地密钥(设置「高级」开关开启时才被接受)。持久化到
   *  ~/.forsion/desktop-local-token,随机生成一次、chmod 600;不随云登录轮换,也不是引擎令牌。 */
  private cachedLocalToken: string | null = null
  private localToken(): string {
    if (this.cachedLocalToken) return this.cachedLocalToken
    const f = join(forsionHomeDir(), 'desktop-local-token')
    try {
      const v = readFileSync(f, 'utf8').trim()
      if (v) { this.cachedLocalToken = v; return v }
    } catch { /* 不存在 → 生成 */ }
    const tok = randomUUID()
    try { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, tok, 'utf8'); chmodSync(f, 0o600) } catch { /* best-effort */ }
    this.cachedLocalToken = tok
    return tok
  }

  /** Claude→MCP 端点守门用的稳定本地密钥(不随云登录轮换,也不把云 token 递给外部 agent)。见 electron/mcpServer.ts。 */
  localSecret(): string {
    return this.localToken()
  }

  getLogs(): string[] {
    return [...this.logs]
  }

  /** standalone 入口路径:dev=包根 dist,打包=resources/tangu-server/dist。 */
  static resolveEntry(): string | null {
    const candidates = app.isPackaged
      ? [join(process.resourcesPath, 'tangu-server', 'dist', 'standalone', 'main.js')]
      : [join(__dirname, '..', '..', '..', 'tangu-agent', 'dist', 'standalone', 'main.js')]
    for (const p of candidates) if (existsSync(p)) return p
    return null
  }

  /** 安装包里那份引擎(打包 = resources/tangu-server;dev = 仓里的 tangu-agent)的包根。 */
  static engineRoot(): string | null {
    const entry = BackendManager.resolveEntry()
    return entry ? dirname(dirname(dirname(entry))) : null // …/dist/standalone/main.js
  }

  /** 安装包自带的引擎版本号;读不到 = null。 */
  static bundledEngineVersion(): string | null {
    const root = BackendManager.engineRoot()
    try { return root ? String(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version) : null } catch { return null }
  }

  /** 拉起引擎的脚本与它前面的参数:打包版经启动器(由它在自带的与热更新下来的之间挑),dev 直接跑包根 dist。 */
  static resolveLaunch(): string[] | null {
    const entry = BackendManager.resolveEntry()
    if (!entry) return null
    if (!app.isPackaged) return [entry]
    const launcher = join(dirname(dirname(entry)), 'boot', 'launch.js')
    return existsSync(launcher) ? [launcher, 'standalone'] : [entry]
  }

  setEngineOverlay(control: EngineOverlayControl | null): void {
    this.overlay = control
  }

  /** 正在跑(或最近一次拉起)的引擎是哪一版热更新;自带引擎 = null。 */
  engineOverlayVersion(): string | null {
    return this.overlayVersion
  }

  /** 热更新的那一版起不来:停用它,调用方随后重新拉起(启动器会退到下一份合格的,没有就是自带的)。 */
  private demoteOverlay(reason: string): boolean {
    const version = this.overlayVersion
    if (!version || !this.overlay) return false
    try {
      this.overlay.demote(version, reason)
      // 坏版本记录写不进去(磁盘满、只读)时启动器下次还会挑中它:那就不算停用成功,走原有的有限次失败路径,
      // 否则「停用 → 重新拉起 → 又挑中它」会无限转下去。
      if (this.overlay.active() === version) return false
    } catch { return false }
    this.overlayVersion = null
    this.overlayExits = 0
    this.pushLog(`[manager] engine update ${version} disabled, falling back: ${reason}`)
    return true
  }

  /** 恒先停再起:正在跑的引擎按 reason 记下「为什么停」(见 stop)。 */
  async start(settings: ManagedBackendSettings, reason?: EngineStopReason): Promise<BackendStatus> {
    const stopped = this.stop(reason)
    const gen = this.gen // stop() 同步 +1 之后取;同一 tick 里紧跟的 stop() 会再 +1,作废本次拉起
    await stopped
    if (gen !== this.gen) return this.getStatus()
    this.settings = settings
    this.stopping = false
    this.restartCount = 0
    await this.spawnOnce(gen)
    return this.getStatus()
  }

  private async spawnOnce(gen: number): Promise<void> {
    const entry = BackendManager.resolveEntry()
    const launch = BackendManager.resolveLaunch()
    if (!entry || !launch) {
      this.setState('crashed', '找不到 tangu-server(dev 下请先在包根执行 npm run build)')
      return
    }
    const s = this.settings!
    this.setState('starting', null)
    for (let attempt = 0; attempt < 3; attempt++) {
      this.port = await freePort()
      if (gen !== this.gen) return
      // 经启动器拉起时记下它会挑中哪一版(同一个判定函数),起不来好知道该停用谁。每次尝试都重取:更新器可能在两次尝试之间
      // 落位了新版(首次启动的预取超时后还在后台下),只在开头取一次会把新版的失败记成自带那份的,停用不了它。
      let selected: string | null = null
      try { selected = launch.length > 1 ? this.overlay?.active() ?? null : null } catch { /* 当作没有 */ }
      if (selected !== this.overlayVersion) this.overlayExits = 0 // 意外退出的次数是按版本记的
      this.overlayVersion = selected
      const args = [
        ...launch,
        '--port', String(this.port),
        '--host', '127.0.0.1',
        // 与 TUI/standalone 同指引擎数据目录 tangu/state.db(~/.tangu 软链也指 tangu/),
        // SQLite WAL 多进程共享 → 桌面与 TUI 会话互通。
        '--data-dir', join(tanguDataDir(), 'state.db'),
        '--sandbox', s.sandbox,
      ]
      if (s.cloudUrl) args.push('--cloud-url', s.cloudUrl)
      if (s.modelId) args.push('--model', s.modelId)

      // better-sqlite3 是原生模块,ABI 必须匹配运行时:
      //  - 打包:无系统 Node 保证 → 用 Electron(process.execPath)+ELECTRON_RUN_AS_NODE 跑,
      //    bundled better-sqlite3 已由 build/afterPack.cjs 为 Electron ABI 重建。
      //  - dev:终端必有系统 Node → 直接用系统 node(匹配 ../node_modules 的系统 ABI 预编译
      //    二进制),省去 dev 也要 electron-rebuild。TANGU_NODE_BIN 可覆盖 node 路径。
      const useSystemNode = !app.isPackaged
      const cmd = useSystemNode ? (process.env.TANGU_NODE_BIN || 'node') : process.execPath
      const env: NodeJS.ProcessEnv = { ...process.env }
      if (!useSystemNode) env.ELECTRON_RUN_AS_NODE = '1'
      else delete env.ELECTRON_RUN_AS_NODE
      // 凭证走 env,不出现在 ps 输出(契约 C1 / C2)。本机令牌恒非空 → 引擎 validate 通过、未登录也能独立启动
      // (BYOK / 订阅可用)。TANGU_TOKEN 只给云端调用:未登录就显式传空串 —— 既压住 dev shell 继承来的同名变量,
      // 也压住引擎 config.ts 对 config.json 残留 cloud.token 的回退(`env ?? cloud.token`,空串不回退;Codex 评审 P2)。
      env.FORSION_DESKTOP_SERVICE_ROUTES = join(app.getPath('userData'), 'cloud-service-routes.json')
      env.TANGU_HOME = tanguDataDir() // 三重保险之③:软链被删也不分脑(引擎私有数据在 tangu/ 子目录;auth/config/activity 引擎经 forsionSharedDir 落父目录=共享域)
      env.TANGU_LOCAL_TOKEN = this.localEngineToken
      env.TANGU_REMOTE_MARK_SECRET = this.remoteMark
      // stdin 是主进程独占的私有通道(电脑历史和开拍凭证的钥匙,见 sendHostMessage);引擎读完这个开关就从自己的 env 删掉
      env.FORSION_HOST_STDIN = '1'
      if (s.requireSavedProviders) env.FORSION_REQUIRE_SAVED_PROVIDERS = '1'
      else delete env.FORSION_REQUIRE_SAVED_PROVIDERS
      const cloudToken = this.cloudToken()
      env.TANGU_TOKEN = cloudToken ?? ''
      // 渲染层直接起的 run 会在请求体自报 desktop/<版本>;微信/TG/QQ 则由引擎后台起 run,
      // 没有这个请求方。宿主在 spawn 时把同一个真实 App 版本交给引擎,供通道 run 写入 input.client;
      // 源通道仍单独保留在 input.source.channel,不拿 wechat/telegram/qq 污染「端×版本」维度。
      env.TANGU_HOST_CLIENT = `desktop/${app.getVersion()}`
      // 中断任务续跑方案 B:引擎启动时读一次,'0' = 被打断的任务不自动接着做(只给「继续生成」)
      env.TANGU_AUTO_RESUME = this.autoResume ? '1' : '0'
      env.TANGU_MARKET_COLLECTED = this.marketCollected ? '1' : '0'
      // 通道回复 / TUI 的界面语言:用户 env 里没有任何可用的语言变量才按系统界面语言注入(见 injectEngineLang)
      injectEngineLang(env, app.getLocale?.() || '')
      env.TANGU_BROWSER_ENABLED = s.browserEnabled === false ? '0' : '1'
      env.TANGU_BROWSER_ENGINE = s.browserEngine || 'auto'
      env.TANGU_BROWSER_SEARCH_ENGINE = s.browserSearchEngine || 'duckduckgo'
      env.TANGU_BROWSER_ALLOW_PRIVATE_URLS = s.browserAllowPrivateUrls ? '1' : '0'
      env.TANGU_BROWSER_COMMAND_TIMEOUT_MS = String(s.browserCommandTimeoutMs || 30000)
      // Tangu for Chrome 扩展桥的端口:dev 与正式版各用一个,两个同时开着也不抢(连接码按各自家目录分开存)
      // dev 认外面给的端口(台架:隔离实例不和开着的 dev 引擎抢 47655)
      env.TANGU_BROWSER_EXTENSION_PORT = app.isPackaged ? '47654' : (process.env.TANGU_BROWSER_EXTENSION_PORT || '47655')
      // 扩展本体是 Forsion Clip(npm @forsion/clip):安装包里在 tangu-server/browser-extension(引擎自己找得到),dev 指到依赖里那份
      if (!app.isPackaged) env.TANGU_BROWSER_EXTENSION_DIR = clipSourceDir()
      // Installed desktop builds ship a platform-matched Rust image worker. Keep
      // explicit operator overrides intact, and leave the engine's TypeScript
      // fallback in charge when the binary is absent or fails at runtime.
      const imageWorker = resolveBundledImageWorker()
      if (imageWorker && !env.TANGU_IMAGE_WORKER?.trim() && !env.FORSION_IMAGE_WORKER?.trim()) {
        env.TANGU_IMAGE_WORKER = imageWorker
      }
      engineRoleEnv(env, isFolderUnit() ? dirname(forsionHomeDir()) : null, accountSyncAllowed()) // 文件夹 Unit 的 home = <文件夹>/home
      // 通道(微信/Telegram/QQ)配置改由引擎直接读 config.json channels/wechat 段,不再经 env 注入
      //(旧 TANGU_WECHAT_* env 会压过 config,新设置页写 /agent/channels 后热生效,无需重启后端)。
      // 让后端的微信远程会话落到桌面默认工作区(host 执行 cwd);兜底 ~/Tangu。
      env.TANGU_DEFAULT_WORKSPACE = s.defaultWorkspaceDir?.trim() || defaultWorkspaceDir()
      // agent 的 amadeus_* 工具直连磁盘读写。给它 amadeus-config.json 的路径,让它 **实时读** 桌面当前
      // 的 lastVault —— 不再瞎猜默认路径(用户的 vault 常是自定义路径,且运行时可切换 vault)。
      env.FORSION_AMADEUS_CONFIG = amadeusConfigPath()
      // 老版本种在默认笔记库根上的 Calendar.db(和 amadeus/ipc.ts defaultVaultRoot 同一个路径),还在就由引擎和 human/CALENDAR.db 双向镜像。
      // 家目录和工作区要么都是默认的、要么都被台架重定向了才给:一边真一边假就会把台架的日历合进真的 human/ 和账号云端,
      // 或者把台架的 human/ 合进真库(打包版的 defaultWorkspaceDir 不认 FORSION_WORKSPACE_DIR)。外面已经给了(含空串 = 关)就照用。
      if (env.FORSION_DEFAULT_CALENDAR === undefined) {
        const cal = defaultCalendarFor({
          home: forsionHomeDir(), workspace: defaultWorkspaceDir(),
          machineHome: join(homedir(), isDevMode() ? '.forsion-dev' : '.forsion'), machineWorkspace: join(homedir(), isDevMode() ? 'Forsion-Dev' : 'Forsion'),
        })
        if (cal) env.FORSION_DEFAULT_CALENDAR = cal
      }
      // 电脑历史的第二道闸:桌面壳配置(userData,随产品名 / dev 变,引擎猜不到)的绝对路径。引擎除了 state.json 还要求这份
      // 文件里 computerHistoryEnabled === true —— state.json 写不进也删不掉时,已落进这里的「关」照样让引擎按关(见 shared 契约)
      env[COMPUTER_HISTORY_DESKTOP_CONFIG_ENV] = join(app.getPath('userData'), COMPUTER_HISTORY_DESKTOP_CONFIG_FILE)
      // P1-K2 远程锁定:主进程独占的 remote-lock.json(急停后锁、本机系统认证后解)。引擎每次现读,读错即锁(services/remoteLock.ts)
      env[REMOTE_LOCK_FILE_ENV] = join(app.getPath('userData'), REMOTE_LOCK_FILE)

      // PATH 装配(内置 Python 前置 / 用户 bin 目录补全 / 内置 Node 末尾兜底 / 内置 git 兜底)一次算完,顺序见
      // composeEnginePath 与 withBundledGit。⚠️ 补全用户 bin 目录这步不能省:GUI 启动的 app 只有精简 PATH,
      // agent 的 run_bash 继承之 → /opt/homebrew/bin 里的 ffmpeg/git 一律 command not found
      //(2026-09-06 青鸟转录事故);dev 从终端起继承完整 PATH,复现不出来。
      const py = s.pythonMode !== 'system' ? resolveBundledPython() : null
      const nodeRt = resolveBundledNode()
      const pathKey = pathKeyOf(env)
      env[pathKey] = withBundledGit(composeEnginePath(env[pathKey] || '', py?.pathDirs || [], nodeRt?.pathDirs || []), resolveBundledGit()?.pathDirs || [])
      if (py) {
        env.TANGU_PYTHON_BIN = py.pythonBin
        // 内置 Python 住在安装目录里(mac 是已签名的 .app):字节码不许写回去 —— 会破签名封条、
        // per-machine 安装写不进,而打包时 .pyc 又被 electron-builder 过滤掉了。引到家目录下,
        // 预装的 pandas 等冷 import 只慢第一次(实测热 0.34s vs 每次重编 0.9s)。
        // ponytail: agent 自己 `pip install` 仍装进安装目录(升级即丢、mac 破封条);
        //   根治=PIP_USER=1+PYTHONUSERBASE 指到家目录,但 PIP_USER 会让 agent 建的 venv 里 pip install 直接报错,
        //   等真有人报再做。
        if (!env.PYTHONPYCACHEPREFIX) env.PYTHONPYCACHEPREFIX = join(forsionHomeDir(), 'pycache')
      }
      // read_document 先用它把 docx/xlsx/pptx 转 PDF 再按真页读;不设 = 走原来的系统 LibreOffice/纯文本兜底。
      const officeKit = resolveOfficeKit()
      if (officeKit) env.TANGU_OFFICE_KIT = officeKit
      // Windows:run_bash 用随包的 bash(外面已给的照用,方便指到自己装的 Git for Windows)
      const bash = resolveBundledBash()
      if (bash && !env.TANGU_BASH_BIN) env.TANGU_BASH_BIN = bash

      // 中国大陆镜像(可逆:仅注入子进程 env,不改用户全局 dotfile;关掉即恢复直连)。pip/npm/git 子进程继承之。
      if (s.mirror === 'china') {
        const pip = 'https://pypi.tuna.tsinghua.edu.cn/simple'
        if (!env.PIP_INDEX_URL) env.PIP_INDEX_URL = pip
        if (!env.AGENT_SANDBOX_PIP_INDEX_URL) env.AGENT_SANDBOX_PIP_INDEX_URL = pip // 沙箱 pip_install 走镜像
        if (!env.npm_config_registry) env.npm_config_registry = 'https://registry.npmmirror.com' // npx/npm 亦读此
        // git:GIT_CONFIG_COUNT 叠加 insteadOf(不覆盖用户 ~/.gitconfig),github → gitclone 镜像。
        // ponytail: gitclone.com 是第三方镜像,可能限速;关掉「中国大陆镜像」即恢复直连。
        if (!env.GIT_CONFIG_COUNT) {
          env.GIT_CONFIG_COUNT = '1'
          env.GIT_CONFIG_KEY_0 = 'url.https://gitclone.com/github.com/.insteadOf'
          env.GIT_CONFIG_VALUE_0 = 'https://github.com/'
        }
        // docker 沙箱基础镜像回落:Docker Hub 直连在国内常拉不动 → 经 DaoCloud 代理拉同一镜像。
        // 只影响「自建 forsion-agent-sandbox 镜像缺失时的回落源」;用户已 build 自建镜像则无感。
        if (!env.AGENT_SANDBOX_PYTHON_IMAGE_FALLBACK) {
          env.AGENT_SANDBOX_PYTHON_IMAGE_FALLBACK = 'docker.m.daocloud.io/library/python:3.12-slim'
        }
      }
      const child = spawn(cmd, args, {
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      })
      child.stdin?.on('error', () => { /* 引擎退出后写 = EPIPE,忽略(下次拉起重发) */ })
      this.shootKey = randomBytes(32)
      this.sendHostMessage(child, { shootKey: this.shootKey.toString('hex') })
      if (this.computerHistoryKeyHex) this.sendHostMessage(child, { computerHistoryKey: this.computerHistoryKeyHex })
      this.spawnedEntry = entry
      this.spawnedAt = Date.now()
      this.healthHostShutdown = false
      this.healthProviderReload = false
      this.child = child
      child.stdout?.on('data', (d) => this.pushLog(String(d)))
      child.stderr?.on('data', (d) => this.pushLog(String(d)))
      child.on('exit', (code, signal) => this.onExit(child, code, signal))

      const ok = await this.waitHealthy(child, gen)
      if (gen !== this.gen) return // 等待期间被 stop() 作废:子进程已归 stop() 收尾
      // 答过 /health 又在这之前退了(onExit 在 starting 期不排重启)→ 不能标 ready,按失败换端口重来
      if (ok && this.child === child && child.exitCode === null && child.signalCode === null) {
        this.readyAt = Date.now()
        // 实际跑起来的是哪一版,以引擎自己报的为准:拉起前的判断是「启动器会挑中谁」,而启动器可能在重试之间
        // 把新版记成坏的、退回了别的。报的是自带引擎的版本 = 跑的是自带的(桌面与引擎已各自编号,别再和 App 版本比:
        // 2.13.7 带的是引擎 2.13.8,比 App 版本会把退回自带误记成「在跑热更新 2.13.8」)。
        if (this.overlayVersion && this.healthVersion && this.healthVersion !== this.overlayVersion) {
          this.overlayVersion = this.healthVersion === BackendManager.bundledEngineVersion() ? null : this.healthVersion
          this.overlayExits = 0
        }
        this.setState('ready', null)
        return
      }
      // 启动失败(端口被抢/早退):杀掉重试换端口。
      try { child.kill('SIGKILL') } catch { /* ignore */ }
      if (this.child === child) this.child = null
    }
    // 三次都没起来。跑的若是热更新的那一版,先把它停用、用退回去的那份再起一轮(每停用一版少一个候选,到自带的为止)。
    if (this.demoteOverlay(this.lastError || 'failed to start 3 times')) return this.spawnOnce(gen)
    // 这轮若是就绪后崩溃引出的重启,退避额度还在就接着排;否则判 crashed
    if (this.restartCount > 0) this.scheduleRestart()
    else this.setState('crashed', this.lastError || '后端启动失败(连续 3 次)')
  }

  private async waitHealthy(child: ChildProcess, gen: number): Promise<boolean> {
    const deadline = Date.now() + this.healthTimeoutMs
    while (Date.now() < deadline) {
      if (child.exitCode !== null || child.signalCode !== null || gen !== this.gen) return false
      try {
        const r = await fetch(`http://127.0.0.1:${this.port}/health`, { signal: AbortSignal.timeout(1000) })
        if (r.ok) {
          const health = await r.json().then((b: { version?: unknown; hostShutdown?: unknown; hostProviderReload?: unknown }) => b, () => undefined)
          if (this.child !== child || gen !== this.gen) return false
          const version = health?.version
          this.healthVersion = typeof version === 'string' && version ? version : null
          this.healthHostShutdown = health?.hostShutdown === true
          this.healthProviderReload = health?.hostProviderReload === true
          return true
        }
      } catch { /* not yet */ }
      await delay(300)
    }
    this.lastError = `后端 ${Math.round(this.healthTimeoutMs / 1000)}s 内未就绪`
    return false
  }

  private onExit(child: ChildProcess, code: number | null, signal: string | null): void {
    if (this.child !== child) return // 已被替换(重启路径)
    this.child = null
    if (this.stopping) {
      this.setState('stopped', null)
      return
    }
    this.lastError = `后端退出(code=${code} signal=${signal})`
    this.pushLog(`[manager] ${this.lastError}`)
    for (const cb of this.exitListeners) { try { cb({ code, signal, uptimeMs: Date.now() - this.spawnedAt }) } catch { /* 观察者出错不影响重启 */ } }
    // 还在 spawnOnce 的就绪等待里:它自己会换端口重试。这里再排一次重启 = 两条 spawn 链并行,
    // 后起的顶掉 this.child,先起的那个成了没人管的孤儿引擎(2.11.2 反馈日志里 5 行启动对 1 行退出就是它)。
    if (this.state === 'starting') return
    // 健康检查通过时 MCP 可能还在连接。稳定运行满一个健康检查周期，或实际退回另一版，才重新给重启额度。
    if (Date.now() - this.readyAt >= HEALTH_TIMEOUT_MS) this.restartCount = 0
    if (this.overlayVersion && ++this.overlayExits >= 3 &&
        this.demoteOverlay(`exited 3 times after becoming ready (last: code=${code} signal=${signal})`)) this.restartCount = 0
    this.scheduleRestart()
  }

  /** 意外退出:指数退避自动重启 ≤3 次。只有这一处排重启(onExit 与 spawnOnce 收尾共用);
   *  timer 记账、stop() 必清,且带着排它那一刻的代号 —— 作废后触发也不会再起一条拉起链。 */
  private scheduleRestart(): void {
    if (this.restartCount >= 3 || !this.settings) {
      this.setState('crashed', this.lastError)
      return
    }
    const wait = 1000 * 2 ** this.restartCount
    const gen = this.gen
    this.restartCount++
    this.setState('starting', this.lastError)
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null
      if (gen === this.gen) void this.spawnOnce(gen)
    }, wait)
  }

  /** reason = 为什么停(退出 / 更新 / 引擎重启 / 换账号):手里有引擎进程时,关停**之前**同步写好 shutdown-intent.json。
   *  不带 = 不写(引擎按 engine_stop 记;清空数据这类之后不会再有续跑的场合)。 */
  async stop(reason?: EngineStopReason): Promise<void> {
    const gen = ++this.gen // 先作废在途的拉起链(可能正卡在 freePort / waitHealthy,手里还没有 child)
    if (this.restartTimer) {
      clearTimeout(this.restartTimer)
      this.restartTimer = null
    }
    const child = this.child
    if (child) {
      if (reason && child.pid && child.exitCode === null && child.signalCode === null) writeShutdownIntent(tanguDataDir(), reason, child.pid)
      this.stopping = true
      this.child = null
      const useHostShutdown = process.platform === 'win32' && this.healthHostShutdown
      this.retiring = Promise.all([this.retiring, terminate(child, () => {
        // Windows maps SIGTERM to TerminateProcess. Ask a compatible engine to drain over its private stdin pipe.
        if (!useHostShutdown || !this.sendHostMessage(child, { shutdown: true })) child.kill('SIGTERM')
      })])
    }
    // 屏障:哪怕这次手里没有 child,前一个 stop() 摘下的那个也要等它退干净 —— 装更新 / 删库 / 退出 App
    // 都在 stop() 之后动手,提前放行 = 对着还活着的引擎做这些事。
    await this.retiring
    if (gen === this.gen) this.setState('stopped', null) // 等待期间已有新的 start():别盖掉它的状态
  }

  private pushLog(chunk: string): void {
    for (const line of chunk.split('\n')) {
      const t = line.trimEnd()
      if (!t) continue
      this.logs.push(t)
      if (this.logs.length > LOG_CAP) this.logs.shift()
    }
  }

  private setState(state: BackendState, err: string | null): void {
    this.state = state
    if (err !== null) this.lastError = err
    const st = this.getStatus()
    for (const cb of this.listeners) cb(st)
  }
}

/** 计划内关停 → 5s → SIGKILL,等 exit;SIGKILL 后 2s 仍没有 exit(僵尸 / 句柄卡死)也放行。
 *  5s:引擎收到关停请求后有 3s 让在途任务停在安全处并记成 interrupted、4s 硬退出(中断任务续跑方案 B 6.6)。 */
export const TERMINATE_GRACE_MS = 5000
function terminate(child: ChildProcess, requestShutdown: () => void): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve()
  return new Promise<void>((resolve) => {
    const killTimer = setTimeout(() => {
      try { child.kill('SIGKILL') } catch { /* ignore */ }
      setTimeout(resolve, 2000)
    }, TERMINATE_GRACE_MS)
    child.once('exit', () => {
      clearTimeout(killTimer)
      resolve()
    })
    try { requestShutdown() } catch { /* Still use the bounded hard-kill fallback. */ }
  })
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer()
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      srv.close(() => (port ? resolve(port) : reject(new Error('no free port'))))
    })
    srv.on('error', reject)
  })
}

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}
