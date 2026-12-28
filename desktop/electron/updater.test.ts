import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const updater = vi.hoisted(() => ({
  events: new Map<string, (...args: any[]) => void>(),
  feeds: [] as any[],
  sent: [] as any[],
  download: [] as Array<(token?: any) => Promise<void>>,
  reject: false,
  beta: false,
  current: '2.13.3',
  macSelf: { ok: false, reason: 'not-developer-id' },
  quitAndInstall: vi.fn(),
  native: new Map<string, Set<(...args: any[]) => void>>(),
  /** Squirrel.Mac 取包验签的结果:'update-downloaded' 成,'error' 验签没过 */
  squirrel: 'update-downloaded' as 'update-downloaded' | 'error',
  opened: [] as string[],
  /** 钉过去拉 yml 失败(例:这一版 GitHub 上没有 latest-mac.yml) */
  checkFails: false,
  relaunched: 0,
  sourcePref: 'auto',
  /** 每次钉源时 disableDifferentialDownload 设成了什么 */
  noDiff: [] as boolean[],
  /** 只让钉这一种 provider 时取 yml 失败('generic' = GitHub) */
  failProvider: null as string | null,
  /** 设了就等它放行才答钉源检查(模拟 GitHub 的 yml 慢) */
  checkGate: null as Promise<void> | null,
  /** 差量估算答什么、被叫了几次 */
  estimate: null as null | { download: number; total: number },
  estimates: 0,
  /** 差量对照的旧文件(mac update.zip / Windows installer.exe)在不在 */
  diffBase: true,
  /** GitHub 上 v<版本> 的 latest*.yml 换成这一份('fail' = 取不到);没设就按版本生成一份正常的 */
  yml: new Map<string, string>(),
  /** 设了就等它放行才答 yml(模拟 GitHub 慢) */
  ymlGate: null as Promise<void> | null,
  /** 读过哪些版本的 yml */
  ymlFetches: [] as string[],
  /** config.json 读不出来(不是没有这个文件) */
  configBroken: false,
  /** 设了就让钉源前删旧 blockmap 那一步等它放行;blockmapCalls = 走到那一步几次 */
  blockmapGate: null as Promise<void> | null,
  blockmapCalls: 0,
}))
const emitNative = (name: string, ...args: any[]) => { for (const cb of [...(updater.native.get(name) ?? [])]) cb(...args) }
vi.mock('electron', () => ({
  app: { isPackaged: true, getVersion: () => updater.current, getPath: () => '/Applications/Forsion.app/Contents/MacOS/Forsion', relaunch: () => { updater.relaunched++ }, exit: () => {} },
  BrowserWindow: { getAllWindows: () => [{ isDestroyed: () => false, webContents: { send: (_c: string, s: any) => updater.sent.push(s) } }] },
  shell: { openExternal: async (url: string) => { updater.opened.push(url) } },
  // Squirrel.Mac(Electron 原生 autoUpdater)
  autoUpdater: {
    on: (name: string, cb: any) => { if (!updater.native.has(name)) updater.native.set(name, new Set()); updater.native.get(name)!.add(cb) },
    removeListener: (name: string, cb: any) => { updater.native.get(name)?.delete(cb) },
    checkForUpdates: () => { setTimeout(() => emitNative(updater.squirrel, ...(updater.squirrel === 'error' ? [new Error('Code signature did not pass validation')] : [])), 0) },
  },
}))
vi.mock('./macSelfUpdate', () => ({ probeMacSelfInstall: async () => updater.macSelf }))
vi.mock('./differentialCache', async importOriginal => {
  const real = await importOriginal<typeof import('./differentialCache')>()
  return {
    ...real,
    differentialBaseExists: async () => updater.diffBase,
    dropStaleBlockmapFor: async (...args: Parameters<typeof real.dropStaleBlockmapFor>) => {
      updater.blockmapCalls++
      if (updater.blockmapGate) await updater.blockmapGate
      return real.dropStaleBlockmapFor(...args)
    },
  }
})
vi.mock('./differentialEstimate', () => ({ estimateDifferentialDownload: async () => { updater.estimates++; return updater.estimate } }))
vi.mock('electron-updater', () => ({ default: { autoUpdater: {
  set disableDifferentialDownload(v: boolean) { updater.noDiff.push(v) },
  get disableDifferentialDownload() { return updater.noDiff.at(-1) ?? false },
  isUpdateAvailable: async () => true,
  isUpdateSupported: async () => !updater.reject,
  isUserWithinRollout: async () => true,
  on: (name: string, cb: (...args: any[]) => void) => updater.events.set(name, cb),
  setFeedURL: (feed: any) => updater.feeds.push(feed),
  // 钉在哪个 tag / 官网记录上,就答哪个版本(和真的 generic / WebsiteUpdateProvider 一样)
  checkForUpdates: async () => {
    const feed = updater.feeds.at(-1)
    if (updater.checkGate) await updater.checkGate
    if (updater.checkFails || updater.failProvider === feed.provider) throw new Error('HttpError: 404 latest-mac.yml')
    const version = feed.provider === 'custom' ? feed.installer.version : /\/v([^/]+)$/.exec(feed.url)![1]
    if (updater.reject) return { isUpdateAvailable: false, updateInfo: { version } } // 例:minimumSystemVersion 高过本机
    updater.events.get('update-available')?.({ version, files: [{ size: 100 }] })
    return { isUpdateAvailable: true, updateInfo: { version } }
  },
  quitAndInstall: updater.quitAndInstall,
  downloadUpdate: (token: any) => (updater.download.shift() ?? (async () => updater.events.get('update-downloaded')!({ version: '2.13.4' })))(token),
} } }))
vi.mock('./distribution', () => ({ BUNDLE_EXTEND: true }))
vi.mock('./websiteUpdateProvider', () => ({ WebsiteUpdateProvider: class {} }))
vi.mock('./forsionHome', () => ({ forsionHomeDir: () => '/nonexistent-forsion-updater-test' }))
vi.mock('node:fs/promises', async importOriginal => ({
  ...await importOriginal<typeof import('node:fs/promises')>(),
  readFile: async () => {
    if (updater.configBroken) throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' })
    return JSON.stringify({ updater: { beta: updater.beta, source: updater.sourcePref } })
  },
}))

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
const answers = new Map<string, unknown>()
const json = (body: unknown) => ({ ok: true, json: async () => body })
/** GitHub tag 上的 latest*.yml:Windows exe + mac 两个架构的 zip,都带 sha512 */
const ymlFor = (version: string, files = [`Forsion-${version}-x64.exe`, `Forsion-${version}-arm64-mac.zip`, `Forsion-${version}-mac.zip`]) =>
  `version: ${version}\nfiles:\n${files.map((f) => `  - url: ${f}\n    sha512: abc==\n    size: 300\n`).join('')}path: ${files[0]}\nsha512: abc==\n`

beforeEach(() => {
  vi.resetModules()
  updater.events.clear(); updater.feeds.length = 0; updater.sent.length = 0; updater.download.length = 0; updater.reject = false; answers.clear()
  updater.beta = false; updater.current = '2.13.3'
  updater.macSelf = { ok: false, reason: 'not-developer-id' }; updater.quitAndInstall.mockClear(); updater.native.clear()
  updater.squirrel = 'update-downloaded'; updater.opened.length = 0; updater.checkFails = false; updater.relaunched = 0; updater.sourcePref = 'auto'
  updater.noDiff.length = 0; updater.failProvider = null; updater.checkGate = null; updater.estimate = null; updater.estimates = 0; updater.diffBase = true
  updater.yml.clear(); updater.ymlGate = null; updater.ymlFetches.length = 0; updater.configBroken = false
  updater.blockmapGate = null; updater.blockmapCalls = 0
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const tagYml = /\/releases\/download\/v([^/]+)\/latest[^/]*\.yml$/.exec(url)
    if (tagYml) {
      updater.ymlFetches.push(tagYml[1])
      if (updater.ymlGate) await updater.ymlGate
      const body = updater.yml.get(tagYml[1]) ?? ymlFor(tagYml[1])
      if (body === 'offline') throw new Error('offline') // 没答上(区别于 404 = 答了但没有)
      return body === 'fail' ? { ok: false, status: 404 } : { ok: true, text: async () => body }
    }
    for (const [k, v] of answers) if (url.includes(k)) return json(v)
    if (url.includes('raw.githubusercontent.com')) return { ok: false }
    throw new Error(`offline: ${url}`)
  }))
})
afterEach(() => { Object.defineProperty(process, 'platform', platform); vi.unstubAllGlobals() })

const site = (windows: Record<string, unknown>) => ({ platforms: { windows: { filename: 'Forsion-2.13.4-x64.exe', size: 100, ...windows } } })

const ghDownload = (version: string) => ({ provider: 'generic', url: `https://github.com/Changan-Su/Forsion/releases/download/v${version}`, useMultipleRangeRequest: false })
const CN = { country: 'CN', mainland_china: true }
const GB = { country: 'GB', mainland_china: false }

it.each([
  ['auto', CN], ['auto', GB], ['github', CN],
])('update source %s: a version only GitHub has is offered and downloaded from GitHub', async (pref, region) => {
  updater.sourcePref = pref
  answers.set('/website/config', site({ version: '2.13.3', sha512: 'abc==' }))
  answers.set('/auth/region', region)
  answers.set('/releases/latest', { tag_name: 'v2.13.4' })
  const { checkForUpdates } = await import('./updater')
  expect(await checkForUpdates()).toMatchObject({
    phase: 'available', version: '2.13.4', source: 'github', canSwitch: false, sourceVersions: { website: '2.13.3', github: '2.13.4' },
  })
  expect(updater.feeds).toEqual([ghDownload('2.13.4')])
})

it('update source website: a version only GitHub has is not offered, and the GitHub version still shows up once it answers', async () => {
  updater.sourcePref = 'website'
  let answerGithub!: () => void
  const real = globalThis.fetch as unknown as (url: string) => Promise<unknown>
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.includes('/releases/latest')) await new Promise<void>((resolve) => { answerGithub = resolve })
    return real(url)
  }))
  answers.set('/website/config', site({ version: '2.13.3' }))
  answers.set('/releases/latest', { tag_name: 'v2.14.0' })
  const { checkForUpdates, getUpdaterStatus } = await import('./updater')
  // GitHub 还没答:官网答上就够了,不等它
  expect(await checkForUpdates()).toMatchObject({ phase: 'not-available', sourceVersions: { website: '2.13.3' } })
  answerGithub()
  await vi.waitFor(() => expect(getUpdaterStatus()).toMatchObject({ phase: 'not-available', sourceVersions: { website: '2.13.3', github: '2.14.0' } }))
  expect(updater.feeds).toEqual([])
})

it.each([
  ['auto', CN, 'website'], ['auto', GB, 'github'], ['website', GB, 'website'], ['github', CN, 'github'],
])('update source %s: when both sides have the version it downloads from the expected one and can switch', async (pref, region, source) => {
  updater.sourcePref = pref
  answers.set('/website/config', site({ version: '2.13.4', sha512: 'abc==' }))
  answers.set('/auth/region', region)
  answers.set('/releases/latest', { tag_name: 'v2.13.4' })
  const { checkForUpdates } = await import('./updater')
  expect(await checkForUpdates()).toMatchObject({ phase: 'available', version: '2.13.4', source, canSwitch: true })
})

it.each(['fail', ymlFor('2.14.0', ['Forsion-2.14.0-arm64-mac.zip'])])('a GitHub release without an installer for this computer does not count, and nothing switches to it', async (yml) => {
  updater.yml.set('2.14.0', yml)
  answers.set('/website/config', site({ version: '2.13.3' }))
  answers.set('/auth/region', GB)
  answers.set('/releases/latest', { tag_name: 'v2.14.0' })
  const { checkForUpdates } = await import('./updater')
  expect(await checkForUpdates()).toMatchObject({ phase: 'not-available', sourceVersions: { website: '2.13.3', github: null } })
  // 官网先有了这一版:从官网下,不去 GitHub 那个空的 tag
  answers.set('/website/config', site({ version: '2.14.0', sha512: 'abc==' }))
  expect(await checkForUpdates()).toMatchObject({ phase: 'available', version: '2.14.0', source: 'website', canSwitch: false })
  expect(updater.feeds.every((feed) => feed.provider === 'custom')).toBe(true)
})

it('GitHub answers but its installer list does not: treated as GitHub not answering, not as nothing new', async () => {
  updater.yml.set('2.14.0', 'offline')
  answers.set('/releases/latest', { tag_name: 'v2.14.0' })
  const { checkForUpdates } = await import('./updater')
  expect(await checkForUpdates()).toMatchObject({ phase: 'error', error: 'unreachable' })
  answers.set('/website/config', site({ version: '2.13.4' }))
  expect((await checkForUpdates()).sourceVersions).toEqual({ website: '2.13.4' })
})

it('update source GitHub: looks at the website for this check when GitHub does not answer', async () => {
  updater.sourcePref = 'github'
  answers.set('/website/config', site({ version: '2.13.4', sha512: 'abc==' }))
  updater.failProvider = 'generic'
  const { checkForUpdates } = await import('./updater')
  expect(await checkForUpdates()).toMatchObject({ phase: 'available', version: '2.13.4', source: 'website', sourceVersions: { website: '2.13.4' } })
})

it('update source GitHub: a stalled download restarts from the website when it has the same version', async () => {
  updater.sourcePref = 'github'
  answers.set('/website/config', site({ version: '2.13.4', sha512: 'abc==' }))
  answers.set('/releases/latest', { tag_name: 'v2.13.4' })
  const { checkForUpdates, downloadUpdate, getUpdaterStatus } = await import('./updater')
  expect(await checkForUpdates()).toMatchObject({ phase: 'available', source: 'github' })
  updater.download.push(async () => { throw new Error('ECONNRESET') })
  await downloadUpdate()
  expect(updater.sent).toContainEqual(expect.objectContaining({ phase: 'downloading', source: 'website', fallbackFrom: 'github' }))
  expect(getUpdaterStatus()).toMatchObject({ phase: 'downloaded', version: '2.13.4', source: 'website' })
})

it('unreadable preferences: follows only the website for this check, so a chosen source is never replaced by Auto', async () => {
  updater.configBroken = true
  answers.set('/website/config', site({ version: '2.13.3' }))
  answers.set('/releases/latest', { tag_name: 'v2.13.4' })
  const { checkForUpdates } = await import('./updater')
  expect(await checkForUpdates()).toMatchObject({ phase: 'not-available' })
})

it('update source website with beta on: GitHub prereleases count, its stable releases do not', async () => {
  updater.sourcePref = 'website'; updater.beta = true
  answers.set('/website/config', site({ version: '2.13.3' }))
  answers.set('/releases?per_page=', [{ tag_name: 'v2.14.0' }])
  const { checkForUpdates } = await import('./updater')
  expect(await checkForUpdates()).toMatchObject({ phase: 'not-available' })
  answers.set('/releases?per_page=', [{ tag_name: 'v2.14.0' }, { tag_name: 'v2.14.1-beta.1', prerelease: true }])
  expect(await checkForUpdates()).toMatchObject({ phase: 'available', version: '2.14.1-beta.1', source: 'github' })
})

it('a stalled GitHub download says the website does not have the version yet, unless the disk is full or the website has it', async () => {
  answers.set('/website/config', site({ version: '2.13.3' }))
  answers.set('/releases/latest', { tag_name: 'v2.13.4' })
  const { checkForUpdates, downloadUpdate, getUpdaterStatus } = await import('./updater')
  await checkForUpdates()
  updater.download.push(async () => { throw new Error('ECONNRESET') })
  await downloadUpdate()
  expect(getUpdaterStatus()).toMatchObject({ phase: 'error', error: 'github-only', version: '2.13.4' })
  await checkForUpdates()
  updater.download.push(async () => { throw Object.assign(new Error('x'), { code: 'ENOSPC' }) })
  await downloadUpdate()
  expect(getUpdaterStatus()).toMatchObject({ phase: 'error', error: 'disk-full' })
  answers.set('/website/config', site({ version: '2.13.4' })) // 官网有这一版,但记录没有 sha512、这次用不上
  await checkForUpdates()
  updater.download.push(async () => { throw new Error('ECONNRESET') })
  await downloadUpdate()
  expect(getUpdaterStatus()).toMatchObject({ phase: 'error', error: 'ECONNRESET' })
})

it('changing the update source checks again right away, even while a check with the old source is still out', async () => {
  answers.set('/website/config', site({ version: '2.13.3' }))
  answers.set('/releases/latest', { tag_name: 'v2.13.4' })
  const { checkForUpdates, sourcePrefChanged, getUpdaterStatus } = await import('./updater')
  expect(await checkForUpdates()).toMatchObject({ phase: 'available', version: '2.13.4' })
  updater.sourcePref = 'website'
  sourcePrefChanged()
  await vi.waitFor(() => expect(getUpdaterStatus()).toMatchObject({ phase: 'not-available' }))
  // 旧来源的检查在等 GitHub 的 yml 时换到官网:旧结果不许播出去
  updater.sourcePref = 'auto'
  let release!: () => void
  updater.ymlGate = new Promise<void>((resolve) => { release = resolve })
  const old = checkForUpdates()
  await vi.waitFor(() => expect(updater.ymlFetches.length).toBeGreaterThan(1))
  updater.sent.length = 0
  updater.sourcePref = 'website'
  sourcePrefChanged()
  updater.ymlGate = null; release()
  await old
  await vi.waitFor(() => expect(getUpdaterStatus()).toMatchObject({ phase: 'not-available' }))
  expect(updater.sent.some((s) => s.phase === 'available')).toBe(false)
})

it('Linux: a version whose Linux package is not on GitHub yet is not offered (the website only tells that it is out)', async () => {
  Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })
  answers.set('/website/config', site({ version: '2.13.4', sha512: 'abc==' }))
  answers.set('/releases/latest', { tag_name: 'v2.13.4' })
  const { checkForUpdates } = await import('./updater')
  updater.yml.set('2.13.4', 'fail')
  expect(await checkForUpdates()).toMatchObject({ phase: 'not-available' })
  updater.yml.set('2.13.4', ymlFor('2.13.4', ['Forsion-2.13.4.AppImage']))
  expect(await checkForUpdates()).toMatchObject({ phase: 'available', version: '2.13.4', source: 'github', canSwitch: false })
})

it('changing the update source while downloading does not interrupt the download', async () => {
  answers.set('/website/config', site({ version: '2.13.3' }))
  answers.set('/releases/latest', { tag_name: 'v2.13.4' })
  const { checkForUpdates, downloadUpdate, sourcePrefChanged, getUpdaterStatus } = await import('./updater')
  await checkForUpdates()
  let finish!: () => void
  let token: any
  updater.download.push((t) => { token = t; return new Promise<void>((ok) => { finish = () => { updater.events.get('update-downloaded')!({ version: '2.13.4' }); ok() } }) })
  const downloading = downloadUpdate()
  await vi.waitFor(() => expect(token).toBeTruthy())
  updater.sourcePref = 'website'
  sourcePrefChanged()
  await new Promise((r) => setTimeout(r, 20))
  expect(getUpdaterStatus()).toMatchObject({ phase: 'downloading', version: '2.13.4' })
  expect(token.cancelled).toBe(false)
  finish(); await downloading
  expect(getUpdaterStatus()).toMatchObject({ phase: 'downloaded', version: '2.13.4' })
})

it('falls back to GitHub only when the website does not answer', async () => {
  answers.set('/releases/latest', { tag_name: 'v2.13.5' })
  const { checkForUpdates } = await import('./updater')
  expect(await checkForUpdates()).toMatchObject({ phase: 'available', version: '2.13.5', source: 'github' })
  answers.clear()
  expect(await checkForUpdates()).toMatchObject({ phase: 'error', error: 'unreachable' })
})

it('in mainland downloads from the website first and switches to GitHub once when it fails', async () => {
  answers.set('/website/config', site({ version: '2.13.4', sha512: 'abc==' }))
  answers.set('/auth/region', { country: 'CN', mainland_china: true })
  const { checkForUpdates, downloadUpdate, getUpdaterStatus } = await import('./updater')
  expect(await checkForUpdates()).toMatchObject({ phase: 'available', source: 'website' })
  expect(updater.feeds[0]).toMatchObject({ provider: 'custom', downloadUrl: 'https://forsion.net/api/website/download/windows', differential: false })
  expect(updater.noDiff).toEqual([true]) // 这条官网记录没有 blockmap(老 server):整包
  updater.download.push(async () => { throw new Error('ECONNRESET') })
  await downloadUpdate()
  expect(updater.feeds.at(-1)).toMatchObject({ provider: 'generic' })
  expect(updater.noDiff.at(-1)).toBe(false) // GitHub 照旧差量
  expect(updater.sent).toContainEqual(expect.objectContaining({ phase: 'downloading', source: 'github', fallbackFrom: 'website' }))
  expect(getUpdaterStatus()).toMatchObject({ phase: 'downloaded', source: 'github' })
})

it('in mainland a website record with a blockmap downloads from the versioned address with differential download on', async () => {
  answers.set('/website/config', site({ version: '2.13.4', sha512: 'abc==', blockmap: true }))
  answers.set('/auth/region', { country: 'CN', mainland_china: true })
  const { checkForUpdates, downloadUpdate, getUpdaterStatus } = await import('./updater')
  expect(await checkForUpdates()).toMatchObject({ phase: 'available', source: 'website' })
  expect(updater.feeds[0]).toMatchObject({
    provider: 'custom', differential: true,
    downloadUrl: 'https://forsion.net/api/website/download/windows/2.13.4/Forsion-2.13.4-x64.exe',
  })
  expect(updater.noDiff).toEqual([false])
  await downloadUpdate()
  expect(getUpdaterStatus()).toMatchObject({ phase: 'downloaded', source: 'website' })
})

it('does not use the website for Windows when its record has no sha512', async () => {
  answers.set('/website/config', site({ version: '2.13.4' }))
  answers.set('/auth/region', { country: 'CN', mainland_china: true })
  const { checkForUpdates } = await import('./updater')
  expect(await checkForUpdates()).toMatchObject({ phase: 'available', source: 'github' })
})

it('keeps the downloaded installer visible when a later check would fail', async () => {
  answers.set('/website/config', site({ version: '2.13.4' }))
  const { checkForUpdates, downloadUpdate } = await import('./updater')
  await checkForUpdates()
  await downloadUpdate()
  answers.clear()
  expect(await checkForUpdates()).toMatchObject({ phase: 'downloaded', version: '2.13.4' })
})

it('ends with nothing-new instead of hanging in checking when electron-updater rejects the pinned version', async () => {
  answers.set('/website/config', site({ version: '2.13.4' }))
  updater.reject = true
  const { checkForUpdates } = await import('./updater')
  expect(await checkForUpdates()).toMatchObject({ phase: 'not-available' })
})

it('shares one in-flight check between overlapping callers', async () => {
  answers.set('/website/config', site({ version: '2.13.4' }))
  const { checkForUpdates } = await import('./updater')
  const [a, b] = [checkForUpdates(), checkForUpdates()]
  expect(a).toBe(b)
  await a
  expect(updater.feeds).toHaveLength(1)
})

it('pins revision feed and UI identity without stripping its metadata', async () => {
  updater.current = '2.13.7+build.2'
  answers.set('/website/config', site({ version: '2.13.7+build.10' }))
  const { checkForUpdates } = await import('./updater')
  expect(await checkForUpdates()).toMatchObject({ phase: 'available', version: '2.13.7+build.10' })
  expect(updater.feeds[0].url).toMatch(/v2\.13\.7\+build\.10$/)
})

it.each(['website', 'github'])('stable channel rejects prereleases from %s, including incorrectly unflagged GitHub tags', async source => {
  if (source === 'website') answers.set('/website/config', site({ version: '2.14.0-beta.1' }))
  else answers.set('/releases/latest', { tag_name: 'v2.14.0-beta.1', prerelease: false })
  const { checkForUpdates } = await import('./updater')
  expect(await checkForUpdates()).toMatchObject({ phase: 'not-available' })
  expect(updater.feeds).toHaveLength(0)
})

it('beta opt-in selects highest eligible prerelease and can promote back to stable', async () => {
  updater.beta = true; updater.current = '2.13.8-beta.1'
  answers.set('/website/config', site({ version: '2.13.7+build.10' }))
  answers.set('/releases?per_page=', [
    { tag_name: 'v2.13.8-beta.2' }, { tag_name: 'v2.13.8-beta.10+build.2' },
    { tag_name: 'v2.13.9-rc.1', draft: true },
  ])
  const { checkForUpdates } = await import('./updater')
  expect(await checkForUpdates()).toMatchObject({ phase: 'available', version: '2.13.8-beta.10+build.2' })
  answers.set('/website/config', site({ version: '2.13.8' }))
  expect(await checkForUpdates()).toMatchObject({ phase: 'available', version: '2.13.8' })
})

it('turning beta off drops a downloaded prerelease so the next check offers stable instead of "restart to install"', async () => {
  updater.beta = true
  answers.set('/website/config', site({ version: '2.13.3' }))
  answers.set('/auth/region', { country: 'GB', mainland_china: false })
  answers.set('/releases?per_page=', [{ tag_name: 'v2.14.0-beta.1', prerelease: true }])
  updater.download.push(async () => updater.events.get('update-downloaded')!({ version: '2.14.0-beta.1' }))
  const { checkForUpdates, downloadUpdate, channelChanged } = await import('./updater')
  expect(await checkForUpdates()).toMatchObject({ phase: 'available', version: '2.14.0-beta.1' })
  await downloadUpdate()
  updater.beta = false
  channelChanged(false)
  expect(await checkForUpdates()).toMatchObject({ phase: 'not-available' })
})

it('turning beta off keeps a downloaded stable release', async () => {
  answers.set('/website/config', site({ version: '2.13.4' }))
  answers.set('/auth/region', { country: 'GB', mainland_china: false })
  const { checkForUpdates, downloadUpdate, channelChanged } = await import('./updater')
  await checkForUpdates()
  await downloadUpdate()
  channelChanged(false)
  expect(await checkForUpdates()).toMatchObject({ phase: 'downloaded', version: '2.13.4' })
})

it('names common local download failures with stable codes', async () => {
  const { downloadErrorCode } = await import('./updater')
  expect(downloadErrorCode(Object.assign(new Error('x'), { code: 'ENOSPC' }))).toBe('disk-full')
  expect(downloadErrorCode(Object.assign(new Error('x'), { code: 'EPERM' }))).toBe('no-permission')
  expect(downloadErrorCode(Object.assign(new Error('x'), { code: 'EBUSY' }))).toBe('file-busy')
  expect(downloadErrorCode(new Error('socket hang up'))).toBe('socket hang up')
})

it('a late "downloaded" event for a dropped prerelease is ignored (Codex review)', async () => {
  updater.beta = true
  answers.set('/website/config', site({ version: '2.13.3' }))
  answers.set('/auth/region', { country: 'GB', mainland_china: false })
  answers.set('/releases?per_page=', [{ tag_name: 'v2.14.0-beta.1', prerelease: true }])
  let finish!: () => void
  updater.download.push(() => new Promise<void>((resolve) => { finish = resolve }))
  const { checkForUpdates, downloadUpdate, channelChanged, getUpdaterStatus } = await import('./updater')
  await checkForUpdates()
  const downloading = downloadUpdate()
  await new Promise((r) => setTimeout(r, 0))
  channelChanged(false)
  updater.events.get('update-downloaded')!({ version: '2.14.0-beta.1' }) // 取消没赶上收尾
  finish()
  await downloading
  expect(getUpdaterStatus()).toMatchObject({ phase: 'idle' })
})

// ── macOS:Developer ID 签名的包应用内自装,ad-hoc 旧包退回浏览器开 .dmg ────────────────────────────────
const mac = (macos: Record<string, unknown> = {}) => ({ platforms: { macos: { version: '2.13.4', filename: 'Forsion-2.13.4-arm64.dmg', size: 200, ...macos } } })
const onMac = () => Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })

it('ad-hoc mac: offers the .dmg in the browser and never pins electron-updater', async () => {
  onMac()
  answers.set('/website/config', mac())
  answers.set('/auth/region', { country: 'CN', mainland_china: true })
  const { checkForUpdates, downloadUpdate, canInstallUpdate, openUpdateInstaller, installUpdate, getUpdaterStatus } = await import('./updater')
  expect(await checkForUpdates()).toMatchObject({ phase: 'available', version: '2.13.4', source: 'website', size: 200, manualInstall: true })
  await downloadUpdate()
  expect(updater.feeds).toEqual([])
  expect(getUpdaterStatus().phase).toBe('available')
  expect(canInstallUpdate()).toBe(false)
  installUpdate()
  expect(updater.quitAndInstall).not.toHaveBeenCalled()
  expect(await openUpdateInstaller()).toBe(true)
  expect(updater.opened).toEqual(['https://forsion.net/api/website/download/macos'])
})

it('Developer ID mac abroad: downloads the zip feed from GitHub, stages Squirrel, then quits and installs', async () => {
  onMac()
  updater.macSelf = { ok: true, reason: 'developer-id' }
  answers.set('/website/config', mac({ sha512: 'abc==' }))
  answers.set('/auth/region', { country: 'GB', mainland_china: false })
  const { checkForUpdates, downloadUpdate, canInstallUpdate, prepareInstall, installUpdate, openUpdateInstaller, getUpdaterStatus } = await import('./updater')
  expect(await checkForUpdates()).toMatchObject({ phase: 'available', source: 'github', manualInstall: false })
  expect(updater.feeds).toEqual([{ provider: 'generic', url: 'https://github.com/Changan-Su/Forsion/releases/download/v2.13.4', useMultipleRangeRequest: false }])
  expect(await openUpdateInstaller()).toBe(false)
  await downloadUpdate()
  expect(getUpdaterStatus()).toMatchObject({ phase: 'downloaded', version: '2.13.4' })
  expect(canInstallUpdate()).toBe(true)
  expect(await prepareInstall()).toBe(true)
  expect(updater.sent).toContainEqual(expect.objectContaining({ phase: 'downloaded', preparing: true }))
  expect(getUpdaterStatus()).toMatchObject({ phase: 'downloaded', preparing: false })
  installUpdate()
  expect(updater.quitAndInstall).toHaveBeenCalledTimes(1)
})

it('Developer ID mac: a Squirrel signature rejection falls back to the .dmg before anything is shut down', async () => {
  onMac()
  updater.macSelf = { ok: true, reason: 'developer-id' }
  updater.squirrel = 'error'
  answers.set('/website/config', mac())
  answers.set('/auth/region', { country: 'GB', mainland_china: false })
  const { checkForUpdates, downloadUpdate, canInstallUpdate, prepareInstall, installUpdate, getUpdaterStatus } = await import('./updater')
  await checkForUpdates()
  await downloadUpdate()
  expect(await prepareInstall()).toBe(false)
  expect(getUpdaterStatus()).toMatchObject({ phase: 'available', version: '2.13.4', source: 'github', manualInstall: true, selfInstallFailed: true })
  expect(updater.sent.some((s) => s.phase === 'error')).toBe(false)
  expect(canInstallUpdate()).toBe(false)
  installUpdate()
  expect(updater.quitAndInstall).not.toHaveBeenCalled()
  // 本次运行不再试自装:再检查也只给 .dmg
  updater.sent.length = 0
  const { channelChanged } = await import('./updater')
  channelChanged(false)
  expect(await checkForUpdates()).toMatchObject({ phase: 'available', manualInstall: true })
})

it.each([
  ['mainland', { country: 'CN', mainland_china: true }, 'auto'],
  ['unknown region', undefined, 'auto'],
  ['website chosen abroad', { country: 'GB', mainland_china: false }, 'website'],
])('Developer ID mac, %s: follows the website, which only has the .dmg, and never detours to GitHub', async (_name, region, source) => {
  onMac()
  updater.macSelf = { ok: true, reason: 'developer-id' }
  updater.sourcePref = source
  answers.set('/website/config', mac({ sha512: 'abc==' }))
  if (region) answers.set('/auth/region', region)
  const { checkForUpdates, downloadUpdate, openUpdateInstaller } = await import('./updater')
  expect(await checkForUpdates()).toMatchObject({ phase: 'available', source: 'website', size: 200, manualInstall: true })
  expect(updater.feeds).toEqual([])
  await downloadUpdate()
  expect(updater.feeds).toEqual([])
  expect(await openUpdateInstaller()).toBe(true)
  expect(updater.opened).toEqual(['https://forsion.net/api/website/download/macos'])
})

it('Developer ID mac abroad: a stalled GitHub download falls back to the .dmg instead of a dead error', async () => {
  onMac()
  updater.macSelf = { ok: true, reason: 'developer-id' }
  answers.set('/website/config', mac())
  answers.set('/auth/region', { country: 'GB', mainland_china: false })
  updater.download.push(async () => { throw new Error('ECONNRESET') })
  const { checkForUpdates, downloadUpdate, getUpdaterStatus } = await import('./updater')
  await checkForUpdates()
  await downloadUpdate()
  expect(getUpdaterStatus()).toMatchObject({ phase: 'available', source: 'github', manualInstall: true, selfInstallFailed: true })
})

it('Developer ID mac: a release without latest-mac.yml on GitHub still offers the .dmg', async () => {
  onMac()
  updater.macSelf = { ok: true, reason: 'developer-id' }
  updater.checkFails = true // GitHub 这一版只有 .dmg:generic 拉 latest-mac.yml 404
  answers.set('/website/config', mac())
  answers.set('/auth/region', { country: 'GB', mainland_china: false })
  const { checkForUpdates } = await import('./updater')
  expect(await checkForUpdates()).toMatchObject({ phase: 'available', source: 'github', manualInstall: true })
})

it('Developer ID mac: install-time recheck refuses a bundle that became read-only, and a beta toggle cannot drop a staged install', async () => {
  onMac()
  updater.macSelf = { ok: true, reason: 'developer-id' }
  answers.set('/website/config', mac())
  answers.set('/auth/region', { country: 'GB', mainland_china: false })
  const { checkForUpdates, downloadUpdate, prepareInstall, getUpdaterStatus } = await import('./updater')
  await checkForUpdates()
  await downloadUpdate()
  updater.macSelf = { ok: false, reason: 'read-only' }
  expect(await prepareInstall()).toBe(false)
  expect(updater.native.get('update-downloaded')?.size ?? 0).toBe(0) // Squirrel 根本没被叫起来
  expect(getUpdaterStatus()).toMatchObject({ phase: 'available', manualInstall: true, selfInstallFailed: true })
})

it('Developer ID mac: a staged beta survives turning beta off, and a Squirrel error after quitAndInstall relaunches instead of leaving a windowless app', async () => {
  onMac()
  updater.beta = true
  updater.macSelf = { ok: true, reason: 'developer-id' }
  answers.set('/website/config', mac({ version: '2.13.3' }))
  answers.set('/auth/region', { country: 'GB', mainland_china: false })
  answers.set('/releases?per_page=', [{ tag_name: 'v2.14.0-beta.1', prerelease: true }])
  updater.download.push(async () => updater.events.get('update-downloaded')!({ version: '2.14.0-beta.1' }))
  const { checkForUpdates, downloadUpdate, prepareInstall, channelChanged, installUpdate, getUpdaterStatus } = await import('./updater')
  await checkForUpdates()
  await downloadUpdate()
  const staging = prepareInstall()
  channelChanged(false) // 准备中关测试版:不作废
  expect(await staging).toBe(true)
  expect(getUpdaterStatus()).toMatchObject({ phase: 'downloaded', version: '2.14.0-beta.1' })
  installUpdate()
  expect(updater.quitAndInstall).toHaveBeenCalledTimes(1)
  emitNative('error', new Error('ShipItState.plist could not be written'))
  expect(updater.relaunched).toBe(1)
})

// 官网收了 mac 自动更新用的 zip(server 的 `macos-update`)之后:大陆的 mac 也和 Windows 一样从官网应用内更新
const macWithZip = (zip: Record<string, unknown> = {}) => ({ platforms: {
  macos: { version: '2.13.4', filename: 'Forsion-2.13.4-arm64.dmg', size: 200 },
  'macos-update': { version: '2.13.4', filename: 'Forsion-2.13.4-arm64.zip', size: 210, sha512: 'zip==', ...zip },
} })

it('Developer ID mac in mainland: downloads the website zip in-app, and can still switch to GitHub', async () => {
  onMac()
  updater.macSelf = { ok: true, reason: 'developer-id' }
  answers.set('/website/config', macWithZip())
  answers.set('/auth/region', { country: 'CN', mainland_china: true })
  const { checkForUpdates, downloadUpdate, getUpdaterStatus } = await import('./updater')
  expect(await checkForUpdates()).toMatchObject({ phase: 'available', source: 'website', manualInstall: false })
  expect(updater.feeds[0]).toMatchObject({ provider: 'custom', downloadUrl: 'https://forsion.net/api/website/download/macos-update', installer: { filename: 'Forsion-2.13.4-arm64.zip', sha512: 'zip==' } })
  expect(updater.noDiff).toEqual([true])
  updater.download.push(async () => { throw new Error('ECONNRESET') })
  await downloadUpdate()
  expect(updater.feeds.at(-1)).toMatchObject({ provider: 'generic' })
  expect(updater.sent).toContainEqual(expect.objectContaining({ phase: 'downloading', source: 'github', fallbackFrom: 'website' }))
  expect(getUpdaterStatus()).toMatchObject({ phase: 'downloaded', source: 'github' })
})

it.each([
  ['a differential website download (blockmaps first, no progress yet) gets 90 seconds', true, 'CN', 60_000, 100_000, 'generic'],
  ['a full website download is still called stalled after 30 seconds without progress', false, 'CN', 25_000, 40_000, 'generic'],
  ['a differential GitHub download also gets 90 seconds before its first progress', true, 'GB', 60_000, 100_000, 'custom'],
])('stall watchdog: %s', async (_name, blockmap, country, alive, dead, switchedTo) => {
  answers.set('/website/config', site({ version: '2.13.4', sha512: 'abc==', ...(blockmap ? { blockmap: true } : {}) }))
  answers.set('/auth/region', { country, mainland_china: country === 'CN' })
  const { checkForUpdates, downloadUpdate } = await import('./updater')
  await checkForUpdates()
  vi.useFakeTimers()
  try {
    let token: any
    updater.download.push((t) => new Promise((_ok, fail) => { token = t; t.onCancel(() => fail(new Error('cancelled'))) }))
    const pending = downloadUpdate()
    await vi.advanceTimersByTimeAsync(alive)
    expect(token.cancelled).toBe(false)
    await vi.advanceTimersByTimeAsync(dead - alive)
    expect(token.cancelled).toBe(true)
    await vi.advanceTimersByTimeAsync(1)
    await pending
    expect(updater.feeds.at(-1)).toMatchObject({ provider: switchedTo }) // 下不动就换另一边,和原来一样
  } finally { vi.useRealTimers() }
})

it('once a GitHub download has progressed, 30 seconds without progress is a stall again', async () => {
  answers.set('/website/config', site({ version: '2.13.4', sha512: 'abc==' }))
  answers.set('/auth/region', { country: 'GB', mainland_china: false })
  const { checkForUpdates, downloadUpdate } = await import('./updater')
  await checkForUpdates()
  vi.useFakeTimers()
  try {
    let token: any
    updater.download.push((t) => new Promise((_ok, fail) => { token = t; t.onCancel(() => fail(new Error('cancelled'))) }))
    const pending = downloadUpdate()
    await vi.advanceTimersByTimeAsync(20_000)
    updater.events.get('download-progress')!({ percent: 1, transferred: 1, total: 100 })
    await vi.advanceTimersByTimeAsync(25_000)
    expect(token.cancelled).toBe(false)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(token.cancelled).toBe(true)
    await vi.advanceTimersByTimeAsync(1)
    await pending
    expect(updater.feeds.at(-1)).toMatchObject({ provider: 'custom' })
  } finally { vi.useRealTimers() }
})

it.each([
  ['with a cached update.zip the differential start gets 90 seconds', true, 60_000, 100_000],
  ['without one (first in-app update after a .dmg install) it is a full download, stalled after 30 seconds', false, 25_000, 40_000],
])('stall watchdog, GitHub on a Developer ID mac: %s', async (_name, base, alive, dead) => {
  onMac()
  updater.macSelf = { ok: true, reason: 'developer-id' }
  answers.set('/website/config', mac({ sha512: 'abc==' }))
  answers.set('/auth/region', { country: 'GB', mainland_china: false })
  updater.diffBase = base
  const { checkForUpdates, downloadUpdate } = await import('./updater')
  expect(await checkForUpdates()).toMatchObject({ source: 'github', manualInstall: false })
  vi.useFakeTimers()
  try {
    let token: any
    updater.download.push((t) => new Promise((_ok, fail) => { token = t; t.onCancel(() => fail(new Error('cancelled'))) }))
    const pending = downloadUpdate()
    await vi.advanceTimersByTimeAsync(alive)
    expect(token.cancelled).toBe(false)
    await vi.advanceTimersByTimeAsync(dead - alive)
    expect(token.cancelled).toBe(true)
    await vi.advanceTimersByTimeAsync(1)
    await pending
  } finally { vi.useRealTimers() }
})

it('the GitHub feed makes electron-updater fetch the changed parts one range at a time (GitHub answers multi-range requests with 501)', async () => {
  answers.set('/website/config', site({ version: '2.13.4' }))
  answers.set('/auth/region', { country: 'GB', mainland_china: false })
  const { checkForUpdates } = await import('./updater')
  await checkForUpdates()
  const feed = updater.feeds.at(-1)
  expect(feed).toMatchObject({ provider: 'generic' })
  // 不是比对象字面量:交给 electron-updater 真的 providerFactory,看它建出来的源用不用多段
  const { createClient } = await import('electron-updater/out/providerFactory.js')
  const client = (f: any) => createClient(f, {} as any, { isUseMultipleRangeRequest: true, platform: 'win32', executor: null as any })
  expect(client(feed).isUseMultipleRangeRequest).toBe(false)
  const { useMultipleRangeRequest: _drop, ...withoutFlag } = feed
  expect(client(withoutFlag).isUseMultipleRangeRequest).toBe(true) // 不关就是多段:原来的样子
})

it('Developer ID mac in mainland: a website zip with a blockmap is fetched from the versioned address with differential download on', async () => {
  onMac()
  updater.macSelf = { ok: true, reason: 'developer-id' }
  answers.set('/website/config', macWithZip({ blockmap: true }))
  answers.set('/auth/region', { country: 'CN', mainland_china: true })
  const { checkForUpdates } = await import('./updater')
  expect(await checkForUpdates()).toMatchObject({ phase: 'available', source: 'website', manualInstall: false })
  expect(updater.feeds[0]).toMatchObject({ downloadUrl: 'https://forsion.net/api/website/download/macos-update/2.13.4/Forsion-2.13.4-arm64.zip', differential: true })
  expect(updater.noDiff).toEqual([false])
})

it.each([
  ['a different version (dmg rolled back or zip not imported yet)', { version: '2.13.5' }],
  ['no sha512', { sha512: undefined }],
  ['a NoExtend file', { filename: 'Forsion-NoExtend-2.13.4-arm64.zip' }],
  ['not a zip', { filename: 'Forsion-2.13.4-arm64.dmg' }],
])('Developer ID mac in mainland: a website update record with %s is not used, the website .dmg is offered instead', async (_name, zip) => {
  onMac()
  updater.macSelf = { ok: true, reason: 'developer-id' }
  answers.set('/website/config', macWithZip(zip))
  answers.set('/auth/region', { country: 'CN', mainland_china: true })
  const { checkForUpdates } = await import('./updater')
  expect(await checkForUpdates()).toMatchObject({ phase: 'available', source: 'website', manualInstall: true })
  expect(updater.feeds).toEqual([])
})

it('Windows never picks the mac update record', async () => {
  answers.set('/website/config', { platforms: { ...macWithZip().platforms, windows: { version: '2.13.4', filename: 'Forsion-2.13.4-x64.exe', size: 100, sha512: 'exe==' } } })
  answers.set('/auth/region', { country: 'CN', mainland_china: true })
  const { checkForUpdates } = await import('./updater')
  await checkForUpdates()
  expect(updater.feeds[0]).toMatchObject({ provider: 'custom', downloadUrl: 'https://forsion.net/api/website/download/windows', installer: { sha512: 'exe==' } })
})

// ── 后台自动下载:只给 GitHub 源(海外 / 测试版);官网源走 OSS 计费,照旧等用户点 ──────────────────────────
it('GitHub source is marked for background download, and the auto download finishes like a manual one', async () => {
  answers.set('/website/config', site({ version: '2.13.4' }))
  answers.set('/auth/region', { country: 'GB', mainland_china: false })
  const { checkForUpdates, downloadUpdate, getUpdaterStatus } = await import('./updater')
  expect(await checkForUpdates()).toMatchObject({ phase: 'available', source: 'github', autoDownload: true })
  await downloadUpdate({ auto: true, version: '2.13.4' })
  expect(getUpdaterStatus()).toMatchObject({ phase: 'downloaded', version: '2.13.4', source: 'github' })
})

it('website source is never downloaded automatically', async () => {
  answers.set('/website/config', site({ version: '2.13.4', sha512: 'abc==' }))
  answers.set('/auth/region', { country: 'CN', mainland_china: true })
  const { checkForUpdates, downloadUpdate, getUpdaterStatus } = await import('./updater')
  expect(await checkForUpdates()).toMatchObject({ phase: 'available', source: 'website', autoDownload: false })
  let started = 0
  updater.download.push(async () => { started++ })
  await downloadUpdate({ auto: true, version: '2.13.4' })
  expect(started).toBe(0)
  expect(getUpdaterStatus()).toMatchObject({ phase: 'available', source: 'website' })
})

it('a failed background download never falls back to the website: it quietly waits for the user, whose click still can', async () => {
  answers.set('/website/config', site({ version: '2.13.4', sha512: 'abc==' }))
  answers.set('/auth/region', { country: 'GB', mainland_china: false })
  const { checkForUpdates, downloadUpdate, getUpdaterStatus } = await import('./updater')
  expect(await checkForUpdates()).toMatchObject({ source: 'github', autoDownload: true })
  updater.download.push(async () => { throw new Error('ECONNRESET') })
  await downloadUpdate({ auto: true, version: '2.13.4' })
  expect(updater.feeds).toHaveLength(1) // 没钉去官网
  expect(getUpdaterStatus()).toMatchObject({ phase: 'available', source: 'github', autoDownload: false })
  expect(updater.sent.some((s) => s.phase === 'error')).toBe(false)
  await downloadUpdate({ auto: true, version: '2.13.4' }) // 清掉 autoDownload 之后不再自己重试
  expect(getUpdaterStatus()).toMatchObject({ phase: 'available' })
  updater.download.push(async () => { throw new Error('ECONNRESET') })
  await downloadUpdate() // 用户点的:照旧换官网
  expect(updater.feeds.at(-1)).toMatchObject({ provider: 'custom' })
  expect(getUpdaterStatus()).toMatchObject({ phase: 'downloaded', source: 'website' })
  // 下一轮定时检查见到 downloaded 原样返回,不会再标自动下载
  expect(await checkForUpdates()).toMatchObject({ phase: 'downloaded' })
})

it('Developer ID mac abroad: a failed background download does not give up on in-app install', async () => {
  onMac()
  updater.macSelf = { ok: true, reason: 'developer-id' }
  answers.set('/website/config', mac())
  answers.set('/auth/region', { country: 'GB', mainland_china: false })
  updater.download.push(async () => { throw new Error('ECONNRESET') })
  const { checkForUpdates, downloadUpdate, getUpdaterStatus } = await import('./updater')
  expect(await checkForUpdates()).toMatchObject({ source: 'github', manualInstall: false, autoDownload: true })
  await downloadUpdate({ auto: true, version: '2.13.4' })
  expect(getUpdaterStatus()).toMatchObject({ phase: 'available', manualInstall: false, autoDownload: false })
  expect(getUpdaterStatus().selfInstallFailed).toBeUndefined()
  await downloadUpdate() // 用户点的:默认那份下载成功
  expect(getUpdaterStatus()).toMatchObject({ phase: 'downloaded' })
})

it('the background download only takes the version the main window checked, and never a prerelease once beta is off', async () => {
  answers.set('/website/config', site({ version: '2.13.4' }))
  answers.set('/auth/region', { country: 'GB', mainland_china: false })
  let started = 0
  updater.download.push(async () => { started++ })
  const { checkForUpdates, downloadUpdate, getUpdaterStatus } = await import('./updater')
  await checkForUpdates()
  await downloadUpdate({ auto: true, version: '2.13.5' }) // 主窗查跳过时看的是另一版
  await downloadUpdate({ auto: true })
  expect(started).toBe(0)
  expect(getUpdaterStatus()).toMatchObject({ phase: 'available', version: '2.13.4' })
})

it('a beta announced by a check that raced "beta off" is not downloaded in the background', async () => {
  updater.beta = true
  answers.set('/website/config', site({ version: '2.13.3' }))
  answers.set('/auth/region', { country: 'GB', mainland_china: false })
  answers.set('/releases?per_page=', [{ tag_name: 'v2.13.4-beta.1' }])
  const { checkForUpdates, downloadUpdate, getUpdaterStatus } = await import('./updater')
  expect(await checkForUpdates()).toMatchObject({ phase: 'available', version: '2.13.4-beta.1', autoDownload: true })
  updater.beta = false // 在设置里关了测试版,channelChanged 没赶上
  let started = 0
  updater.download.push(async () => { started++ })
  await downloadUpdate({ auto: true, version: '2.13.4-beta.1' })
  expect(started).toBe(0)
  expect(getUpdaterStatus()).toMatchObject({ phase: 'available' })
})

it('Developer ID mac in mainland on beta: the website has no such version, so the GitHub zip downloads in the background', async () => {
  onMac()
  updater.macSelf = { ok: true, reason: 'developer-id' }
  updater.beta = true
  answers.set('/website/config', macWithZip())
  answers.set('/auth/region', { country: 'CN', mainland_china: true })
  answers.set('/releases?per_page=', [{ tag_name: 'v2.13.5-beta.1' }])
  const { checkForUpdates, downloadUpdate, getUpdaterStatus } = await import('./updater')
  expect(await checkForUpdates()).toMatchObject({ phase: 'available', version: '2.13.5-beta.1', source: 'github', manualInstall: false, autoDownload: true })
  updater.download.push(async () => updater.events.get('update-downloaded')!({ version: '2.13.5-beta.1' }))
  await downloadUpdate({ auto: true, version: '2.13.5-beta.1' })
  expect(getUpdaterStatus()).toMatchObject({ phase: 'downloaded', source: 'github' })
})

// ── Unattended install (installIfIdle): pin the downloaded package so nothing swaps it before quitAndInstall ──
const downloadedBeta = async () => {
  updater.beta = true
  answers.set('/website/config', site({ version: '2.13.3' }))
  answers.set('/auth/region', { country: 'GB', mainland_china: false })
  answers.set('/releases?per_page=', [{ tag_name: 'v2.14.0-beta.1', prerelease: true }])
  updater.download.push(async () => updater.events.get('update-downloaded')!({ version: '2.14.0-beta.1' }))
  const mod = await import('./updater')
  await mod.checkForUpdates()
  await mod.downloadUpdate()
  expect(mod.getUpdaterStatus()).toMatchObject({ phase: 'downloaded', version: '2.14.0-beta.1' })
  return mod
}

it('pin: refuses before anything is downloaded, and refuses a version other than the downloaded one', async () => {
  answers.set('/website/config', site({ version: '2.13.4' }))
  answers.set('/auth/region', { country: 'GB', mainland_china: false })
  const { checkForUpdates, downloadUpdate, pinDownloaded, installPinned } = await import('./updater')
  await checkForUpdates()
  expect(pinDownloaded('2.13.4')).toBe('not_downloaded')
  await downloadUpdate()
  expect(pinDownloaded('2.13.5')).toBe('version_mismatch')
  expect(installPinned('2.13.5')).toBe(false)
  expect(updater.quitAndInstall).not.toHaveBeenCalled()
  expect(pinDownloaded('2.13.4')).toBeNull()
  expect(pinDownloaded('2.13.5')).toBe('version_mismatch') // one pin at a time
  expect(installPinned('2.13.4')).toBe(true)
  expect(updater.quitAndInstall).toHaveBeenCalledTimes(1)
})

it('pin: a channel switch while pinned cannot drop the package, and a re-check cannot replace it', async () => {
  const { pinDownloaded, channelChanged, checkForUpdates, getUpdaterStatus, pinStillValid, installPinned } = await downloadedBeta()
  expect(pinDownloaded('2.14.0-beta.1')).toBeNull()
  updater.beta = false
  channelChanged(false) // would drop the prerelease (see "turning beta off drops a downloaded prerelease")
  expect(getUpdaterStatus()).toMatchObject({ phase: 'downloaded', version: '2.14.0-beta.1' })
  answers.set('/website/config', site({ version: '2.13.9' }))
  expect(await checkForUpdates()).toMatchObject({ phase: 'downloaded', version: '2.14.0-beta.1' })
  expect(pinStillValid('2.14.0-beta.1')).toBe(true)
  expect(installPinned('2.14.0-beta.1')).toBe(true)
  expect(updater.quitAndInstall).toHaveBeenCalledTimes(1)
})

it('pin: a channel switch made while pinned takes effect when the attempt is released without installing', async () => {
  const { pinDownloaded, unpinDownloaded, channelChanged, getUpdaterStatus, installPinned } = await downloadedBeta()
  expect(pinDownloaded('2.14.0-beta.1')).toBeNull()
  updater.beta = false
  channelChanged(false)
  expect(getUpdaterStatus()).toMatchObject({ phase: 'downloaded' })
  unpinDownloaded('2.14.0-beta.1') // e.g. someone came back: refused
  expect(getUpdaterStatus()).toMatchObject({ phase: 'idle' })
  expect(installPinned('2.14.0-beta.1')).toBe(false)
})

it('pin: once unpinned a channel switch drops the package again and the old version can no longer be installed', async () => {
  const { pinDownloaded, unpinDownloaded, channelChanged, getUpdaterStatus, installPinned } = await downloadedBeta()
  expect(pinDownloaded('2.14.0-beta.1')).toBeNull()
  unpinDownloaded('2.14.0-beta.1')
  updater.beta = false
  channelChanged(false)
  expect(getUpdaterStatus()).toMatchObject({ phase: 'idle' })
  expect(installPinned('2.14.0-beta.1')).toBe(false)
  expect(pinDownloaded('2.14.0-beta.1')).toBe('not_downloaded')
  expect(updater.quitAndInstall).not.toHaveBeenCalled()
})

it('pin: an ad-hoc mac (manual .dmg only) cannot be pinned', async () => {
  Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
  answers.set('/website/config', site({ version: '2.13.4' }))
  answers.set('/auth/region', { country: 'GB', mainland_china: false })
  const { checkForUpdates, pinDownloaded } = await import('./updater')
  await checkForUpdates()
  expect(pinDownloaded('2.13.4')).toBe('unsupported')
})

it('switches the source from the card before downloading, and the next check stays on it for this version', async () => {
  answers.set('/website/config', site({ version: '2.13.4', sha512: 'abc==' }))
  answers.set('/auth/region', { country: 'CN', mainland_china: true })
  const { checkForUpdates, switchUpdateSource, getUpdaterStatus } = await import('./updater')
  expect(await checkForUpdates()).toMatchObject({ phase: 'available', version: '2.13.4', source: 'website', canSwitch: true })
  const announced = updater.sent.length

  expect(await switchUpdateSource()).toBe(true)
  // 同一版的「有新版」只换来源:不重播成新提示、手动换过去的不在后台自动下
  expect(getUpdaterStatus()).toMatchObject({ phase: 'available', version: '2.13.4', source: 'github', autoDownload: false, canSwitch: true })
  expect(updater.sent.slice(announced).every((s) => s.phase === 'available')).toBe(true)
  expect(updater.feeds.at(-1)).toEqual({ provider: 'generic', url: 'https://github.com/Changan-Su/Forsion/releases/download/v2.13.4', useMultipleRangeRequest: false })

  // 定时检查:这一版照样先钉 GitHub(设置里的下载来源没改,仍是自动)
  expect(await checkForUpdates()).toMatchObject({ phase: 'available', source: 'github' })
  expect(updater.sourcePref).toBe('auto')

  // 换了版本:手动选的作废,回到按地区的顺序
  answers.set('/website/config', site({ version: '2.13.5', sha512: 'abc==', filename: 'Forsion-2.13.5-x64.exe' }))
  expect(await checkForUpdates()).toMatchObject({ phase: 'available', version: '2.13.5', source: 'website' })
})

it('keeps the card on the old source when the other one cannot be pinned before downloading', async () => {
  answers.set('/website/config', site({ version: '2.13.4', sha512: 'abc==' }))
  answers.set('/auth/region', { country: 'CN', mainland_china: true })
  const { checkForUpdates, switchUpdateSource, getUpdaterStatus } = await import('./updater')
  expect(await checkForUpdates()).toMatchObject({ source: 'website' })
  const feeds = updater.feeds.length
  updater.checkFails = true // GitHub 上这一版的 yml 取不到
  expect(await switchUpdateSource()).toBe(false)
  updater.checkFails = false
  expect(getUpdaterStatus()).toMatchObject({ phase: 'available', source: 'website' })
  // 试过 GitHub,又钉回官网
  expect(updater.feeds.slice(feeds).map((f) => f.provider)).toEqual(['generic', 'custom'])
})

it('offers no switch on the card when only one source carries this version', async () => {
  answers.set('/website/config', site({ version: '2.13.4' })) // 官网记录没有 sha512:官网给不了
  answers.set('/auth/region', { country: 'GB', mainland_china: false })
  const { checkForUpdates, switchUpdateSource } = await import('./updater')
  expect(await checkForUpdates()).toMatchObject({ phase: 'available', source: 'github', canSwitch: false })
  expect(await switchUpdateSource()).toBe(false)
})

const flush = () => new Promise((r) => setTimeout(r, 0))

it('a download clicked while the card is still switching waits for the switch and downloads from the new side', async () => {
  answers.set('/website/config', site({ version: '2.13.4', sha512: 'abc==' }))
  answers.set('/auth/region', { country: 'CN', mainland_china: true })
  const { checkForUpdates, switchUpdateSource, downloadUpdate, getUpdaterStatus } = await import('./updater')
  expect(await checkForUpdates()).toMatchObject({ source: 'website' })
  let release!: () => void
  updater.checkGate = new Promise<void>((r) => { release = r })
  let switchedFirst: boolean | null = null
  let released = false
  updater.download.push(async () => { switchedFirst = released; updater.events.get('update-downloaded')!({ version: '2.13.4' }) })
  const switching = switchUpdateSource()
  const downloading = downloadUpdate() // 用户在 GitHub 的 yml 回来之前就点了「下载」
  await flush()
  expect(updater.sent.some((s) => s.phase === 'downloading')).toBe(false)
  released = true; release()
  expect(await switching).toBe(true)
  await downloading
  expect(switchedFirst).toBe(true) // electron-updater 钉好 GitHub 才开始下
  expect(updater.sent.find((s) => s.phase === 'downloading')).toMatchObject({ source: 'github' })
  expect(getUpdaterStatus()).toMatchObject({ phase: 'downloaded', source: 'github' })
})

it('shows the differential size once per version and source, and puts it back after a failed switch', async () => {
  answers.set('/website/config', site({ version: '2.13.4', sha512: 'abc==', blockmap: true }))
  answers.set('/auth/region', { country: 'CN', mainland_china: true })
  updater.estimate = { download: 30, total: 100 }
  const { checkForUpdates, switchUpdateSource, getUpdaterStatus } = await import('./updater')
  await checkForUpdates(); await flush()
  expect(getUpdaterStatus()).toMatchObject({ source: 'website', size: 100, downloadSize: 30 })
  await checkForUpdates(); await flush() // 定时检查:不再重取 blockmap
  expect(getUpdaterStatus()).toMatchObject({ downloadSize: 30 })
  expect(updater.estimates).toBe(1)
  updater.failProvider = 'generic' // GitHub 钉不上,钉回官网
  expect(await switchUpdateSource()).toBe(false)
  await flush()
  expect(getUpdaterStatus()).toMatchObject({ source: 'website', downloadSize: 30 })
  expect(updater.estimates).toBe(1)
})

it('a GitHub source chosen on the card is not downloaded in the background by later checks, and a settings change drops the choice', async () => {
  answers.set('/website/config', site({ version: '2.13.4', sha512: 'abc==' }))
  answers.set('/auth/region', { country: 'CN', mainland_china: true })
  const { checkForUpdates, switchUpdateSource, sourcePrefChanged } = await import('./updater')
  await checkForUpdates()
  expect(await switchUpdateSource()).toBe(true)
  expect(await checkForUpdates()).toMatchObject({ source: 'github', autoDownload: false })
  sourcePrefChanged() // 设置里改了更新来源
  expect(await checkForUpdates()).toMatchObject({ source: 'website' })
})

// ── Downloaded and waiting for a restart while a newer version comes out ──────────────────────────────────────────
/** 2.13.4 已下好、等重启(海外 = GitHub 后台下;大陆 = 官网,用户点的);之后的检查从空的广播记录开始看 */
const downloaded = async (region: 'GB' | 'CN' = 'GB', record: Record<string, unknown> = {}) => {
  answers.set('/website/config', site({ version: '2.13.4', ...record }))
  answers.set('/auth/region', { country: region, mainland_china: region === 'CN' })
  const mod = await import('./updater')
  await mod.checkForUpdates()
  await mod.downloadUpdate(region === 'GB' ? { auto: true, version: '2.13.4' } : {})
  expect(mod.getUpdaterStatus()).toMatchObject({ phase: 'downloaded', version: '2.13.4' })
  updater.sent.length = 0
  return mod
}
const release = (version: string, record: Record<string, unknown> = {}) => answers.set('/website/config', site({ version, ...record }))
const ghFeed = (version: string) => ({ provider: 'generic', url: `https://github.com/Changan-Su/Forsion/releases/download/v${version}`, useMultipleRangeRequest: false })

it('downloaded and waiting: a newer GitHub release is checked quietly over plain HTTP and replaces the package only when its background download starts', async () => {
  const { checkForUpdates, downloadUpdate, getUpdaterStatus, pinDownloaded, unpinDownloaded } = await downloaded()
  release('2.13.5')
  const feeds = updater.feeds.length
  expect(await checkForUpdates()).toMatchObject({ phase: 'downloaded', version: '2.13.4', newerVersion: '2.13.5' })
  expect(updater.sent.map((s) => s.phase)).toEqual(['downloaded']) // 不广播 checking,卡片不闪
  expect(updater.ymlFetches).toEqual(['2.13.5']) // 自己读 GitHub 上那一版的 yml
  expect(updater.feeds).toHaveLength(feeds) // 查的时候不碰 electron-updater
  // 主窗开始下之前,手上这份照样能装(能锁定 = 阶段、版本、target 都还是它)
  expect(pinDownloaded('2.13.4')).toBeNull()
  unpinDownloaded('2.13.4')

  let finish!: () => void
  let pinDuring: unknown
  updater.download.push(() => new Promise<void>((ok) => {
    pinDuring = pinDownloaded('2.13.4')
    finish = () => { updater.events.get('update-downloaded')!({ version: '2.13.5' }); ok() }
  }))
  updater.download.push(async () => { throw new Error('a second download started') })
  const first = downloadUpdate({ auto: true, version: '2.13.5' })
  await vi.waitFor(() => expect(getUpdaterStatus()).toMatchObject({ phase: 'downloading', version: '2.13.5' }))
  expect(updater.feeds.slice(feeds)).toEqual([ghFeed('2.13.5')]) // 到真换的这一刻才钉 electron-updater
  expect(updater.sent).toContainEqual(expect.objectContaining({ phase: 'available', version: '2.13.5', source: 'github', autoDownload: true, manualInstall: false }))
  expect(pinDuring).toBe('not_downloaded') // 开始下的那一刻旧包就作废了
  await downloadUpdate({ auto: true, version: '2.13.5' }) // 主窗收到「有新版 2.13.5」又调一次:已经在下,不再起一份
  expect(updater.download).toHaveLength(1)
  finish(); await first
  expect(getUpdaterStatus()).toMatchObject({ phase: 'downloaded', version: '2.13.5', source: 'github' })
  expect(getUpdaterStatus().newerVersion).toBeUndefined()
  expect(pinDownloaded('2.13.4')).toBe('version_mismatch')
  expect(pinDownloaded('2.13.5')).toBeNull()
})

it.each(['website', 'auto', 'github'])('downloaded and waiting, update source %s: a newer version only GitHub has replaces the package only when GitHub is followed', async (pref) => {
  updater.sourcePref = pref
  const { checkForUpdates, getNewerUpdate, getUpdaterStatus } = await downloaded()
  answers.set('/releases/latest', { tag_name: 'v2.13.5' }) // 官网仍是 2.13.4
  const status = await checkForUpdates()
  expect(status).toMatchObject({ phase: 'downloaded', version: '2.13.4' })
  expect(status.newerVersion).toBe(pref === 'website' ? undefined : '2.13.5')
  expect(status.newerManual).toBeUndefined()
  if (pref === 'website') expect(await getNewerUpdate('2.13.5')).toBe('stale')
  expect(getUpdaterStatus()).toMatchObject({ phase: 'downloaded', version: '2.13.4' })
})

it.each([false, true])('downloaded and waiting: changing the update source leaves the package alone right then (locked for install: %s)', async (locked) => {
  updater.sourcePref = 'website'
  const { checkForUpdates, sourcePrefChanged, pinDownloaded, holdsUpdate, getUpdaterStatus } = await downloaded()
  answers.set('/releases/latest', { tag_name: 'v2.13.5' })
  if (locked) expect(pinDownloaded('2.13.4')).toBeNull()
  updater.sourcePref = 'github'
  sourcePrefChanged()
  await new Promise((r) => setTimeout(r, 20))
  expect(updater.sent).toEqual([])
  expect(getUpdaterStatus().newerVersion).toBeUndefined()
  expect(holdsUpdate('2.13.4')).toBe(true)
  // 之后的检查按新的来源来;锁定安装期间仍不动
  expect((await checkForUpdates()).newerVersion).toBe(locked ? undefined : '2.13.5')
})

it('downloaded and waiting in mainland: a version only GitHub has is offered on the card, never swapped in by itself', async () => {
  const { checkForUpdates, getUpdaterStatus } = await downloaded('CN', { sha512: 'abc==' })
  answers.set('/releases/latest', { tag_name: 'v2.13.5' }) // 官网仍是 2.13.4
  const status = await checkForUpdates()
  expect(status.newerVersion).toBeUndefined()
  expect(status).toMatchObject({ phase: 'downloaded', version: '2.13.4', newerManual: '2.13.5' })
  expect(getUpdaterStatus()).toMatchObject({ phase: 'downloaded', version: '2.13.4' })
})

it('downloaded and waiting: update source GitHub does not need the website to answer', async () => {
  updater.sourcePref = 'github'
  const { checkForUpdates } = await downloaded()
  answers.delete('/website/config')
  answers.set('/releases/latest', { tag_name: 'v2.13.5' })
  expect(await checkForUpdates()).toMatchObject({ phase: 'downloaded', version: '2.13.4', newerVersion: '2.13.5' })
})

it('downloaded and waiting: when nothing newer is out the check broadcasts nothing and leaves electron-updater alone', async () => {
  const { checkForUpdates } = await downloaded()
  const feeds = updater.feeds.length
  expect(await checkForUpdates()).toMatchObject({ phase: 'downloaded', version: '2.13.4' })
  expect(updater.sent).toEqual([])
  expect(updater.feeds).toHaveLength(feeds)
  expect(updater.ymlFetches).toEqual([])
})

it('downloaded and waiting: the check never pins electron-updater, so a tag carrying the wrong yml can neither echo "available" over the package nor break a pin', async () => {
  const { checkForUpdates, downloadUpdate, getUpdaterStatus, pinDownloaded, pinStillValid, unpinDownloaded } = await downloaded()
  release('2.13.5')
  updater.yml.set('2.13.5', ymlFor('2.13.4')) // v2.13.5 的 tag 上误放了 2.13.4 的 yml(以前钉过去会回声 update-available(2.13.4))
  const feeds = updater.feeds.length
  // 对不上 = GitHub 上没有这台能用的安装包:不自动换,只在卡片上提示(用户点了按正常检查的口径走)
  expect(await checkForUpdates()).toMatchObject({ phase: 'downloaded', version: '2.13.4', newerManual: '2.13.5' })
  expect(getUpdaterStatus().newerVersion).toBeUndefined()
  expect(updater.feeds).toHaveLength(feeds)
  expect(updater.sent).toEqual([expect.objectContaining({ phase: 'downloaded', version: '2.13.4', newerManual: '2.13.5' })])
  updater.sent.length = 0
  await downloadUpdate({ auto: true, version: '2.13.5' })
  expect(getUpdaterStatus()).toMatchObject({ phase: 'downloaded', version: '2.13.4' })
  // 双保险:已下载时 electron-updater 哪怕发了手上这一版的回声,也不把 downloaded 盖回 available,锁定照样有效
  expect(pinDownloaded('2.13.4')).toBeNull()
  // 锁定期间不提示更新的一版:锁上那一刻收回(只这一格)
  expect(updater.sent).toEqual([expect.objectContaining({ phase: 'downloaded', version: '2.13.4', newerManual: undefined })])
  updater.sent.length = 0
  updater.events.get('update-available')!({ version: '2.13.4', files: [{ size: 1 }] })
  expect(getUpdaterStatus()).toMatchObject({ phase: 'downloaded', version: '2.13.4' })
  expect(updater.sent).toEqual([])
  expect(pinStillValid('2.13.4')).toBe(true)
  unpinDownloaded('2.13.4')
})

it('downloaded and waiting: a newer release that would come from the website, or after a source chosen on the card, keeps the package and only offers it on the card', async () => {
  // 大陆:首选官网(OSS 计费),不替用户发起
  const cn = await downloaded('CN', { sha512: 'abc==' })
  release('2.13.5', { sha512: 'abc==' })
  let feeds = updater.feeds.length
  expect(await cn.checkForUpdates()).toMatchObject({ phase: 'downloaded', version: '2.13.4', newerManual: '2.13.5' })
  expect(cn.getUpdaterStatus().newerVersion).toBeUndefined()
  expect(updater.sent).toEqual([expect.objectContaining({ phase: 'downloaded', version: '2.13.4', newerManual: '2.13.5' })])
  expect(updater.feeds).toHaveLength(feeds)
  // 同一版连续核过:每轮照样发(内容不变,卡片不闪;晚打开的页面靠它补上),中间不发收回的那一条
  expect(await cn.checkForUpdates()).toMatchObject({ newerManual: '2.13.5' })
  expect(updater.sent).toHaveLength(2)
  expect(updater.sent.every((s) => s.newerManual === '2.13.5')).toBe(true)
  await cn.downloadUpdate({ auto: true, version: '2.13.5' }) // 主窗的后台下不认只提示的那一版
  expect(cn.getUpdaterStatus()).toMatchObject({ phase: 'downloaded', version: '2.13.4' })
  expect(cn.pinDownloaded('2.13.4')).toBeNull() // 旧包照样能装
  cn.unpinDownloaded('2.13.4')

  // 海外,但设置里改成了官网
  vi.resetModules(); updater.feeds.length = 0
  const site2 = await downloaded()
  updater.sourcePref = 'website'
  release('2.13.5', { sha512: 'abc==' }) // 官网给得了这一版(没 sha512 的话照样落到 GitHub,见下面大陆测试版那条)
  feeds = updater.feeds.length
  expect(await site2.checkForUpdates()).toMatchObject({ phase: 'downloaded', version: '2.13.4', newerManual: '2.13.5' })
  expect(site2.getUpdaterStatus().newerVersion).toBeUndefined()
  expect(updater.feeds).toHaveLength(feeds)

  // 海外、卡片上手动换到官网下的这一版:手动选过源的不在后台换(哪怕首选仍是 GitHub)
  vi.resetModules(); updater.feeds.length = 0; updater.sourcePref = 'auto'
  answers.set('/website/config', site({ version: '2.13.4', sha512: 'abc==' }))
  answers.set('/auth/region', { country: 'GB', mainland_china: false })
  const chosen = await import('./updater')
  expect(await chosen.checkForUpdates()).toMatchObject({ source: 'github' })
  expect(await chosen.switchUpdateSource()).toBe(true)
  await chosen.downloadUpdate()
  expect(chosen.getUpdaterStatus()).toMatchObject({ phase: 'downloaded', version: '2.13.4', source: 'website' })
  release('2.13.5', { sha512: 'abc==' })
  feeds = updater.feeds.length
  expect(await chosen.checkForUpdates()).toMatchObject({ phase: 'downloaded', version: '2.13.4', newerManual: '2.13.5' })
  expect(chosen.getUpdaterStatus().newerVersion).toBeUndefined()
  expect(updater.feeds).toHaveLength(feeds)
  expect(chosen.pinDownloaded('2.13.4')).toBeNull()
})

it('downloaded and waiting: a source switched by hand during the download counts as chosen for that version, so no automatic replacement follows', async () => {
  answers.set('/website/config', site({ version: '2.13.4', sha512: 'abc==' }))
  answers.set('/auth/region', { country: 'GB', mainland_china: false })
  const mod = await import('./updater')
  expect(await mod.checkForUpdates()).toMatchObject({ source: 'github' })
  let started!: () => void
  const running = new Promise<void>((r) => { started = r })
  updater.download.push((t) => new Promise<void>((_ok, fail) => { started(); t.onCancel(() => fail(new Error('cancelled'))) }))
  const downloading = mod.downloadUpdate()
  await running
  expect(await mod.switchUpdateSource()).toBe(true) // 下载中点「换官网」
  await downloading
  expect(mod.getUpdaterStatus()).toMatchObject({ phase: 'downloaded', version: '2.13.4', source: 'website' })
  release('2.13.5', { sha512: 'abc==' })
  expect(await mod.checkForUpdates()).toMatchObject({ phase: 'downloaded', version: '2.13.4', newerManual: '2.13.5' })
  expect(mod.getUpdaterStatus().newerVersion).toBeUndefined()
  expect(updater.ymlFetches).toEqual([])
})

it('downloaded and waiting: nothing is checked while the package is pinned, staged by Squirrel or being staged', async () => {
  const win = await downloaded()
  expect(win.pinDownloaded('2.13.4')).toBeNull()
  release('2.13.5')
  let feeds = updater.feeds.length
  expect(await win.checkForUpdates()).toMatchObject({ phase: 'downloaded', version: '2.13.4' })
  expect(updater.feeds).toHaveLength(feeds)
  expect(updater.sent).toEqual([])
  expect(win.pinStillValid('2.13.4')).toBe(true)

  vi.resetModules(); updater.feeds.length = 0; updater.sent.length = 0
  onMac()
  updater.macSelf = { ok: true, reason: 'developer-id' }
  answers.set('/website/config', mac({ sha512: 'abc==' }))
  answers.set('/auth/region', { country: 'GB', mainland_china: false })
  const m = await import('./updater')
  await m.checkForUpdates()
  await m.downloadUpdate()
  expect(m.getUpdaterStatus()).toMatchObject({ phase: 'downloaded', version: '2.13.4' })
  answers.set('/website/config', mac({ version: '2.13.5', sha512: 'abc==' }))
  feeds = updater.feeds.length
  const staging = m.prepareInstall() // Squirrel 正在取包验签
  expect(await m.checkForUpdates()).toMatchObject({ phase: 'downloaded', version: '2.13.4' })
  expect(await staging).toBe(true) // 取好了:下次退出就会装上它
  expect(await m.checkForUpdates()).toMatchObject({ phase: 'downloaded', version: '2.13.4' })
  expect(m.getUpdaterStatus().newerVersion).toBeUndefined()
  expect(updater.feeds).toHaveLength(feeds)
  expect(updater.ymlFetches).toEqual([])
})

it('downloaded and waiting on a Developer ID mac: a release whose GitHub yml has no zip for this mac is only offered on the card', async () => {
  onMac()
  updater.macSelf = { ok: true, reason: 'developer-id' }
  answers.set('/website/config', mac({ sha512: 'abc==' }))
  answers.set('/auth/region', { country: 'GB', mainland_china: false })
  const m = await import('./updater')
  await m.checkForUpdates()
  await m.downloadUpdate()
  expect(m.getUpdaterStatus()).toMatchObject({ phase: 'downloaded', version: '2.13.4' })
  answers.set('/website/config', mac({ version: '2.13.5', filename: 'Forsion-2.13.5-arm64.dmg', sha512: 'abc==' }))
  // 只发了 .dmg(Squirrel 换不了)
  updater.yml.set('2.13.5', ymlFor('2.13.5', ['Forsion-2.13.5-arm64.dmg', 'Forsion-2.13.5.dmg']))
  expect(await m.checkForUpdates()).toMatchObject({ phase: 'downloaded', version: '2.13.4', newerManual: '2.13.5' })
  expect(m.getUpdaterStatus().newerVersion).toBeUndefined()
  const arch = Object.getOwnPropertyDescriptor(process, 'arch')!
  try {
    Object.defineProperty(process, 'arch', { value: 'x64', configurable: true })
    // Intel mac:只有 arm64 的 zip
    updater.yml.set('2.13.5', ymlFor('2.13.5', ['Forsion-2.13.5-arm64-mac.zip', 'Forsion-2.13.5-arm64.dmg']))
    expect(await m.checkForUpdates()).toMatchObject({ phase: 'downloaded', version: '2.13.4', newerManual: '2.13.5' })
    expect(m.getUpdaterStatus().newerVersion).toBeUndefined()
    // 这台架构的 zip 在:算数(自动换,提示收回)
    updater.yml.set('2.13.5', ymlFor('2.13.5', ['Forsion-2.13.5-arm64-mac.zip', 'Forsion-2.13.5-mac.zip']))
    expect(await m.checkForUpdates()).toMatchObject({ phase: 'downloaded', version: '2.13.4', newerVersion: '2.13.5' })
    expect(m.getUpdaterStatus().newerManual).toBeUndefined()
  } finally { Object.defineProperty(process, 'arch', arch) }
})

it('downloaded and waiting: a failed background download of the newer version falls back to asking for it, without a stale "downloaded"', async () => {
  const { checkForUpdates, downloadUpdate, getUpdaterStatus, pinDownloaded } = await downloaded()
  release('2.13.5')
  await checkForUpdates()
  const feeds = updater.feeds.length
  updater.download.push(async () => { throw new Error('ECONNRESET') })
  await downloadUpdate({ auto: true, version: '2.13.5' })
  expect(getUpdaterStatus()).toMatchObject({ phase: 'available', version: '2.13.5', source: 'github', autoDownload: false })
  expect(updater.sent.some((s) => s.phase === 'error')).toBe(false)
  expect(updater.feeds.slice(feeds)).toEqual([ghFeed('2.13.5')]) // 只钉了 GitHub:后台下的不换到官网
  expect(pinDownloaded('2.13.4')).toBe('not_downloaded')
})

it('downloaded and waiting: an unreachable, empty or unusable check keeps the package (unusable = only offered on the card), and each check revokes the last candidate', async () => {
  const { checkForUpdates, downloadUpdate, getUpdaterStatus, pinDownloaded, unpinDownloaded } = await downloaded()
  const feeds = updater.feeds.length
  // 两边都没答上
  answers.delete('/website/config')
  expect(await checkForUpdates()).toMatchObject({ phase: 'downloaded', version: '2.13.4' })
  // 官网答了但这一档没有(关着测试版时只有测试包)
  release('2.13.5-beta.1')
  expect(await checkForUpdates()).toMatchObject({ phase: 'downloaded', version: '2.13.4' })
  // GitHub 没答上(断网):不知道,不提示
  release('2.13.5')
  updater.yml.set('2.13.5', 'offline')
  expect(await checkForUpdates()).toMatchObject({ phase: 'downloaded', version: '2.13.4' })
  expect(updater.sent).toEqual([])
  // GitHub 上那一版的 yml:没有(404)/ 版本对不上 / 没 sha512 / 坏的 = 答了但没有这台能用的安装包:不自动换,只提示(每轮发同一条,不收回)
  for (const bad of ['fail', ymlFor('2.13.4'), 'version: 2.13.5\nfiles:\n  - url: Forsion-2.13.5-x64.exe\n    size: 300\n', 'version: [2.13.5']) {
    updater.yml.set('2.13.5', bad)
    expect(await checkForUpdates()).toMatchObject({ phase: 'downloaded', version: '2.13.4', newerManual: '2.13.5' })
  }
  expect(updater.sent).toHaveLength(4)
  expect(updater.sent.every((s) => s.phase === 'downloaded' && s.version === '2.13.4' && s.newerManual === '2.13.5')).toBe(true)
  expect(getUpdaterStatus().newerVersion).toBeUndefined()
  expect(updater.feeds).toHaveLength(feeds)
  // 再一轮 GitHub 没答上:提示收回
  updater.yml.set('2.13.5', 'offline')
  expect(await checkForUpdates()).toMatchObject({ phase: 'downloaded', version: '2.13.4' })
  expect(getUpdaterStatus().newerManual).toBeUndefined()
  updater.yml.clear()

  // 核过一次之后,下一轮没核成(抛错 / 答了但不比手上新):候选当轮作废,收回 newerVersion,主窗再来下也不换
  for (const fail of [() => answers.delete('/website/config'), () => release('2.13.4')]) {
    release('2.13.5')
    expect(await checkForUpdates()).toMatchObject({ newerVersion: '2.13.5' })
    fail()
    expect(await checkForUpdates()).toMatchObject({ phase: 'downloaded', version: '2.13.4' })
    expect(getUpdaterStatus().newerVersion).toBeUndefined()
    await downloadUpdate({ auto: true, version: '2.13.5' })
    expect(getUpdaterStatus()).toMatchObject({ phase: 'downloaded', version: '2.13.4' })
  }
  // 检查在途时,上一轮的候选已经不作数
  release('2.13.5')
  expect(await checkForUpdates()).toMatchObject({ newerVersion: '2.13.5' })
  let open!: () => void
  updater.ymlGate = new Promise<void>((r) => { open = r })
  updater.ymlFetches.length = 0
  const check = checkForUpdates()
  await vi.waitFor(() => expect(updater.ymlFetches).toHaveLength(1))
  await downloadUpdate({ auto: true, version: '2.13.5' })
  expect(getUpdaterStatus()).toMatchObject({ phase: 'downloaded', version: '2.13.4' })
  open()
  expect(await check).toMatchObject({ phase: 'downloaded', version: '2.13.4', newerVersion: '2.13.5' })
  expect(updater.feeds).toHaveLength(feeds)
  expect(updater.sent.every((s) => s.phase === 'downloaded' && s.version === '2.13.4')).toBe(true)
  expect(pinDownloaded('2.13.4')).toBeNull()
  unpinDownloaded('2.13.4')
})

it('downloaded and waiting: when GitHub cannot be pinned at replacement time (refused or unreachable) the package stays', async () => {
  const { checkForUpdates, downloadUpdate, getUpdaterStatus, pinDownloaded, unpinDownloaded } = await downloaded()
  release('2.13.5')
  for (const fail of ['refused', 'unreachable'] as const) {
    expect(await checkForUpdates()).toMatchObject({ newerVersion: '2.13.5' })
    if (fail === 'refused') updater.reject = true // electron-updater 自己不认(minimumSystemVersion 等)
    else updater.failProvider = 'generic'
    await downloadUpdate({ auto: true, version: '2.13.5' })
    expect(getUpdaterStatus()).toMatchObject({ phase: 'downloaded', version: '2.13.4' })
    expect(getUpdaterStatus().newerVersion).toBeUndefined()
    expect(pinDownloaded('2.13.4')).toBeNull()
    unpinDownloaded('2.13.4')
    updater.reject = false; updater.failProvider = null
  }
  expect(updater.sent.every((s) => s.phase === 'downloaded' && s.version === '2.13.4')).toBe(true)
})

it('downloaded and waiting: a settings change while the check is out, an unreadable config or a silent website means no replacement', async () => {
  const { checkForUpdates, downloadUpdate, getUpdaterStatus, sourcePrefChanged, channelChanged } = await downloaded()
  release('2.13.5')
  // 查的期间改了下载来源 / 测试版开关:这一轮作废
  for (const change of [() => sourcePrefChanged(), () => channelChanged(true)]) {
    let open!: () => void
    updater.ymlGate = new Promise<void>((r) => { open = r })
    updater.ymlFetches.length = 0
    const check = checkForUpdates()
    await vi.waitFor(() => expect(updater.ymlFetches).toHaveLength(1))
    change()
    open()
    expect(await check).toMatchObject({ phase: 'downloaded', version: '2.13.4' })
    expect(getUpdaterStatus().newerVersion).toBeUndefined()
  }
  updater.ymlGate = null
  // 核过之后改了设置(这里是打开测试版):主窗再来下也不换,下次检查按新的设置重定
  expect(await checkForUpdates()).toMatchObject({ newerVersion: '2.13.5' })
  channelChanged(true)
  expect(getUpdaterStatus().newerVersion).toBeUndefined()
  await downloadUpdate({ auto: true, version: '2.13.5' })
  expect(getUpdaterStatus()).toMatchObject({ phase: 'downloaded', version: '2.13.4' })
  // config.json 读不出来(不是没有这个文件):不知道偏好,不换
  updater.configBroken = true
  expect(await checkForUpdates()).toMatchObject({ phase: 'downloaded', version: '2.13.4' })
  expect(getUpdaterStatus().newerVersion).toBeUndefined()
  updater.configBroken = false
  // 官网没答上、GitHub 答了更新的一版:不知道该先走哪边,不换
  answers.delete('/website/config')
  answers.set('/releases/latest', { tag_name: 'v2.13.5' })
  expect(await checkForUpdates()).toMatchObject({ phase: 'downloaded', version: '2.13.4' })
  expect(getUpdaterStatus().newerVersion).toBeUndefined()
  // 都恢复了才算
  release('2.13.5')
  expect(await checkForUpdates()).toMatchObject({ phase: 'downloaded', version: '2.13.4', newerVersion: '2.13.5' })
})

it('downloaded and waiting: a pin taken while the check is out keeps the package, and no replacement starts while shutting down', async () => {
  const { checkForUpdates, downloadUpdate, getUpdaterStatus, pinDownloaded, unpinDownloaded, pinStillValid, holdDownloadedWhile } = await downloaded()
  release('2.13.5')
  let open!: () => void
  updater.ymlGate = new Promise<void>((r) => { open = r })
  const feeds = updater.feeds.length
  const check = checkForUpdates()
  await vi.waitFor(() => expect(updater.ymlFetches).toEqual(['2.13.5'])) // 正卡在读 GitHub 的 yml
  expect(pinDownloaded('2.13.4')).toBeNull() // 无人值守安装这时锁住了
  open()
  expect(await check).toMatchObject({ phase: 'downloaded', version: '2.13.4' })
  expect(getUpdaterStatus().newerVersion).toBeUndefined()
  await downloadUpdate({ auto: true, version: '2.13.5' })
  expect(pinStillValid('2.13.4')).toBe(true)
  expect(updater.feeds).toHaveLength(feeds)
  unpinDownloaded('2.13.4')
  updater.ymlGate = null

  // 主窗来下、正钉 GitHub 时锁住了:不换
  expect(await checkForUpdates()).toMatchObject({ newerVersion: '2.13.5' })
  let pinOpen!: () => void
  updater.checkGate = new Promise<void>((r) => { pinOpen = r })
  const replacing = downloadUpdate({ auto: true, version: '2.13.5' })
  await vi.waitFor(() => expect(updater.feeds.at(-1)).toEqual(ghFeed('2.13.5')))
  expect(pinDownloaded('2.13.4')).toBeNull()
  pinOpen(); await replacing
  updater.checkGate = null
  expect(getUpdaterStatus()).toMatchObject({ phase: 'downloaded', version: '2.13.4' })
  expect(pinStillValid('2.13.4')).toBe(true)
  unpinDownloaded('2.13.4')

  // 锁定落在钉源前删旧 blockmap 那一下 await 里:共享的 feed 一下都不动
  expect(await checkForUpdates()).toMatchObject({ newerVersion: '2.13.5' })
  const feedsBefore = updater.feeds.length
  let mapOpen!: () => void
  updater.blockmapGate = new Promise<void>((r) => { mapOpen = r })
  updater.blockmapCalls = 0
  const replacing2 = downloadUpdate({ auto: true, version: '2.13.5' })
  await vi.waitFor(() => expect(updater.blockmapCalls).toBe(1))
  expect(pinDownloaded('2.13.4')).toBeNull()
  mapOpen(); await replacing2
  updater.blockmapGate = null
  expect(updater.feeds).toHaveLength(feedsBefore)
  expect(getUpdaterStatus()).toMatchObject({ phase: 'downloaded', version: '2.13.4' })
  expect(pinStillValid('2.13.4')).toBe(true)
  unpinDownloaded('2.13.4')

  // 退出锁(交互重启从问询到 quitAndInstall)期间:查到了也不换
  expect(await checkForUpdates()).toMatchObject({ newerVersion: '2.13.5' })
  let shuttingDown = true
  holdDownloadedWhile(() => shuttingDown)
  await downloadUpdate({ auto: true, version: '2.13.5' })
  expect(getUpdaterStatus()).toMatchObject({ phase: 'downloaded', version: '2.13.4' })
  shuttingDown = false // 用户在问询里取消了
  updater.download.push(async () => updater.events.get('update-downloaded')!({ version: '2.13.5' }))
  await downloadUpdate({ auto: true, version: '2.13.5' })
  expect(getUpdaterStatus()).toMatchObject({ phase: 'downloaded', version: '2.13.5' })
})

it('restart: installs only the version that was downloaded when the user clicked, even if it changes while the confirm dialog is open', async () => {
  updater.beta = true
  answers.set('/website/config', site({ version: '2.13.3' }))
  answers.set('/auth/region', { country: 'GB', mainland_china: false })
  answers.set('/releases?per_page=', [{ tag_name: 'v2.14.0-beta.1', prerelease: true }])
  updater.download.push(async () => updater.events.get('update-downloaded')!({ version: '2.14.0-beta.1' }))
  const mod = await import('./updater')
  await mod.checkForUpdates()
  await mod.downloadUpdate({ auto: true, version: '2.14.0-beta.1' })
  expect(mod.getUpdaterStatus()).toMatchObject({ phase: 'downloaded', version: '2.14.0-beta.1' })
  const { createRestartGuard, createShutdownLock } = await import('./restartGuard')
  const lock = createShutdownLock()
  mod.holdDownloadedWhile(() => lock.owner !== null) // 同 main.ts
  let busy = true
  let answer: ((yes: boolean) => void) | undefined
  const stops: string[] = []
  const guard = createRestartGuard({
    lock,
    inspect: async () => ({ tasks: busy ? 1 : 0, processes: 0 }),
    confirm: () => new Promise<boolean>((r) => { answer = r }),
    // 同 main.ts 的 restart:点的那一版还在才装,装不装在停引擎前定
    restart: async (install, bound) => {
      if (install && !mod.holdsUpdate(bound)) install = false
      const installNow = install && mod.holdsUpdate(bound)
      stops.push(installNow ? 'app_update' : 'app_quit')
      if (installNow && mod.holdsUpdate(bound)) mod.installUpdate()
    },
  })
  const held = mod.downloadedUpdate()
  expect(held).toBe('2.14.0-beta.1')
  const restarting = guard(true, held!)
  await vi.waitFor(() => expect(answer).toBeTypeOf('function')) // 问询框开着
  // 这时关了测试版(测试包作废)、又查到正式版 2.13.5,主窗发起后台下载
  updater.beta = false
  mod.channelChanged(false)
  release('2.13.5')
  expect(await mod.checkForUpdates()).toMatchObject({ phase: 'available', version: '2.13.5', autoDownload: true })
  updater.download.push(async () => updater.events.get('update-downloaded')!({ version: '2.13.5' }))
  await mod.downloadUpdate({ auto: true, version: '2.13.5' })
  expect(mod.getUpdaterStatus().phase).toBe('available') // 退出锁期间什么都不下
  answer!(true)
  expect(await restarting).toEqual({ ok: true })
  expect(stops).toEqual(['app_quit']) // 只重启不装,引擎拿到的也是 app_quit
  expect(updater.quitAndInstall).not.toHaveBeenCalled()

  // 锁放开后照常下;点的那一刻就是这一版的,照常装
  await mod.downloadUpdate({ auto: true, version: '2.13.5' })
  expect(mod.getUpdaterStatus()).toMatchObject({ phase: 'downloaded', version: '2.13.5' })
  busy = false
  expect(await guard(true, mod.downloadedUpdate()!)).toEqual({ ok: true })
  expect(stops).toEqual(['app_quit', 'app_update'])
  expect(updater.quitAndInstall).toHaveBeenCalledTimes(1)
})

it('downloaded and waiting: a newer beta is not taken once beta is off, whether or not the switch reached the updater first', async () => {
  updater.beta = true
  answers.set('/releases?per_page=', [])
  const { checkForUpdates, downloadUpdate, getUpdaterStatus, channelChanged } = await downloaded()
  answers.set('/releases?per_page=', [{ tag_name: 'v2.14.0-beta.1', prerelease: true }])
  expect(await checkForUpdates()).toMatchObject({ phase: 'downloaded', version: '2.13.4', newerVersion: '2.14.0-beta.1' })
  updater.beta = false // 设置里关了,channelChanged 还没到
  await downloadUpdate({ auto: true, version: '2.14.0-beta.1' })
  expect(getUpdaterStatus()).toMatchObject({ phase: 'downloaded', version: '2.13.4' })
  channelChanged(false)
  expect(getUpdaterStatus()).toMatchObject({ phase: 'downloaded', version: '2.13.4' }) // 手上的正式版照样能装
  expect(getUpdaterStatus().newerVersion).toBeUndefined()
})

it('downloaded and waiting in mainland on beta: the website has no such beta, so a newer beta still replaces it from GitHub', async () => {
  updater.beta = true
  answers.set('/website/config', site({ version: '2.13.3', sha512: 'abc==' }))
  answers.set('/auth/region', { country: 'CN', mainland_china: true })
  answers.set('/releases?per_page=', [{ tag_name: 'v2.14.0-beta.1', prerelease: true }])
  updater.download.push(async () => updater.events.get('update-downloaded')!({ version: '2.14.0-beta.1' }))
  const { checkForUpdates, downloadUpdate, getUpdaterStatus } = await import('./updater')
  expect(await checkForUpdates()).toMatchObject({ phase: 'available', source: 'github', autoDownload: true })
  await downloadUpdate({ auto: true, version: '2.14.0-beta.1' })
  expect(getUpdaterStatus()).toMatchObject({ phase: 'downloaded', version: '2.14.0-beta.1' })
  updater.ymlFetches.length = 0 // 上面查第一个测试版时核过它的安装包
  answers.set('/releases?per_page=', [{ tag_name: 'v2.14.0-beta.2', prerelease: true }, { tag_name: 'v2.14.0-beta.1', prerelease: true }])
  expect(await checkForUpdates()).toMatchObject({ phase: 'downloaded', version: '2.14.0-beta.1', newerVersion: '2.14.0-beta.2' })
  expect(updater.ymlFetches).toEqual(['2.14.0-beta.2'])
  updater.download.push(async () => updater.events.get('update-downloaded')!({ version: '2.14.0-beta.2' }))
  await downloadUpdate({ auto: true, version: '2.14.0-beta.2' })
  expect(updater.feeds.at(-1)).toEqual(ghFeed('2.14.0-beta.2'))
  expect(getUpdaterStatus()).toMatchObject({ phase: 'downloaded', version: '2.14.0-beta.2', source: 'github' })
})

// ── Downloaded and waiting: a newer version offered on the card ("Get the latest") ─────────────────────────────────
it('downloaded and waiting: "Get the latest" drops the package only once checked and starts the newer download right away, from the website too', async () => {
  const cn = await downloaded('CN', { sha512: 'abc==' })
  release('2.13.5', { sha512: 'abc==' })
  expect(await cn.checkForUpdates()).toMatchObject({ phase: 'downloaded', version: '2.13.4', newerManual: '2.13.5' })
  const feeds = updater.feeds.length
  updater.sent.length = 0
  let finish!: () => void
  updater.download.push(() => new Promise<void>((ok) => { finish = () => { updater.events.get('update-downloaded')!({ version: '2.13.5' }); ok() } }))
  expect(await cn.getNewerUpdate('2.13.5')).toBe('ok')
  // 用户点的:官网(大陆首选)也下,一次点击就开始下,不用再点「下载」
  expect(cn.getUpdaterStatus()).toMatchObject({ phase: 'downloading', version: '2.13.5', source: 'website' })
  expect(cn.getUpdaterStatus().newerManual).toBeUndefined()
  expect(updater.feeds.slice(feeds)).toEqual([expect.objectContaining({ provider: 'custom', installer: expect.objectContaining({ version: '2.13.5' }) })])
  expect(updater.sent).toContainEqual(expect.objectContaining({ phase: 'available', version: '2.13.5', source: 'website', manualInstall: false, autoDownload: false }))
  expect(cn.pinDownloaded('2.13.4')).toBe('not_downloaded')
  finish()
  await vi.waitFor(() => expect(cn.getUpdaterStatus()).toMatchObject({ phase: 'downloaded', version: '2.13.5', source: 'website' }))
  expect(cn.getUpdaterStatus().newerManual).toBeUndefined()
  expect(cn.pinDownloaded('2.13.5')).toBeNull()
})

it('downloaded and waiting: a click after the latest moved on (or for a version not on the card) keeps the package and offers the new latest instead', async () => {
  const cn = await downloaded('CN', { sha512: 'abc==' })
  release('2.13.5', { sha512: 'abc==' })
  expect(await cn.checkForUpdates()).toMatchObject({ newerManual: '2.13.5' })
  const feeds = updater.feeds.length
  expect(await cn.getNewerUpdate('2.13.6')).toBe('stale') // 卡片上提示的不是这一版
  release('2.13.6', { sha512: 'abc==' })
  expect(await cn.getNewerUpdate('2.13.5')).toBe('stale')
  expect(cn.getUpdaterStatus()).toMatchObject({ phase: 'downloaded', version: '2.13.4' })
  expect(updater.feeds).toHaveLength(feeds)
  await vi.waitFor(() => expect(cn.getUpdaterStatus()).toMatchObject({ phase: 'downloaded', version: '2.13.4', newerManual: '2.13.6' }))
  expect(updater.sent.some((s) => s.phase !== 'downloaded')).toBe(false)
  expect(cn.pinDownloaded('2.13.4')).toBeNull()
})

it('downloaded and waiting: no offer while the preferences cannot be read or the website did not answer, and a click while pinned or unreadable does nothing', async () => {
  const cn = await downloaded('CN', { sha512: 'abc==' })
  release('2.13.5', { sha512: 'abc==' })
  updater.configBroken = true
  expect(await cn.checkForUpdates()).toMatchObject({ phase: 'downloaded', version: '2.13.4' })
  expect(cn.getUpdaterStatus().newerManual).toBeUndefined()
  updater.configBroken = false
  // 官网没答上、GitHub 答了 2.13.5:不知道该先走哪边,不提示
  answers.delete('/website/config'); answers.set('/releases/latest', { tag_name: 'v2.13.5' })
  expect(await cn.checkForUpdates()).toMatchObject({ phase: 'downloaded', version: '2.13.4' })
  expect(cn.getUpdaterStatus().newerManual).toBeUndefined()
  expect(updater.sent).toEqual([])
  answers.delete('/releases/latest')
  release('2.13.5', { sha512: 'abc==' })
  expect(await cn.checkForUpdates()).toMatchObject({ newerManual: '2.13.5' })
  // 无人值守安装先锁再看空闲、没装就解锁:锁着时提示收回,解锁原样放回
  expect(cn.pinDownloaded('2.13.4')).toBeNull()
  expect(cn.getUpdaterStatus().newerManual).toBeUndefined()
  cn.unpinDownloaded('2.13.4')
  expect(cn.getUpdaterStatus()).toMatchObject({ phase: 'downloaded', version: '2.13.4', newerManual: '2.13.5' })
  // 锁定期间:提示收回,点了也不动,检查也不再提示
  expect(cn.pinDownloaded('2.13.4')).toBeNull()
  expect(cn.getUpdaterStatus().newerManual).toBeUndefined()
  const feeds = updater.feeds.length
  expect(await cn.getNewerUpdate('2.13.5')).toBe('busy')
  expect(await cn.checkForUpdates()).toMatchObject({ phase: 'downloaded', version: '2.13.4' })
  expect(cn.getUpdaterStatus().newerManual).toBeUndefined()
  expect(cn.pinStillValid('2.13.4')).toBe(true)
  cn.unpinDownloaded('2.13.4')
  // 点的那一刻偏好读不出:不动,提示收回(读失败 ≠ 能换)
  expect(await cn.checkForUpdates()).toMatchObject({ newerManual: '2.13.5' })
  updater.configBroken = true
  expect(await cn.getNewerUpdate('2.13.5')).toBe('failed')
  updater.configBroken = false
  expect(updater.feeds).toHaveLength(feeds)
  expect(cn.getUpdaterStatus()).toMatchObject({ phase: 'downloaded', version: '2.13.4' })
  expect(cn.getUpdaterStatus().newerManual).toBeUndefined()
  expect(await cn.checkForUpdates()).toMatchObject({ newerManual: '2.13.5' })
  // 点了之后、钉源核对回来之前改了下载来源:不动(钉只改 electron-updater 的下载来源,手上那份照样能装)
  let open!: () => void
  updater.checkGate = new Promise<void>((r) => { open = r })
  const click = cn.getNewerUpdate('2.13.5')
  await vi.waitFor(() => expect(updater.feeds.length).toBeGreaterThan(feeds))
  cn.sourcePrefChanged()
  open(); updater.checkGate = null
  expect(await click).toBe('busy')
  expect(cn.getUpdaterStatus()).toMatchObject({ phase: 'downloaded', version: '2.13.4' })
  expect(cn.getUpdaterStatus().newerManual).toBeUndefined()
  expect(cn.pinDownloaded('2.13.4')).toBeNull()
})

it('downloaded and waiting: when the download asked for on the card fails, nothing "downloaded" is left and the latest is offered for download again', async () => {
  const cn = await downloaded('CN', { sha512: 'abc==' })
  release('2.13.5', { sha512: 'abc==' })
  expect(await cn.checkForUpdates()).toMatchObject({ newerManual: '2.13.5' })
  updater.sent.length = 0
  updater.download.push(async () => { throw new Error('ECONNRESET') }, async () => { throw new Error('ECONNRESET') })
  expect(await cn.getNewerUpdate('2.13.5')).toBe('ok')
  // 和用户点「下载」一样先换一次源(GitHub);还不行不停在报错上,退回「有新版」(最新那一版)等用户再点「下载」
  await vi.waitFor(() => expect(updater.sent).toContainEqual(expect.objectContaining({ phase: 'downloading', version: '2.13.5', source: 'github', fallbackFrom: 'website' })))
  await vi.waitFor(() => expect(cn.getUpdaterStatus()).toMatchObject({ phase: 'available', version: '2.13.5', manualInstall: false, autoDownload: false }))
  expect(cn.getUpdaterStatus().percent).toBeUndefined()
  expect(updater.sent.some((s) => s.phase === 'error' || s.phase === 'downloaded')).toBe(false)
  expect(cn.pinDownloaded('2.13.4')).toBe('not_downloaded')
  // 再点「下载」就照常下
  updater.download.push(async () => updater.events.get('update-downloaded')!({ version: '2.13.5' }))
  await cn.downloadUpdate()
  expect(cn.getUpdaterStatus()).toMatchObject({ phase: 'downloaded', version: '2.13.5' })
})

it('downloaded and waiting on a Developer ID mac in mainland: a newer release the website only has as .dmg is offered, and the click opens that .dmg while the downloaded package stays installable', async () => {
  onMac()
  updater.macSelf = { ok: true, reason: 'developer-id' }
  answers.set('/website/config', macWithZip())
  answers.set('/auth/region', { country: 'CN', mainland_china: true })
  const m = await import('./updater')
  await m.checkForUpdates()
  await m.downloadUpdate()
  expect(m.getUpdaterStatus()).toMatchObject({ phase: 'downloaded', version: '2.13.4', source: 'website' })
  answers.set('/website/config', { platforms: { ...macWithZip().platforms, macos: { version: '2.13.5', filename: 'Forsion-2.13.5-arm64.dmg', size: 220 } } })
  const feeds = updater.feeds.length
  expect(await m.checkForUpdates()).toMatchObject({ phase: 'downloaded', version: '2.13.4', newerManual: '2.13.5' })
  expect(m.getUpdaterStatus().newerVersion).toBeUndefined()
  expect(m.downloadedUpdate()).toBe('2.13.4') // 旧包照样能装
  expect(await m.getNewerUpdate('2.13.5')).toBe('ok')
  // 交给「下载安装包」那条打开流程(官网的 .dmg),手上那份不作废、照样能重启安装,提示留着
  expect(updater.opened).toEqual(['https://forsion.net/api/website/download/macos'])
  expect(m.getUpdaterStatus()).toMatchObject({ phase: 'downloaded', version: '2.13.4', newerManual: '2.13.5' })
  expect(updater.feeds).toHaveLength(feeds)
  expect(m.downloadedUpdate()).toBe('2.13.4')
  expect(m.pinDownloaded('2.13.4')).toBeNull()
})

it('downloaded and waiting: a click while a check is in flight waits for that check instead of failing', async () => {
  const { checkForUpdates, getNewerUpdate, getUpdaterStatus } = await downloaded()
  release('2.13.5', { sha512: 'abc==' })
  updater.yml.set('2.13.5', 'fail') // GitHub 上没有这台能用的安装包:只提示(点了从官网下)
  expect(await checkForUpdates()).toMatchObject({ newerManual: '2.13.5' })
  let open!: () => void
  updater.ymlGate = new Promise<void>((r) => { open = r })
  updater.ymlFetches.length = 0
  const check = checkForUpdates() // 一开头撤了候选,等 GitHub 答
  await vi.waitFor(() => expect(updater.ymlFetches).toHaveLength(1))
  updater.download.push(async () => updater.events.get('update-downloaded')!({ version: '2.13.5' }))
  const click = getNewerUpdate('2.13.5')
  open(); updater.ymlGate = null
  await check
  expect(await click).toBe('ok')
  await vi.waitFor(() => expect(getUpdaterStatus()).toMatchObject({ phase: 'downloaded', version: '2.13.5' }))
})

it('downloaded and waiting: a click re-checks like the quiet check — a silent website, unreadable preferences or nobody answering means no pin, the package stays and the offer is taken back', async () => {
  const cn = await downloaded('CN', { sha512: 'abc==' })
  const offer = async (): Promise<void> => {
    release('2.13.5', { sha512: 'abc==' })
    expect(await cn.checkForUpdates()).toMatchObject({ phase: 'downloaded', version: '2.13.4', newerManual: '2.13.5' })
  }
  const feeds = updater.feeds.length
  // 官网 503、GitHub 恰好也是 2.13.5:不知道该先走哪边,不改从 GitHub 下
  await offer()
  answers.delete('/website/config'); answers.set('/releases/latest', { tag_name: 'v2.13.5' })
  expect(await cn.getNewerUpdate('2.13.5')).toBe('failed')
  expect(cn.getUpdaterStatus()).toMatchObject({ phase: 'downloaded', version: '2.13.4' })
  expect(cn.getUpdaterStatus().newerManual).toBeUndefined()
  answers.delete('/releases/latest')
  // 两边都没答上
  await offer()
  answers.delete('/website/config')
  expect(await cn.getNewerUpdate('2.13.5')).toBe('failed')
  expect(cn.getUpdaterStatus().newerManual).toBeUndefined()
  expect(updater.feeds).toHaveLength(feeds)
  expect(cn.downloadedUpdate()).toBe('2.13.4')
  expect(updater.sent.some((s) => s.phase !== 'downloaded')).toBe(false)
})

it('downloaded and waiting: before dropping the package the click checks the installer it would download (the GitHub yml as the quiet check reads it, the website record) and tries the next source when it does not hold', async () => {
  const gb = await downloaded() // 外区:先 GitHub
  release('2.13.5') // 官网这一版没 sha512:官网也给不了
  const empty = 'version: 2.13.5\nfiles: []\n' // 版本对得上、却没有安装包(钉得上,真下的时候才会失败)
  updater.yml.set('2.13.5', empty)
  expect(await gb.checkForUpdates()).toMatchObject({ phase: 'downloaded', version: '2.13.4', newerManual: '2.13.5' })
  const feeds = updater.feeds.length
  expect(await gb.getNewerUpdate('2.13.5')).toBe('failed')
  expect(updater.feeds).toHaveLength(feeds) // 没验过的不钉
  expect(gb.getUpdaterStatus()).toMatchObject({ phase: 'downloaded', version: '2.13.4' })
  expect(gb.getUpdaterStatus().newerManual).toBeUndefined()
  expect(gb.downloadedUpdate()).toBe('2.13.4')
  // 点的时候 GitHub 没答上:也不当「有」
  expect(await gb.checkForUpdates()).toMatchObject({ newerManual: '2.13.5' })
  updater.yml.set('2.13.5', 'offline')
  expect(await gb.getNewerUpdate('2.13.5')).toBe('failed')
  expect(updater.feeds).toHaveLength(feeds)
  expect(gb.getUpdaterStatus().newerManual).toBeUndefined()
  expect(gb.downloadedUpdate()).toBe('2.13.4')
  // 官网记录里本平台那一项正好是这一版、带 sha512:GitHub 验不过就从官网下
  updater.yml.set('2.13.5', empty)
  release('2.13.5', { sha512: 'abc==' })
  expect(await gb.checkForUpdates()).toMatchObject({ newerManual: '2.13.5' })
  expect(await gb.getNewerUpdate('2.13.5')).toBe('ok')
  expect(updater.feeds.slice(feeds)).toEqual([expect.objectContaining({ provider: 'custom', installer: expect.objectContaining({ version: '2.13.5', sha512: 'abc==' }) })])
  expect(gb.getUpdaterStatus()).toMatchObject({ phase: 'downloading', version: '2.13.5', source: 'website' })
})

it('downloaded and waiting: under the exit lock the offer is hidden and a click does nothing, even one made while a check is out; an unattended install that gives up puts it back once the lock is let go', async () => {
  const { createShutdownLock, createIdleInstall } = await import('./restartGuard')
  const m = await downloaded()
  const lock = createShutdownLock(() => m.exitLockChanged())
  m.holdDownloadedWhile(() => lock.owner !== null)
  release('2.13.5', { sha512: 'abc==' })
  updater.yml.set('2.13.5', 'fail') // GitHub 上没有这台能用的安装包:只提示(点了从官网下)
  expect(await m.checkForUpdates()).toMatchObject({ newerManual: '2.13.5' })
  // 重启问询框开着:提示收起;关掉放回
  expect(lock.tryAcquire('restart')).toBe(true)
  expect(m.getUpdaterStatus()).toMatchObject({ phase: 'downloaded', version: '2.13.4' })
  expect(m.getUpdaterStatus().newerManual).toBeUndefined()
  lock.release('restart')
  expect(m.getUpdaterStatus().newerManual).toBe('2.13.5')
  // 检查在途时问询框开了,这时(另一个窗口)点的:当场不算、不等检查;问询框取消、检查回来以后也不会开始下
  let open!: () => void
  updater.ymlGate = new Promise<void>((r) => { open = r })
  updater.ymlFetches.length = 0
  const check = m.checkForUpdates()
  await vi.waitFor(() => expect(updater.ymlFetches).toHaveLength(1))
  expect(lock.tryAcquire('restart')).toBe(true)
  const feeds = updater.feeds.length
  expect(await m.getNewerUpdate('2.13.5')).toBe('busy')
  lock.release('restart')
  open(); updater.ymlGate = null
  await check
  expect(updater.feeds).toHaveLength(feeds)
  expect(m.getUpdaterStatus()).toMatchObject({ phase: 'downloaded', version: '2.13.4', newerManual: '2.13.5' })
  // 无人值守安装照它真实的顺序:先取退出锁、锁定、看空闲;有人在用就先解锁、后放退出锁 —— 放锁那一刻提示放回
  const idle = createIdleInstall({
    lock, supported: () => true, quitting: () => false,
    pin: (v: string) => m.pinDownloaded(v), unpin: (v: string) => m.unpinDownloaded(v), pinValid: (v: string) => m.pinStillValid(v),
    osIdleSeconds: () => 0, voiceCall: async () => false, extendBusy: () => false,
    engine: async () => { throw new Error('unused') }, holdEngine: async () => { throw new Error('unused') },
    flush: async () => true, resetFlush: () => {}, beginQuit: () => {}, stopEngine: async () => {},
    install: () => false, quitStarted: async () => false, abortQuit: () => {},
  } as unknown as Parameters<typeof createIdleInstall>[0])
  updater.sent.length = 0
  expect(await idle({ version: '2.13.4', requireOsIdleSeconds: 60 })).toEqual({ ok: false, reason: 'os_active' })
  expect(updater.sent.map((s) => s.newerManual)).toEqual([undefined, '2.13.5']) // 取锁时收起,放锁时放回
  expect(m.getUpdaterStatus()).toMatchObject({ phase: 'downloaded', version: '2.13.4', newerManual: '2.13.5' })
  expect(m.pinStillValid('2.13.4')).toBe(false)
  expect(await m.getNewerUpdate('2.13.5')).toBe('ok')
})

it('downloaded and waiting: every check that confirms the offer sends it again (a page opened later still gets it), and a second click from another window is "busy", not a failure', async () => {
  const cn = await downloaded('CN', { sha512: 'abc==' })
  release('2.13.5', { sha512: 'abc==' })
  expect(await cn.checkForUpdates()).toMatchObject({ newerManual: '2.13.5' })
  updater.sent.length = 0
  expect(await cn.checkForUpdates()).toMatchObject({ newerManual: '2.13.5' })
  expect(updater.sent).toEqual([expect.objectContaining({ phase: 'downloaded', version: '2.13.4', newerManual: '2.13.5' })])
  const first = cn.getNewerUpdate('2.13.5')
  expect(await cn.getNewerUpdate('2.13.5')).toBe('busy')
  expect(await first).toBe('ok')
  expect(await cn.getNewerUpdate('2.13.5')).toBe('busy') // 已经换过去了
})

it('downloaded and waiting: when the download asked for on the card fails and the other source cannot even be pinned, the card goes back to the source that was used, so the next "Download" and its label match', async () => {
  const cn = await downloaded('CN', { sha512: 'abc==' })
  release('2.13.5', { sha512: 'abc==' })
  expect(await cn.checkForUpdates()).toMatchObject({ newerManual: '2.13.5' })
  updater.download.push(async () => { throw new Error('ECONNRESET') })
  updater.failProvider = 'generic' // 换到 GitHub 时它的 yml 取不到
  expect(await cn.getNewerUpdate('2.13.5')).toBe('ok')
  await vi.waitFor(() => expect(cn.getUpdaterStatus()).toMatchObject({ phase: 'available', version: '2.13.5', source: 'website', autoDownload: false }))
  expect(updater.feeds.at(-1)).toMatchObject({ provider: 'custom' }) // 钉回了官网
  updater.failProvider = null
  updater.download.push(async () => updater.events.get('update-downloaded')!({ version: '2.13.5' }))
  await cn.downloadUpdate()
  expect(cn.getUpdaterStatus()).toMatchObject({ phase: 'downloaded', version: '2.13.5', source: 'website' })
  // 磁盘满:换哪边都一样,照常报
  release('2.13.6', { sha512: 'abc==' })
  expect(await cn.checkForUpdates()).toMatchObject({ newerManual: '2.13.6' })
  updater.download.push(async () => { throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }) },
    async () => { throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }) })
  expect(await cn.getNewerUpdate('2.13.6')).toBe('ok')
  await vi.waitFor(() => expect(cn.getUpdaterStatus()).toMatchObject({ phase: 'error', error: 'disk-full' }))
})
