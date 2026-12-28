import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installUnitAccount } from '../../../../web/src/unitAccount'
import { loadAccountRewards } from './accountRewards'
import { AccountAccessStoppedError, AccountChangedError } from '../../../../web/src/account'
import { contentStorageKey } from '@lcl/engine/contentStorageScope'

const meta = { instanceId: 'unit-one', account: { apiBase: '/api', loginPath: '/auth' } }
const base = new URL('https://forsion.test/admin/')
const tokenKey = 'unit:unit-one:account'
const stateKey = 'unit:unit-one:login-state'
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status })
let values: Map<string, string>
let shared: Map<string, string>
let fetcher: ReturnType<typeof vi.fn<typeof fetch>>
let browserLocation: { origin: string; href: string; assign: ReturnType<typeof vi.fn>; reload: ReturnType<typeof vi.fn> }
let pageEvents: ReturnType<typeof vi.fn>

beforeEach(() => {
  values = new Map()
  browserLocation = { origin: 'https://forsion.test', href: base.href, assign: vi.fn(), reload: vi.fn() }
  pageEvents = vi.fn()
  fetcher = vi.fn<typeof fetch>(async (input, init) => {
    const path = new URL(String(input)).pathname
    if (path === '/admin/unit/account') {
      const id = new Headers(init?.headers).get('Authorization')?.replace('Bearer token-', '')
      if (id !== 'a' && id !== 'b') return json({}, 401)
      return json({ userId: id, username: `user-${id}`, role: id === 'a' ? 'admin' : 'user', tenantId: `personal:${id}`, workspaceId: `personal:${id}` })
    }
    return json({ ok: true })
  })
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value) },
    removeItem: (key: string) => { values.delete(key) },
  })
  shared = new Map()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => shared.get(key) ?? null,
    setItem: (key: string, value: string) => { shared.set(key, value) },
    removeItem: (key: string) => { shared.delete(key) },
  })
  vi.stubGlobal('location', browserLocation)
  vi.stubGlobal('history', { replaceState: vi.fn((_state, _title, url) => { browserLocation.href = String(url) }) })
  vi.stubGlobal('fetch', fetcher)
  vi.stubGlobal('window', { addEventListener: pageEvents })
})
afterEach(() => vi.unstubAllGlobals())

describe('Unit visitor Account adapter', () => {
  it('reads official rewards through the verified visitor and hides disabled invites without cloudFetch', async () => {
    shared.set(tokenKey, 'token-b')
    const authority = fetcher.getMockImplementation()!
    fetcher.mockImplementation(async (input, init) => {
      const path = new URL(String(input)).pathname
      if (path === '/api/credits/balance' || path === '/api/invite/my-code') {
        expect(init?.method ?? 'GET').toBe('GET')
        expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer token-b')
        return path.endsWith('/balance') ? json({ balance: '1240' }) : json({}, 404)
      }
      return authority(input, init)
    })
    const visitor = await installUnitAccount({ ...meta, inheritWebAccount: true }, base)
    Object.assign(window, { tangu: visitor.accountPresentation })
    expect(window.tangu?.cloudFetch).toBeUndefined()
    expect(await loadAccountRewards()).toEqual({ balance: 1240, balanceFailed: false, invite: 'hidden' })
    expect((await installUnitAccount(meta, base)).accountPresentation).toBeUndefined()
    await visitor.account.clearSession({ prepare: false })
    await expect(visitor.accountPresentation!.accountRewards!()).rejects.toBeInstanceOf(AccountChangedError)
  })

  it('keeps the invite switch readable when points fail', async () => {
    shared.set(tokenKey, 'token-b')
    const authority = fetcher.getMockImplementation()!
    fetcher.mockImplementation(async (input, init) => {
      const path = new URL(String(input)).pathname
      if (path === '/api/credits/balance') throw new Error('offline')
      if (path === '/api/invite/my-code') return json({}, 404)
      return authority(input, init)
    })
    const visitor = await installUnitAccount({ ...meta, inheritWebAccount: true }, base)
    Object.assign(window, { tangu: visitor.accountPresentation })
    expect(await loadAccountRewards()).toEqual({ balance: null, balanceFailed: true, invite: 'hidden' })
  })

  it('preserves desktop points and invites through cloudFetch', async () => {
    const cloudFetch = vi.fn(async ({ path }: { path: string }) => ({ status: 200,
      json: path === '/credits/balance' ? { balance: 90 } : { code: 'INVITE' } }))
    Object.assign(window, { tangu: { cloudFetch } })
    expect(await loadAccountRewards()).toEqual({ balance: 90, balanceFailed: false, invite: 'available' })
    expect(cloudFetch.mock.calls.map(([request]) => request.path)).toEqual(['/credits/balance', '/invite/my-code'])
  })

  it('inherits an existing Web login only for the configured official entry, after Unit verification', async () => {
    shared.set('forsion_token', 'token-b')
    shared.set('old-note-cache', 'keep')
    await installUnitAccount(meta, base)
    expect(fetcher).not.toHaveBeenCalled()
    const inherited = await installUnitAccount({ ...meta, inheritWebAccount: true }, base)
    expect(inherited.account.getIdentity()?.userId).toBe('b')
    expect(shared.get(tokenKey)).toBe('token-b')
    expect(shared.get('old-note-cache')).toBe('keep')
    expect(shared.get('forsion_token')).toBe('token-b')
    expect(fetcher.mock.calls[0][0]).toBe('https://forsion.test/admin/unit/account')
  })

  it('keeps the entry account instead of replacing it with another old Web login', async () => {
    shared.set(tokenKey, 'token-a')
    shared.set('forsion_token', 'token-b')
    const inherited = await installUnitAccount({ ...meta, inheritWebAccount: true }, base)
    expect(inherited.account.getIdentity()?.userId).toBe('a')
    expect(shared.get(tokenKey)).toBe('token-a')
  })

  it('keeps the official entry signed in across tabs while other entries stay tab-scoped', async () => {
    const official = { ...meta, inheritWebAccount: true }
    await (await installUnitAccount(official, base)).login()
    const callback = new URL(new URL(browserLocation.assign.mock.calls[0][0]).searchParams.get('redirect')!)
    callback.searchParams.set('token', 'token-b')
    browserLocation.href = callback.href
    await installUnitAccount(official, base)
    expect(shared.get(tokenKey)).toBe('token-b')
    values.clear() // a new tab or a restarted browser starts with empty sessionStorage
    browserLocation.href = base.href
    expect((await installUnitAccount(official, base)).account.getIdentity()?.userId).toBe('b')
    expect((await installUnitAccount(meta, base)).account.getIdentity()).toBeNull()
  })

  it('reloads the official entry when another tab replaces or clears its login', async () => {
    shared.set(tokenKey, 'token-a')
    await installUnitAccount({ ...meta, inheritWebAccount: true }, base)
    const onStorage = pageEvents.mock.calls.find(([event]) => event === 'storage')?.[1]
    onStorage({ key: 'other', oldValue: null, newValue: 'x' })
    expect(browserLocation.reload).not.toHaveBeenCalled()
    onStorage({ key: tokenKey, oldValue: 'token-a', newValue: null })
    expect(browserLocation.reload).toHaveBeenCalledOnce()
    pageEvents.mockClear()
    await installUnitAccount(meta, base)
    expect(pageEvents.mock.calls.some(([event]) => event === 'storage')).toBe(false)
  })

  it('rejects an in-flight profile and stops the old page from fetching the replacement account', async () => {
    shared.set(tokenKey, 'token-a')
    const { accountPresentation } = await installUnitAccount({ ...meta, inheritWebAccount: true }, base)
    let finishProfile!: (value: Response) => void
    const profile = new Promise<Response>((resolve) => { finishProfile = resolve })
    let markStarted!: () => void
    const started = new Promise<void>((resolve) => { markStarted = resolve })
    fetcher.mockImplementationOnce(fetcher.getMockImplementation()!).mockImplementationOnce(async () => {
      markStarted()
      return profile
    })
    const pending = expect(accountPresentation!.authStatus()).rejects.toBeInstanceOf(AccountChangedError)
    await started
    shared.set(tokenKey, 'token-b')
    finishProfile(json({ id: 'a', nickname: 'Old profile' }))
    await pending

    fetcher.mockClear()
    await expect(accountPresentation!.authStatus()).rejects.toBeInstanceOf(AccountChangedError)
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('recovers through a reload when another tab changes the login while this one is still starting', async () => {
    shared.set(tokenKey, 'token-a')
    fetcher.mockResolvedValueOnce(json({}, 503))
    await expect(installUnitAccount({ ...meta, inheritWebAccount: true }, base)).rejects.toThrow()
    const onStorage = pageEvents.mock.calls.find(([event]) => event === 'storage')?.[1]
    onStorage({ key: tokenKey, oldValue: 'token-a', newValue: null })
    expect(browserLocation.reload).toHaveBeenCalledOnce()
  })

  it('still signs in, for this tab only, when localStorage is full', async () => {
    const official = { ...meta, inheritWebAccount: true }
    shared.set(tokenKey, 'token-a')
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => shared.get(key) ?? null,
      setItem: () => { throw new DOMException('Quota exceeded', 'QuotaExceededError') },
      removeItem: (key: string) => { shared.delete(key) },
    })
    values.set(stateKey, 'once')
    browserLocation.href = base.href + '?token=token-b&account_state=once'
    expect((await installUnitAccount(official, base)).account.getIdentity()?.userId).toBe('b')
    expect(shared.has(tokenKey)).toBe(false)
    expect(values.get(tokenKey)).toBe('token-b')
    browserLocation.href = base.href
    expect((await installUnitAccount(official, base)).account.getIdentity()?.userId).toBe('b')
  })

  it.each(['owned', 'shared', 'unrelated'])('restores only a server-authorized old vault selection (%s)', async (kind) => {
    const legacy = shared
    for (const [k, v] of [['forsion_token', 'token-b'], ['amadeus.cloudVaultId', 'previous-vault'], ['amadeus_tree_snap', 'private old cache']]) legacy.set(k, v)
    const authority = fetcher.getMockImplementation()!
    fetcher.mockImplementation(async (input, init) => {
      const path = new URL(String(input)).pathname
      if (path === '/api/amadeus/vaults') return json({ vaults: kind === 'owned' ? [{ id: 'previous-vault' }] : [] })
      if (path === '/api/amadeus/shared-with-me') return json({ items: kind === 'shared' ? [{ vaultId: 'previous-vault' }] : [] })
      return authority(input, init)
    })
    await installUnitAccount({ ...meta, inheritWebAccount: true }, base)
    expect(legacy.get(contentStorageKey('amadeus.cloudVaultId'))).toBe(kind === 'unrelated' ? undefined : 'previous-vault')
    expect(legacy.get(contentStorageKey('amadeus_tree_snap'))).toBeUndefined()
    expect(legacy.get('amadeus_tree_snap')).toBe('private old cache')
  })

  describe('an account the operator stopped on this Unit', () => {
    const stoppedAuthority = (calls: string[] = []) => {
      const authority = fetcher.getMockImplementation()!
      fetcher.mockImplementation(async (input, init) => {
        const path = new URL(String(input)).pathname
        const auth = new Headers(init?.headers).get('Authorization')
        calls.push(`${init?.method ?? 'GET'} ${path}`)
        if (path === '/admin/unit/account' && auth === 'Bearer token-s') return json({ code: 'ACCESS_STOPPED', detail: 'stopped' }, 403)
        if (path === '/admin/unit/account' && auth === 'Bearer token-x') return json({ detail: 'Forbidden' }, 403)
        if (path === '/api/auth/logout') return json({ ok: true })
        return authority(input, init)
      })
      return calls
    }
    it('keeps the login, reports the refusal instead of signing in again, and signs out only when asked', async () => {
      const calls = stoppedAuthority()
      values.set(tokenKey, 'token-s')
      const error = await installUnitAccount(meta, base).then(() => null, (e: unknown) => e) as AccountAccessStoppedError
      expect(error).toBeInstanceOf(AccountAccessStoppedError)
      expect(error.code).toBe('ACCESS_STOPPED')
      expect(values.get(tokenKey)).toBe('token-s')
      expect(browserLocation.assign).not.toHaveBeenCalled()
      expect(calls).toEqual(['GET /admin/unit/account'])
      await error.signOut!()
      expect(calls).toContain('POST /api/auth/logout')
      expect(values.has(tokenKey)).toBe(false)
    })
    it('signs out only the login that was stopped, never one another tab put there meanwhile', async () => {
      const calls = stoppedAuthority()
      values.set(tokenKey, 'token-s')
      const error = await installUnitAccount(meta, base).then(() => null, (e: unknown) => e) as AccountAccessStoppedError
      values.set(tokenKey, 'token-a')
      await error.signOut!()
      expect(calls).not.toContain('POST /api/auth/logout')
      expect(values.get(tokenKey)).toBe('token-a')
    })
    it('an inherited old login that is stopped here shows the refusal too, and signing out ends that old login', async () => {
      const calls = stoppedAuthority()
      shared.set('forsion_token', 'token-s')
      const error = await installUnitAccount({ ...meta, inheritWebAccount: true }, base).then(() => null, (e: unknown) => e) as AccountAccessStoppedError
      expect(error).toBeInstanceOf(AccountAccessStoppedError)
      expect(browserLocation.assign).not.toHaveBeenCalled()
      expect(shared.has(tokenKey)).toBe(false)
      await error.signOut!()
      expect(calls).toContain('POST /api/auth/logout')
      expect(shared.has('forsion_token')).toBe(false)
    })
    it('any other 403 is still a rejected login and is cleared as before', async () => {
      stoppedAuthority()
      values.set(tokenKey, 'token-x')
      const unit = await installUnitAccount(meta, base)
      expect(unit.account.getIdentity()).toBeNull()
      expect(values.has(tokenKey)).toBe(false)
    })
    it('a sign-in that returns with a stopped account is not adopted and reports the refusal', async () => {
      stoppedAuthority()
      values.set(stateKey, 'once')
      browserLocation.href = base.href + '?token=token-s&account_state=once'
      await expect(installUnitAccount(meta, base)).rejects.toBeInstanceOf(AccountAccessStoppedError)
      expect(values.has(tokenKey)).toBe(false)
      expect(browserLocation.assign).not.toHaveBeenCalled()
    })
  })

  it('does not adopt a rejected old credential or overwrite its storage', async () => {
    shared.set('forsion_token', 'invalid-old-token')
    const inherited = await installUnitAccount({ ...meta, inheritWebAccount: true }, base)
    expect(inherited.account.getIdentity()).toBeNull()
    expect(shared.has(tokenKey)).toBe(false)
    expect(shared.get('forsion_token')).toBe('invalid-old-token')
  })

  it('preserves credentials and surfaces temporary authority failures during migration', async () => {
    shared.set('forsion_token', 'token-b')
    fetcher.mockResolvedValueOnce(json({}, 503))
    await expect(installUnitAccount({ ...meta, inheritWebAccount: true }, base)).rejects.toMatchObject({ status: 503 })
    expect(shared.has(tokenKey)).toBe(false)
  })

  it('retries an interrupted vault-pointer migration with the already adopted tab identity', async () => {
    const legacy = shared
    legacy.set('forsion_token', 'token-b')
    legacy.set('amadeus.cloudVaultId', 'previous-vault')
    const authority = fetcher.getMockImplementation()!
    let available = false
    fetcher.mockImplementation(async (input, init) => new URL(String(input)).pathname === '/api/amadeus/vaults'
      ? json({ vaults: [{ id: 'previous-vault' }] }, available ? 200 : 503) : authority(input, init))
    await expect(installUnitAccount({ ...meta, inheritWebAccount: true }, base)).rejects.toMatchObject({ status: 503 })
    expect(shared.get(tokenKey)).toBe('token-b')
    available = true
    await installUnitAccount({ ...meta, inheritWebAccount: true }, base)
    expect(legacy.get(contentStorageKey('amadeus.cloudVaultId'))).toBe('previous-vault')
  })

  it('discards an old uncorrelated URL callback and inherits only the independently verified stored user', async () => {
    shared.set('forsion_token', 'token-a')
    browserLocation.href = base.href + '?token=token-b'
    const inherited = await installUnitAccount({ ...meta, inheritWebAccount: true }, base)
    expect(inherited.account.getIdentity()?.userId).toBe('a')
    expect(browserLocation.href).toBe(base.href)
    expect(fetcher.mock.calls.some(([, init]) => new Headers(init?.headers).get('Authorization') === 'Bearer token-b')).toBe(false)
  })
  it('uses a one-time login state and the existing auth page in a tab session', async () => {
    const unit = await installUnitAccount(meta, base)
    expect(fetcher).not.toHaveBeenCalled()
    await unit.login()
    const auth = new URL(browserLocation.assign.mock.calls[0][0])
    expect(auth.pathname).toBe('/auth')
    expect(auth.searchParams.get('session')).toBe('tab')
    expect(auth.searchParams.get('app')).toBe('forsion-unit')
    const callback = new URL(auth.searchParams.get('redirect')!)
    expect(callback.searchParams.get('account_state')).toBe(values.get(stateKey))
    expect(values.get(stateKey)).toBeTruthy()
    callback.searchParams.set('token', 'token-b')
    browserLocation.href = callback.href
    const signedIn = await installUnitAccount(meta, base)
    expect(signedIn.account.getIdentity()?.userId).toBe('b')
    expect(values.get(tokenKey)).toBe('token-b')
    expect(values.has(stateKey)).toBe(false)
    expect(browserLocation.href).toBe(base.href)
    expect(history.replaceState).toHaveBeenCalled()
  })

  it.each(['unknown-state', null])('rejects an unsolicited callback (%s), strips credentials, and retains the existing account', async (state) => {
    values.set(tokenKey, 'token-a')
    values.set(stateKey, 'expected-state')
    const callback = new URL(base.href)
    callback.searchParams.set('token', 'token-b')
    callback.searchParams.set('ui', 'mobile')
    if (state) callback.searchParams.set('account_state', state)
    browserLocation.href = callback.href
    await expect(installUnitAccount(meta, base)).rejects.toThrow('Unsolicited account callback')
    expect(values.get(tokenKey)).toBe('token-a')
    expect(fetcher).not.toHaveBeenCalled()
    expect(browserLocation.href).toBe(base.href + '?ui=mobile')
  })

  it('does not reuse a consumed login state', async () => {
    values.set(stateKey, 'once')
    browserLocation.href = base.href + '?token=token-a&account_state=once'
    await installUnitAccount(meta, base)
    fetcher.mockClear()
    browserLocation.href = base.href + '?token=token-b&account_state=once'
    await expect(installUnitAccount(meta, base)).rejects.toThrow('Unsolicited account callback')
    expect(values.get(tokenKey)).toBe('token-a')
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('derives separate content scopes from verified users on the same Unit', async () => {
    values.set(tokenKey, 'token-a')
    const a = await installUnitAccount(meta, base)
    const aLayout = contentStorageKey('tangu2_layout_v4')
    values.set(tokenKey, 'token-b')
    const b = await installUnitAccount(meta, base)
    const bLayout = contentStorageKey('tangu2_layout_v4')
    expect(JSON.parse(a.scope)).toEqual(['https://forsion.test', 'unit-one', 'a', 'personal:a', 'personal:a'])
    expect(JSON.parse(b.scope)).toEqual(['https://forsion.test', 'unit-one', 'b', 'personal:b', 'personal:b'])
    expect(aLayout).not.toBe(bLayout)
    expect(aLayout).not.toContain('token-a')
    expect(bLayout).not.toContain('token-b')
  })

  it('rejects calls from the old page generation after logout before sending another request', async () => {
    values.set(tokenKey, 'token-a')
    const unit = await installUnitAccount(meta, base)
    await unit.capability.logout()
    expect(values.has(tokenKey)).toBe(false)
    expect(browserLocation.reload).toHaveBeenCalledOnce()
    const count = fetcher.mock.calls.length
    await expect(unit.capability.request('/admin/private')).rejects.toMatchObject({ name: 'AccountChangedError' })
    await expect(unit.request('unit/config')).rejects.toMatchObject({ name: 'AccountChangedError' })
    expect(fetcher.mock.calls.length).toBe(count)
  })

  it('clears a rejected session and reloads without attempting a flush with revoked credentials', async () => {
    values.set(tokenKey, 'token-a')
    const unit = await installUnitAccount(meta, base)
    const prepare = vi.fn(async () => { throw new Error('Cannot save with revoked credentials') })
    const changed = vi.fn()
    unit.onAuthWillChange(prepare)
    unit.capability.subscribe(changed)
    fetcher.mockResolvedValueOnce(json({}, 401))
    await expect(unit.capability.request('/admin/private')).rejects.toMatchObject({ name: 'AccountChangedError' })
    expect(prepare).not.toHaveBeenCalled()
    expect(values.has(tokenKey)).toBe(false)
    expect(changed).toHaveBeenCalledWith(expect.objectContaining({ loggedIn: false }))
    expect(browserLocation.reload).toHaveBeenCalledOnce()
  })

  it('releases account-change listeners when preparing login fails', async () => {
    values.set(tokenKey, 'token-a')
    const unit = await installUnitAccount(meta, base)
    const changed = vi.fn()
    unit.capability.subscribe(changed)
    unit.onAuthWillChange(async () => { throw new Error('Save failed') })
    await expect(unit.login()).rejects.toThrow('Save failed')
    expect(changed).toHaveBeenCalledWith(expect.objectContaining({ loggedIn: true, userId: 'a' }))
    expect(browserLocation.assign).not.toHaveBeenCalled()
    expect(values.get(tokenKey)).toBe('token-a')
  })

  it('reloads a restored page from the back-forward cache before retaining its prior visitor state', async () => {
    await installUnitAccount(meta, base)
    const onPageShow = pageEvents.mock.calls.find(([event]) => event === 'pageshow')?.[1]
    onPageShow({ persisted: false })
    expect(browserLocation.reload).not.toHaveBeenCalled()
    onPageShow({ persisted: true })
    expect(browserLocation.reload).toHaveBeenCalledOnce()
  })
})

describe('Unit login handoff between entries of one operator', () => {
  const pending = async (promise: Promise<unknown>) => Promise.race([promise.then(() => 'settled', () => 'settled'), new Promise((done) => setTimeout(() => done('pending'), 30))])
  const receiver = { instanceId: 'unit-one', account: { apiBase: '/api', loginPath: '/auth', loginVia: 'https://sign.test/web/' } }
  const provider = { instanceId: 'unit-one', account: { apiBase: '/api', loginPath: '/auth', handoffTargets: ['https://forsion.test/admin/'] } }

  it('completes only a login this tab started, with a one-time code exchanged for the token', async () => {
    const exchanged: string[] = []
    const authority = fetcher.getMockImplementation()!
    fetcher.mockImplementation(async (input, init) => {
      if (new URL(String(input)).pathname === '/api/auth/handoff/exchange') {
        const { code } = JSON.parse(String(init?.body))
        exchanged.push(code)
        return code === 'code-a' ? json({ token: 'token-a' }) : json({}, 410)
      }
      return authority(input, init)
    })
    // Unsolicited: no state from this tab, so the code is dropped unused.
    browserLocation.href = base.href + '?handoff=code-a&account_state=forged#notes'
    let unit = await installUnitAccount(receiver, base)
    expect(exchanged).toEqual([])
    expect(unit.account.getIdentity()).toBeNull()
    expect(browserLocation.href).toBe(base.href + '#notes')

    // Login goes to the sign-in entry with this tab's state in the return address.
    await unit.login()
    const target = new URL(browserLocation.assign.mock.calls[0][0])
    expect(target.origin + target.pathname).toBe('https://sign.test/web/')
    const back = new URL(target.searchParams.get('unit-handoff')!)
    const state = back.searchParams.get('account_state')!
    expect(state).toBe(values.get(stateKey))

    back.searchParams.set('handoff', 'code-a')
    browserLocation.href = back.href
    unit = await installUnitAccount(receiver, base)
    expect(exchanged).toEqual(['code-a'])
    expect(unit.account.getIdentity()?.userId).toBe('a')
    expect(values.has(stateKey)).toBe(false)
    expect(browserLocation.href).not.toContain('handoff')

    // A code that no longer works stops the page instead of bouncing back to sign in forever.
    await unit.account.clearSession({ prepare: false })
    values.set(stateKey, 's2')
    browserLocation.href = base.href + '?handoff=code-old&account_state=s2'
    await expect(installUnitAccount(receiver, base)).rejects.toThrow('handoff')
  })

  it('a switch from another entry asks the sign-in entry again and keeps this tab\'s login until the new one arrives', async () => {
    Object.assign(browserLocation, { replace: vi.fn() })
    const replace = (browserLocation as unknown as { replace: ReturnType<typeof vi.fn> }).replace
    const authority = fetcher.getMockImplementation()!
    fetcher.mockImplementation(async (input, init) => {
      if (new URL(String(input)).pathname === '/api/auth/handoff/exchange') return JSON.parse(String(init?.body)).code === 'code-a' ? json({ token: 'token-a' }) : json({}, 410)
      return authority(input, init)
    })
    // This tab signed in here earlier as b; the visitor has since switched to a on the sign-in entry.
    values.set(tokenKey, 'token-b')
    browserLocation.href = base.href + '?unit-switch=1#notes'
    // The page goes straight to the sign-in entry and never starts as b.
    expect(await pending(installUnitAccount(receiver, base))).toBe('pending')
    expect(values.get(tokenKey)).toBe('token-b')
    expect(fetcher.mock.calls.some(([input]) => new URL(String(input)).pathname.endsWith('/logout'))).toBe(false)
    const target = new URL(replace.mock.calls[0][0])
    expect(target.origin + target.pathname).toBe('https://sign.test/web/')
    // The return address carries this tab's state and no switch marker (no loop).
    const back = new URL(target.searchParams.get('unit-handoff')!)
    expect(back.searchParams.has('unit-switch')).toBe(false)
    expect(back.hash).toBe('#notes')
    expect(back.searchParams.get('account_state')).toBe(values.get(stateKey))

    // The code that comes back replaces b with a.
    back.searchParams.set('handoff', 'code-a')
    browserLocation.href = back.href
    expect((await installUnitAccount(receiver, base)).account.getIdentity()?.userId).toBe('a')
    expect(values.get(tokenKey)).toBe('token-a')

    // A handoff that does not complete leaves the tab's login as it was.
    values.set(tokenKey, 'token-b')
    values.set(stateKey, 's2')
    browserLocation.href = base.href + '?handoff=code-old&account_state=s2'
    await expect(installUnitAccount(receiver, base)).rejects.toThrow('handoff')
    expect(values.get(tokenKey)).toBe('token-b')

    // Without the marker, or with any other value, the tab's login stays and nothing redirects.
    replace.mockClear()
    for (const href of [base.href, base.href + '?unit-switch=0', base.href + '?unit-switch']) {
      values.set(tokenKey, 'token-b')
      browserLocation.href = href
      expect((await installUnitAccount(receiver, base)).account.getIdentity()?.userId).toBe('b')
      expect(browserLocation.href).toBe(base.href)
    }
    // A tab with no login here takes the ordinary login, not this redirect.
    values.delete(tokenKey)
    browserLocation.href = base.href + '?unit-switch=1'
    expect((await installUnitAccount(receiver, base)).account.getIdentity()).toBeNull()
    // An entry that signs in by itself ignores the marker and keeps its login.
    values.set(tokenKey, 'token-b')
    browserLocation.href = base.href + '?unit-switch=1'
    expect((await installUnitAccount(meta, base)).account.getIdentity()?.userId).toBe('b')
    expect(browserLocation.href).toBe(base.href)
    expect(replace).not.toHaveBeenCalled()
  })

  it('an entry that signs in through another shows the account picture and name, and nothing else of the official menu', async () => {
    let profile: () => Response = () => json({ id: 'b', nickname: 'Bea', avatar: 'data:image/png;base64,AAAA', membershipTier: 'pro' })
    const profileAuth: Array<string | null> = []
    const authority = fetcher.getMockImplementation()!
    fetcher.mockImplementation(async (input, init) => {
      if (new URL(String(input)).pathname === '/api/brain/users/me') {
        profileAuth.push(new Headers(init?.headers).get('Authorization'))
        return profile()
      }
      return authority(input, init)
    })
    values.set(tokenKey, 'token-b')
    const unit = await installUnitAccount(receiver, base)
    expect(Object.keys(unit.accountPresentation ?? {})).toEqual(['authStatus'])
    expect(await unit.accountPresentation!.authStatus()).toMatchObject({ loggedIn: true, tokenValid: true, userId: 'b', username: 'user-b',
      nickname: 'Bea', avatar: 'data:image/png;base64,AAAA', membershipTier: 'pro' })
    expect(profileAuth).toEqual(['Bearer token-b'])

    // A profile for someone else, a refused or missing profile, or an unreachable one: the verified identity stays, signed in.
    for (const next of [() => json({ id: 'a', nickname: 'Other', avatar: 'data:x' }), () => json({ id: { toString: null }, nickname: 'Odd' }), () => json({}, 401), () => json({}, 404), () => { throw new TypeError('offline') }]) {
      profile = next
      const status = await unit.accountPresentation!.authStatus()
      expect(status).toMatchObject({ loggedIn: true, tokenValid: true, userId: 'b', username: 'user-b' })
      expect(status.avatar ?? null).toBeNull()
      expect(status.nickname ?? null).toBeNull()
      expect(values.get(tokenKey)).toBe('token-b')
    }
    // Signed out: no profile request.
    profileAuth.length = 0
    values.delete(tokenKey)
    await expect((await installUnitAccount(receiver, base)).accountPresentation!.authStatus()).resolves.toMatchObject({ loggedIn: false })
    expect(profileAuth).toEqual([])
    // An entry that signs in by itself keeps the bare identity.
    expect((await installUnitAccount(meta, base)).accountPresentation).toBeUndefined()
  })

  it('hands a signed-in visitor to a listed origin that asked, and nowhere else', async () => {
    Object.assign(browserLocation, { replace: vi.fn() })
    const minted: Array<string | null> = []
    const authority = fetcher.getMockImplementation()!
    fetcher.mockImplementation(async (input, init) => {
      if (new URL(String(input)).pathname === '/api/auth/handoff') {
        minted.push(new Headers(init?.headers).get('Authorization'))
        return json({ code: 'code-b', expires_in: 60 })
      }
      return authority(input, init)
    })
    const sign = new URL('https://sign.test/admin/')
    Object.assign(browserLocation, { origin: sign.origin })
    values.set(tokenKey, 'token-b')
    const ask = (to: string) => { browserLocation.href = sign.href + '?unit-handoff=' + encodeURIComponent(to) }

    ask('https://forsion.test/admin/?account_state=s1&handoff=stale#notes')
    expect(await pending(installUnitAccount(provider, sign))).toBe('pending')
    expect(minted).toEqual(['Bearer token-b'])
    const sent = new URL((browserLocation as unknown as { replace: ReturnType<typeof vi.fn> }).replace.mock.calls[0][0])
    expect(sent.origin).toBe('https://forsion.test')
    expect(sent.searchParams.get('account_state')).toBe('s1')
    expect(sent.searchParams.getAll('handoff')).toEqual(['code-b'])
    expect(sent.hash).toBe('#notes')

    // Unlisted origin, plain http, no state from the asking page, or no list at all: open normally, mint nothing.
    // Other routes on the listed origin may redirect elsewhere and carry the code on, so only the entry path counts.
    for (const [to, meta] of [['https://evil.test/admin/?account_state=s1', provider], ['http://forsion.test/admin/?account_state=s1', provider],
      ['https://forsion.test/auth?account_state=s1', provider], ['https://forsion.test/admin/../auth?account_state=s1', provider],
      ['https://forsion.test/admin/', provider], ['https://forsion.test/admin/?account_state=s1', receiver]] as const) {
      ask(to)
      const unit = await installUnitAccount(meta, sign)
      expect(unit.account.getIdentity()?.userId).toBe('b')
      expect(browserLocation.href).toBe(sign.href)
    }
    expect(minted).toHaveLength(1)

    // Not signed in here yet: sign in first, keeping the request in the return address.
    values.delete(tokenKey)
    ask('https://forsion.test/admin/?account_state=s3')
    expect(await pending(installUnitAccount(provider, sign))).toBe('pending')
    const login = new URL(browserLocation.assign.mock.calls.at(-1)![0])
    expect(login.pathname).toBe('/auth')
    expect(new URL(login.searchParams.get('redirect')!).searchParams.get('unit-handoff')).toBe('https://forsion.test/admin/?account_state=s3')
    expect(minted).toHaveLength(1)
  })
})

describe('Unit Web service capabilities', () => {
  it('shares one catalog read across categories and retries after failure', async () => {
    const { unitWebServices } = await import('../../../../web/src/unitWebServices')
    const read = vi.fn()
      .mockResolvedValueOnce({ status: 503, json: null })
      .mockResolvedValueOnce({ status: 200, json: { items: [{ type: 'agent' }, { type: 'space' }] } })
    const services = unitWebServices(read, { market: true, accountOrigin: 'https://host.invalid/path' })
    expect(services.openAccountCenter).toBeUndefined()
    expect(services.accountQuota).toBeUndefined()
    expect(unitWebServices(read, { accountOrigin: 'https://account.example:65536' }).openAccountCenter).toBeUndefined()
    expect(unitWebServices(read, {}).marketList).toBeUndefined()
    await expect(services.marketList!()).rejects.toThrow()
    const [agents, spaces] = await Promise.all([services.marketList!('agent'), services.marketList!('space')])
    expect(agents.items).toEqual([{ type: 'agent' }])
    expect(spaces.items).toEqual([{ type: 'space' }])
    await expect(services.marketDetail!('../other')).rejects.toThrow()
    expect(read.mock.calls).toEqual([['/market/items?include=storefront&kinds=automation'], ['/market/items?include=storefront&kinds=automation']])
  })
  it('keeps quota separate from catalog and account navigation', async () => {
    const { unitWebServices } = await import('../../../../web/src/unitWebServices')
    const read = vi.fn().mockResolvedValue({ status: 200, json: { dailyRemaining: 7 } })
    const services = unitWebServices(read, { quota: true })
    expect(services.marketList).toBeUndefined()
    expect(services.openAccountCenter).toBeUndefined()
    expect((await services.accountQuota!()).json.dailyRemaining).toBe(7)
    expect(read).toHaveBeenCalledWith('/token-quota/my')
  })
})
