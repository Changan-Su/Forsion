import { AccountAccessStoppedError, AccountChangedError, AccountHttpError, createBrowserAccount, type BrowserIdentity } from './account'
import { contentStorageKey, setContentStorageScope } from '@lcl/engine/contentStorageScope'
import type { PluginAccount, PluginAccountStatus } from '../../desktop/frontend/src/amadeus/plugins/types'
import { quotaEntry } from '../../desktop/shared/telemetryKeys'

const randomId = () => Array.from(crypto.getRandomValues(new Uint8Array(24)), (n) => n.toString(16).padStart(2, '0')).join('')
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])
const webOrigin = (url: URL) => url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.has(url.hostname))

/** Where this entry may hand its visitor's login: inside an operator-listed entry (origin plus base path, so a
 *  redirecting route elsewhere on that origin can never carry the code on), back to a page that asked for it.
 *  The receiving page proves it asked by its own one-time state, so the address must carry one. */
function handoffTarget(raw: string, allowed: readonly string[] | undefined): URL | null {
  if (!allowed?.length) return null
  let url: URL
  try { url = new URL(raw) } catch { return null }
  if (!webOrigin(url) || url.username || url.password || url.origin === location.origin) return null
  const inside = allowed.some((entry) => {
    try { const base = new URL(entry); return base.origin === url.origin && url.pathname.startsWith(base.pathname) } catch { return false }
  })
  if (!inside || !url.searchParams.get('account_state')) return null
  url.searchParams.delete('handoff')
  return url
}

export async function installUnitAccount(meta: {
  instanceId: string; inheritWebAccount?: boolean
  /** loginVia: sign in on another entry of the same operator, which sends back a one-time handoff code.
   *  handoffTargets: origins this entry hands its login to when one of their pages asks. */
  account: { apiBase: string; loginPath: string; loginVia?: string; handoffTargets?: string[] }
}, base: URL) {
  // The official public entry keeps its login across tabs and browser restarts, as the old Web did;
  // other entries stay tab-scoped. The key is this Unit's own: /auth never reads or forwards it.
  const tokenKey = `unit:${meta.instanceId}:account`
  let storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = sessionStorage
  if (meta.inheritWebAccount) {
    try {
      const shared = localStorage
      storage = {
        getItem: (key) => shared.getItem(key) ?? sessionStorage.getItem(key),
        // A full localStorage must not block sign-in: that login then stays in this tab only.
        setItem: (key, value) => {
          try { shared.setItem(key, value); sessionStorage.removeItem(key) }
          catch { shared.removeItem(key); sessionStorage.setItem(key, value) }
        },
        removeItem: (key) => { shared.removeItem(key); sessionStorage.removeItem(key) },
      }
      // Another tab can replace or clear the shared login, also while this one is still starting.
      window.addEventListener('storage', (event) => {
        if (event.key === tokenKey && event.oldValue !== event.newValue) location.reload()
      })
    } catch { /* storage denied: tab-scoped */ }
  }
  const account = createBrowserAccount({ apiBase: new URL(meta.account.apiBase, location.origin).href,
    storage, tokenKey,
    identityUrl: new URL('unit/account', base).href, allowedPaths: [new URL('unit', base).pathname] })
  const url = new URL(location.href)
  const stateKey = `unit:${meta.instanceId}:login-state`
  const handoff = url.searchParams.get('handoff')
  if (handoff !== null) {
    // A one-time code from the sign-in entry. Only a login this tab started may be completed with it,
    // so a link carrying someone else's code cannot sign the visitor in to that account.
    const state = url.searchParams.get('account_state')
    url.searchParams.delete('handoff')
    url.searchParams.delete('account_state')
    history.replaceState(null, '', url.href)
    if (state && state === sessionStorage.getItem(stateKey)) {
      sessionStorage.removeItem(stateKey)
      const exchange = await fetch(new URL('auth/handoff/exchange', new URL(meta.account.apiBase.replace(/\/?$/, '/'), location.origin)).href, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: handoff }),
        credentials: 'omit', redirect: 'error', cache: 'no-store' })
      const token = exchange.ok ? (await exchange.json().catch(() => null))?.token : null
      // Stop here instead of signing in again: a code that never works would otherwise bounce forever.
      if (typeof token !== 'string' || !token) throw new AccountHttpError(exchange.status, 'The sign-in handoff did not complete')
      await account.adoptToken(token)
    }
  }
  const callback = url.searchParams.get('token')
  if (callback) {
    const state = url.searchParams.get('account_state')
    url.searchParams.delete('token')
    url.searchParams.delete('account_state')
    history.replaceState(null, '', url.href)
    if (!state || state !== sessionStorage.getItem(stateKey)) {
      // Old Web logins can finish after its root was redirected to /web/.
      // Discard that uncorrelated credential; only verified existing storage
      // may be inherited below. Other Unit surfaces keep rejecting callbacks.
      if (!meta.inheritWebAccount || state) throw new Error('Unsolicited account callback')
    } else {
      sessionStorage.removeItem(stateKey)
      await account.adoptToken(callback)
    }
  }
  // The return address for a handoff from the sign-in entry (loginVia), carrying this tab's login state.
  const handoffUrl = (via: string): string => {
    const callbackUrl = new URL(location.href)
    const state = randomId()
    sessionStorage.setItem(stateKey, state)
    callbackUrl.searchParams.set('account_state', state)
    const target = new URL(via)
    target.searchParams.set('unit-handoff', callbackUrl.href)
    return target.href
  }
  const switchMark = url.searchParams.get('unit-switch')
  if (switchMark !== null) {
    url.searchParams.delete('unit-switch')
    history.replaceState(null, '', url.href)
    // Arrived from another entry's account panel. An entry that signs in through that one may hold an older account in
    // this tab: ask the sign-in entry again before showing anything. The login here stays until the returned code is
    // exchanged and replaces it, so a failed or abandoned handoff leaves it as it was. A link carrying the mark can at
    // most make this entry take the account the visitor is signed in with on the sign-in entry.
    if (switchMark === '1' && meta.account.loginVia && handoff === null && !callback && account.getToken()) {
      location.replace(handoffUrl(meta.account.loginVia))
      return new Promise<never>(() => {})
    }
  }
  // Only the operator's official public entry may inherit the old same-origin Web
  // login. Verification goes through this Unit's authority before adopting it;
  // admin/device projections never inspect unrelated browser credentials.
  if (meta.inheritWebAccount && !account.getToken()) {
    let legacy = ''
    try { legacy = localStorage.getItem('forsion_token') || '' } catch { /* storage denied */ }
    if (legacy) {
      try { await account.adoptToken(legacy) }
      catch (error) {
        // An inherited login the operator stopped here gets the stopped page, like a stored one, instead of a sign-in that
        // would only come back to the same refusal. Signing out ends that old login (it is the same account everywhere).
        if (error instanceof AccountAccessStoppedError) {
          error.signOut = async () => {
            const logout = new URL('auth/logout', new URL(meta.account.apiBase.replace(/\/?$/, '/'), location.origin)).href
            const response = await fetch(logout, { method: 'POST', headers: { Authorization: `Bearer ${legacy}` },
              credentials: 'omit', redirect: 'error', cache: 'no-store' }).catch(() => null)
            void response?.body?.cancel()
            try { if (localStorage.getItem('forsion_token') === legacy) localStorage.removeItem('forsion_token') } catch { /* storage denied */ }
          }
          throw error
        }
        // Rejected credentials trigger the normal login flow. A transient
        // outage keeps both the old credential and this tab's account intact.
        if (!(error instanceof AccountHttpError) || ![401, 403].includes(error.status)) throw error
      }
    }
  }
  const status = await account.authStatus()
  // The operator stopped this account here: say so and keep the login (data stays; access may come back). Clearing it
  // would only send the visitor to sign in again, into the same refusal.
  if (account.accessStopped()) {
    const stopped = new AccountAccessStoppedError(), stoppedToken = account.getToken()
    stopped.signOut = async () => {
      // Another tab may have signed in with another account meanwhile: never sign that one out.
      if (account.getToken() !== stoppedToken) return
      try { await account.logout() } catch { await account.clearSession({ expectedToken: stoppedToken, prepare: false }) }
    }
    throw stopped
  }
  if (account.getToken() && status.tokenValid === false) await account.clearSession()
  else if (account.getToken() && status.tokenValid !== true) throw new Error('Account service unavailable')
  const identity = account.getIdentity()
  const scope = JSON.stringify([location.origin, meta.instanceId, identity?.userId || `guest:${randomId()}`,
    identity?.tenantId, identity?.workspaceId])
  setContentStorageScope(`unit:${scope}`)
  // Preserve the old selected vault only after confirming this account can
  // still access it. Never copy unowned note/layout caches into a new scope.
  if (meta.inheritWebAccount && identity) {
    const oldKey = 'amadeus.cloudVaultId', newKey = contentStorageKey(oldKey)
    let selected: string | null = null
    try {
      if (localStorage.getItem('forsion_token') === account.getToken() && !localStorage.getItem(newKey)) selected = localStorage.getItem(oldKey)
    } catch { /* private mode */ }
    if (selected) {
      const owned = await account.request('/amadeus/vaults')
      if (!owned.ok) throw new AccountHttpError(owned.status, 'Could not verify the previous cloud vault')
      const vaults = (await owned.json()).vaults
      let accessible = Array.isArray(vaults) && vaults.some((v: { id?: unknown }) => v.id === selected)
      if (!accessible) {
        const shared = await account.request('/amadeus/shared-with-me')
        if (shared.ok) accessible = (await shared.json()).items?.some((v: { vaultId?: unknown }) => v.vaultId === selected) === true
      }
      if (accessible) { try { localStorage.setItem(newKey, selected) } catch { /* selection is optional */ } }
    }
  }
  const prepare = new Set<() => Promise<void>>()
  const listeners = new Set<(status: PluginAccountStatus) => void>()
  const emit = (status: PluginAccountStatus) => {
    for (const listener of listeners) { try { listener(status) } catch { /* isolate observers */ } }
  }
  account.subscribe(emit)
  window.addEventListener('pageshow', (event) => { if (event.persisted) location.reload() })
  const login = async () => {
    try {
      for (const listener of prepare) await listener()
      if (meta.account.loginVia) {
        // The sign-in entry already knows the visitor or signs them in there, then returns a handoff code.
        location.assign(handoffUrl(meta.account.loginVia))
        return { ok: true }
      }
      const callbackUrl = new URL(location.href)
      const state = randomId()
      sessionStorage.setItem(stateKey, state)
      callbackUrl.searchParams.set('account_state', state)
      const target = new URL(meta.account.loginPath, location.origin)
      target.searchParams.set('app', 'forsion-unit')
      target.searchParams.set('session', 'tab')
      target.searchParams.set('redirect', callbackUrl.href)
      location.assign(target.href)
      return { ok: true }
    } catch (error) { emit(await account.authStatus()); throw error }
  }
  // A fresh document clears every view, plugin closure, subscription and captured
  // layout key. Failed logout does not advance the generation or reload the page.
  let generation = account.generation
  const bootGeneration = generation
  const request = async (path: string, init?: RequestInit) => {
    if (account.generation !== bootGeneration) throw new AccountChangedError()
    const response = await account.request(path, init)
    if (response.status === 401 && account.getToken()) {
      await response.body?.cancel()
      await account.clearSession({ prepare: false })
      throw new AccountChangedError()
    }
    return response
  }
  account.subscribe(() => {
    if (generation !== account.generation) { generation = account.generation; location.reload() }
  })
  const capability: PluginAccount = {
    status: account.authStatus, login, logout: account.logout, request,
    subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
  }
  // Picture, nickname and membership come from the same profile endpoint as desktop. The Unit identity carries
  // none of them, and it remains authoritative for login and storage scope: a profile that fails or names another
  // user leaves the status as it was.
  const profileStatus = async () => {
    if (bootGeneration !== account.generation) throw new AccountChangedError()
    const status = await account.authStatus()
    // The login may have changed while it was being verified: never send the replacement's token from this page.
    if (bootGeneration !== account.generation) throw new AccountChangedError()
    if (!status.loggedIn || status.tokenValid !== true) return status
    const response = await account.request('/brain/users/me', { signal: AbortSignal.timeout(5000) }).catch(() => null)
    if (response && !response.ok) void response.body?.cancel()
    const profile: (Partial<BrowserIdentity> & { id?: unknown }) | null =
      response?.ok ? await response.json().catch(() => null) : null
    if (bootGeneration !== account.generation) throw new AccountChangedError()
    const id = profile && typeof profile === 'object' ? profile.id : undefined
    if (!profile || (typeof id !== 'string' && typeof id !== 'number') || String(id) !== status.userId) return status
    return {
      ...status,
      avatar: typeof profile.avatar === 'string' ? profile.avatar : null,
      nickname: typeof profile.nickname === 'string' ? profile.nickname : null,
      membershipTier: typeof profile.membershipTier === 'string' ? profile.membershipTier : null,
    }
  }
  // The official app also shows quota, points and plans, as desktop does. An entry that signs in through
  // another entry of the same operator (loginVia) shares its accounts, so it shows the same picture and name.
  const accountPresentation = meta.inheritWebAccount ? {
    authStatus: profileStatus,
    accountQuota: () => accountJson('/token-quota/my'),
    // Fixed read-only endpoints; never expose a general cloud transport to Unit visitors.
    accountRewards: async () => {
      const results = await Promise.allSettled([
        accountJson('/credits/balance'), accountJson('/invite/my-code'),
      ])
      if (bootGeneration !== account.generation) throw new AccountChangedError()
      const read = (result: typeof results[number]) => result.status === 'fulfilled'
        ? result.value : { status: 0, json: null }
      return { balance: read(results[0]), invite: read(results[1]) }
    },
    // entry 追加在末尾(遥测 v3):表外的值当没给,绝不因此拒绝
    accountUseResetCard: async (type?: string, entry?: string) => {
      if (type !== undefined && type !== 'both') return { status: 400, json: { error: 'invalid_type' } }
      const e = quotaEntry(entry)
      return accountJson('/token-quota/reset-card/use', { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'both', ...(e ? { entry: e } : {}) }) })
    },
    membershipPlans: () => accountJson('/membership/plans'),
    membershipOfferings: () => accountJson('/payment/offerings'),
  } : meta.account.loginVia ? { authStatus: profileStatus } : undefined

  async function accountJson(path: string, init?: RequestInit) {
    if (!account.getIdentity()) return { status: 401, json: null }
    const response = await request(path, { ...init, signal: AbortSignal.timeout(15000) })
    return { status: response.status, json: await response.json().catch(() => null) }
  }
  // Another entry of this operator asked for the visitor's login: sign in here if needed, then send it a
  // one-time code (never the token itself) and leave this page without opening it.
  const handoffRequest = url.searchParams.get('unit-handoff')
  if (handoffRequest !== null) {
    const target = handoffTarget(handoffRequest, meta.account.handoffTargets)
    if (target) {
      if (!identity) { await login(); return new Promise<never>(() => {}) }
      const minted = await request('/auth/handoff', { method: 'POST' })
      const code = minted.ok ? (await minted.json().catch(() => null))?.code : null
      if (typeof code !== 'string' || !code) throw new AccountHttpError(minted.status, 'Could not hand the sign-in to the other entry')
      target.searchParams.set('handoff', code)
      location.replace(target.href)
      return new Promise<never>(() => {})
    }
    url.searchParams.delete('unit-handoff')
    history.replaceState(null, '', url.href)
  }
  return { account, capability, scope, login, accountPresentation,
    onAuthWillChange(callback: () => Promise<void>) {
      prepare.add(callback)
      const unsubscribe = account.beforeChange(callback)
      return () => { prepare.delete(callback); unsubscribe() }
    },
    request: (path: string, init?: RequestInit) => request(new URL(path, base).href, init),
  }
}
