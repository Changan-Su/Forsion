/**
 * 账号编排(宿主侧,2026-09-28 从 main.ts 抽出):凭据文件 auth.json + 渲染层握手(auth:will-change / auth:ready)
 * + 停 / 起 Amadeus 云同步 + 换账号时重启托管引擎 + 设备互联通道重建 + 广播 auth:changed。
 *
 * Forsion 云端那半 —— device flow / whoami / 滑动续期 / 多账号记忆(auth-accounts.json)/ 服务端吊销 / auth:* 通道 —— 住在
 * Forsion Extend 的主进程半身,经 CloudHost 的 account* 接缝调进这里:
 *   · commit(creds) = 换成这份凭据(切号 / 设备码登录成功):同今天的 activateAccount;
 *   · clear() = 清掉 token(登出 / 服务端 401 转登出):同今天登出链里宿主那几步;
 *   · writeCreds(patch) = 滑动续期，只有缺少登录标识的旧凭据可能需要延后重启引擎。
 *   · onExternalChange(cb) = auth.json 被别的来源(终端 tangu login / logout、手改文件)改了,watcher 先调它再走同一条传播链;
 *   · setRefresher(fn) = Extend 登记续期实现,宿主启动时 / 每 24h 调 refresh()。
 * 五条入口(切号 / 设备码登录 / 登出 / 401 失效 / 外部变化)的宿主侧顺序与抽出前逐字一致;Extend 缺席 = 没有前四条,只剩 watcher。
 */
import { waitForAccountRenderers } from './accountTransition'
import type { TanguCreds } from './forsionAuth'
import { forsionAccountId, forsionSession, lacksForsionSessionId } from '../shared/forsionAccount'

export interface Creds { cloudUrl: string; token: string }
export interface ExternalCredsChange { previous: TanguCreds; current: TanguCreds }

interface Renderer {
  id: number
  send(channel: string, payload: unknown): void
  once(event: 'destroyed', listener: () => void): unknown
  removeListener(event: 'destroyed', listener: () => void): unknown
}
interface AckEvents {
  on(channel: string, listener: (event: { sender: { id: number } }, requestId: string, error?: string) => void): unknown
  removeListener(channel: string, listener: (event: { sender: { id: number } }, requestId: string, error?: string) => void): unknown
}

export interface AccountCoreDeps {
  loadCreds(): TanguCreds
  /** 只写 auth.json(多账号记忆归 Extend)。读不出来时拒写;signIn = 明确登录,坏文件另存后换上。 */
  saveCreds(c: TanguCreds, opts?: { signIn?: boolean }): void
  /** auth.json 读不出来时抛。 */
  assertCredsWritable(): void
  saveConfig(patch: { cloudUrl?: string }): Promise<unknown>
  loadConfig(): Promise<{ mode?: string }>
  ensureBackend(): Promise<void>
  onLegacyRenewal?(cloudUrl: string, previousToken: string): void
  refreshUnitHost(): Promise<void> | void
  /** 活着、已装载页面的渲染进程(主窗 / mini / 独立窗),握手对象。 */
  renderers(): Renderer[]
  events: AckEvents
  broadcast(channel: string, payload: unknown): void
  /** 迟绑定:registerAmadeusIpc 之后才有;没有就跳过(null)。 */
  stopSync(): Promise<void> | null | undefined
  restartSync(): Promise<void> | null | undefined
  /** 握手开始那一刻(渲染层收到 auth:will-change 之前)同步调一次:宿主丢掉绑在旧账号上的东西(设备页的登录头绑定)。 */
  onWillChange?(): void
  log(message: string): void
}

export interface AccountCore {
  /** 串行队列:同一时刻只跑一条账号变更链。 */
  transition<T>(fn: () => Promise<T>): Promise<T>
  /** 换成这份凭据(握手 → 停同步 → 写 cloudUrl → 写 auth.json → 引擎重启 → 设备互联 → 起同步 → 广播)。assertCurrent 在三处关口调用,抛错即中止;
   *  onCommitPoint 在最后一次 assertCurrent 通过、写 auth.json 之前同步调一次 —— Extend 把「记多账号 / 忘账号 / 取消在途登录 / 清缓存 / 发吊销」
   *  放在这里,与搬迁前 withPreparedAccount 回调里的位置相同:握手失败就一样都不发生。 */
  commit(creds: Creds, assertCurrent?: () => void, onCommitPoint?: () => void): Promise<void>
  /** 清 token(保留 cloudUrl / model),链同上。 */
  clear(assertCurrent?: () => void, onCommitPoint?: () => void): Promise<void>
  /** 续期写入同步更新 watcher 的快照，不触发换号。 */
  writeCreds(patch: Partial<Creds>): void
  onExternalChange(cb: (change: ExternalCredsChange) => void): void
  setRefresher(fn: (timeoutMs?: number) => Promise<void>): void
  /** 没有登记续期实现时立即完成。 */
  refresh(timeoutMs?: number): Promise<void>
  /** 续期写入不触发换号广播。查询期间换了令牌时，重查一次被丢弃的资料。 */
  readStatus(query: () => unknown): Promise<unknown>
  /** 引擎只拉起一次。返回的 Promise 等续期结束，吸收续期失败，不等引擎就绪。 */
  startBackendWithRefresh(readCredsStrict: () => TanguCreds, start: () => void): Promise<void>
  /** auth.json 目录 watcher 的入口(300ms 防抖)。 */
  onAuthFileMaybeChanged(): void
  /** 当前 auth.json 的去重键(`cloudUrl\u0000token`);测试与 Extend 的竞态复核用。 */
  currentAuthKey(): string
}

export const credKey = (url: string, tok: string): string => `${url.replace(/\/+$/, '')}\u0000${tok}`

// 只用本地声明安排启动顺序，凭据仍由服务端校验。留出两次每日续期的余量。
function canRefreshInParallel(readCreds: () => TanguCreds): boolean {
  try {
    const { cloudUrl, token } = readCreds()
    if (!cloudUrl || !token || !forsionAccountId(cloudUrl, token)) return false
    const session = forsionSession(token)
    const now = Date.now()
    return !!session && session.iat * 1000 <= now && session.exp * 1000 - now > 2 * 24 * 3600_000
  } catch { return false }
}

export function createAccountCore(d: AccountCoreDeps): AccountCore {
  // 登录态变更处理的去重锚:桌面登录/登出 IPC 与 auth.json watcher 都会触发「广播 + 重启后端」,
  // 以「上次已处理的 token 值」判重,IPC 路径先行更新它 → watcher 随后触发时识别为已处理。
  const currentAuthKey = (): string => { const c = d.loadCreds(); return credKey(c.cloudUrl || '', c.token || '') }
  let lastAuthCreds = d.loadCreds()
  let lastAuthKey = currentAuthKey()
  const updateLastAuth = (): void => {
    lastAuthCreds = d.loadCreds()
    lastAuthKey = credKey(lastAuthCreds.cloudUrl || '', lastAuthCreds.token || '')
  }
  let authTransitions: Promise<unknown> = Promise.resolve()
  const runAuthTransition = <T,>(fn: () => Promise<T>): Promise<T> => {
    const task = authTransitions.then(fn, fn)
    authTransitions = task.catch(() => {})
    return task
  }
  const prepareAccountTransition = async (committed: boolean): Promise<void> => {
    try { d.onWillChange?.() } catch (error) { d.log(`[auth] onWillChange failed: ${(error as Error)?.message || error}`) }
    try { await waitForAccountRenderers(d.renderers(), d.events) } catch (error) {
      d.broadcast('auth:changed', { loggedIn: !!d.loadCreds().token, committed })
      throw error
    }
  }
  const withPreparedAccount = async <T,>(fn: (markCommitted: () => void) => Promise<T>, alreadyCommitted = false): Promise<T> => {
    let committed = alreadyCommitted
    await prepareAccountTransition(committed)
    try {
      await d.stopSync()
      return await fn(() => { committed = true })
    } finally {
      try { await d.restartSync() } finally {
        d.broadcast('auth:changed', { loggedIn: !!d.loadCreds().token, committed })
      }
    }
  }
  const hooks: Array<(change: ExternalCredsChange) => void> = []
  let refresher: ((timeoutMs?: number) => Promise<void>) | null = null
  let renewals = 0
  let refreshingKey: string | undefined
  const refresh = async (timeoutMs?: number): Promise<void> => {
    if (!refresher || refreshingKey !== undefined) return
    refreshingKey = currentAuthKey()
    try { await refresher(timeoutMs) } finally { refreshingKey = undefined }
  }
  let authWatchTimer: ReturnType<typeof setTimeout> | null = null

  return {
    transition: runAuthTransition,
    currentAuthKey,
    async commit(creds, assertCurrent = () => {}, onCommitPoint?: () => void) {
      assertCurrent()
      await withPreparedAccount(async (markCommitted) => {
        assertCurrent()
        // Finish endpoint persistence before committing the new credential. loadConfig
        // keeps using the old active credential's endpoint while this write is pending.
        await d.saveConfig({ cloudUrl: creds.cloudUrl })
        assertCurrent()
        onCommitPoint?.()
        d.saveCreds({ ...d.loadCreds(), ...creds }, { signIn: true })
        markCommitted()
        updateLastAuth()
        const stored = await d.loadConfig()
        if (stored.mode === 'managed') await d.ensureBackend()
        void d.refreshUnitHost()
      })
    },
    async clear(assertCurrent = () => {}, onCommitPoint?: () => void) {
      // 每道关口连 auth.json 能不能写一起查:握手要等,文件可能在等待期间坏掉,提交点的忘账号 / 吊销不能先做了才被拒。
      const assertReady = (): void => { assertCurrent(); d.assertCredsWritable() }
      assertReady()
      await withPreparedAccount(async (markCommitted) => {
        assertReady()
        onCommitPoint?.()
        const c = d.loadCreds()
        delete c.token // 登出:只清 token(保留 cloudUrl/model 记忆)
        d.saveCreds(c)
        markCommitted()
        updateLastAuth()
        const stored = await d.loadConfig()
        if (stored.mode === 'managed') await d.ensureBackend()
        void d.refreshUnitHost() // 登出即重建互联通道(未登录态下 unitWeb 局域网面照常,云通道退避等登录)
      })
    },
    writeCreds(patch) {
      const previous = d.loadCreds()
      const { cloudUrl, token } = previous
      if (refreshingKey !== undefined && refreshingKey !== credKey(cloudUrl || '', token || '')) return
      const next = { ...previous, ...patch }
      d.saveCreds(next)
      updateLastAuth() // 同步更新凭据快照:watcher 随后识别相同即跳过。
      renewals++
      // 缺少 jti 的引擎无法区分续期和重新登录，只有宿主能确认这次换发来自原登录。
      if (!d.onLegacyRenewal || refreshingKey === undefined || !cloudUrl || !token || !lacksForsionSessionId(token)
        || !next.token || !next.cloudUrl || lastAuthKey !== credKey(next.cloudUrl, next.token)) return
      const account = forsionAccountId(cloudUrl, token)
      const session = forsionSession(next.token)
      const now = Date.now() / 1000
      if (account && account === forsionAccountId(next.cloudUrl, next.token) && session && session.iat <= now && session.exp > now) {
        d.onLegacyRenewal(cloudUrl, token)
      }
    },
    async readStatus(query) {
      const before = renewals
      const status = await query()
      const profile = status as { loggedIn?: boolean; tokenValid?: boolean | null } | null
      if (before !== renewals && profile?.loggedIn && profile.tokenValid === null) return query()
      return status
    },
    onExternalChange(cb) { hooks.push(cb) },
    setRefresher(fn) { refresher = fn },
    refresh,
    async startBackendWithRefresh(readCredsStrict, start) {
      const wait = !!refresher && !canRefreshInParallel(readCredsStrict)
      const refreshed = refresh(4000).catch(() => {})
      if (wait) await refreshed
      start()
      return refreshed
    },
    onAuthFileMaybeChanged() {
      if (authWatchTimer) clearTimeout(authWatchTimer)
      authWatchTimer = setTimeout(() => {
        void runAuthTransition(async () => {
          if (currentAuthKey() === lastAuthKey) return
          const change: ExternalCredsChange = { previous: lastAuthCreds, current: d.loadCreds() }
          // Extend 那半(取消在途登录、清资料缓存、记 / 忘多账号)先做:都是纯文件 / 内存动作,不依赖握手
          for (const cb of hooks) cb(change)
          // Old clients are bound to their original account and root. Editors must
          // flush before stopSync moves a cloud vault back to the local folder.
          await withPreparedAccount(async () => {
            updateLastAuth()
            const stored = await d.loadConfig()
            if (stored.mode === 'managed') await d.ensureBackend()
            void d.refreshUnitHost()
          }, true)
        }).catch((e) => d.log(`[auth] external account change failed: ${(e as Error)?.message || e}`))
      }, 300) // 防抖:登录流程对 auth.json 的连续写只触发一次
    },
  }
}
