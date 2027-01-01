/**
 * Tangu Web 垫片:把浏览器伪装成极简「外部后端」host,让被复用的 desktop 渲染层零改即可云连。
 *
 * - 提供 window.tangu.getConfig() → appStore.boot() 直连同源 Forsion 网关(/api);
 * - cloudWeb 标志供共享组件解闸「云端可用」特性(技能等);
 * - 无 token → 跳现有 Forsion 登录页(/auth)并带回;
 * - /api/agent/* 收到 401 → 清 token 重新登录(浏览器无主进程刷新通道)。
 *
 * 其余所有 host 能力(文件系统/providers/mcp/market/特殊Agent/更新…)在 window.tangu 上缺省,
 * 共享组件的 `window.tangu?.X` 可选链自然 no-op / 隐藏。
 */
import { clearCloudAccountCache, syncCloudAccountCache } from '@/services/cloudAccountCache'
import { createBrowserAccount, WEB_CLIENT_TAG, type BrowserAccount } from './account'
import { createAccountFetch } from './accountFetch'
import { quotaEntry } from '../../desktop/shared/telemetryKeys'

const TOKEN_KEY = 'forsion_token'
const MODEL_KEYS = ['modelId', 'imageModelId', 'backgroundModelId', 'visionModelId'] as const
type ModelKey = typeof MODEL_KEYS[number]
type Choices = Partial<Record<ModelKey, string>>
// 对象展开保留比对用的快照，序列化配置时不带这份副本。
const snapshot = Symbol('model choices')
type Patch = Record<string, unknown> & {
  [snapshot]?: { generation: number; userId?: string; values: Partial<Record<ModelKey, string | null>> }
}

/** undefined 表示从未设置，null 表示无法确认原值。 */
function readModel(key: string): string | null | undefined {
  try {
    const raw = localStorage.getItem(key)
    if (raw === null) return undefined
    const saved = JSON.parse(raw)
    return typeof saved === 'string' ? saved : null
  } catch { return null }
}

let webAccount: BrowserAccount | undefined

/** The regular Web and the Unit projection share Account behavior, with different storage scopes. */
export function getWebAccount(): BrowserAccount {
  if (!webAccount) {
    let storage: Storage | undefined
    try { storage = localStorage } catch { /* Private mode can still use an in-memory session. */ }
    webAccount = createBrowserAccount({
      apiBase: getApiBase(), storage, tokenKey: TOKEN_KEY,
      onChange: () => syncCloudAccountCache(getApiBase(), webAccount?.getToken() || ''),
    })
  }
  return webAccount
}

function readToken(): string { return getWebAccount().getToken() }

function gotoLogin(returnUrl?: string, force = false): void {
  const ret = returnUrl ?? location.origin + (import.meta.env.BASE_URL || '/')
  // client: the shared /auth page forwards it as X-Forsion-Client, so the sign-in is counted as this Web version.
  location.replace('/auth?redirect=' + encodeURIComponent(ret) + '&app=tangu-web' + (force ? '&logout=1' : '') +
    (WEB_CLIENT_TAG ? '&client=' + encodeURIComponent(WEB_CLIENT_TAG) : ''))
}

/** 捕获 /auth 回跳的 ?token=(落盘 + 清 URL)。邀请页等非主应用入口复用。 */
export async function captureTokenFromUrl(): Promise<boolean> {
  const u = new URL(location.href)
  const tok = u.searchParams.get('token')
  if (!tok) return true
  // Remove credentials before making any request or loading the application.
  u.searchParams.delete('token')
  history.replaceState(null, '', u.toString())
  try {
    await getWebAccount().adoptToken(tok)
    return true
  } catch {
    gotoLogin(undefined, true)
    return false
  }
}

/** Require the same server-verified account for standalone authenticated pages. */
export async function requireLoginForPage(): Promise<boolean> {
  if (!(await captureTokenFromUrl())) return false
  const token = readToken()
  if (token) {
    const status = await getWebAccount().authStatus()
    if (status.tokenValid !== false) { syncCloudAccountCache(getApiBase(), token); return true }
    await getWebAccount().clearSession(token)
  }
  gotoLogin(location.origin + location.pathname)
  return false
}

// —— 供 Amadeus 云端桥(src/amadeus/*)复用的三件套:同一 token 键、同一 API 基址、同一登录跳转。 ——

/** 当前登录 token(localStorage forsion_token;无 = '')。 */
export function getToken(): string {
  return readToken()
}

/** API 基址(与 installWebShim 内部一致):VITE_API_URL 覆盖,否则同源 origin+/api,无尾斜杠。 */
export function getApiBase(): string {
  return String(import.meta.env.VITE_API_URL || (location.origin + '/api')).replace(/\/$/, '')
}

/** 清 token 并跳 Forsion 登录页(带回跳)。 */
export function redirectToLogin(): void {
  const account = getWebAccount()
  const rejectedToken = account.getToken()
  void account.clearSession({ expectedToken: rejectedToken, prepare: false }).then(() => {
    // A late 401 must not remove a newer session established in the meantime.
    if (account.getToken()) return
    clearCloudAccountCache()
    gotoLogin(undefined, true)
  }).catch((error) => console.error('[account] Could not leave the expired session:', error))
}

/**
 * 装垫片。返回 true=已就绪可挂载;false=未登录已跳转,调用方应停止挂载。
 */
export async function installWebShim(): Promise<boolean> {
  // 1) 捕获 /auth 回跳的 ?token=,落盘到与 account/admin 共享的键并清理 URL。
  if (!(await captureTokenFromUrl())) return false

  const account = getWebAccount()
  const token = account.getToken()
  // 带着文件地址来的,登录完要回到这一页。
  const returnUrl = location.search ? location.href : undefined
  if (!token) { gotoLogin(returnUrl); return false }
  const status = await account.authStatus()
  if (status.tokenValid === false) { await account.clearSession(token); gotoLogin(returnUrl, true); return false }

  // 2) API 基址:VITE_API_URL 覆盖,否则同源 location.origin+/api
  //    —— dev 经 vite proxy、prod 经本 app 自己的 nginx 把 /api 代理到 Forsion server(→ tangu worker)。
  // P1-K6 S1:两个基址分家。cloudApiBase = Forsion 云端 API(账号 / 额度 / 云桥);backendUrl = 本端引擎
  // (web 的 home 引擎就是云网关,今天同值)。云端读者一律用 cloudApiBase。
  const cloudApiBase = getApiBase()
  const backendUrl = cloudApiBase
  syncCloudAccountCache(cloudApiBase, token)

  const origFetch = window.fetch.bind(window)

  const configListeners = new Set<() => void>()
  let awaitingIdentity = account.getIdentity() ? undefined : account.generation
  const pending: Choices = {}
  const unsaved = new Map<string, Choices>()
  const authStatus = async () => {
    const result = await account.authStatus()
    if (awaitingIdentity !== undefined && result.tokenValid && result.userId &&
      result.userId === account.getIdentity()?.userId && awaitingIdentity === account.generation) {
      awaitingIdentity = undefined
      // 验证前的点选只在这次登录的页面内生效，不能补写到刚确认的账号下。
      unsaved.set(result.userId, pending)
      for (const listener of configListeners) listener()
    }
    return result
  }

  /** `?token=…` / `&token=…`(无 token 则空串)。跨域 302 之后靠它交接登录态。 */
  const tokenQuery = (sep = '?'): string => {
    const tok = readToken()
    return tok ? `${sep}token=${encodeURIComponent(tok)}` : ''
  }

  /** 站点内页(账号中心/购买页):桌面开新标签,移动布局同标签跳(见 openAccountCenter 上的注释)。 */
  const openPage = (url: string): void => {
    let mobile = false
    try { mobile = localStorage.getItem('lcl.uiMode') === 'mobile' } catch { /* private mode */ }
    if (mobile) location.href = url
    else window.open(url, '_blank', 'noopener')
  }

  /** 同源云调用(token 走本端 localStorage);返回 {status,json},与 electron IPC 同形。 */
  const cloudJson = async (method: string, path: string, body?: unknown): Promise<{ status: number; json: unknown }> => {
    const tok = readToken()
    if (!tok) return { status: 401, json: null }
    try {
      const r = await account.request(path, {
        method,
        headers: { Authorization: `Bearer ${tok}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      })
      return { status: r.status, json: await r.json().catch(() => null) }
    } catch (e) {
      return { status: 0, json: { detail: String((e as Error)?.message || e) } }
    }
  }

  const config = (patch?: Patch) => {
    // 这些设置会触发消息重发或本机记录，不能用未修改的配置应答成功。
    if (patch && ['quotaFallbackModelId', 'activeWindowEnabled', 'activityLogEnabled'].some(k => Object.hasOwn(patch, k))) {
      throw new Error('unsupported_web_setting')
    }
    const generation = account.generation
    const token = readToken()
    const userId = account.getIdentity()?.userId
    const before = patch?.[snapshot]
    const editable = before
      ? before.generation === generation && before.userId === userId
      : patch && Object.keys(patch).every(k => (k === 'mode' && patch.mode === 'external') || MODEL_KEYS.some(slot => slot === k))
    const local: Choices = userId ? unsaved.get(userId) ?? {} : (awaitingIdentity === generation ? pending : {})
    const values: Partial<Record<ModelKey, string | null>> = {}
    const choices: Choices = { modelId: '' }
    for (const slot of MODEL_KEYS) {
      // 分开写，避免另一个标签页同时改了不同模型后被整份覆盖。
      const key = userId && 'forsion_web_models:account:' + JSON.stringify([cloudApiBase, userId, slot])
      const saved = key ? readModel(key) : null
      const current = local[slot] ?? saved
      values[slot] = current
      if (current != null) choices[slot] = current
      if (!patch || !editable || !Object.hasOwn(patch, slot)) continue
      const value = patch[slot]
      if (typeof value !== 'string') continue
      // 回写快照时对比原值，区分从未设置和主动选回跟随。缺省值只参与显示。
      if (before && (current === null || current !== before.values[slot] || value === choices[slot])) continue
      values[slot] = value
      choices[slot] = value
      if (key && saved !== null && generation === account.generation) {
        try {
          localStorage.setItem(key, JSON.stringify(value))
          delete local[slot]
          continue
        } catch { /* 浏览器拒绝写入时仍可在本页切换模型。 */ }
      }
      local[slot] = value
    }
    if (userId) unsaved.set(userId, local)
    return {
      mode: 'external', backendUrl, token, ...choices,
      cloudUrl: cloudApiBase, cloudApiBase, sandbox: 'none',
      [snapshot]: { generation, userId, values },
    }
  }

  // 3) host 垫片:getConfig + cloudWeb + 账号能力(登录/登出/账号中心跳 Forsion 页,复用共享 token)。
  ;(window as unknown as { tangu: unknown }).tangu = {
    cloudWeb: true,
    modelConfigOnly: true,
    getConfig: async () => config(),
    setConfig: async (patch: Patch) => config(patch),
    onConfigChanged: (listener: () => void) => {
      configListeners.add(listener)
      return () => configListeners.delete(listener)
    },
    authStatus,
    forsionLogin: async () => {
      if (account.getToken()) await account.logout()
      gotoLogin(undefined, true)
    },
    forsionLogout: async () => { await account.logout(); gotoLogin(undefined, true) },
    onAuthWillChange: account.beforeChange,
    onAuthChanged: account.subscribe,
    // ⚠️ 手机壳(@mobile/mobileEntry)装的也是本垫片,不是 mobileShim —— 手机上没有「新标签」这回事,
    //    `_blank` 还常被拦掉,于是点头像/个人中心「毫无反应」(用户实报)。移动布局下同标签跳走,
    //    返回键能回来。section 此前被整个丢掉,积分兑换/投稿两个入口都落错页,一并接上。
    // ⚠️ 必须带 ?token=:生产的 /account 是 **302 跨域**到 account.forsion.net(实测),同源
    //    localStorage 里那枚 token 过不去,不带就变成「跳过去要求重新登录」。query 必须排在 hash
    //    之前 —— server 的 302 只透传 `?` 之后的部分,fragment 由浏览器自己补回(已 curl 验证)。
    openAccountCenter: async (section?: string) => {
      const hash = section && /^[a-z0-9-]+$/i.test(section) ? `#${section}` : ''
      openPage(`/account/${tokenQuery()}${hash}`)
      return { ok: true }
    },
    // entry(遥测 v3 契约 §17):付款页 pay.js 读 ?from= 透传给下单接口;表外的值不带
    openPayCenter: async (opts?: { entry?: string }) => {
      const back = encodeURIComponent(location.origin + '/account/')
      const entry = quotaEntry(opts?.entry)
      openPage(`/pay/?tab=membership${tokenQuery('&')}${entry ? `&from=${entry}` : ''}&redirect=${back}`)
      return { ok: true }
    },
    // 额度视图与重置卡:同源直连(token 就在本端 localStorage),电文形状对齐 electron 的
    // account:quota / account:useResetCard —— AccountCard 靠 accountQuota 是否存在决定
    // 点头像是弹菜单还是直接跳走,缺席=手机端连额度都看不到。
    accountQuota: () => cloudJson('GET', '/token-quota/my'),
    // entry 追加在末尾(遥测 v3):表外的值当没给,绝不因此拒绝
    accountUseResetCard: (type?: string, entry?: string) => {
      if (type !== undefined && type !== 'both' && type !== 'weekly') {
        return Promise.resolve({ status: 400, json: { error: 'invalid_type', detail: `invalid reset card type: ${type}` } })
      }
      const e = quotaEntry(entry)
      return cloudJson('POST', '/token-quota/reset-card/use', { type: type ?? 'both', ...(e ? { entry: e } : {}) })
    },
    // 协议更新提示(components/TermsUpdateDialog):网页版不给通用 cloudFetch,只开这两条
    termsStatus: () => cloudJson('GET', '/auth/terms'),
    termsAgree: (version: string) => cloudJson('POST', '/auth/terms/agree', { version }),
    // 笔记封面搜图(amadeus/chrome/coverSearch)
    coverSearch: (req: { path: string; method?: string; body?: unknown }) => cloudJson(req.method ?? 'GET', req.path, req.body),
    // 会员徽章(components/tierBadgeStyles):配色与中英文方案名
    membershipPlans: () => cloudJson('GET', '/membership/plans'),
    // 模型选择器锁住的模型写「X 起可用」(services/upgradeTier):公开方案里的各档倍率上限
    membershipOfferings: () => cloudJson('GET', '/payment/offerings'),
  }

  // The same transport guard serves regular Web and Unit visitors, using the
  // account that each host already selected.
  const api = new URL(cloudApiBase)
  const apiPath = api.pathname.replace(/\/+$/, '')
  window.fetch = createAccountFetch({
    apiBase: cloudApiBase, getToken: account.getToken, fallback: origFetch,
    request: async (path, init) => {
      const token = account.getToken()
      const generation = account.generation
      const response = await account.request(path, init)
      const url = new URL(path)
      if (token === account.getToken() && generation === account.generation && response.status === 401 &&
        (url.pathname.startsWith(apiPath + '/agent/') || url.pathname.startsWith(apiPath + '/amadeus/'))) redirectToLogin()
      return response
    },
  })

  // A different tab can replace the shared token without calling this window's logout hook.
  window.addEventListener('storage', (event) => {
    if (event.key !== TOKEN_KEY || event.oldValue === event.newValue) return
    syncCloudAccountCache(cloudApiBase, readToken())
    location.reload()
  })

  return true
}
