/**
 * 应用内自动更新封装(electron-updater)——检查 / 下载 / 安装(quitAndInstall)三步全手动流程。
 *
 * **看哪边的版本、从哪边下,都按「更新来源」**(自动 / 官网 / GitHub,规则在 shared/updateSource.ts):
 *  - 检查:官网 `/api/website/config` 里本平台安装包的版本和 GitHub 的 release 同时查,由 pickLatest 定要不要更新;
 *    GitHub 比现在新的那一版先核过有这台电脑能用的安装包(latest*.yml)才算数。测试版只看 GitHub 预发布(官网不放测试版)。
 *  - Windows(NSIS)/ Linux(AppImage):定下版本后,把 electron-updater 的下载源钉到这个版本 ——
 *    GitHub = 该 tag 的 latest*.yml(generic,差量一段一段取);官网 = WebsiteUpdateProvider(Windows 标准包、官网记录带 sha512 才有)。
 *    一边下不动(出错 / 30 秒没进度;差量开头取 blockmap 那段放宽到 90 秒)自动换另一边一次;下载中也能手动换。electron-updater 现在只管下载和安装,不再决定有没有新版。
 *  - macOS:当前运行的包是 Developer ID 签名、且 .app 所在目录可写(macSelfUpdate.ts 探一次)→ 和 Windows / Linux 一样
 *    electron-updater 下 zip:GitHub = 该 tag 的 latest-mac.yml;官网 = `macos-update` 那条记录(和 dmg 同一版、带 sha512 才用,
 *    没有就说明官网这一版还没收 zip,该先走官网的大陆用户照旧从官网开 .dmg)→「重启并安装」时先让 Squirrel.Mac 取包验签
 *    (prepareInstall),成了才停后端、quitAndInstall。ad-hoc 签名的旧包 / 从 .dmg 里直接跑 / 任何一步失败 →
 *    退回老路:「下载安装包」在浏览器里直接开这一版 .dmg 的链接,装由用户自己拖。
 *
 * 所有状态广播 'updater:status' 给渲染层;dev 未打包态统一 no-op 返回 phase:'unsupported'。
 */
import { app, BrowserWindow, shell, autoUpdater as nativeUpdater } from 'electron'
import { relaunchApp } from './relaunch'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import electronUpdater from 'electron-updater'
import { CancellationToken } from 'builder-util-runtime'
import { parse as parseYaml } from 'yaml'
import { forsionHomeDir } from './forsionHome'
import { changelogSection, isNewer, isPrerelease, notesToString } from './updaterUtil'
import { parseReleaseVersion } from '../shared/updateVersion'
import { BUNDLE_EXTEND } from './distribution'
import { WebsiteUpdateProvider } from './websiteUpdateProvider'
import { probeMacSelfInstall } from './macSelfUpdate'
import { checkRevisionUpdate } from './revisionUpdateCheck'
import { differentialBaseExists, dropStaleBlockmapFor } from './differentialCache'
import { estimateDifferentialDownload } from './differentialEstimate'
import {
  WEBSITE_API, parseMainland, parseSourcePref, parseWebsiteInstallers, pickLatest, sourceOrder, websiteBehind,
  websiteCarries, websiteDownload, websiteHas, websitePlatformFor, selectGitHubRelease,
  type SideAnswer, type SourceVersions, type UpdateSource, type UpdateSourcePref, type WebsiteInstallers,
} from '../shared/updateSource'

// electron-updater 是 CJS 默认导出对象;ESM 下解构取 autoUpdater 最稳。
const { autoUpdater } = electronUpdater

const GH_OWNER = 'Changan-Su'
const GH_REPO = 'Forsion' // 2026-07-05 GitHub 仓已改名(旧名 Tangu 经重定向仍可达,老客户端不断链)
const GH_API = `https://api.github.com/repos/${GH_OWNER}/${GH_REPO}`
/** 这么久没有新的下载进度就算「下不动」,换另一边。 */
const STALL_MS = 30_000
/**
 * 差量下载(官网和 GitHub 两边都开)开头要先取新旧两份 blockmap(各约 0.5 MB,GitHub 还要多跳一次地址),再取第一段,
 * 这段 electron-updater 不报进度:第一条进度之前多给些时间,不然慢网上会在取 blockmap 时被当成下不动取消掉 ——
 * 取消令牌一并带走了它自己的整包回落(Codex 评审)。
 */
const FIRST_PROGRESS_DIFF_MS = 90_000

export type UpdaterPhase =
  | 'idle' | 'checking' | 'available' | 'not-available'
  | 'downloading' | 'downloaded' | 'error' | 'unsupported'

export interface UpdaterStatus {
  phase: UpdaterPhase
  version?: string
  releaseNotes?: string
  /** 同一节的英文版(CHANGELOG.en.md);渲染层英文界面优先用它 */
  releaseNotesEn?: string
  percent?: number
  /**
   * 稳定代码由渲染层翻译:'unreachable' = 官网和 GitHub 都没答上;'github-only' = GitHub 下不动,而官网还没有这一版;
   * 'disk-full' 等本机原因见 downloadErrorCode。其余是原始错误信息
   */
  error?: string
  /** 这次从哪儿下 */
  source?: UpdateSource
  /** 安装包字节数(知道才有) */
  size?: number
  /** 差量下载估计要从网上取的字节数(估出来、且比整包小才有;见 differentialEstimate.ts)。只在 available 时显示 */
  downloadSize?: number
  transferred?: number
  total?: number
  /** 自动换过源:原来那边 */
  fallbackFrom?: UpdateSource
  /** 能手动换到另一边:下载中,或下载前的「有新版」(换了只管这一版,不改设置里的更新来源) */
  canSwitch?: boolean
  /** mac:已在浏览器里开了下载链接 */
  opened?: boolean
  /** mac:这次只能在浏览器里下 .dmg 手动装(ad-hoc 旧包 / 自装失败);false = 和 Windows 一样应用内下载安装。老主进程不带这格 */
  manualInstall?: boolean
  /** mac:应用内自装没成,已退回下载安装包 */
  selfInstallFailed?: boolean
  /** mac:点了「重启并安装」,Squirrel.Mac 正在取包验签 */
  preparing?: boolean
  /**
   * 这一版钉在 GitHub、能应用内装:主窗收到后在后台自动开始下载(downloadUpdate({ auto: true })),下好再弹提示。
   * 只给 GitHub 源(海外 / 测试版):流量算 GitHub 的;官网源走 OSS 按量计费,照旧等用户点。自动下载失败后置 false。
   */
  autoDownload?: boolean
  /**
   * 只在 downloaded 时:等重启期间又出了更新的一版,条件同 autoDownload(钉得到 GitHub、能应用内装、没手动换过源)。
   * 主窗按「跳过这个版本」核过后调 downloadUpdate({ auto: true, version: newerVersion });真开始下那一刻才换掉手上这份,
   * 在那之前它照样能装(见 recheckDownloaded / replaceDownloaded)。
   */
  newerVersion?: string
  /**
   * 只在 downloaded 时:等重启期间又出了更新的一版,但不在后台自动换(首选官网:官网走 OSS 计费不替用户发起;mac 只能手动装 /
   * 官网只有 .dmg;卡片上换过源;GitHub 上没有这台能用的安装包)。卡片上只提示、等用户点「改下最新版」(getNewerUpdate)。
   * 和 newerVersion 互斥:newerVersion = 主窗会自动换,newerManual = 只提示。
   */
  newerManual?: string
  /** 最近一次检查时两边各自的版本(broadcast 统一带上):没答上的那边没有这一格,null = 答了但没有能用的 */
  sourceVersions?: SourceVersions
}

let wired = false
let lastStatus: UpdaterStatus = { phase: 'idle' }
/** 两边现在各是什么版本,broadcast 统一带上 */
let sourceVersions: SourceVersions = {}
/** 每次检查 +1:选「官网」时 GitHub 的版本晚到,只补给同一次检查 */
let versionsSeq = 0
/** 在途的检查还没定下版本时「更新来源」改了:它查到的不作数,sourcePrefChanged 等它结束后按新的来源重查 */
let superseded = false
/** 这次要升到的版本与下载顺序;只有检查出新版后才有 */
let target: { version: string; site: WebsiteInstallers | null; order: UpdateSource[] } | null = null
/** electron-updater 现在钉在哪一边 */
let feedSource: UpdateSource | null = null
/** 我们自己 await 的 checkForUpdates 进行中:它的事件(checking / error)由调用处处理,别广播 */
let busy = false
/** 下载进行中:取消令牌、最后一次有进度的时刻、手动要换去的那边 */
type Download = { token: CancellationToken; lastAt: number; manual: UpdateSource | null; dropped?: boolean; progressed?: boolean }
let dl: Download | null = null
/** mac:当前运行的包能不能自装(探一次记住);自装失败过一次,本次运行不再试;Squirrel 已经取好包 */
let macSelf: Promise<boolean> | null = null
let macSelfOk = false
let macSelfBroken = false
let squirrelReady = false
/** prepareInstall 进行中:Squirrel 的报错由它处理,别广播 */
let staging = false
/** Version of the package electron-updater last reported downloaded (and we accepted). */
let downloadedVersion: string | null = null
/** 下载前在卡片上手动换过源:只管这一版,之后的定时 / 唤醒检查照样先钉这一边(换了版本就作废)。不落盘,设置里的更新来源不变。 */
let chosenSource: { version: string; src: UpdateSource } | null = null
/** switchUpdateSource 在下载前重新钉源:这期间的 update-available 只改来源和大小,不当成新的「有新版」重播一遍 */
let switching = false
/** 换源进行中:换完才 resolve(成败都是)。downloadUpdate 等它,不然 electron-updater 还钉在旧的那边、卡片和看门狗已按新源算 */
let switchInflight: Promise<void> | null = null
/** 这次运行里估过的差量大小(按版本 + 来源):定时 / 唤醒检查不再每次重取 blockmap(官网那份走 OSS 计费)。开始下载就作废 */
let sizeEstimate: { key: string; download: number } | null = null
/**
 * Unattended install (main.ts installIfIdle) pinned this downloaded version: until it is unpinned nothing may replace or drop
 * the package (a channel switch, a re-check, a new download, a source switch), so what quitAndInstall installs is what was checked.
 */
let pinned: string | null = null
/** A channel switch that came while pinned: applied when the pin is released without installing. */
let deferredBeta: boolean | null = null
/**
 * 已下载、等重启时查到的更新的一版:用我们自己的 HTTP 读过 GitHub 上它的 latest*.yml(版本对、有这台平台 / 架构的安装包、带 sha512),
 * **没碰** electron-updater。主窗调 downloadUpdate({ auto, version }) 那一刻才把 electron-updater 钉过去、换过去 —— 在那之前
 * target / feedSource / downloadedVersion / electron-updater 的 feed 都还是手上那份的,照样能装、能锁定。
 * electron-updater 一开始下新的就把 pending 里的旧包清掉(DownloadedUpdateHelper.getValidCachedUpdateFile 对不上 sha512 → emptyDir),
 * 所以换不换只能在开始下的那一刻定。gen = 查的时候的偏好代数(prefGen):之后改过更新来源 / 测试版就不作数。
 */
type Newer = { version: string; notes?: string; site: WebsiteInstallers | null; order: UpdateSource[]; beta: boolean; size?: number; gen: number }
let newer: Newer | null = null
/** 偏好代数:设置里改更新来源(sourcePrefChanged)、开关测试版(channelChanged)各 +1。查到的 newer 记着查时的代数,对不上就不换。 */
let prefGen = 0
/** replaceDownloaded 在钉 GitHub、核对的那几步里:这期间的检查不动 newer */
let replacing = false
/**
 * 已下载、等重启时查到的更新的一版,但不在后台自动换(状态上的 newerManual,见 UpdaterStatus):只记版本和查时的偏好代数,
 * 用户点「改下最新版」(getNewerUpdate)时按正常检查的口径重新定怎么下。和 newer 一样每轮作废、核过才恢复。
 */
let offered: { version: string; gen: number } | null = null
/** 主进程的退出锁(交互重启 / 无人值守安装进行中):这期间手上那份不许换(Windows / Linux 的 prepareInstall 不占 staging) */
let shuttingDown: () => boolean = () => false
/** installUpdate 已经交出去(quitAndInstall):之后什么都不换 */
let handedOff = false

/** 阶段变了才回调(匿名遥测的 update 事件:见 telemetryHost.appUpdateProps);下载进度那种同阶段的刷新不回调。返回退订。 */
const phaseListeners = new Set<(status: UpdaterStatus) => void>()
export function onUpdaterPhase(cb: (status: UpdaterStatus) => void): () => void {
  phaseListeners.add(cb)
  return () => { phaseListeners.delete(cb) }
}

/** 下载失败的常见本机原因换成稳定代码,界面按代码出文案(D27);其余照原文。 */
export function downloadErrorCode(err: any): string {
  const code = String(err?.code ?? '')
  if (code === 'ENOSPC') return 'disk-full'
  if (code === 'EACCES' || code === 'EPERM') return 'no-permission'
  if (code === 'EBUSY' || code === 'ETXTBSY') return 'file-busy'
  return err?.message || String(err)
}
const LOCAL_ERRORS = ['disk-full', 'no-permission', 'file-busy']

const withSourceVersions = (status: UpdaterStatus): UpdaterStatus =>
  ({ ...status, sourceVersions: Object.keys(sourceVersions).length ? sourceVersions : undefined })

function broadcast(status: UpdaterStatus): void {
  const phaseChanged = status.phase !== lastStatus.phase
  status = withSourceVersions(status)
  lastStatus = status
  if (phaseChanged) for (const cb of phaseListeners) { try { cb(status) } catch { /* 遥测不影响更新 */ } }
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send('updater:status', status)
  }
}

/** dev/未打包态:electron-updater 无 app-update.yml 会抛 → 统一 no-op。 */
function unsupported(): boolean {
  return !app.isPackaged
}

/** 取一份 JSON;超时 / 断网 / 非 2xx / 坏 JSON 一律 undefined(= 没答上)。 */
async function getJson(url: string, ms: number, headers: Record<string, string> = { Accept: 'application/json' }): Promise<unknown> {
  try {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(ms) })
    return res.ok ? await res.json() : undefined
  } catch { return undefined }
}

// ── 更新说明的真源:仓库里的 CHANGELOG.md ─────────────────────────────────────
/**
 * 拉目标版本 tag 上的 `desktop/CHANGELOG.md`,抠出那一节当更新说明。
 *
 * ⚠️ 为什么不能用现成的:GitHub Release 的 `body` 是 `--generate-notes` 按提交拼的清单,不是写给用户看的;
 * electron-updater 的 `info.releaseNotes` 来自 latest.yml,默认压根不带。只能回源 CHANGELOG.md。
 * 按 **tag** 取(不是 main):tag 上那份必然含该版本那一节,也不会被后续提交改动影响。
 */
async function sectionFrom(file: string, version: string): Promise<string | undefined> {
  const url = `https://raw.githubusercontent.com/${GH_OWNER}/${GH_REPO}/v${version}/desktop/${file}`
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) })
    if (!res.ok) return undefined
    return changelogSection(await res.text(), version)
  } catch {
    return undefined // 断网 / 私有仓 / tag 不存在:退回原来的说明,不影响升级本身
  }
}
/** 中英两份一起拉(英文 = CHANGELOG.en.md,节标题与中文相同;老 tag 上没有英文版就只有中文)。 */
async function notesFromChangelog(version: string): Promise<{ zh?: string; en?: string }> {
  const [zh, en] = await Promise.all([sectionFrom('CHANGELOG.md', version), sectionFrom('CHANGELOG.en.md', version)])
  return { zh, en }
}

/**
 * 播报「有新版本」:先用手头的说明立刻上屏(UI 不等网),再去拉 CHANGELOG 那一节补上去。
 *
 * ⚠️ 补的时候**只改 releaseNotes 一格**,phase 保持当前值 —— 用户完全可能在拉取回来之前
 * 就点了下载(phase 已是 downloading/downloaded),硬广播 `available` 会把进度条打回去,
 * 而「phase 变了就放弃」又会让下载态永远没有更新说明。版本对不上才丢弃。
 */
function announceAvailable(version: string, fallback: string | undefined, extra: Partial<UpdaterStatus>): void {
  broadcast({ phase: 'available', version, releaseNotes: fallback, ...extra })
  void notesFromChangelog(version).then(({ zh, en }) => {
    if ((!zh || zh === lastStatus.releaseNotes) && (!en || en === lastStatus.releaseNotesEn)) return
    if (lastStatus.version !== version) return // 已经在说另一个版本了
    broadcast({ ...lastStatus, ...(zh ? { releaseNotes: zh } : {}), ...(en ? { releaseNotesEn: en } : {}) })
  })
}

// ── 偏好:测试版通道 + 更新来源 ─────────────────────────────────────────────────
/**
 * 落 `~/.forsion/config.json` 的 `updater` 段(beta / source)。**每次检查都现读**:检查有三条入口
 * (设置页 / 启动自检 / 托盘菜单),现读才保证三条一致,也免去一套「改了要通知主进程」的管线。
 */
async function readUpdaterConfig(): Promise<{ beta: boolean; source: UpdateSourcePref }> {
  return (await readUpdaterConfigStrict()) ?? { beta: false, source: 'auto' } // 缺省 = 只收正式版、官网和 GitHub 都看
}
/** 同上,但分得清「读不出来」:没有这个文件 = 缺省;读失败 / 解析不了 = null(不知道)。换掉已下载那份前用它(读失败 ≠ 空)。 */
async function readUpdaterConfigStrict(): Promise<{ beta: boolean; source: UpdateSourcePref } | null> {
  let raw: string
  try { raw = await readFile(join(forsionHomeDir(), 'config.json'), 'utf8') } catch (err: any) {
    return err?.code === 'ENOENT' ? { beta: false, source: 'auto' } : null
  }
  try {
    const c = JSON.parse(raw)
    return { beta: c?.updater?.beta === true, source: parseSourcePref(c?.updater?.source) }
  } catch { return null }
}
export async function betaChannelOn(): Promise<boolean> {
  return (await readUpdaterConfig()).beta
}
export async function updateSourcePref(): Promise<UpdateSourcePref> {
  return (await readUpdaterConfig()).source
}

/**
 * 这台电脑在不在中国大陆(官网 `/api/auth/region`,按出口 IP)。每次启动探一次、只记内存:
 * 出差 / 换网 / 开关 VPN 后下次启动就按新的走。没探出来(null)不记,下次再探。
 */
let mainlandMemo: boolean | null = null
export async function detectMainland(): Promise<boolean | null> {
  // 服务端要现查 IP 归属(ip-api,自带 2.5s 超时),实测 0.6–3s+,给足 8 秒;只影响先走哪边。
  if (mainlandMemo === null) mainlandMemo = parseMainland(await getJson(`${WEBSITE_API}/auth/region`, 8000))
  return mainlandMemo
}

// ── 检查:按更新来源定版本 ─────────────────────────────────────────────────────
type SideVersion = { version: string; notes?: string }
type Installer = Awaited<ReturnType<typeof githubInstallerFor>>
/** 定下的最新版本。installer = 核过的 GitHub 安装包(没核过就没有);githubLacks = 核过了,GitHub 上没有这一版能用的安装包 */
type Latest = SideVersion & { site: WebsiteInstallers | null; installer?: Installer; githubLacks: boolean }

/**
 * 定下「最新版本」:官网和 GitHub 同时查,按更新来源取(pickLatest)。base = 手上的版本(装着的,或已下载等重启的那份)。
 * GitHub 上比 base 新的候选先读它的 latest*.yml 核过有这台电脑能用的安装包;没有就当这一版不存在,读不到就当 GitHub 没答上。
 * null = 没有版本可用;两边都没答上抛 unreachable。
 */
async function findLatest(beta: boolean, pref: UpdateSourcePref, base: string): Promise<Latest | null> {
  const seq = ++versionsSeq
  const siteAnswer = getJson(`${WEBSITE_API}/website/config`, 10_000).then(parseWebsiteInstallers)
  const releases = getJson(beta ? `${GH_API}/releases?per_page=20` : `${GH_API}/releases/latest`, 10_000, { Accept: 'application/vnd.github+json' })
  const checked = new Map<string, Promise<Installer>>()
  const installerFor = (version: string): Promise<Installer> => {
    if (!checked.has(version)) checked.set(version, githubInstallerFor(version))
    return checked.get(version)!
  }
  /** GitHub 上 semver 最高、安装包能用的一版(列表按发布时间排,补发老版本的热修会排最前,所以要自己挑)。onlyPre = 只看预发布 */
  const githubSide = async (onlyPre: boolean): Promise<SideAnswer<SideVersion>> => {
    const body = await releases
    if (body === undefined) return undefined
    const unusable = new Set<string>()
    for (;;) {
      const best = selectGitHubRelease(body, beta, onlyPre, (r) => !unusable.has(parseReleaseVersion(r.tag_name)?.version ?? ''))
      if (!best) return null
      const found = { version: best.version, notes: best.body }
      if (!isNewer(best.version, base)) return found // 不比手上的新,不用核安装包
      const installer = await installerFor(best.version)
      if (installer) return found
      if (installer === undefined) return undefined
      unusable.add(best.version)
    }
  }
  const githubAnswer = githubSide(false)

  const site = await siteAnswer
  const siteVersion = site?.[websitePlatformFor(process.platform)]?.version
  const website: SideAnswer<SideVersion> = !site ? undefined
    : siteVersion && (beta || !isPrerelease(siteVersion)) ? { version: siteVersion } : null
  const record = (github: SourceVersions['github']): void => {
    sourceVersions = { ...(website !== undefined ? { website: website && website.version } : {}), ...(github !== undefined ? { github } : {}) }
    // 已下载等重启时的检查不广播(见 recheckDownloaded):只更新手上的状态,之后打开的关于页读得到
    if (lastStatus.phase === 'downloaded') lastStatus = withSourceVersions(lastStatus)
  }

  let github: SideAnswer<SideVersion>
  let githubPre: SideAnswer<SideVersion>
  if (pref === 'website' && !beta && website !== undefined) {
    // 官网答上就够定了,不等 GitHub(连不上时要等到超时);它的版本只用来显示,到了再补
    record(sourceVersions.github)
    void githubAnswer.then((late) => {
      if (seq !== versionsSeq) return
      record(late && late.version)
      if (lastStatus.phase !== 'downloaded') broadcast(lastStatus)
    })
  } else {
    github = await githubAnswer
    if (pref === 'website' && beta) githubPre = await githubSide(true)
    record(github && github.version)
  }
  const latest = pickLatest(pref, { website, github, githubPre })
  if (latest === undefined) throw new Error('unreachable')
  if (!latest) return null
  // GitHub 答了、但最高的一版比这一版旧(或没有能用的):单独核一下同一版的 tag,没有就只从官网下
  if (isNewer(latest.version, base) && (github === null || (github && isNewer(latest.version, github.version)))) await installerFor(latest.version)
  const installer = await checked.get(latest.version)
  // 官网不放 Linux / NoExtend 包,它有这一版只说明发了版;GitHub 上的包还没传齐就先不提醒
  if (installer === null && !websiteCarries(process.platform, BUNDLE_EXTEND)) return null
  return { ...latest, site, installer, githubLacks: installer === null }
}

/** 下载顺序:更新来源(「自动」按地区)排出来的,去掉已知没有这一版的 GitHub。 */
async function downloadOrder(pref: UpdateSourcePref, latest: Latest): Promise<UpdateSource[]> {
  const order = sourceOrder(pref, pref === 'auto' ? await detectMainland() : null)
  return latest.githubLacks ? order.filter((src) => src !== 'github') : order
}

// ── 下载源:钉到这个版本 ───────────────────────────────────────────────────────
/** 这一边能不能给这个版本(缺省 = target);能就返回 electron-updater 的 feed 配置。 */
function feedFor(src: UpdateSource, t: { version: string; site: WebsiteInstallers | null } | null = target): Parameters<typeof autoUpdater.setFeedURL>[0] | null {
  if (!t) return null
  // GitHub 的资产跳到 release-assets.githubusercontent.com 后,多段 Range 回 501、单段回 206(2026-12-01 实测):
  // generic 源缺省开多段,差量必然失败、退回整包。和 electron-updater 自带的 GitHubProvider 一样关掉,一段一段取。
  // 真网核对:scripts/probe-github-differential.cjs(同一份 feed,隔离目录里真下一次,看是差量完成还是退回整包)。
  if (src === 'github') {
    return { provider: 'generic', url: `https://github.com/${GH_OWNER}/${GH_REPO}/releases/download/v${t.version}`, useMultipleRangeRequest: false }
  }
  // Windows 用官网的 exe;mac 用官网的 `macos-update`(自动更新专用的 zip,Squirrel.Mac 只吃 zip,`macos` 那份 dmg 换不了包)。
  // 官网要正好有这一版、带 sha512、是标准包才用;对不上(还没收 zip / 后台把 dmg 回退了)就当官网给不了。
  const mac = process.platform === 'darwin'
  if (!mac && process.platform !== 'win32') return null
  const key = mac ? 'macos-update' : 'windows'
  const it = t.site?.[key]
  if (!websiteCarries(process.platform, BUNDLE_EXTEND) || !websiteHas(it, t.version) || !it.sha512) return null
  if (mac && !/\.zip$/i.test(it.filename)) return null
  // 记录带 blockmap(新 server 从 GitHub 导入的)走带版本号的地址、开差量;否则照旧整包(见 websiteDownload)
  const { url, differential } = websiteDownload(WEBSITE_API, key, it)
  return { provider: 'custom', updateProvider: WebsiteUpdateProvider, installer: it, downloadUrl: url, differential }
}

/** electron-updater 的 generic 源在这台电脑上读的 yml:`${channel}${前缀}.yml`(mac -mac;Linux -linux,非 x64 再加 -架构;Windows 没有)。 */
function channelYml(): string {
  const channel = BUNDLE_EXTEND ? 'latest' : 'latest-no-extend'
  const prefix = process.platform === 'darwin' ? '-mac'
    : process.platform === 'linux' ? `-linux${process.arch === 'x64' ? '' : `-${process.arch}`}` : ''
  return `${channel}${prefix}.yml`
}

/**
 * 核 GitHub 上某一版有没有这台电脑能用的安装包:自己用 HTTP 读 GitHub 上 v<version> 的 yml,**不经 electron-updater**(它的 feed / updateInfo 是共享的,
 * 探一下就会发 update-available 回声、改掉锁定安装核对的那份)。版本对得上、有 electron-updater 在这台平台 / 架构上会挑的那个安装包
 * (mac 必须是本架构的 .zip —— 只有 .dmg 的 Squirrel 换不了;挑法照 electron-updater 6 的 MacUpdater.filterFilesForArch / findFile)、
 * 带 sha512,才算能在后台下;返回那个包的大小。答了但没有(404)/ 解析不了 / 对不上 = null;没答上(断网 / 超时 / 其他状态码)= undefined。
 */
async function githubInstallerFor(version: string): Promise<{ size?: number } | null | undefined> {
  let text: string | undefined
  try {
    const res = await fetch(`https://github.com/${GH_OWNER}/${GH_REPO}/releases/download/v${version}/${channelYml()}`,
      { signal: AbortSignal.timeout(10_000) })
    if (!res.ok) return res.status === 404 ? null : undefined
    text = await res.text()
  } catch { return undefined }
  if (!text) return null
  let doc: any
  try { doc = parseYaml(text) } catch { return null }
  if (String(doc?.version ?? '') !== version || !Array.isArray(doc?.files)) return null
  let files: Array<{ url: string; sha512?: unknown; size?: unknown }> = doc.files.filter((f: any) => typeof f?.url === 'string')
  const mac = process.platform === 'darwin'
  if (mac) {
    const arm = (f: { url: string }): boolean => f.url.includes('arm64')
    files = process.arch === 'arm64' && files.some(arm) ? files.filter(arm) : files.filter((f) => !arm(f))
  }
  const ext = mac ? '.zip' : process.platform === 'win32' ? '.exe' : '.appimage'
  const own = files.filter((f) => f.url.toLowerCase().endsWith(ext))
  // 没有这个扩展名的就不算(electron-updater 在 Windows / Linux 会退而取第一个文件,那是发错了包,不替用户换过去)
  const file = own.find((f) => f.url.includes(process.arch)) ?? own[0]
  if (!file || typeof file.sha512 !== 'string' || !file.sha512) return null
  return { size: typeof file.size === 'number' ? file.size : undefined }
}

/** 下载顺序里、除当前这边以外第一个能用的。 */
function otherSource(): UpdateSource | null {
  return target?.order.find((s) => s !== feedSource && feedFor(s)) ?? null
}

/**
 * 把 electron-updater 钉到这一边,并确认它答出来的就是这个版本。
 * 'rejected' = 版本对得上,但 electron-updater 自己不认(minimumSystemVersion 高过这台电脑等),不会再发 update-available。
 */
async function useSource(src: UpdateSource): Promise<'ok' | 'rejected' | 'fail'> {
  if (!target) return 'fail'
  return (await pinFeed(src, target, () => { feedSource = src })).res
}

/**
 * useSource 的本体:把 electron-updater 钉到 t 这一版在 src 那边的 feed 并核对。不碰 target(onPinned 里由调用方定要不要认 feedSource)。
 * 只改 electron-updater 的下载来源(clientPromise / updateInfoAndProvider),不碰它已下好的那份(DownloadedUpdateHelper、mac 的本机代理)。
 * 已下载等重启时只有两处在真要换的那一刻调它:replaceDownloaded(newerVersion,后台换)和 getNewerUpdate(newerManual,用户点的);
 * 查的时候走 githubInstallerFor,不碰共享的 electron-updater。那时 update-available 的回声由监听里的 downloaded 闸丢掉。
 * 边界:钉源成功只说明「这一边答的是这一版」,资产要调用方在作废手上那份之前自己验(getNewerUpdate 先 githubInstallerFor / 官网记录);
 * 安装缓存(pending 里那份)要到 startDownload 真开始下才被 electron-updater 换掉。
 */
async function pinFeed(src: UpdateSource, t: { version: string; site: WebsiteInstallers | null }, onPinned?: () => void,
  stillWanted?: () => boolean): Promise<{ res: 'ok' | 'rejected' | 'fail'; size?: number }> {
  const feed = feedFor(src, t)
  if (!feed) return { res: 'fail' }
  // generic 按 channel 拼 yml 名(Linux 自动加 -linux):标准包 latest*.yml,NoExtend latest-no-extend*.yml;
  // 测试版 tag 上也是 latest*.yml(见 electron-builder.config.cjs 的说明)。
  autoUpdater.channel = BUNDLE_EXTEND ? 'latest' : 'latest-no-extend'
  // 官网只有带 blockmap 的记录能差量(feedFor 标好了);差量失败 electron-updater 自己回落整包
  autoUpdater.disableDifferentialDownload = src === 'website' && !(feed as { differential?: boolean }).differential
  // 开差量前,缓存里和旧文件对不上的 current.blockmap 删掉(原因见 differentialCache.ts;两边源都一样会踩)
  if (!autoUpdater.disableDifferentialDownload) await dropStaleBlockmapFor(autoUpdater, process.platform)
  // 上面那一下 await 期间调用方的前提可能变了(换已下载那份时被锁定 / 点了重启):这时就别动共享的 feed
  if (stillWanted && !stillWanted()) return { res: 'fail' }
  autoUpdater.setFeedURL(feed)
  onPinned?.()
  busy = true
  try {
    const r = await checkRevisionUpdate(autoUpdater, app.getVersion(), t.version)
    if (r?.updateInfo?.version !== t.version) return { res: 'fail' }
    return { res: r.isUpdateAvailable === false ? 'rejected' : 'ok', size: r.updateInfo.files?.[0]?.size }
  } catch { return { res: 'fail' } } finally { busy = false }
}

function ensureWired(): void {
  if (wired) return
  wired = true
  autoUpdater.autoDownload = false // 手动下载
  autoUpdater.autoInstallOnAppQuit = false // 全程手动:下完不主动在退出时装
  // 有没有新版由 findLatest 定,electron-updater 的 checking / not-available 只是钉源时的回声,不广播。
  autoUpdater.on('update-available', (info) => {
    if (dl || superseded || !target || info.version !== target.version) return // 下载中换源时的回声;刚改了更新来源,马上重查
    // 已下载等重启时不认任何回声(换掉手上那份只走 replaceDownloaded,它自己广播):不然会把 downloaded 盖回 available,锁定安装跟着失效
    if (lastStatus.phase === 'downloaded') return
    const size = info.files?.[0]?.size
    if (switching && lastStatus.phase === 'available' && lastStatus.version === info.version) {
      // 卡片上手动换源:更新说明照旧,只换来源和大小;手动换过去的不在后台自动下(用户就在卡片前,等他点)
      broadcast({ ...lastStatus, source: feedSource ?? undefined, size, downloadSize: undefined, canSwitch: !!otherSource(), autoDownload: false })
      return
    }
    // 卡片上手动换过源的这一版:之后的检查也不在后台自动下,和换源那一刻一样等用户点
    announceAvailable(info.version, notesToString(info.releaseNotes),
      { source: feedSource ?? undefined, size, manualInstall: false, autoDownload: feedSource === 'github' && !chosenSource, canSwitch: !!otherSource() })
  })
  // 下载中/下载完仍要带着版本号与更新说明:UI 的「更新内容」区在 available/downloaded 两态都渲染,
  // 只发 phase 会让用户一点「下载」说明就整段消失(Codex 评审实证)。
  autoUpdater.on('download-progress', (p) => {
    if (dl?.dropped) return // 关了测试版、作废中的那份:迟到的进度别把状态翻回 downloading
    if (dl) { dl.lastAt = Date.now(); dl.progressed = true }
    broadcast({ ...lastStatus, phase: 'downloading', percent: Math.round(p.percent), transferred: p.transferred, total: p.total })
  })
  autoUpdater.on('update-downloaded', (info) => {
    // 取消赶不上收尾(校验 / 改名)时 electron-updater 仍会报完成:作废了的(target 已清 / 版本对不上)不认
    if (dl?.dropped || !target || info.version !== target.version) return
    downloadedVersion = info.version
    broadcast({ ...lastStatus, phase: 'downloaded', version: info.version, source: feedSource ?? undefined, fallbackFrom: undefined, canSwitch: false })
  })
  autoUpdater.on('error', (err) => {
    if (busy || dl || staging) return // 调用处自己处理(换源 / 报错 / mac 退回 .dmg)
    broadcast({ phase: 'error', error: err?.message || String(err) })
  })
}

/** mac:这次运行能不能走应用内自装。非 mac 恒 true;判不出来当不能。 */
async function selfInstallable(): Promise<boolean> {
  if (process.platform !== 'darwin') return true
  if (macSelfBroken) return false
  if (!macSelf) {
    macSelf = probeMacSelfInstall(app.getPath('exe')).then((r) => {
      console.log(`[updater] mac self-install: ${r.reason}`)
      macSelfOk = r.ok
      return r.ok
    })
  }
  return macSelf
}

/** mac 手动装时 .dmg 从哪边下:按下载顺序,官网要正好有这一版标准包才算。t 缺省 = target。 */
function manualMacSource(version: string, t: { site: WebsiteInstallers | null; order: UpdateSource[] } | null = target): { source: UpdateSource; size?: number } {
  const site = t?.site?.macos
  const source = t?.order.find((s) => s === 'github' || (websiteCarries('darwin', BUNDLE_EXTEND) && websiteHas(site, version))) ?? 'github'
  return { source, size: source === 'website' ? site?.size : undefined }
}

/** mac 这一版 .dmg 的下载链接(官网 = 官网下载接口,不带版本号,是官网原有的交付方式;GitHub = 同一 tag 的资产)。 */
function installerUrl(version: string, source: UpdateSource): string {
  return source === 'website'
    ? `${WEBSITE_API}/website/download/macos`
    : `https://github.com/${GH_OWNER}/${GH_REPO}/releases/download/v${version}/Forsion${BUNDLE_EXTEND ? '' : '-NoExtend'}-${version}-arm64.dmg`
}

/** mac 应用内自装这条路走不通(下不动 / Squirrel 验签失败):退回浏览器开 .dmg,本次运行不再试。 */
function degradeToManual(): void {
  pinned = null
  macSelfBroken = true
  squirrelReady = false
  newer = null
  if (!target) return
  const { version } = target
  const notes = lastStatus.version === version ? { releaseNotes: lastStatus.releaseNotes, releaseNotesEn: lastStatus.releaseNotesEn } : {}
  broadcast({ phase: 'available', version, ...notes, ...manualMacSource(version), manualInstall: true, selfInstallFailed: true })
}

export function getUpdaterStatus(): UpdaterStatus {
  return lastStatus
}

/**
 * 启动、6 小时定时、唤醒、手动四条入口会撞在一起:共用在途的那一次。不然后结束的那次会在用户已经点了下载之后
 * 重新钉 feed,或把 downloaded 盖回 available(Codex 评审 P2)。
 */
let inflight: Promise<UpdaterStatus> | null = null
export function checkForUpdates(): Promise<UpdaterStatus> {
  if (!inflight) inflight = runCheck().finally(() => { inflight = null })
  return inflight
}

async function runCheck(): Promise<UpdaterStatus> {
  // 已下载时查到的候选每轮作废(锁定 / 取包中这种不查的轮次也一样),这一轮核过才再给;主窗那次换 / 用户点的「改下最新版」
  // 正在钉源时它自己核,不插手
  if (!replacing) { newer = null; offered = null }
  if (pinned || switching) return lastStatus
  // One is downloading; a timer/manual recheck must not reset it.
  if (dl) return lastStatus
  // A verified installer is waiting for the user's restart: only look whether a newer one can replace it, never reset it.
  if (lastStatus.phase === 'downloaded') return recheckDownloaded()
  if (unsupported()) {
    const s: UpdaterStatus = { phase: 'unsupported' }
    broadcast(s)
    return s
  }
  broadcast({ phase: 'checking' })
  try {
    // 设置读不出来(不是没设过)= 不知道选的哪边:这一次只看官网,别把选了「官网」的人当「自动」去提醒、后台下 GitHub 的
    const { beta, source } = (await readUpdaterConfigStrict()) ?? { beta: false, source: 'website' as const }
    const latest = await findLatest(beta, source, app.getVersion())
    if (superseded) return lastStatus // 停在「检查中」,紧接着按新的来源重查
    if (!latest || !isNewer(latest.version, app.getVersion())) {
      target = null
      broadcast({ phase: 'not-available' })
      return lastStatus
    }
    const order = await downloadOrder(source, latest)
    if (superseded) return lastStatus
    // 这一版在卡片上手动换过源:照样先钉那一边;版本变了就作废
    if (chosenSource && chosenSource.version !== latest.version) chosenSource = null
    const plan = downloadPlan(latest.version, latest.site, order)
    target = { version: latest.version, site: latest.site, order: plan.order }
    if (!(await selfInstallable()) || plan.macWebsiteDmgOnly) {
      announceAvailable(latest.version, latest.notes, { ...manualMacSource(latest.version), manualInstall: true })
      return lastStatus
    }
    ensureWired()
    autoUpdater.allowPrerelease = beta
    feedSource = null
    for (const src of target.order) {
      const res = await useSource(src)
      if (res === 'ok') { refreshDownloadSize(); return lastStatus } // update-available 已广播
      if (res === 'rejected') { target = null; broadcast({ phase: 'not-available' }); return lastStatus }
    }
    // mac:GitHub 上这一版没有 latest-mac.yml(zip 之前发的版本)或连不上 → 还能在浏览器里下 .dmg(官网那份也算)
    if (process.platform === 'darwin') {
      announceAvailable(latest.version, latest.notes, { ...manualMacSource(latest.version), manualInstall: true })
      return lastStatus
    }
    broadcast({ phase: 'error', error: 'unreachable' })
  } catch (err: any) {
    broadcast({ phase: 'error', error: err?.message || String(err) })
  }
  return lastStatus
}

/**
 * 正常检查的口径(runCheck 和卡片上点「改下最新版」共用):这一版按什么顺序下 —— 卡片上为这一版手动换过源的那边排第一;
 * mac 是不是只能从官网开 .dmg。不改状态。
 * mac 只能手动装(ad-hoc 旧包等);或者这次该先走官网(大陆 / 选了官网 / 地区没探出来)而官网给不了 zip ——
 * 官网只收 .dmg,那就照旧从官网开 .dmg,不为了自装绕去 GitHub(下载源按地区是 10-19 定的口径)。
 * 官网压根没有这一版(测试版 / NoExtend)时没有官网那条路,.dmg 本来也得去 GitHub 下 → 照常往下试 GitHub 的 zip。
 */
function downloadPlan(version: string, site: WebsiteInstallers | null, base: UpdateSource[]): { order: UpdateSource[]; macWebsiteDmgOnly: boolean } {
  const first = chosenSource?.version === version ? chosenSource.src : null
  const order = first && base.includes(first) ? [first, ...base.filter((s) => s !== first)] : base
  const t = { version, site }
  const macWebsiteDmgOnly = process.platform === 'darwin' && order[0] === 'website' && !feedFor('website', t)
    && websiteCarries('darwin', BUNDLE_EXTEND) && websiteHas(site?.macos, version)
  return { order, macWebsiteDmgOnly }
}

/**
 * 已下载的那份(held)还原样等着装,而且现在可以换:没锁定、没在换源 / mac 取包、没在下、主进程没在退出安装,阶段和版本都没变。
 * 每个 await 回来都要重核(检查期间可能被无人值守安装锁定、用户点了重启、关了测试版)。
 */
function replaceable(held: string | null): boolean {
  return !!held && !pinned && !switching && !switchInflight && !staging && !squirrelReady && !dl && !handedOff && !shuttingDown()
    && lastStatus.phase === 'downloaded' && downloadedVersion === held && target?.version === held
}

/** 不打算换了:清掉 newer / offered,状态上带着的 newerVersion / newerManual 一并收回(只这两格,卡片不变)。 */
function dropNewer(): void {
  newer = null
  offered = null
  if (lastStatus.newerVersion || lastStatus.newerManual) broadcast({ ...lastStatus, newerVersion: undefined, newerManual: undefined })
}

/** 只收回「有更新的版本」的提示(锁定 / Squirrel 取好包 / 这一轮不能换时):newerVersion 那条路照旧,由 replaceDownloaded 自己核。 */
function dropOffer(): void {
  offered = null
  if (lastStatus.newerManual) broadcast({ ...lastStatus, newerManual: undefined })
}

/**
 * 提示那一格按现在能不能换来亮 / 收(候选本身不动,下一轮检查再定):锁定 / 解锁、退出锁取得 / 放开(exitLockChanged)、
 * 点击没换成时调。锁定、退出锁(重启问询框开着 / 无人值守安装在关)期间不亮,点了也不动(Codex 评审 P2)。
 */
function syncOffer(): void {
  const want = offered && offered.gen === prefGen && !lastStatus.newerVersion && replaceable(downloadedVersion) ? offered.version : undefined
  if (lastStatus.newerManual !== want) broadcast({ ...lastStatus, newerManual: want })
}

/** main 的退出锁取得 / 放开时调(无人值守安装没装成是先 unpin、后放锁:放锁这一刻才放得回提示)。 */
export function exitLockChanged(): void {
  syncOffer()
}

/**
 * 已下载、等重启时的检查(启动 / 定时 / 唤醒 / 手动):对界面静默(不广播 checking),手上这份一律不动,**也不碰 electron-updater**
 * (它的 feed / updateInfo 是共享的:钉一下就会发回声、改掉锁定安装核对的那份)—— 只用自己的 HTTP(findLatest + githubInstallerFor)。
 *  - 一开始先撤掉上一轮的候选(只撤内部的 newer;状态上的 newerVersion 这一轮核完再定,界面不闪);
 *  - 有更新的一版、条件同「后台自动下」(下载顺序里第一个给得了的是 GitHub、没手动换过源、能应用内装),而且 GitHub 上它的 yml 对得上
 *    (版本、这台平台 / 架构的安装包、sha512)→ 记成 newer、状态上带 newerVersion,等主窗 downloadUpdate({ auto }) 那一刻才换(replaceDownloaded);
 *  - 首选官网(大陆 / 设置选了官网:官网走 OSS 计费,不替用户发起;官网还没有这一版也一样)、mac 只能手动装、卡片上换过源、GitHub 答了但没有这台能用的安装包
 *    → 不换,旧包照样装;状态上带 newerManual,卡片上提示、等用户点「改下最新版」(getNewerUpdate);
 *  - 读不出偏好 / 官网没答上(来源该怎么排不知道)/ GitHub 没答上 / 查的期间改过偏好 → 当「不知道」:
 *    没有候选也不提示,旧包原样,不报错也不说没有新版(读失败 ≠ 空)。
 *  - 锁定 / 取包中 / 在下 / 换源中 / 退出锁期间不查:提示收回(newerVersion 照旧,换的那一刻 replaceDownloaded 自己核)。
 */
async function recheckDownloaded(): Promise<UpdaterStatus> {
  const held = downloadedVersion
  if (!held || replacing) return lastStatus // 上一轮的候选 runCheck 一开头已撤
  if (!replaceable(held)) { dropOffer(); return lastStatus }
  const gen = prefGen
  let found: { next: Newer; auto: boolean } | null = null
  try { found = await probeNewer(held, gen) } catch (err: any) {
    console.info(`[updater] the check while ${held} waits for a restart did not finish; keeping it:`, err?.message || String(err))
  }
  if (found && !replacing && replaceable(held) && prefGen === gen) {
    const { next, auto } = found
    if (auto) {
      newer = next
      // 每轮核过都发一次(哪怕和上次同一版):主窗上次那次 downloadUpdate 赶上了检查、没换成的话,这次再试
      broadcast({ ...lastStatus, newerVersion: next.version, newerManual: undefined })
    } else {
      offered = { version: next.version, gen }
      // 每轮核过都发(同一版也发,内容不变卡片不闪):刚打开的更新日志页 / 关于页靠这一条补上提示(Codex 评审 P2)
      broadcast({ ...lastStatus, newerVersion: undefined, newerManual: next.version })
    }
  } else if (!replacing) dropNewer()
  return lastStatus
}

/**
 * recheckDownloaded 的查:返回这一轮核过的候选,没有 / 不知道 = null。auto = 条件同「后台自动下」(newerVersion),
 * 否则只提示(newerManual)。不改任何状态。
 */
async function probeNewer(held: string, gen: number): Promise<{ next: Newer; auto: boolean } | null> {
  const alive = (): boolean => !replacing && replaceable(held) && prefGen === gen
  const cfg = await readUpdaterConfigStrict()
  if (!cfg) { console.info(`[updater] could not read the update preferences; keeping the downloaded ${held}`); return null }
  if (!alive()) return null
  const latest = await findLatest(cfg.beta, cfg.source, held)
  if (!alive() || !latest || !isNewer(latest.version, held)) return null
  // 手上已经有一份能装的:官网没答上就不知道该先走哪边(官网有这一版的话该从官网下),不替用户换,等下次检查;选了 GitHub 的本来就先走 GitHub
  if (!latest.site && cfg.source !== 'github') { console.info(`[updater] ${latest.version} is out but the website did not answer; keeping the downloaded ${held}`); return null }
  const order = await downloadOrder(cfg.source, latest)
  if (!alive()) return null
  const self = await selfInstallable()
  if (!alive()) return null
  const next: Newer = { version: latest.version, notes: latest.notes, site: latest.site, order, beta: cfg.beta, gen }
  // 和 runCheck 一样按下载顺序取第一个给得了这一版的那边:官网排第一却没有这一版(测试版 / Linux / NoExtend / 没 sha512)时照样落到 GitHub;
  // mac 该先走官网、官网只有 .dmg 的,runCheck 会让用户从官网开 .dmg —— 不绕去 GitHub
  const first = order.find((s) => feedFor(s, next))
  const macWebsiteDmgOnly = process.platform === 'darwin' && order[0] === 'website' && !feedFor('website', next)
    && websiteCarries('darwin', BUNDLE_EXTEND) && websiteHas(next.site?.macos, next.version)
  // 该先走官网(大陆等)而官网还没有这一版:只提示。后台换会先清掉手上那份,GitHub 又下不动的话两头落空
  const waitForWebsite = order[0] === 'website' && websiteBehind(next.version, sourceVersions)
  if (first !== 'github' || macWebsiteDmgOnly || chosenSource || !self || waitForWebsite) {
    const why = !self || macWebsiteDmgOnly ? 'this mac installs by hand' : chosenSource ? 'a source was chosen on the card' : 'the website comes first'
    console.info(`[updater] ${latest.version} is out but ${why}; keeping the downloaded ${held} and offering it on the card`)
    return { next, auto: false }
  }
  const gh = latest.installer ?? await githubInstallerFor(next.version)
  if (!alive()) return null
  // 没答上 = 不知道(不提示);答了但没有这台能用的安装包 = 只提示,用户点了按正常检查的口径走(别的源 / mac 退 .dmg)
  if (gh === undefined) { console.info(`[updater] GitHub did not answer about ${next.version}; keeping the downloaded ${held}`); return null }
  if (!gh) {
    console.info(`[updater] ${next.version} has no usable installer for this computer on GitHub; keeping the downloaded ${held} and offering it on the card`)
    return { next, auto: false }
  }
  return { next: { ...next, size: gh.size }, auto: true }
}

/**
 * 主窗收到带 newerVersion 的 downloaded 后调来(downloadUpdate({ auto, version })):这时才把 electron-updater 钉到 GitHub 上的 newer、
 * 核过再换、开始后台下。钉之前、钉回来都重核(没锁定 / 没退出 / 偏好没变 / 还是这一份);钉不通(没有 / 不认 / 连不上)就不换,
 * 旧包照样等重启(钉只改 electron-updater 的下载来源,不碰它下好的那份)。
 * electron-updater 一开始下新的就清掉 pending 里的旧包,所以从开始下起旧包不再算数(downloadedVersion 清掉、阶段离开 downloaded);
 * 下载途中点重启 = 普通重启不装(main 的 updater:restart 只装点的那一刻已下载的那一版)。下不成走 auto 的失败分支:退回「有新版」等用户点。
 */
async function replaceDownloaded(version: string | undefined): Promise<void> {
  const next = newer
  const held = downloadedVersion
  if (!next || next.version !== version || replacing) return
  const ready = (): boolean => newer === next && next.gen === prefGen && replaceable(held)
  if (!ready()) return
  replacing = true
  try {
    // 关测试版可能发生在查到之后(那样 prefGen 已经变了);按现在的偏好再核一次测试包,读不出来就不换
    if (isPrerelease(next.version) && (await readUpdaterConfigStrict())?.beta !== true) return
    if (!ready()) return
    // 到这一刻才动共享的 electron-updater:钉到 GitHub 上的 next 并核对
    const { res, size } = await pinFeed('github', next, undefined, ready)
    if (!ready()) return
    if (res !== 'ok') {
      console.info(`[updater] ${next.version} could not be pinned on GitHub (${res}); keeping the downloaded ${held}`)
      dropNewer()
      return
    }
    // 从这儿到 dl 落下全是同步的:主窗收到下面那条「有新版」再调 downloadUpdate 时,阶段已经是 downloading
    console.info(`[updater] replacing the downloaded ${held} with ${next.version} (background download from GitHub)`)
    target = { version: next.version, site: next.site, order: next.order }
    feedSource = 'github'
    if (chosenSource && chosenSource.version !== next.version) chosenSource = null
    autoUpdater.allowPrerelease = next.beta
    downloadedVersion = null
    newer = null
    announceAvailable(next.version, next.notes, { source: 'github', size: size ?? next.size, manualInstall: false, autoDownload: true, canSwitch: !!otherSource() })
    return startDownload(true) // finally 随 return 当场执行(不等下完):这时 dl 已落下,replaceable 已经是 false
  } finally {
    replacing = false
  }
}

/**
 * getNewerUpdate 的结果。ok = 换过去了(已开始下)/ mac 已在浏览器里开了这一版的 .dmg;busy = 别处正在换、已经换过去了、
 * 锁定 / 退出锁 / 取包中点的,什么都没做,也不算失败;stale = 卡片上那一版已经不是最新(随后重查、按新的那一版提示);
 * failed = 核不清,或核过了但这一版这次哪边都下不了(提示已收回)。
 */
export type NewerResult = 'ok' | 'busy' | 'stale' | 'failed'

/**
 * 卡片上点「改下最新版」(状态上的 newerManual = version):用户发起的,可以走官网(OSS 计费,用户点了才花)。
 * 按正常检查的口径(runCheck:下载顺序、卡片上换过源、mac 官网只有 .dmg / 不能自装)重新定这一版怎么下,一次点击做完:
 *  - 能应用内装:按顺序挑源,**作废手上那份之前先验这一边真要下的那份**(GitHub 照 githubInstallerFor:版本、本平台架构、文件类型、sha512;
 *    官网由 feedFor 要求官网记录里本平台那一项正好是这一版、带 sha512,WebsiteUpdateProvider 就用这条记录),验过、钉上了才作废、
 *    直接开始下;验不过 / 钉不上就试下一边。下不成退回「有新版」(最新那一版)等用户再点「下载」,mac 照旧可退 .dmg;
 *  - mac 只能手动装(不能自装 / 该走官网而官网只有 .dmg / 两边都答了没有这台能用的 zip):**不作废手上那份**,
 *    直接在浏览器里开这一版的 .dmg(卡片上「下载安装包」用的同一条链接),手上那份照样能「重启安装」;
 *  - 核不清(偏好读不出 / 官网没答上 / 两边都没答上)或这一版哪边都下不了:手上那份原样,提示收回(读失败 ≠ 空,也不当「能换」),
 *    核不清时不钉源。
 * 入口先核锁定 / 退出锁 / 取包等守卫、再等在途的检查(锁内点的这一下不能等到解锁后才执行,Codex 评审 P2);每个 await 回来都重核。
 * 期间最新版又变了(和卡片上那一版对不上)→ 不动,随后重查一次,按新的那一版重新提示。
 */
export async function getNewerUpdate(version: string): Promise<NewerResult> {
  // 别的窗口已经点了、正在换 / 已经换过去了;锁定、退出锁、取包中:什么都不做,也不算这次失败
  if (replacing || unsupported() || !replaceable(downloadedVersion)) return 'busy'
  // 检查在途:它一开头撤了候选、核完再给 —— 等它核完再看,别把「正在核」当成「不能换」(打开更新日志页就会发一次检查)
  if (inflight) await inflight.catch(() => lastStatus)
  if (replacing || !replaceable(downloadedVersion)) return 'busy'
  const offer = offered
  const held = downloadedVersion
  if (!offer || offer.version !== version || offer.gen !== prefGen || lastStatus.newerManual !== version) return 'stale'
  const ready = (): boolean => offered === offer && offer.gen === prefGen && replaceable(held) && lastStatus.newerManual === version
  const giveUp = (why: string): NewerResult => {
    console.info(`[updater] ${why}; keeping the downloaded ${held} and taking the offer of ${version} back`)
    if (offered === offer) dropOffer()
    return 'failed'
  }
  /** mac 手动装:在浏览器里开这一版的 .dmg,手上那份不动 */
  const openDmg = async (next: { version: string; site: WebsiteInstallers | null; order: UpdateSource[] }): Promise<NewerResult> => {
    const { source } = manualMacSource(next.version, next)
    console.info(`[updater] ${next.version} installs by hand on this mac: opening its .dmg (${source}); the downloaded ${held} stays installable`)
    try { await shell.openExternal(installerUrl(next.version, source)) } catch { return 'failed' }
    return 'ok'
  }
  let recheck = false
  const attempt = async (): Promise<NewerResult> => {
    const cfg = await readUpdaterConfigStrict()
    if (!ready()) return 'busy'
    if (!cfg) return giveUp('could not read the update preferences')
    let latest: Awaited<ReturnType<typeof findLatest>>
    try { latest = await findLatest(cfg.beta, cfg.source, held ?? app.getVersion()) } catch { return ready() ? giveUp('neither the website nor GitHub answered') : 'busy' }
    if (!ready()) return 'busy'
    // 官网没答上:不知道该先走哪边(官网有这一版的话该从官网下),和静默检查同一口径,不替用户换
    if (latest && !latest.site && cfg.source !== 'github') return giveUp('the website did not answer')
    if (!latest || latest.version !== version) {
      console.info(`[updater] the latest is now ${latest?.version ?? 'unknown'}, not ${version}; keeping the downloaded ${held}`)
      recheck = true
      return 'stale'
    }
    const order = await downloadOrder(cfg.source, latest)
    if (!ready()) return 'busy'
    const self = await selfInstallable()
    if (!ready()) return 'busy'
    const plan = downloadPlan(latest.version, latest.site, order)
    const next = { version: latest.version, site: latest.site, order: plan.order }
    if (!self || plan.macWebsiteDmgOnly) return openDmg(next)
    ensureWired()
    autoUpdater.allowPrerelease = cfg.beta
    let unknown = false // 有一边没答上(没验成 / 钉的时候连不上):不当「没有」
    for (const src of next.order) {
      if (!feedFor(src, next)) continue // 官网没有这一版 / 没 sha512 / mac 不是 zip:这边给不了
      if (src === 'github') {
        const gh = await githubInstallerFor(next.version)
        if (!ready()) return 'busy'
        if (!gh) {
          if (gh === undefined) unknown = true
          console.info(`[updater] GitHub ${gh === undefined ? 'did not answer about' : 'has no usable installer for this computer for'} ${next.version}; trying the next source`)
          continue
        }
      }
      const { res, size } = await pinFeed(src, next, undefined, ready)
      if (!ready()) return 'busy'
      if (res === 'rejected') return giveUp(`${next.version} is not for this computer`)
      if (res !== 'ok') { unknown = true; continue }
      // 验过、钉上了:从这儿到 dl 落下全是同步的(同 replaceDownloaded)
      abandonHeld(next)
      feedSource = src
      announceAvailable(next.version, latest.notes, { source: src, size, manualInstall: false, autoDownload: false, canSwitch: !!otherSource() })
      void startDownload(false, true)
      return 'ok'
    }
    // mac:两边都答了、没有这台能用的 zip(GitHub 上这一版只有 .dmg 等)→ 和 runCheck 一样走 .dmg,但手上那份不动
    if (process.platform === 'darwin' && !unknown) return openDmg(next)
    return giveUp(unknown ? `${next.version} could not be checked on every source` : `${next.version} has no usable installer for this computer`)
  }
  replacing = true
  let res: NewerResult = 'failed'
  try {
    res = await attempt()
  } catch (err: any) {
    console.info(`[updater] could not get ${version}; keeping the downloaded ${held}:`, err?.message || String(err))
    res = 'failed'
  } finally {
    replacing = false
  }
  // 没换过去:提示按现在能不能换来亮 / 收(点的期间锁定过 / 退出锁又放开了)
  syncOffer()
  if (recheck) void checkForUpdates()
  return res
}

/** getNewerUpdate 核完要换过去的那一刻:手上那份作废,target 换成新的一版(调用方随后马上广播新卡片)。 */
function abandonHeld(next: { version: string; site: WebsiteInstallers | null; order: UpdateSource[] }): void {
  console.info(`[updater] dropping the downloaded ${downloadedVersion} for ${next.version} (asked on the card)`)
  target = next
  feedSource = null
  downloadedVersion = null
  newer = null
  offered = null
  if (chosenSource && chosenSource.version !== next.version) chosenSource = null
}

/**
 * 下载:当前这边出错或 30 秒没进度(真走差量时第一条进度前 90 秒)→ 自动换另一边从头下一次(两边是同一个文件,electron-updater 不跨源续传);
 * 换过去还不行就报错,不来回切。手动换源(switchUpdateSource)随时可以,不占这一次。
 *
 * auto = 主窗收到 autoDownload 的「有新版」后自动发起的(用户没点):只在钉的是 GitHub 时才下;出错 / 下不动**不换到官网**
 * (官网那边的流量走 OSS 计费,得用户自己点),也不报错、mac 也不退回 .dmg —— 安静地退回「有新版」并清掉 autoDownload,
 * 由主窗照常弹提示、等用户点(用户点的那次照旧能换源)。下载中用户手动换了源,之后就按手动下载处理。
 */
export async function downloadUpdate(opts: { auto?: boolean; version?: string } = {}): Promise<void> {
  // 卡片上正在换源(换到 GitHub 要等它的 yml,大陆可能好几秒):等钉好再下。electron-updater 要等新源检查成功才换掉
  // 它下载用的那份更新信息,这时就下会从旧的那边下,而卡片、看门狗、出错时的换源已经按新的那边算
  if (switchInflight) await switchInflight
  // 重启 / 无人值守安装进行中(从点下去、问询框开着到 quitAndInstall):什么都不下 —— 点重启那一刻之后下好的不许被装上
  if (shuttingDown() || superseded) return // superseded:刚改了更新来源,现在这一版是按旧来源定的
  // 已下载、等重启时又出了更新的一版(状态上的 newerVersion):主窗发起的后台下载到这儿才换过去
  if (lastStatus.phase === 'downloaded') { if (opts.auto === true) await replaceDownloaded(opts.version); return }
  if (pinned || unsupported() || lastStatus.manualInstall || !target || dl || lastStatus.phase !== 'available') return
  const auto = opts.auto === true
  if (auto) {
    // 主窗是按它看到的那一版查的「跳过这个版本」:期间换了版本(比如关测试版后切回正式版)就不下(Codex 评审)
    const autoOk = (): boolean => !dl && !!target && lastStatus.phase === 'available' && !!lastStatus.autoDownload
      && feedSource === 'github' && opts.version === target.version
    if (!autoOk()) return
    // 关测试版可能发生在定下 target 之前(channelChanged 那时不作数),这里按现在的偏好再核一次测试包(Codex 评审)
    if (isPrerelease(target.version) && !(await readUpdaterConfig()).beta) return
    if (!autoOk()) return
  }
  return startDownload(auto)
}

/**
 * 开始下并跟到底。到 dl 落下之前全是同步的(replaceDownloaded 靠这一点挡住主窗紧跟着的那次 downloadUpdate)。
 * offer = 卡片上点「改下最新版」起的(手上那份已作废):两边都下不成时退回「有新版」等用户再点「下载」,不停在报错上(mac 照旧退 .dmg)。
 */
async function startDownload(auto: boolean, offer = false): Promise<void> {
  ensureWired()
  sizeEstimate = null // 下载会换掉更新缓存里的旧文件,估过的数不再作数
  // 先把阶段钉成 downloading:第一条进度事件要等一会儿,这段空档里定时 / 唤醒检查会当成「还没下载」
  // 照常去查,查回来晚于下载完成就把 downloaded 盖回 available(Codex 评审 P2)。
  broadcast({ ...lastStatus, phase: 'downloading', percent: 0, transferred: 0, total: lastStatus.size, canSwitch: !!otherSource() })
  let autoSwitched = false
  for (;;) {
    const cur: Download = { token: new CancellationToken(), lastAt: Date.now(), manual: null }
    dl = cur
    // 开着差量、且旧文件在(真会先取 blockmap)时,第一条进度之前放宽;有了进度以后照旧 30 秒。
    // mac 第一次应用内更新没有 update.zip,直接整包,照旧 30 秒就换源。查清之前(一次 stat)按会走差量算
    let diffBase = true
    void differentialBaseExists(autoUpdater, process.platform).then((v) => { diffBase = v })
    const watchdog = setInterval(() => {
      const limit = !cur.progressed && !autoUpdater.disableDifferentialDownload && diffBase ? FIRST_PROGRESS_DIFF_MS : STALL_MS
      if (Date.now() - cur.lastAt > limit) cur.token.cancel()
    }, 5000)
    try {
      await autoUpdater.downloadUpdate(cur.token)
      return // update-downloaded 事件负责广播
    } catch (err: any) {
      if (cur.dropped) return // 关了测试版,这份测试包不要了(channelChanged 已重置状态)
      const from = feedSource
      const manual = cur.manual
      if (manual) auto = false // 用户手动换了源:之后按手动下载处理
      if (auto) {
        console.warn('[updater] background download did not finish, waiting for the user instead:', downloadErrorCode(err))
        broadcast({ ...lastStatus, phase: 'available', autoDownload: false, percent: undefined, transferred: undefined, total: undefined, canSwitch: undefined })
        return
      }
      const next = manual ?? (autoSwitched ? null : otherSource())
      const switched = !!next && (await useSource(next)) === 'ok'
      if (cur.dropped) return // 换源那一下 await 期间关了测试版
      // 下载中手动换源成了:和卡片上换源一样记下这一版选的那边,之后已下载时不再自动换成更新的一版(只管这一版)
      if (manual && switched && target) chosenSource = { version: target.version, src: manual }
      if (!switched) {
        const code = downloadErrorCode(err)
        // mac 下不动还有 .dmg 这条路(大陆可走官网);磁盘满换哪条路都一样,照常报
        if (process.platform === 'darwin' && code !== 'disk-full') { degradeToManual(); return }
        // 卡片上点「改下最新版」起的这次(手上那份已作废):退回「有新版」等用户再点「下载」,不停在报错上(磁盘满照常报)。
        // 换源那一下没钉上时 feedSource / feed 已经指到另一边,electron-updater 手里却还是原来那边的下载信息:
        // 先钉回原来那边(同 switchUpdateSource),卡片、换源按钮和实际下的对得上;钉不回去照旧报错
        if (offer && code !== 'disk-full' && from && (feedSource === from || (await useSource(from)) === 'ok')) {
          if (cur.dropped) return
          console.warn('[updater] the download asked for on the card did not finish, offering it again:', code)
          broadcast({ ...lastStatus, phase: 'available', source: from, percent: undefined, transferred: undefined, total: undefined, fallbackFrom: undefined, autoDownload: false, canSwitch: !!otherSource() })
          return
        }
        if (cur.dropped) return
        // 只有 GitHub 有这一版、又下不动:说清楚官网还没有。磁盘满等本机原因换哪边都一样,照原代码报
        const githubOnly = from === 'github' && !LOCAL_ERRORS.includes(code) && websiteBehind(target?.version, sourceVersions)
        broadcast({ ...lastStatus, phase: 'error', error: githubOnly ? 'github-only' : code })
        return
      }
      if (!manual) autoSwitched = true
      broadcast({
        ...lastStatus, phase: 'downloading', percent: 0, transferred: 0, total: undefined, source: next,
        fallbackFrom: manual ? undefined : (from ?? undefined), canSwitch: !!otherSource(),
      })
    } finally {
      clearInterval(watchdog)
      dl = null
    }
  }
}

/**
 * 关掉测试版时,还在下 / 已下好 / 正提示的测试包作废,回到空闲,调用方随后重查一次正式版(D27)。
 * 不然 runCheck 见到 downloaded 会原样返回,用户关了测试版还被提示「重启安装」那个测试包。
 * 打开测试版不动:手上那份正式版照样能装。
 */
export function channelChanged(beta: boolean): void {
  prefGen++ // 查到的 newer 是按原来的测试版开关定的:之后不再作数
  // mac 已经点了安装、Squirrel 在取 / 已取好:它一取好就会在退出时装上,这时作废只会让界面和实际装的对不上(Codex 评审)
  if (pinned) { deferredBeta = beta; return }
  // 已下载那份等重启时查到的更新版本是按原来的开关定的(关了测试版尤其不能再换成测试包):收回,下次检查按新的开关重定
  dropNewer()
  if (beta || !target || !isPrerelease(target.version) || staging || squirrelReady) return
  if (dl) { dl.dropped = true; dl.token.cancel() }
  target = null
  downloadedVersion = null
  newer = null
  broadcast({ phase: 'idle' })
}

/**
 * 卡片上的「换 GitHub / 换官网」。
 * - 下载中:取消当前这边,从另一边从头下(downloadUpdate 里接着走)。
 * - 下载前(有新版):把 electron-updater 钉到另一边、换掉卡片上的来源和大小。只管这一版(chosenSource),不改设置里的更新来源;
 *   钉不过去就钉回原来那边,卡片不动。
 */
export async function switchUpdateSource(): Promise<boolean> {
  if (dl) {
    const next = pinned ? null : otherSource()
    if (!next) return false
    dl.manual = next
    dl.token.cancel()
    return true
  }
  if (pinned || switching || busy || inflight || !target || lastStatus.phase !== 'available' || lastStatus.manualInstall) return false
  const from = feedSource
  const next = otherSource()
  if (!next) return false
  const version = target.version
  switching = true
  let done!: () => void
  switchInflight = new Promise<void>((resolve) => { done = resolve })
  try {
    if ((await useSource(next)) === 'ok' && target?.version === version) {
      chosenSource = { version, src: next }
      refreshDownloadSize()
      return true
    }
    // 钉回卡片上写的那一边;换源时的回声清掉了差量大小,钉回来再补上
    if (from && target?.version === version && (await useSource(from)) === 'ok') refreshDownloadSize()
    return false
  } finally {
    switching = false
    switchInflight = null
    done()
  }
}

/**
 * 设置里改了更新来源:卡片上为这一版手动选的那边作废,马上按新的来源重查一次。
 * 正在下载 / 已锁定安装时检查自己不动。已下载等重启时不在这一刻查:查到更新的一版主窗会当场换掉手上那份,留给下一次定时 / 手动检查。
 */
export function sourcePrefChanged(): void {
  prefGen++
  chosenSource = null
  dropNewer() // 查到的更新版本是按原来的来源定的
  const again = (): void => {
    superseded = false
    if (lastStatus.phase !== 'downloaded') void checkForUpdates()
  }
  if (!inflight) { again(); return }
  superseded = true
  void inflight.catch(() => lastStatus).then(again)
}

/**
 * 主进程的退出锁:交互重启 / 无人值守安装进行中(从问询到 quitAndInstall)返回 true,这期间已下载的那份不许被更新的一版换掉 ——
 * Windows / Linux 的 prepareInstall 什么都不占,换过去会清掉 pending 里正要装的安装包。
 */
export function holdDownloadedWhile(busy: () => boolean): void {
  shuttingDown = busy
}

/**
 * 有新版、而且这一边开着差量时,估一下差量真要下多少,估出来比整包小就补进状态(卡片显示「约 163 MB」)。
 * 估的期间用户可能点了下载 / 换了源 / 换了版本:回来时只在还是同一版、同一边、仍是 available 时才补。
 */
function refreshDownloadSize(): void {
  const version = target?.version
  const src = feedSource
  if (!version || !src || autoUpdater.disableDifferentialDownload) return
  const key = `${version}|${src}`
  const apply = (download: number): void => {
    if (lastStatus.phase !== 'available' || lastStatus.version !== version || lastStatus.source !== src || feedSource !== src) return
    broadcast({ ...lastStatus, downloadSize: download })
  }
  if (sizeEstimate?.key === key) { apply(sizeEstimate.download); return }
  void estimateDifferentialDownload(autoUpdater, process.platform, app.getVersion()).then((est) => {
    if (!est || est.download >= est.total) return
    sizeEstimate = { key, download: est.download }
    console.log(`[updater] differential estimate from ${src}: ${est.download} of ${est.total} bytes`)
    apply(est.download)
  })
}

/** mac:在浏览器里直接开这一版 .dmg 的下载链接(官网 = 官网下载接口;GitHub = 同一 tag 的资产)。 */
export async function openUpdateInstaller(): Promise<boolean> {
  if (pinned || process.platform !== 'darwin' || !target || lastStatus.phase !== 'available' || !lastStatus.manualInstall) return false
  await shell.openExternal(installerUrl(target.version, lastStatus.source === 'website' ? 'website' : 'github'))
  broadcast({ ...lastStatus, opened: true })
  return true
}

/**
 * Windows 显示独立安装进度,避免旧程序退出后长时间无窗口;Linux 保持原来的静默更新。
 * 安装器凭 --updated 跳过选择页,完成后自动启动,见 build/installer.nsh。
 * 更新途中旧卸载器的「是否保留数据」也一并闭嘴,见 build/installer.nsh 的 ${isUpdated} 闸。
 * 调用方(main 的 updater:install 处理器)须先优雅停后端,避免 before-quit 的 app.exit(0)
 * 截断 electron-updater 的退出安装路径。
 */
/** installUpdate() 会不会真的退出去装(未打包 / 只能手动装的 mac 是 no-op)。调用方据此决定要不要先封住后端拉起。 */
export function canInstallUpdate(): boolean {
  return !unsupported() && (process.platform !== 'darwin' || (macSelfOk && !macSelfBroken))
}

/**
 * 装之前的准备,调用方在**停后端之前** await 它,false 就别往下走(状态已退回「下载安装包」)。
 *
 * 只有 mac 有事做:electron-updater 下完 zip 只是在本机起了个代理、把 Squirrel.Mac 的 feed 指过去;
 * 不让它提前取(autoInstallOnAppQuit=false),quitAndInstall 才去取包、解包、核签名 —— 那时后端早停了,
 * 验签一失败应用就卡在半退出。所以这里先让 Squirrel 取完验完(原生 update-downloaded),quitAndInstall 就是当场退出去装。
 * ⚠️ 取好之后 Squirrel 会在下次退出时自己装上(它的固有行为),所以只在用户点了「重启并安装」、确认过之后才取。
 */
export async function prepareInstall(): Promise<boolean> {
  if (process.platform !== 'darwin') return true
  if (!canInstallUpdate() || lastStatus.phase !== 'downloaded') return false
  if (squirrelReady) return true
  staging = true
  broadcast({ ...lastStatus, preparing: true })
  try {
    // 检查时探的结果可能过时了(装好后被改成只读 / 挪进没权限的地方):Squirrel 遇到不可写会改走提权 ShipIt,我们只走普通用户这条
    const now = await probeMacSelfInstall(app.getPath('exe'))
    if (!now.ok) throw new Error(`mac self-install no longer possible: ${now.reason}`)
    // 不设超时:Squirrel 取包验签解包这一步没法取消,超时后它照样可能取好(下次退出就装)或报错,界面会对不上。
    // 等它给出结果,期间应用照常可用(后端没停),按钮显示「准备安装…」(Codex 评审)。
    await new Promise<void>((ok, fail) => {
      const done = (err?: unknown): void => {
        nativeUpdater.removeListener('update-downloaded', onReady)
        nativeUpdater.removeListener('update-not-available', onNone)
        nativeUpdater.removeListener('error', onError)
        if (err) fail(err)
        else ok()
      }
      const onReady = (): void => done()
      const onNone = (): void => done(new Error('Squirrel.Mac found no update'))
      const onError = (err: Error): void => done(err)
      nativeUpdater.on('update-downloaded', onReady)
      nativeUpdater.on('update-not-available', onNone)
      nativeUpdater.on('error', onError)
      try { nativeUpdater.checkForUpdates() } catch (err) { done(err) }
    })
    squirrelReady = true
    offered = null // 取好了:下次退出就装它,不再提示更新的一版
    broadcast({ ...lastStatus, preparing: false, newerManual: undefined })
    return true
  } catch (err) {
    console.warn('[updater] Squirrel.Mac could not stage the update, falling back to the installer download:', err)
    degradeToManual()
    return false
  } finally {
    staging = false
  }
}

export function installUpdate(): void {
  if (!canInstallUpdate()) return
  handedOff = true // 交给 quitAndInstall 了:之后什么都不换
  if (process.platform === 'darwin') {
    // 走到这儿后端已停、窗口马上全关:Squirrel 交接(写 ShipItState、拉 ShipIt)再出错,应用就成了无窗口、无后端的空壳。
    // 那就直接重开(旧版本照常起来,下次检查退回 .dmg 也行),不留半退出状态(Codex 评审 P1)。
    const onError = (err: Error): void => {
      nativeUpdater.removeListener('error', onError)
      console.warn('[updater] Squirrel.Mac failed during quitAndInstall, relaunching the current version:', err)
      relaunchApp()
      app.exit(0)
    }
    nativeUpdater.on('error', onError)
  }
  autoUpdater.quitAndInstall(process.platform !== 'win32', true)
}

/**
 * 交互重启那一刻已下载、能装的那一版(没有 = null)。main 的 updater:restart / updater:install 在点下去时记下它,
 * 停引擎前、装之前都要 holdsUpdate(它) 还成立才装:问询框开着时换了版本(关测试版后又下了一版等)就只重启不装。
 */
export function downloadedUpdate(): string | null {
  return downloadedVersion && pinnable(downloadedVersion) === null ? downloadedVersion : null
}
export function holdsUpdate(version: string | undefined): boolean {
  return !!version && pinnable(version) === null
}

/** Why a version cannot be pinned for an unattended install. */
export type PinRefusal = 'unsupported' | 'not_downloaded' | 'version_mismatch'

/** Downloaded, verified and installable right now, and it is exactly `version`. Synchronous: no await between check and use. */
function pinnable(version: string): PinRefusal | null {
  if (!canInstallUpdate()) return 'unsupported'
  if (lastStatus.phase !== 'downloaded' || dl || !target || !downloadedVersion) return 'not_downloaded'
  if (target.version !== version || downloadedVersion !== version || lastStatus.version !== version) return 'version_mismatch'
  return null
}

/**
 * Pin the downloaded package for an unattended install. null = pinned. While pinned, channelChanged / checkForUpdates /
 * downloadUpdate / switchUpdateSource / openUpdateInstaller leave the package alone. Only one pin at a time.
 */
export function pinDownloaded(version: string): PinRefusal | null {
  if (pinned) return pinned === version ? null : 'version_mismatch'
  const why = pinnable(version)
  // 锁定期间不提示更新的一版(点了也不动):只收回状态上那一格,候选留着 —— 无人值守安装先锁再看空闲,没装就解锁,解锁时原样放回
  if (!why) { pinned = version; syncOffer() }
  return why
}

export function unpinDownloaded(version: string): void {
  if (pinned !== version) return
  pinned = null
  // The attempt did not install: a channel switch made meanwhile now takes effect (beta off drops the prerelease)
  if (deferredBeta !== null) { const beta = deferredBeta; deferredBeta = null; channelChanged(beta) }
  // 锁上时收回的提示放回去(锁着时跑过的检查已撤掉候选的话,就等下一轮检查);无人值守安装是先解锁、后放退出锁,那时由 exitLockChanged 放回
  if (!replacing) syncOffer()
}

/** The pin still holds and the package still matches (re-checked synchronously right before the point of no return). */
export function pinStillValid(version: string): boolean {
  return pinned === version && pinnable(version) === null
}

/** Install the pinned package, and only it. false = the pin no longer holds (nothing was done). */
export function installPinned(version: string): boolean {
  if (!pinStillValid(version)) return false
  installUpdate()
  return true
}

