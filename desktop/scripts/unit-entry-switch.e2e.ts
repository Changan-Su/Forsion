/**
 * 公开 Unit 网页入口之间切换不用重新登录(2026-12-07):两个**不同源**的公开入口 × 同一个假账号服务
 * × 真 web 构建 + 真 unitWeb(projection public,同 /web/)+ 真 Unit 账号核验(unit/remoteAccount + unit/accountHttp)+ 真 Chromium。
 *
 * 布局:入口 H(home)= http://localhost:<PH>/web/,入口 P(同一运营方的另一个公开入口)= http://127.0.0.1:<PP>/web/。
 *   每个源前面一个小反代:/api/* 转给同一个假账号服务(打上 x-via: H / P),/auth/login 是登录页(记一笔),其余转给各自的 unitWeb。
 *   两个 Unit 用 remoteAccount 直连账号服务核访客令牌(打上 x-via: unit-H / unit-P)。
 *   H:inheritWebAccount、handoffTargets = [P 入口]、没有 loginVia;P:loginVia = H 入口、没有 handoffTargets。两边都声明云能力
 *   (amadeus,apiBase /api),没登录的访客会自动 login():P 去 H 要一次性交接码(#826,web/src/unitAccount.ts)。
 *
 * 钉:① H 继承旧 Web 登录(forsion_token=tok-alice),页面账号是 alice;
 *     ② 点过去:停在 P 入口、账号 alice;全程没去登录页;交接码只发一次、经 H 凭 alice 发;P 的 exchange 恰好一次;
 *        带 handoff 的地址只去过 P 入口;地址栏最后不带 handoff / account_state / token / unit-handoff;
 *     ③ 点回来:回到 H、仍是 alice,没去登录页,没有新的发码 / 换码;
 *     ④ 同一个浏览器新标签页直接开 P:也免登录到 alice(P 的登录是标签页级 sessionStorage,新标签页再交接一次);
 *     ⑤ 负对照(期望红,行首 NEG;台架断言「确实红了」):a. H 的 handoffTargets 去掉 P;b. P 去掉 loginVia;
 *     ⑥ 同一标签页先在 P 上是 bob,H 上登出 bob 再登 alice,再点过去,P 显示谁。panel 模式判红绿(面板带切换标记,
 *        P 必须落在 alice;令牌作废 / 身份缓存 30 秒 / 令牌仍有效三档都要);navigate 模式(裸跳、不带标记)只记录 INFO。
 *        三种:bob 的令牌被登出作废(Unit 身份缓存关 / 开 30 秒 = 生产缺省)、bob 的令牌登出后仍有效。
 *     ⑦ 手机「我」页里的入口行:当前那行不能点,点过去 / 点回来都免登录。
 *     ⑧ 头像与昵称:账号服务的资料接口给 alice 一张图和昵称 Alice;①②③④ 每一站左下角头像都得是那张图(不是首字母)、
 *        页面账号的昵称是 Alice。P 的身份(unit/account)不带头像昵称,靠页面另取资料(web/src/unitAccount.ts profileStatus)。
 *
 * 切换方式 SWITCH_VIA:
 *   panel(缺省):点左下角头像 → 头像面板 [data-testid="account-web-entries"] 里的 [data-web-entry="other" | "home"]
 *     (当前那行带 aria-current="true",也一并钉);
 *   navigate:在页面里 location.assign(<对方入口>),界面没做好时用它。负对照恒用 navigate(只测交接机制);⑥ 的准备步骤用 navigate,最后那一下随 SWITCH_VIA。
 *
 * 前置:node scripts/build-unit-web.mjs(产物在 desktop/unit-web-dist;改了 web / 渲染层要重建,panel 模式尤其要新构建)。
 * 跑:SWITCH_VIA=navigate npm run e2e:entryswitch   (用依赖里现成的 esbuild 编译后跑,不另下载 TS 运行器)
 *     或 SWITCH_VIA=navigate npx tsx scripts/unit-entry-switch.e2e.ts
 *     截图落 SHOT_DIR(缺省系统临时目录)。CHROMIUM_EXE 可覆盖浏览器;VERBOSE=1 打印账号服务收到的每一个请求。
 *     全绿退出码 0;有 FAIL 退出码 1(负对照的 NEG 行本来就该红,不计数)。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { randomBytes } from 'node:crypto'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core'
import { startUnitWeb } from '../electron/unitWeb'
import { resolveProduct } from '../shared/product'
import basic from '../products/basic.json'
import * as remoteAccountModule from '../../unit/remoteAccount'
import * as accountHttpModule from '../../unit/accountHttp'
// Unit 源码没有 package.json;Node 22 下 tsx 可能按 CommonJS 交出来(同 unit-public-extend.e2e.ts 的 readPackage)
const { createRemoteAccount } = (remoteAccountModule as unknown as { default?: typeof remoteAccountModule }).default ?? remoteAccountModule
const { createAccountHttp } = (accountHttpModule as unknown as { default?: typeof accountHttpModule }).default ?? accountHttpModule

const DIST = path.resolve(import.meta.dirname, '../unit-web-dist')
const SHOT_DIR = process.env.SHOT_DIR || os.tmpdir()
const SWITCH_VIA: 'panel' | 'navigate' = process.env.SWITCH_VIA === 'navigate' ? 'navigate' : 'panel'
const VERBOSE = process.env.VERBOSE === '1'
const LOGIN_PATH = '/auth/login'
const HOME_ID = 'entry-home'
const OTHER_ID = 'entry-other'
const CLOUD = { amadeus: { adapter: 'forsion-cloud-v1' as const, apiBase: '/api' } }

// 整体看门狗:服务器会让事件循环一直活着,卡住时也要退出
const watchdog = setTimeout(() => { console.error('台架超时(6 分钟),退出'); process.exit(2) }, 6 * 60_000)

function findChromium(): string {
  if (process.env.CHROMIUM_EXE) return process.env.CHROMIUM_EXE
  try {
    const p = chromium.executablePath()
    if (p && fs.existsSync(p)) return p
  } catch { /* 往下找 */ }
  const root = path.join(os.homedir(), 'Library/Caches/ms-playwright')
  for (const d of fs.readdirSync(root).filter((x) => x.startsWith('chromium-')).sort().reverse()) {
    for (const app of ['Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', 'Chromium.app/Contents/MacOS/Chromium']) {
      const p = path.join(root, d, 'chrome-mac-arm64', app)
      if (fs.existsSync(p)) return p
    }
  }
  throw new Error('找不到 chromium,设 CHROMIUM_EXE 环境变量')
}

const results: Array<{ name: string; ok: boolean }> = []
function check(name: string, ok: boolean, detail?: string): void {
  results.push({ name, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  | ' + detail : ''}`)
}
/** 负对照的那条原断言:只打印(期望红),不计入结果;调用方另用 check 钉「确实红了」。 */
function neg(name: string, ok: boolean, detail?: string): boolean {
  console.log(`NEG ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  | ' + detail : ''}`)
  return ok
}
const info = (line: string) => console.log(`INFO  ${line}`)

// ── 假账号服务(一份状态)──────────────────────────────────────────────
/** alice 的头像:一张 data: 图(和生产一样,资料接口给的是 data URL) */
const AVATAR = 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64">' +
  '<rect width="64" height="64" fill="#e2683c"/><circle cx="32" cy="25" r="12" fill="#fff"/><rect x="12" y="42" width="40" height="24" rx="12" fill="#fff"/></svg>').toString('base64')
const USERS: Record<string, { userId: string; username: string; nickname: string; avatar?: string }> = {
  'tok-alice': { userId: 'a1b2c3d4-0000-4000-8000-000000000001', username: 'alice', nickname: 'Alice', avatar: AVATAR },
  'tok-bob': { userId: 'b1b2c3d4-0000-4000-8000-000000000002', username: 'bob', nickname: 'Bob' },
}
const QUOTA = {
  dailyLimit: 100, dailyUsed: 30, dailyRemaining: 70, dailyPercent: 30, weeklyLimit: 500, weeklyUsed: 120, weeklyRemaining: 380, weeklyPercent: 24,
  weeklyResetAt: '2026-12-14', exchangeRate: 1, resetCardPricePoints: 100, resetCards: 0,
  background: { sharePercent: 15, dailyLimit: 15, dailyUsed: 0, dailyRemaining: 15, dailyPercent: 0, weeklyLimit: 75, weeklyUsed: 0, weeklyRemaining: 75, weeklyPercent: 0, autoMain: false, modelId: null },
}
const fake = {
  revoked: new Set<string>(),
  /** 一次性码 → 令牌(60 秒,用过作废) */
  codes: new Map<string, { token: string; expires: number; used: boolean }>(),
  /** false = 登出只回执、不作废令牌(⑥ 的「令牌仍有效」那一档) */
  logoutRevokes: true,
}
type Hit = { at: number; method: string; path: string; query: string; via: string; origin: string; auth: string; status: number; code?: string }
const hits: Hit[] = []
const unmatched = new Set<string>()

let H_ENTRY = '', P_ENTRY = ''
const bearerOf = (req: http.IncomingMessage) => /^Bearer (\S+)$/i.exec(String(req.headers.authorization || ''))?.[1] || ''
const live = (token: string) => !!USERS[token] && !fake.revoked.has(token)

async function readJson(req: http.IncomingMessage): Promise<any> {
  const chunks: Buffer[] = []
  for await (const c of req) chunks.push(Buffer.from(c))
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null') } catch { return null }
}

function accountService(req: http.IncomingMessage, res: http.ServerResponse): void {
  const url = new URL(req.url || '/', 'http://account.local')
  const token = bearerOf(req)
  const hit: Hit = { at: Date.now(), method: req.method || 'GET', path: url.pathname, query: url.search, via: String(req.headers['x-via'] || '?'),
    origin: String(req.headers.origin || ''), auth: token, status: 0 }
  hits.push(hit)
  const send = (status: number, body: unknown) => {
    hit.status = status
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify(body))
  }
  const key = `${req.method} ${url.pathname}`
  void (async () => {
    // 不带令牌的只有换码
    if (key === 'POST /api/auth/handoff/exchange') {
      const body = await readJson(req)
      const code = typeof body?.code === 'string' ? body.code : ''
      hit.code = code
      const entry = fake.codes.get(code)
      if (!entry || entry.used || entry.expires < Date.now() || !live(entry.token)) { send(400, { error: 'invalid_code' }); return }
      entry.used = true
      send(200, { token: entry.token })
      return
    }
    if (!live(token)) { send(401, { error: 'unauthorized' }); return }
    const user = USERS[token]!
    switch (key) {
      case 'GET /api/auth/unit-identity': send(200, { userId: user.userId, username: user.username, role: 'USER' }); return
      case 'GET /api/auth/me': send(200, { id: user.userId, username: user.username, role: 'USER', nickname: user.nickname, avatar: user.avatar ?? null }); return
      case 'GET /api/brain/users/me': send(200, { id: user.userId, username: user.username, nickname: user.nickname, avatar: user.avatar ?? null, membershipTier: null }); return
      case 'POST /api/auth/handoff': {
        const code = `hc-${randomBytes(8).toString('hex')}`
        fake.codes.set(code, { token, expires: Date.now() + 60_000, used: false })
        hit.code = code
        send(200, { code })
        return
      }
      case 'POST /api/auth/logout':
        if (fake.logoutRevokes) fake.revoked.add(token)
        send(200, { ok: true })
        return
      case 'GET /api/units/web-entries':
        send(200, { entries: [
          { id: 'home', url: H_ENTRY, name: { zh: '默认', en: 'Default' }, place: null, status: null },
          { id: 'other', url: P_ENTRY, name: { zh: '另一个入口', en: 'Other entry' }, place: { zh: '远方', en: 'Far' }, status: 'online' },
        ] })
        return
      // 页面启动 / 头像面板顺带读的几样(形状照 unit-public-extend.e2e.ts):给平常值,别让它报错
      case 'GET /api/announcements/pending': send(200, { announcement: null }); return
      case 'GET /api/features': send(200, {}); return
      case 'GET /api/token-quota/my': send(200, QUOTA); return
      case 'GET /api/credits/balance': send(200, { balance: 0 }); return
      case 'GET /api/invite/my-code': send(200, { code: 'ABCD1234', invitedCount: 0, totalReward: 0, claim: { eligible: false } }); return
      case 'GET /api/amadeus/vaults': send(200, { vaults: [] }); return
      case 'GET /api/amadeus/shared-with-me': send(200, { items: [] }); return
    }
    // 认得令牌但没有这个接口:404,绝不回 401(401 会让页面清登录、重新走 login)
    unmatched.add(key)
    send(404, { detail: 'not in fake account service' })
  })().catch((e) => { if (!res.headersSent) send(500, { error: String(e) }) })
}

// ── 每个源前面的小反代 ────────────────────────────────────────────────
type Front = 'H' | 'P'
const cfg = {
  /** H 的 handoffTargets(⑤a 去掉 P) */
  homeTargets: [] as string[],
  /** P 的 loginVia(⑤b 去掉) */
  otherLoginVia: '' as string,
  /** 登录页的行为:null = 停在登录页(主流程里出现即算红);令牌 = 当场登成这个人、带 token 回跳(⑥ 里 H 重新登录用) */
  loginAs: { H: null as string | null, P: null as string | null },
  /** Unit 核验访客令牌的身份缓存(毫秒);生产缺省 30 秒,主流程关掉 */
  identityCacheMs: 0,
}
const loginHits: Array<{ front: Front; url: string; at: number }> = []

function forward(req: http.IncomingMessage, res: http.ServerResponse, port: number, extra: Record<string, string>): void {
  const up = http.request({ host: '127.0.0.1', port, method: req.method, path: req.url, headers: { ...req.headers, ...extra } }, (r) => {
    res.writeHead(r.statusCode || 502, r.headers)
    r.pipe(res)
  })
  up.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end() })
  req.pipe(up)
}

function frontHandler(name: Front, accountPort: () => number, unitPort: () => number) {
  return (req: http.IncomingMessage, res: http.ServerResponse) => {
    const url = req.url || '/'
    const p = url.split('?')[0]!
    if (p.startsWith('/api/')) { forward(req, res, accountPort(), { 'x-via': name }); return }
    if (p === LOGIN_PATH) {
      loginHits.push({ front: name, url, at: Date.now() })
      const as = cfg.loginAs[name]
      const redirect = new URL(url, 'http://front.local').searchParams.get('redirect')
      if (as && redirect) {
        const back = new URL(redirect)
        back.searchParams.set('token', as)
        res.writeHead(302, { Location: back.href }); res.end(); return
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end('<!doctype html><meta charset="utf-8"><title>登录</title><h1 id="fake-login">登录页</h1>')
      return
    }
    // 给 localStorage 落种用的同源空白页(不是应用页面,不会跑应用代码)
    if (p === '/__seed') { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<!doctype html><title>seed</title>'); return }
    forward(req, res, unitPort(), {})
  }
}

const listen = (server: http.Server, port: number, host: string) => new Promise<number>((done, fail) => {
  server.once('error', fail)
  server.listen(port, host, () => { server.off('error', fail); done((server.address() as AddressInfo).port) })
})

// ── 页面侧工具 ────────────────────────────────────────────────────────
type Tracker = { docs: string[]; lastNavAt: number }
function track(page: Page): Tracker {
  const t: Tracker = { docs: [], lastNavAt: Date.now() }
  page.on('request', (r) => { if (r.isNavigationRequest() && r.frame() === page.mainFrame()) { t.docs.push(r.url()); t.lastNavAt = Date.now() } })
  page.on('framenavigated', (f) => { if (f === page.mainFrame()) t.lastNavAt = Date.now() })
  return t
}
const insideEntry = (href: string, entry: string) => {
  try { const u = new URL(href), e = new URL(entry); return u.origin === e.origin && u.pathname.startsWith(e.pathname) } catch { return false }
}
const DIRTY = ['handoff', 'account_state', 'token', 'unit-handoff', 'unit-switch']
const dirtyParams = (href: string) => { try { const u = new URL(href); return DIRTY.filter((k) => u.searchParams.has(k)) } catch { return DIRTY } }
/** 导航链的可读形式:只留源 + 路径 + 查询键(码和令牌不打) */
const brief = (href: string) => {
  try {
    const u = new URL(href)
    const who = u.origin === new URL(H_ENTRY).origin ? 'H' : u.origin === new URL(P_ENTRY).origin ? 'P' : u.origin
    const keys = [...u.searchParams.keys()]
    return `${who}${u.pathname}${keys.length ? '?' + keys.join('&') : ''}`
  } catch { return href }
}

type Snap = { href: string; booted: boolean; ribbon: boolean; ready: string; loginPage: boolean; user: string | null; timedOut?: boolean }
async function readPage(page: Page) {
  return page.evaluate(() => ({ href: location.href, booted: typeof (window as any).tangu?.authStatus === 'function',
    ribbon: !!document.querySelector('.rb'), ready: document.readyState, loginPage: !!document.getElementById('fake-login') }))
}
async function whoIs(page: Page): Promise<string | null> {
  return page.evaluate(async () => {
    const s = await (window as any).tangu.authStatus()
    return s?.loggedIn && s.tokenValid !== false ? (s.username ?? null) : null
  }).catch(() => null)
}
/** 等页面停稳:到了 want 入口、应用起来、地址干净、读得到登录身份就返回;停在别处且 quietMs 内没有新导航也返回(负对照)。
 *  绝不在跳转途中读身份。 */
async function settle(page: Page, t: Tracker, want: string, timeoutMs = 25_000, quietMs = 5_000): Promise<Snap> {
  const t0 = Date.now()
  t.lastNavAt = t0 // 「安静」从这次等待算起:别把切换前那张旧页面当成停稳了
  let last: Omit<Snap, 'user'> | null = null
  while (Date.now() - t0 < timeoutMs) {
    await new Promise((r) => setTimeout(r, 250))
    const s = await readPage(page).catch(() => null)
    if (!s) continue
    last = s
    const quiet = Date.now() - t.lastNavAt > quietMs && s.ready === 'complete'
    if (insideEntry(s.href, want) && s.booted && s.ribbon && !dirtyParams(s.href).length) {
      const user = await whoIs(page)
      if (user || quiet) return { ...s, user }
    } else if (quiet && (s.ribbon || s.loginPage)) {
      return { ...s, user: s.booted ? await whoIs(page) : null }
    }
  }
  const s = last ?? { href: page.url(), booted: false, ribbon: false, ready: '?', loginPage: false }
  return { ...s, user: s.booted ? await whoIs(page) : null, timedOut: true }
}
type Face = { img: string | null; loaded: boolean; letter: string | null; nickname: string | null; shown: string | null }
/** 左下角头像画的是图(真加载出来了)还是首字母,页面账号接口给的昵称,以及账号卡上显示的名字(悬停提示)。
 *  账号卡挂上后才去取资料,最多等 10 秒。 */
async function faceOf(page: Page, waitMs = 10_000): Promise<Face> {
  const t0 = Date.now()
  let last: Face = { img: null, loaded: false, letter: null, nickname: null, shown: null }
  while (Date.now() - t0 < waitMs) {
    last = await page.evaluate(async () => {
      const el = document.querySelector('.rb .ribbon-account .account-avatar')
      const s = await (window as any).tangu?.authStatus?.().catch(() => null)
      const img = el instanceof HTMLImageElement ? el : null
      return { img: img ? img.getAttribute('src') : null, loaded: !!img && img.complete && img.naturalWidth > 0,
        letter: el && !img ? (el.textContent || '').trim() : null,
        nickname: typeof s?.nickname === 'string' ? s.nickname : null,
        shown: el?.closest('[title]')?.getAttribute('title') ?? null }
    }).catch(() => last)
    if (last.loaded && last.nickname && last.shown === last.nickname) return last
    await new Promise((r) => setTimeout(r, 300))
  }
  return last
}
const faceOk = (f: Face) => f.img === AVATAR && f.loaded && f.nickname === 'Alice' && f.shown === 'Alice'
const faceShow = (f: Face) => `头像=${f.img ? `${f.img === AVATAR ? 'alice 的图' : '别的图'}${f.loaded ? '' : '(没加载出来)'}` : `首字母「${f.letter ?? '?'}」`}` +
  ` 昵称=${f.nickname ?? '(没有)'} 账号卡显示=${f.shown ?? '(没有)'}`
const show = (s: Snap) => `${brief(s.href)} 账号=${s.user ?? '(未登录)'}${s.loginPage ? ' [登录页]' : ''}${s.timedOut ? ' [超时]' : ''}`

async function open(page: Page, url: string): Promise<void> {
  await page.goto(url, { waitUntil: 'commit' }).catch(() => { /* 被页面自己的跳转打断属正常 */ })
}
/** 往某个源的 localStorage 落种:先开同源空白页,写完再进应用。(不用 addInitScript:它会在每次加载时重写) */
async function seed(page: Page, origin: string, items: Record<string, string>): Promise<void> {
  await page.goto(`${origin}/__seed`)
  await page.evaluate((kv) => { for (const [k, v] of Object.entries(kv)) localStorage.setItem(k, v) }, items)
}

/** 切到另一个入口。panel:点左下角头像 → 面板里那一行;navigate:页面里 location.assign。 */
async function switchTo(page: Page, entryId: 'home' | 'other', url: string, via: 'panel' | 'navigate'): Promise<string | null> {
  if (via === 'navigate') {
    await page.evaluate((u) => { location.assign(u) }, url).catch(() => { /* 导航中执行上下文销毁 */ })
    return null
  }
  await page.locator('.rb [data-id="rb-account"] .ribbon-account, .rb .ribbon-account').first().click()
  const list = page.locator('[data-testid="account-web-entries"]').first()
  try { await list.waitFor({ timeout: 10_000 }) } catch {
    const pop = await page.locator('.account-pop').first().isVisible().catch(() => false)
    throw new Error(`头像面板${pop ? '开了' : '没开'},里面没有 [data-testid="account-web-entries"]`)
  }
  const current = await list.locator('[data-web-entry][aria-current="true"]').first().getAttribute('data-web-entry').catch(() => null)
  await list.locator(`[data-web-entry="${entryId}"]`).first().click()
  return current
}

async function shot(page: Page, name: string): Promise<void> {
  await page.waitForTimeout(1500) // 启动画面淡出后再拍
  await page.screenshot({ path: path.join(SHOT_DIR, `unit-entry-switch-${name}.png`) }).catch(() => {})
}

const since = (mark: number) => hits.slice(mark)
const count = (list: Hit[], method: string, p: string, via?: string) => list.filter((h) => h.method === method && h.path === p && (!via || h.via === via))

async function main(): Promise<void> {
  if (!fs.existsSync(path.join(DIST, 'index.html'))) throw new Error(`缺 web 构建:先跑 node scripts/build-unit-web.mjs(${DIST})`)
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unit-entry-switch-'))

  // 账号服务
  const account = http.createServer(accountService)
  const accountPort = await listen(account, 0, '127.0.0.1')
  const accountOrigin = `http://127.0.0.1:${accountPort}`

  // 两个 Unit 的账号核验:真 remoteAccount(按缓存档各一份)+ 真 accountHttp(/unit/account、/unit/config)
  const remotes = new Map<string, ReturnType<typeof createRemoteAccount>>()
  const remoteFor = (unit: 'unit-H' | 'unit-P') => {
    const key = `${unit}:${cfg.identityCacheMs}`
    if (!remotes.has(key)) remotes.set(key, createRemoteAccount({ origin: accountOrigin, cacheMs: cfg.identityCacheMs,
      fetch: (input, init) => fetch(input, { ...init, headers: { ...(init?.headers as Record<string, string>), 'x-via': unit } }) }))
    return remotes.get(key)!
  }
  const product = () => resolveProduct(undefined, { ...basic, market: false, onboarding: false, nativeFeatures: [] })
  const startUnit = (who: 'H' | 'P') => startUnitWeb({
    account: {
      metadata: () => who === 'H'
        ? { apiBase: '/api', loginPath: LOGIN_PATH, ...(cfg.homeTargets.length ? { handoffTargets: [...cfg.homeTargets] } : {}) }
        : { apiBase: '/api', loginPath: LOGIN_PATH, ...(cfg.otherLoginVia ? { loginVia: cfg.otherLoginVia } : {}) },
      handle: createAccountHttp({ dataDir: path.join(dataDir, who), pluginActive: () => false,
        provider: () => ({ id: 'remote-account', account: remoteFor(who === 'H' ? 'unit-H' : 'unit-P') }) }),
    },
    meta: { instanceId: who === 'H' ? HOME_ID : OTHER_ID, name: who === 'H' ? 'Home entry' : 'Other entry', version: '9.9.9' },
    projection: { mode: 'public', basePath: '/web/', inheritWebAccount: who === 'H', product: product(), capabilities: () => CLOUD },
    getEngine: () => ({ url: null, token: '' }),
    confirmPair: async () => false,
    pairedDevices: { list: () => [], add: async () => { throw new Error('Pairing is disabled') } },
    readPlugins: async () => [],
    readSpaces: async () => [],
    readConfig: async () => ({}), writeConfig: async () => { throw new Error('Host configuration is not published') },
    readProviders: async () => [],
    readHostFile: async () => null, readHostDir: async () => null, readHostStat: async () => null,
    webDistDir: () => DIST, vault: () => null, log: () => {},
  }, { port: 0, bindHost: '127.0.0.1' })
  const unitH = await startUnit('H')
  const unitP = await startUnit('P')

  // 前门:H 在 localhost(127.0.0.1 与 ::1 都听,浏览器解析 localhost 可能先走 IPv6),P 在 127.0.0.1
  const frontH = http.createServer(frontHandler('H', () => accountPort, () => unitH.port))
  const PH = await listen(frontH, 0, '127.0.0.1')
  const frontH6 = http.createServer(frontHandler('H', () => accountPort, () => unitH.port))
  await listen(frontH6, PH, '::1').catch(() => info('::1 上开不了同一个口,H 只听 127.0.0.1'))
  const frontP = http.createServer(frontHandler('P', () => accountPort, () => unitP.port))
  const PP = await listen(frontP, 0, '127.0.0.1')
  H_ENTRY = `http://localhost:${PH}/web/`
  P_ENTRY = `http://127.0.0.1:${PP}/web/`
  const H_ORIGIN = new URL(H_ENTRY).origin
  const resetCfg = () => {
    cfg.homeTargets = [P_ENTRY]; cfg.otherLoginVia = H_ENTRY; cfg.loginAs = { H: null, P: null }; cfg.identityCacheMs = 0
    fake.revoked.clear(); fake.logoutRevokes = true
  }
  resetCfg()
  info(`H = ${H_ENTRY}  P = ${P_ENTRY}  账号服务 = ${accountOrigin}  切换方式 = ${SWITCH_VIA}`)

  const browser = await chromium.launch({ executablePath: findChromium(), headless: true, args: ['--no-proxy-server'] })
  const newContext = async (opts: Parameters<Browser['newContext']>[0] = {}): Promise<BrowserContext> => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 820 }, locale: 'zh-CN', ...opts })
    // 只补引导标记(缺了才写),不碰任何登录键
    await context.addInitScript(() => {
      try {
        if (!localStorage.getItem('forsion_tangu_onboarding_done')) localStorage.setItem('forsion_tangu_onboarding_done', '1')
        if (!localStorage.getItem('forsion_tangu_onboarding_version')) localStorage.setItem('forsion_tangu_onboarding_version', '9.9.9')
      } catch { /* 私密模式 */ }
    })
    return context
  }
  const errors: string[] = []
  const watch = (page: Page, label: string) => {
    page.setDefaultTimeout(15_000)
    page.on('pageerror', (e) => errors.push(`${label}: ${e.message.slice(0, 160)}`))
    return track(page)
  }

  try {
    // ── ① H 先登录 alice(旧 Web 登录的继承路径)──
    const ctx = await newContext()
    const page = await ctx.newPage()
    const t1 = watch(page, 'tab1')
    await seed(page, H_ORIGIN, { forsion_token: 'tok-alice' })
    await open(page, H_ENTRY)
    const s1 = await settle(page, t1, H_ENTRY)
    check('① 打开 H 入口,页面账号是 alice(继承旧 Web 登录)', insideEntry(s1.href, H_ENTRY) && s1.user === 'alice', show(s1))
    const f1 = await faceOf(page)
    check('⑧ H 上左下角是 alice 的头像、昵称 Alice', faceOk(f1), faceShow(f1))
    await shot(page, '1-home')

    // ── ② 点过去 ──
    let mark = hits.length, loginMark = loginHits.length, docMark = t1.docs.length
    const currentOnH = await switchTo(page, 'other', P_ENTRY, SWITCH_VIA).catch((e) => { check('② 头像面板里找得到另一个入口那一行', false, String(e).slice(0, 200)); return undefined })
    if (SWITCH_VIA === 'panel' && currentOnH !== undefined) check('② 在 H 上,头像面板里当前那行是 home', currentOnH === 'home', String(currentOnH))
    // 面板里没点成就不用等满(下面的断言照样逐条打红)
    const s2 = SWITCH_VIA === 'panel' && currentOnH === undefined ? await settle(page, t1, P_ENTRY, 3_000, 1_000) : await settle(page, t1, P_ENTRY)
    const chain2 = t1.docs.slice(docMark)
    info(`② 导航链:${chain2.map(brief).join(' → ')}`)
    const h2 = since(mark)
    const mint2 = count(h2, 'POST', '/api/auth/handoff')
    const exch2 = count(h2, 'POST', '/api/auth/handoff/exchange')
    check('② 停在 P 入口,页面账号是 alice', insideEntry(s2.href, P_ENTRY) && s2.user === 'alice', show(s2))
    check('② 全程没有访问登录页', loginHits.length === loginMark, JSON.stringify(loginHits.slice(loginMark).map((l) => `${l.front}${l.url.split('?')[0]}`)))
    check('② 交接码只发了一次,经 H 发、凭 alice', mint2.length === 1 && mint2[0]!.via === 'H' && mint2[0]!.auth === 'tok-alice' && mint2[0]!.status === 200,
      JSON.stringify(mint2.map((h) => ({ via: h.via, auth: h.auth, status: h.status }))))
    check('② P 的 exchange 被调用恰好一次(没有别处换码)', exch2.length === 1 && exch2[0]!.via === 'P' && exch2[0]!.status === 200,
      JSON.stringify(exch2.map((h) => ({ via: h.via, status: h.status }))))
    const carried = chain2.filter((u) => { try { return new URL(u).searchParams.has('handoff') } catch { return false } })
    const carriedCodes = carried.map((u) => new URL(u).searchParams.get('handoff'))
    check('② 带交接码的地址只去过 P 入口,码就是 H 发的那个、P 换的那个',
      carried.length === 1 && carried.every((u) => insideEntry(u, P_ENTRY)) && carriedCodes[0] === mint2[0]?.code && exch2[0]?.code === mint2[0]?.code,
      carried.map(brief).join(' , ') || '(没有带码的导航)')
    check('② 地址栏最后不带 handoff / account_state / token / unit-handoff', !dirtyParams(s2.href).length, brief(s2.href))
    const f2 = await faceOf(page)
    check('⑧ 切到 P 后左下角仍是 alice 的头像、昵称 Alice(不是首字母)', faceOk(f2), faceShow(f2))
    await shot(page, '2-other')

    // ── ③ 点回来 ──
    mark = hits.length; loginMark = loginHits.length; docMark = t1.docs.length
    const currentOnP = await switchTo(page, 'home', H_ENTRY, SWITCH_VIA).catch((e) => { check('③ 头像面板里找得到默认入口那一行', false, String(e).slice(0, 200)); return undefined })
    if (SWITCH_VIA === 'panel' && currentOnP !== undefined) check('③ 在 P 上,头像面板里当前那行是 other', currentOnP === 'other', String(currentOnP))
    const s3 = SWITCH_VIA === 'panel' && currentOnP === undefined ? await settle(page, t1, H_ENTRY, 3_000, 1_000) : await settle(page, t1, H_ENTRY)
    info(`③ 导航链:${t1.docs.slice(docMark).map(brief).join(' → ')}`)
    const h3 = since(mark)
    check('③ 从 P 回到 H 入口,账号仍是 alice', insideEntry(s2.href, P_ENTRY) && insideEntry(s3.href, H_ENTRY) && s3.user === 'alice', `起点 ${show(s2)};终点 ${show(s3)}`)
    check('③ 没有访问登录页', loginHits.length === loginMark)
    check('③ 没有新的交接请求(发码 / 换码都没有)', count(h3, 'POST', '/api/auth/handoff').length === 0 && count(h3, 'POST', '/api/auth/handoff/exchange').length === 0,
      `发码 ${count(h3, 'POST', '/api/auth/handoff').length} 换码 ${count(h3, 'POST', '/api/auth/handoff/exchange').length}`)
    check('③ 地址栏干净', !dirtyParams(s3.href).length, brief(s3.href))
    const f3 = await faceOf(page)
    check('⑧ 切回 H 后左下角是 alice 的头像、昵称 Alice', faceOk(f3), faceShow(f3))

    // ── ④ 新标签页直接开 P ──
    mark = hits.length; loginMark = loginHits.length
    const page2 = await ctx.newPage()
    const t2 = watch(page2, 'tab2')
    await open(page2, P_ENTRY)
    const s4 = await settle(page2, t2, P_ENTRY)
    info(`④ 导航链:${t2.docs.map(brief).join(' → ')}`)
    const h4 = since(mark)
    check('④ 新标签页打开 P:免登录到 alice', insideEntry(s4.href, P_ENTRY) && s4.user === 'alice', show(s4))
    check('④ 新标签页没有访问登录页', loginHits.length === loginMark)
    check('④ 新标签页再交接了一次(P 的登录是标签页级):H 发码一次、P 换码一次',
      count(h4, 'POST', '/api/auth/handoff', 'H').length === 1 && count(h4, 'POST', '/api/auth/handoff/exchange', 'P').length === 1 && count(h4, 'POST', '/api/auth/handoff/exchange').length === 1)
    check('④ 地址栏干净', !dirtyParams(s4.href).length, brief(s4.href))
    const f4 = await faceOf(page2)
    check('⑧ 新标签页的 P 上左下角是 alice 的头像、昵称 Alice', faceOk(f4), faceShow(f4))
    await shot(page2, '4-other-newtab')
    await ctx.close()

    // ── ⑤ 负对照(恒用 navigate,只测交接机制)──
    const negRun = async (label: string, tweak: () => void) => {
      resetCfg(); tweak()
      const c = await newContext()
      const p = await c.newPage()
      const t = watch(p, label)
      await seed(p, H_ORIGIN, { forsion_token: 'tok-alice' })
      await open(p, H_ENTRY)
      const home = await settle(p, t, H_ENTRY)
      const m = hits.length, lm = loginHits.length, dm = t.docs.length
      await switchTo(p, 'other', P_ENTRY, 'navigate')
      const s = await settle(p, t, P_ENTRY, 20_000, 4_000)
      info(`${label} 导航链:${t.docs.slice(dm).map(brief).join(' → ')}`)
      const h = since(m)
      const out = { home, s, mint: count(h, 'POST', '/api/auth/handoff').length, exch: count(h, 'POST', '/api/auth/handoff/exchange').length,
        logins: loginHits.slice(lm) }
      await shot(p, label)
      await c.close()
      resetCfg()
      return out
    }
    const a = await negRun('5a', () => { cfg.homeTargets = [] })
    const aOk = neg('⑤a(H 的 handoffTargets 去掉 P)点过去后停在 P 入口、账号 alice', a.home.user === 'alice' && insideEntry(a.s.href, P_ENTRY) && a.s.user === 'alice', show(a.s))
    check('⑤a 负对照确实红了:到不了「P 上已登录」,也没有发码 / 换码', a.home.user === 'alice' && !aOk && a.mint === 0 && a.exch === 0,
      `起点 ${show(a.home)};终点 ${show(a.s)};发码 ${a.mint} 换码 ${a.exch}`)
    const b = await negRun('5b', () => { cfg.otherLoginVia = '' })
    const bOk = neg('⑤b(P 去掉 loginVia)点过去没去登录页、账号 alice', b.home.user === 'alice' && b.logins.length === 0 && insideEntry(b.s.href, P_ENTRY) && b.s.user === 'alice',
      `${show(b.s)};登录页 ${b.logins.map((l) => l.front).join(',') || '无'}`)
    check('⑤b 负对照确实红了:去了 P 的登录页,没有换码', b.home.user === 'alice' && !bOk && b.logins.some((l) => l.front === 'P') && b.exch === 0,
      `终点 ${show(b.s)};登录页 ${b.logins.map((l) => `${l.front}${l.url.split('?')[0]}`).join(',') || '无'};换码 ${b.exch}`)

    // ── ⑥ 记录型:P 上先是 bob,H 上换成 alice 再点过去 ──
    const infoRun = async (label: string, file: string, opts: { logoutRevokes: boolean; cacheMs: number }) => {
      resetCfg()
      fake.logoutRevokes = opts.logoutRevokes
      cfg.identityCacheMs = opts.cacheMs
      const c = await newContext()
      const p = await c.newPage()
      const t = watch(p, `6-${label}`)
      await seed(p, H_ORIGIN, { [`unit:${HOME_ID}:account`]: 'tok-bob' })
      await open(p, H_ENTRY)
      const hBob = await settle(p, t, H_ENTRY)
      await switchTo(p, 'other', P_ENTRY, 'navigate')
      const pBob = await settle(p, t, P_ENTRY)
      const pStored = await p.evaluate((k) => sessionStorage.getItem(k), `unit:${OTHER_ID}:account`).catch(() => null)
      await switchTo(p, 'home', H_ENTRY, 'navigate')
      const hBack = await settle(p, t, H_ENTRY)
      // H 上真登出 bob:页面会重载、自动去登录页;登录页当场登成 alice 带 token 回来
      cfg.loginAs.H = 'tok-alice'
      await p.evaluate(() => (window as any).tangu.forsionLogout()).catch(() => { /* 登出后页面重载 */ })
      await new Promise((r) => setTimeout(r, 500))
      const hAlice = await settle(p, t, H_ENTRY)
      cfg.loginAs.H = null
      const bobLive = live('tok-bob')
      const m = hits.length, lm = loginHits.length, dm = t.docs.length
      // 最后这一下:面板模式真点头像面板那一行(带切换标记 unit-switch=1),navigate 模式照旧裸跳(只记录)
      await switchTo(p, 'other', P_ENTRY, SWITCH_VIA)
      const pNow = await settle(p, t, P_ENTRY)
      await new Promise((r) => setTimeout(r, 3_000))
      const pLater = await readPage(p).then(async (s) => ({ ...s, user: s.booted ? await whoIs(p) : null }) as Snap).catch(() => null)
      const h = since(m), nav = t.docs.slice(dm)
      // 探一次:P 页面用这张令牌发第一个云请求(账号服务不缓存,作废的令牌在这里回 401),之后 P 显示谁
      const pm = hits.length, pdm = t.docs.length
      const probe = await p.evaluate(async () => {
        try { return String((await (window as any).tangu.account.request('/auth/me')).status) } catch (e) { return (e as Error)?.name || String(e) }
      }).catch(() => '页面跳走')
      const pAfter = await settle(p, t, P_ENTRY)
      const hp = since(pm)
      info(`⑥[${label}] 准备:H=${hBob.user} → P=${pBob.user}(P 标签页存的令牌=${pStored ?? '无'})→ 回 H=${hBack.user} → H 登出 bob 再登录 → H=${hAlice.user};bob 令牌此刻${bobLive ? '仍有效' : '已作废'}`)
      info(`⑥[${label}] 再点过去:P 显示 ${pNow.user ?? '(未登录)'}(${show(pNow)}),3 秒后 ${pLater ? `${brief(pLater.href)} 账号=${pLater.user ?? '(未登录)'}` : '(读不到)'}`)
      // 面板点过去带切换标记:P 丢掉本标签页里 bob 的登录、重新交接 → 必须是 H 现在的账号 alice(三档都要)
      if (SWITCH_VIA === 'panel') {
        // 准备步骤真的做成了:P 这个标签页里确实存着 bob,H 确实换成了 alice;否则下面那条比的就不是「旧账号会不会留下」
        check(`⑥[${label}] 准备:P 标签页先是 bob、H 换成 alice`, pBob.user === 'bob' && !!pStored?.includes('tok-bob') && hAlice.user === 'alice',
          `P=${pBob.user} 存的=${pStored ? '有' : '无'} H=${hAlice.user}`)
        // 两次快照都得停在 P 上(停在 H 上的 alice 不算)、地址栏不留切换标记
        const onP = (s: { href: string } | null) => !!s && insideEntry(s.href, P_ENTRY) && !dirtyParams(s.href).length
        check(`⑥[${label}] 头像面板点过去,P 落在 H 现在的账号 alice(不是本标签页旧的 bob)`,
          onP(pNow) && !pNow.timedOut && pNow.user === 'alice' && onP(pLater) && pLater?.user === 'alice',
          `${show(pNow)} / ${pLater ? `${brief(pLater.href)} 账号=${pLater.user}` : '(读不到)'}`)
        // 换号是先交接、拿到新身份再替换:这一步里 P 一次都没拿 bob 的令牌发请求(既没核身份,也没发云请求)
        const bobUsed = h.filter((x) => (x.via === 'P' || x.via === 'unit-P') && x.auth === 'tok-bob')
        check(`⑥[${label}] 点过去这一步 P 没用 bob 的令牌`, bobUsed.length === 0, bobUsed.map((x) => `${x.via} ${x.method} ${x.path}→${x.status}`).join(', ') || '无')
      }
      info(`⑥[${label}] 这一步:导航 ${nav.map(brief).join(' → ')};发码 ${count(h, 'POST', '/api/auth/handoff').length} 换码 ${count(h, 'POST', '/api/auth/handoff/exchange').length};` +
        ` Unit-P 核 bob ${h.filter((x) => x.via === 'unit-P' && x.auth === 'tok-bob').length} 次(其中 401 ${h.filter((x) => x.via === 'unit-P' && x.auth === 'tok-bob' && x.status === 401).length});` +
        ` 页面带 bob 令牌的云请求 ${h.filter((x) => x.via === 'P' && x.auth === 'tok-bob').map((x) => `${x.method} ${x.path}→${x.status}`).join(', ') || '无'};登录页 ${loginHits.length - lm}`)
      info(`⑥[${label}] 随后页面发第一个云请求(/auth/me):${probe};导航 ${t.docs.slice(pdm).map(brief).join(' → ') || '无'};发码 ${count(hp, 'POST', '/api/auth/handoff').length}` +
        ` 换码 ${count(hp, 'POST', '/api/auth/handoff/exchange').length} → P 显示 ${pAfter.user ?? '(未登录)'}(${show(pAfter)})`)
      await shot(p, `6-${file}`)
      await c.close()
      resetCfg()
    }
    await infoRun('令牌已作废·身份缓存关', 'revoked', { logoutRevokes: true, cacheMs: 0 })
    await infoRun('令牌已作废·身份缓存30秒(生产缺省)', 'revoked-cached', { logoutRevokes: true, cacheMs: 30_000 })
    await infoRun('令牌仍有效', 'still-valid', { logoutRevokes: false, cacheMs: 0 })

    // ── ⑦ 手机竖屏:「我」页里那一节「公共 Unit」(面板模式才判)──
    if (SWITCH_VIA === 'panel') {
      resetCfg()
      // 真手机是粗指针(触屏):页面内联脚本据此在每个入口上都进手机壳,不靠 ?ui=mobile
      const c = await newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
      const p = await c.newPage()
      const t = watch(p, '7-phone')
      const m = hits.length, lm = loginHits.length
      await seed(p, H_ORIGIN, { forsion_token: 'tok-alice' })
      // 手机壳没有 Ribbon:停稳 = 到了那个入口、地址干净、读得到登录身份
      const phoneAt = async (want: string): Promise<Snap> => {
        const t0 = Date.now()
        let last: Snap | null = null
        while (Date.now() - t0 < 25_000) {
          await new Promise((r) => setTimeout(r, 250))
          const s = await readPage(p).catch(() => null)
          if (!s) continue
          last = { ...s, user: null }
          if (insideEntry(s.href, want) && s.booted && !dirtyParams(s.href).length) {
            const user = await whoIs(p)
            if (user) return { ...s, user }
          }
        }
        return { ...(last ?? { href: p.url(), booted: false, ribbon: false, ready: '?', loginPage: false, user: null }), timedOut: true }
      }
      const tapEntry = async (id: 'home' | 'other'): Promise<string | null> => {
        await p.locator('.bmc-dock [data-space="@me"]').click()
        const me = p.locator('.mb-phonepage[data-phone-page="me"]')
        const row = me.locator(`[data-row="web-entry-${id}"]`)
        await row.waitFor({ timeout: 10_000 })
        const here = await me.locator('[data-row^="web-entry-"]:disabled').first().getAttribute('data-row').catch(() => null)
        await p.waitForTimeout(400)
        await shot(p, `7-phone-${id === 'other' ? 'on-h' : 'on-p'}`)
        await row.click()
        return here
      }
      await open(p, H_ENTRY)
      const h0 = await phoneAt(H_ENTRY)
      const hereH = await tapEntry('other').catch((e) => { check('⑦ 手机「我」页里有「公共 Unit」那一节', false, String(e).slice(0, 200)); return undefined })
      if (hereH !== undefined) {
        check('⑦ 手机「我」页里当前那行是 home(不能点)', hereH === 'web-entry-home', String(hereH))
        const p1 = await phoneAt(P_ENTRY)
        check('⑦ 手机上点过去:落在 P,账号 alice,地址干净', !p1.timedOut && insideEntry(p1.href, P_ENTRY) && p1.user === 'alice', `${show(h0)} → ${show(p1)}`)
        const hereP = await tapEntry('home').catch(async (e) => { info(`⑦ P 上没点成:${String(e).slice(0, 200)}`); await shot(p, '7-phone-p-fail'); return undefined })
        const h1 = await phoneAt(H_ENTRY)
        check('⑦ 手机上点回来:回到 H,账号仍是 alice', hereP === 'web-entry-other' && !h1.timedOut && insideEntry(h1.href, H_ENTRY) && h1.user === 'alice', `${String(hereP)} · ${show(h1)}`)
        check('⑦ 手机上来回没有访问登录页', loginHits.length === lm, `登录页 ${loginHits.length - lm} 次;请求 ${hits.length - m} 条`)
      }
      await c.close()
      resetCfg()
    }

    if (unmatched.size) info(`账号服务上没备的接口(回了 404):${[...unmatched].join(', ')}`)
    if (errors.length) info(`页面未捕获异常 ${errors.length} 条:${errors.slice(0, 4).join(' · ')}`)
    if (VERBOSE) for (const h of hits) console.log(`  REQ ${h.via.padEnd(6)} ${h.method} ${h.path}${h.query} ${h.status} ${h.auth ? `auth=${h.auth}` : ''} ${h.origin ? `origin=${h.origin}` : ''}`)
  } finally {
    await browser.close().catch(() => {})
    for (const s of [frontH, frontH6, frontP, account]) { s.closeAllConnections?.(); s.close() }
    await unitH.close?.().catch(() => {})
    await unitP.close?.().catch(() => {})
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
  clearTimeout(watchdog)
  const fails = results.filter((r) => !r.ok).length
  console.log(`\n${results.length - fails}/${results.length} PASS${fails ? ` — ${fails} FAIL` : ''}  (SWITCH_VIA=${SWITCH_VIA})  截图:${SHOT_DIR}/unit-entry-switch-*.png`)
  process.exit(fails ? 1 : 0)
}

void main().catch((e) => { console.error(e); process.exit(1) })
