/**
 * 应用更新的「看谁的版本、从哪儿下」(纯函数)。桌面主进程与移动端更新检查共用。
 *
 * 「更新来源」一个设置管到底:选哪边就看哪边的版本、也先从哪边下。
 *  · **自动**(缺省):官网和 GitHub 两边都看,取较新的;一边没答上按另一边的结果。两边都有这一版时按地区下:
 *    中国大陆先走官网,其他地区(含港澳台)先走 GitHub,地区查不出先走官网;只有一边有就从那边下。
 *  · **官网 / GitHub**:只看选中的那边;那边没答上,这一次改看另一边。
 *  · 下不动时自动换另一边一次,前提是另一边有同一版。
 *  · 开了测试版:测试版只在 GitHub 上,选「官网」的人也看 GitHub 的测试版。
 * 「没答上」和「答了但没有」分开算:GitHub 发了版、但没有这台设备能用的安装包 = 答了但没有。
 * 住 desktop/shared/:web 镜像的构建上下文只带 desktop/shared(见 updateVersion.ts 头注)。
 */
import { isNewer, isPrerelease, parseReleaseVersion } from './updateVersion'

export const WEBSITE_API = 'https://forsion.net/api'

/** 用户偏好(桌面存 config.json 的 updater.source)。 */
export type UpdateSourcePref = 'auto' | 'website' | 'github'
/** 这一次实际从哪儿下。 */
export type UpdateSource = 'website' | 'github'

export function parseSourcePref(v: unknown): UpdateSourcePref {
  return v === 'website' || v === 'github' ? v : 'auto'
}

/** 一边的回答:undefined = 没答上(断网 / 超时),null = 答了但没有能用的版本。 */
export type SideAnswer<T extends { version: string } = { version: string }> = T | null | undefined

/**
 * 按更新来源定「最新版本」。返回选中那边给的原对象;null = 没有版本可用,undefined = 两边都没答上。
 * githubPre = GitHub 上最高的测试版,只在开了测试版、又选了「官网」时给:那时 GitHub 的正式版不算数。
 * 两边同一版时返回官网那份。
 */
export function pickLatest<T extends { version: string }>(
  pref: UpdateSourcePref, sides: { website: SideAnswer<T>; github: SideAnswer<T>; githubPre?: SideAnswer<T> },
): SideAnswer<T> {
  const { website, github, githubPre } = sides
  const newest = (a: SideAnswer<T>, b: SideAnswer<T>): SideAnswer<T> => (a && b ? (isNewer(b.version, a.version) ? b : a) : a || b || (a === null || b === null ? null : undefined))
  if (pref === 'github') return github !== undefined ? github : website
  if (pref === 'website') return website !== undefined ? newest(website, githubPre) : github
  return newest(website, github)
}

/** 两边现在各是什么版本(关于页那一行、弹窗底栏的小字用):没答上的那边没有这一格,null = 答了但没有。 */
export interface SourceVersions { website?: string | null; github?: string | null }

/** 官网答了、但还没有这一版(官网以后会有,所以测试版不算:官网不放测试版)。 */
export function websiteBehind(version: string | undefined, versions: SourceVersions | undefined): boolean {
  const site = versions?.website
  if (!version || site === undefined || isPrerelease(version)) return false
  return site === null || isNewer(version, site)
}

/** 下载顺序:第一个先试,下不动换第二个。mainland:true 大陆 / false 其他地区 / null 没探出来。 */
export function sourceOrder(pref: UpdateSourcePref, mainland: boolean | null): UpdateSource[] {
  const first: UpdateSource = pref === 'auto' ? (mainland === false ? 'github' : 'website') : pref
  return first === 'website' ? ['website', 'github'] : ['github', 'website']
}

/** `/api/auth/region` → 是不是中国大陆;坏形状 / 查不出国家 = null。 */
export function parseMainland(body: unknown): boolean | null {
  const b = body as { mainland_china?: unknown; country?: unknown } | null
  if (!b || typeof b !== 'object' || !b.country) return null
  return typeof b.mainland_china === 'boolean' ? b.mainland_china : b.country === 'CN'
}

/** `macos-update` = mac 应用内自动更新用的 zip(官网只当更新源,不在页面上列);`macos` 那份是给人下载的 dmg。 */
export type WebsitePlatform = 'windows' | 'macos' | 'android' | 'macos-update'
export interface WebsiteInstaller {
  version: string
  filename: string
  size?: number
  /** base64 的 SHA-512(electron-updater 校验用);老记录没有。 */
  sha512?: string
  /** 官网存了这一版的 blockmap(GitHub 导入的 exe / zip;老 server、手动上传的没有):能走差量下载。 */
  blockmap?: boolean
}
export type WebsiteInstallers = Partial<Record<WebsitePlatform, WebsiteInstaller>>

/** `/api/website/config` → 各平台已发布的安装包;形状不对返回 null(= 官网没答上)。 */
export function parseWebsiteInstallers(body: unknown): WebsiteInstallers | null {
  const platforms = (body as { platforms?: unknown } | null)?.platforms
  if (!platforms || typeof platforms !== 'object') return null
  const out: WebsiteInstallers = {}
  for (const key of ['windows', 'macos', 'android', 'macos-update'] as const) {
    const p = (platforms as Record<string, any>)[key]
    const version = String(p?.version || '').trim().replace(/^v/i, '')
    if (!p || !parseReleaseVersion(version)) continue
    out[key] = {
      version,
      filename: String(p.filename || ''),
      ...(Number.isFinite(p.size) && p.size > 0 ? { size: p.size } : {}),
      ...(typeof p.sha512 === 'string' && p.sha512 ? { sha512: p.sha512 } : {}),
      ...(p.blockmap === true ? { blockmap: true } : {}),
    }
  }
  return out
}

/** Both the declared GitHub flag and the version suffix restrict an entry to the preview channel. */
export function selectGitHubRelease(body: unknown, beta: boolean, onlyPre = false, accepts?: (release: Record<string, unknown>) => boolean): { version: string; body?: string; release: Record<string, unknown> } | null {
  const list = Array.isArray(body) ? body : [body]
  let best: { version: string; body?: string; release: Record<string, unknown> } | null = null
  for (const value of list) {
    if (!value || typeof value !== 'object') continue
    const release = value as Record<string, unknown>
    const parsed = parseReleaseVersion(release.tag_name)
    if (release.draft === true || !parsed || (accepts && !accepts(release))) continue
    const pre = release.prerelease === true || isPrerelease(parsed.version)
    if ((!beta && pre) || (onlyPre && !pre)) continue
    if (!best || isNewer(parsed.version, best.version)) best = {
      version: parsed.version, body: typeof release.body === 'string' ? release.body : undefined, release,
    }
  }
  return best
}

/** 这个包的「官网版本」看哪个平台:Linux 官网不放,跟 Windows 走(同一个 tag 一起出)。 */
export function websitePlatformFor(os: string): WebsitePlatform {
  return os === 'darwin' ? 'macos' : os === 'android' ? 'android' : 'windows'
}

/** 官网能不能直接给这个包:只放标准包(捆 Extend)的 Windows / mac,Linux 与 NoExtend 只能从 GitHub 下。 */
export function websiteCarries(os: string, bundleExtend: boolean): boolean {
  return bundleExtend && (os === 'win32' || os === 'darwin')
}

/**
 * 应用内更新从官网下这一份时用哪个地址、开不开差量。
 * 有 blockmap 的走带版本号的地址 `<api>/website/download/<平台>/<版本>/<文件名>`:electron-updater 取新版 blockmap
 * = 这个地址 + `.blockmap`,取当前版本的 = 把地址里的新版本号换成当前版本号 + `.blockmap`(Provider.getBlockMapFiles),
 * 所以版本号要原样出现在路径里(semver 的字符在路径里都合法,不转义,转义了就换不上)。
 * 没有 blockmap(老 server、手动上传的记录)照旧走 `<api>/website/download/<平台>`、整包下载。
 */
export function websiteDownload(api: string, platform: WebsitePlatform, installer: WebsiteInstaller): { url: string; differential: boolean } {
  if (installer.blockmap && installer.filename && /^[0-9A-Za-z.+-]+$/.test(installer.version)) {
    return { url: `${api}/website/download/${platform}/${installer.version}/${encodeURIComponent(installer.filename)}`, differential: true }
  }
  return { url: `${api}/website/download/${platform}`, differential: false }
}

/** 官网那份安装包正好是这个版本、而且不是 NoExtend 包(发包脚本按扩展名挑,挑错时宁可走 GitHub)。 */
export function websiteHas(installer: WebsiteInstaller | undefined, version: string): installer is WebsiteInstaller {
  return !!installer && installer.version === version && !/noextend/i.test(installer.filename)
}
