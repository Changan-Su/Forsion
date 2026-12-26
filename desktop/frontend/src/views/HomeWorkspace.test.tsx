// @vitest-environment happy-dom
import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { returnToHome } from './homeSelection'
import { HomeChoice, HomePanel, HomeStatus, HomeWorkspace, MuseDashboard, selectMuseHome } from './HomeWorkspace'
import { homeCacheKey, readHomeCache, writeHomeCache } from './homeCache'
import { boardEvent } from './HomeMaintenance'
import { vaultScopeKey } from '@amadeus/store/vaultKind'
import { disposePageStoreScope } from '@amadeus/store/pageStore'
import { useHomeAccount } from './homeAccount'
import { useHomePlace, useSelection } from './homeDestination'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const state = vi.hoisted(() => ({ base: vi.fn(), update: vi.fn(), toast: vi.fn(), open: vi.fn(), sidebar: vi.fn(), history: vi.fn(), claimed:false, list:vi.fn(), read:vi.fn(), root: 'first', account: 'person', connState: 'idle', detached: false, save: vi.fn(), muse: false, file: false, unknown: false, asked: false, stores: [] as FakeStore[], briefs: undefined as undefined | (() => Promise<boolean>), options: undefined as unknown }))
type FakeStore = { id: string; sink?: (...args: unknown[]) => unknown; setState: ReturnType<typeof vi.fn>; pending: boolean; failure: boolean; getState: () => { hasPendingSave: () => boolean; save: () => Promise<void>; flushSave: (strict?: boolean) => Promise<void> } }
let onlineVaultOpening: Promise<void> | undefined
let vaultRestoreFailed = false
vi.mock('@lcl/engine', () => ({ Skeleton: () => <i data-skeleton />, getView: (type: string) => type === 'home-brief' && state.briefs ? {} : undefined, label: String, useWorkspace: { getState: () => ({ openView: state.open, ...state.sidebar() }) }, useNativeChromeSpaces: () => false, useNativeChromeExtras: () => {} }))
vi.mock('@lcl/engine/uiMode', () => ({ get IS_VIEW_WINDOW() { return state.detached } }))
vi.mock('../stores/homeCatalog', () => ({ useHomeAgentAvatars: () => ({}) }))
vi.mock('../builtins/homepage', () => ({useHomepageClaimed:()=>state.claimed}))
vi.mock('../builtins', () => ({ useBuiltins: () => state.muse }))
vi.mock('../amadeusPlugins', () => ({}))
vi.mock('../amadeusNav', () => ({}))
vi.mock('../features/runtime', () => ({ museAvailable: () => true }))
vi.mock('../services/engine/targets', () => ({ homeTarget: () => 'test' }))
vi.mock('../i18n', () => ({ registerMessages: vi.fn(), useI18n: () => ({ locale: 'en', t: (key: string) => key==='homeFiles.Today'?'今日安排':key }) }))
vi.mock('../stores/appStore', () => {
  const getState = () => ({ authInfo: state.unknown ? null : { accountId: state.account }, authAsked: state.asked, cfgLoaded: true, desktopMode: 'managed', connState: state.connState, toast: state.toast })
  return { useApp: Object.assign((select: (s: unknown) => unknown) => select(getState()), { getState }) }
})
vi.mock('@amadeus/store/pageStore', () => ({
  usePageStore: Object.assign((select: (s: unknown) => unknown) => select({ vaultRoot: state.root, files: [], onlineVaultOpening, vaultRestoreFailed }),
    { getState: () => ({ vaultRoot: state.root, onlineVaultOpening, vaultRestoreFailed }) }),
  // Same contract as the real store: an edit queues a save (pending), flushSave runs it through the sink,
  // a failed save is remembered and only a strict flush rethrows it; dispose flushes before letting go.
  pageStoreFor: (id: string, opts?: { sink?: (...args: unknown[]) => unknown }) => {
    const store: FakeStore = { id, sink: opts?.sink, setState: vi.fn(), pending: false, failure: false, getState: () => ({
      hasPendingSave: () => store.pending,
      save: async () => { try { await store.sink?.('p', {}, {}); store.failure = false } catch { store.failure = true } },
      flushSave: async (strict = false) => {
        if (store.pending || (strict && store.failure)) { store.pending = false; await store.getState().save() }
        if (strict && store.failure) throw Error('save failed')
      },
    }) }
    state.stores.push(store)
    return store
  },
  disposePageStoreScope: vi.fn((id: string) => { void state.stores.find(s => s.id === id)?.getState().flushSave().catch(() => {}) }),
}))
vi.mock('@amadeus/plugins/dashboardSurface', () => ({ Surface: ({ scope, dashPath, frozen, footer, toolbarStart }: { scope: string; dashPath: string; frozen?: boolean; footer?: ReactNode; toolbarStart?: ReactNode }) => <main data-scope={scope} data-frozen={frozen ? '' : undefined}>{toolbarStart}{dashPath}{footer}</main> }))
vi.mock('../components/ComputerHistoryAsk', () => ({ ComputerHistoryAsk: () => null }))
vi.mock('./briefSource', () => ({ hasBriefSource: () => state.briefs?.() ?? Promise.resolve(false) }))
vi.mock('./homeContinue', () => ({ useHomeSearch: () => {} }))
vi.mock('./HomeSpaces', () => ({ HomeSpaces: () => <section data-home-spaces-mock /> }))
vi.mock('./VaultHome', () => ({ default: ({ path }: { path: string }) => <section data-vault-home={path} /> }))
vi.mock('./homeStarter', async original => ({ ...await original<object>(),
  updateStarter: async (...args: unknown[]) => state.update(...args) ?? { file: args[3] } }))
vi.mock('./homeFile', () => ({ starterText: () => 'test', starterVersion: () => 1, vaultHomes: () => [], homeTemplate: (_: string, __: string, options: unknown) => { state.options = options; return 'test' }, originalPlanner: (text: string) => text === 'old' ? 'with print' : undefined, museFile: 'Brief.dashboard.md', decodeHome: (text: string) => { if (text === 'broken') throw Error('bad'); return { manifest: {} } }, projectVaultTag: () => 'hash', matchesProjectVault: () => true }))
vi.mock('@amadeus-shared/compiler/compile', () => ({ compile: () => 'compiled' }))
vi.mock('../services/backendService', () => ({
  previousHome: async () => null, homeHistory: state.history,
  saveHomeDashboard: state.save, homeBase: async () => state.base() ?? {},
  listHomeDashboards: async (_target: string, owner: string) => state.list(owner) ?? (owner === 'muse' ? (state.file ? ['Brief.dashboard.md'] : []) : ['One.dashboard.md', 'Two.dashboard.md']),
  readHomeDashboard: async () => state.read() ?? ({ text: 'private content', version: 'v' }),
}))

it('applies the Muse selection only to the restored scope', async () => {
  const previous = useSelection.getState()
  let finish!: () => void
  onlineVaultOpening = new Promise(resolve => { finish = resolve })
  try {
    const selection = selectMuseHome()
    expect(useSelection.getState()).toBe(previous)
    const root = state.root = 'cloud://work'
    onlineVaultOpening = undefined
    finish()
    await selection
    expect(useSelection.getState()).toMatchObject({
      scope: JSON.stringify([state.account, vaultScopeKey({ vaultRoot: root })]), value: { owner: 'muse' },
    })
  } finally {
    state.root = 'first'
    onlineVaultOpening = undefined
    useSelection.setState(previous, true)
  }
})

it('does not seed a home or offer a write destination while the online vault is unknown', async () => {
  Object.assign(state, { root: null, connState: 'ok' })
  onlineVaultOpening = new Promise(() => {})
  const key = (root: string | null) => 'forsion.home.default.' + JSON.stringify([state.account, root])
  const el = document.createElement('div')
  const main = createRoot(el)
  const Place = () => <span data-place={useHomePlace().kind}/>
  const render = () => act(async () => main.render(<><HomeWorkspace account={state.account}/><HomePanel/><HomeStatus/><HomeChoice commitRef={{ current: null }}/><Place/></>))
  state.save.mockClear()
  localStorage.setItem(key('cloud://notes'), JSON.stringify({ owner: 'human', name: 'Work.dashboard.md' }))
  try {
    await render()
    expect(el.querySelectorAll('[data-skeleton]')).toHaveLength(2)
    expect(el.querySelector('strong')?.textContent).toBe('guide.homeWaiting')
    onlineVaultOpening = undefined
    vaultRestoreFailed = true
    await render()
    expect(el.querySelector('strong')?.textContent).toBe('guide.homeWaiting')
    expect(el.querySelector('[data-ob-home]')).toBeNull()
    expect(el.querySelector('[data-place="pending"]')).not.toBeNull()
    expect(localStorage.getItem(key(null))).toBeNull()
    expect(state.save).not.toHaveBeenCalled()
    state.root = 'cloud://notes'
    vaultRestoreFailed = false
    await render()
    expect(el.textContent).toContain('Work.dashboard.md')
    expect(state.save).not.toHaveBeenCalled()
  } finally {
    await act(async () => main.unmount())
    onlineVaultOpening = undefined
    vaultRestoreFailed = false
    localStorage.removeItem(key(null))
    localStorage.removeItem(key('cloud://notes'))
    localStorage.removeItem('forsion.home.starter.' + JSON.stringify(state.account))
    Object.assign(state, { root: 'first', connState: 'idle' })
  }
})

it('keeps a native sidebar selection through folding, separate from the saved default and other vaults', async () => {
  Object.assign(state, { root: 'first', connState: 'idle', muse: false, detached: false })
  const content = document.createElement('div')
  const side = document.createElement('div')
  const main = createRoot(content)
  const panel = createRoot(side)
  const render = async () => act(async () => {
    main.render(<HomeWorkspace account={state.account} />)
    panel.render(<HomePanel/>)
  })
  try {
    await render()
    expect(side.querySelector('[title="Two"]')).toBeNull()
    state.connState = 'ok'
    await render()
    expect(content.textContent).toContain('/今日安排.dashboard.md')
    expect(content.querySelector('nav, aside')).toBeNull()
    expect(content.querySelector('[data-home-spaces-mock]')).not.toBeNull()
    await act(async () => side.querySelector<HTMLButtonElement>('[title="Two"]')!.click())
    expect(state.open).toHaveBeenCalledWith('homepage', {}, 'main')
    expect(content.textContent).toContain('/Two.dashboard.md')
    await act(async () => side.querySelector<HTMLButtonElement>('.home-more')!.click())
    expect(side.querySelector('footer')).toBeNull()
    expect(document.querySelector('.home-menu')?.textContent).toContain('homeFiles.noVersion')
    await act(async()=>document.querySelector<HTMLButtonElement>('[data-home-default]')!.click())
    expect(JSON.parse(localStorage.getItem('forsion.home.default.["person","first"]')!)).toEqual({ owner: 'human', name: 'One.dashboard.md' })
    await act(async () => panel.render(null))
    expect(content.textContent).toContain('/Two.dashboard.md')
    await render()
    expect(side.querySelector('[aria-current]')?.textContent).toBe('Two')
    await act(async () => side.querySelector<HTMLButtonElement>('.home-more')!.click())
    const toggle = document.querySelector<HTMLButtonElement>('[data-home-spaces]')!
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    await act(async () => toggle.click())
    expect(JSON.parse(localStorage.getItem('forsion.home.spaces."person"')!)).toMatchObject({ show: false })
    localStorage.removeItem('forsion.home.spaces."person"')
    state.root = 'second'
    await render()
    expect(content.textContent).toContain('/今日安排.dashboard.md')
    expect(side.querySelector('[aria-pressed=true]')).toBeNull()
  } finally {
    await act(async () => { main.unmount(); panel.unmount() })
    localStorage.removeItem('forsion.home.default.["person","first"]')
    localStorage.removeItem('forsion.home.default.["person","second"]')
  }
})

it('lets a detached tab reset a missing default without a shell sidebar', async () => {
  Object.assign(state, { root: 'detached', connState: 'ok', detached: true, muse: false })
  const key = 'forsion.home.default.["person","detached"]'
  localStorage.setItem(key, JSON.stringify({ owner: 'human', name: 'gone.dashboard.md' }))
  const el = document.createElement('div')
  const main = createRoot(el)
  try {
    await act(async () => main.render(<HomeWorkspace account={state.account} />))
    const reset = [...el.querySelectorAll('details.home-detached button')].find(b => b.textContent === 'homeFiles.Reset')
    await act(async () => (reset as HTMLButtonElement).click())
    expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({ name: '今日安排.dashboard.md', automatic: true })
    expect(el.querySelector('.home-content')?.textContent).toContain('/今日安排.dashboard.md')
  } finally {
    await act(async () => main.unmount())
    state.detached = false
    localStorage.clear()
  }
})

it.each([true, false])(
  'preserves the write outcome across folding and reopening (success %s)',
  async (ok) => {
    Object.assign(state, { root: 'write-' + ok, connState: 'ok', detached: false, muse: true, file: false })
    localStorage.setItem('forsion.home.default.' + JSON.stringify([state.account, state.root]), JSON.stringify({ owner: 'human', name: 'One.dashboard.md' }))
    let finish!: () => void
    state.save.mockImplementationOnce(
      () =>
        new Promise<void>((resolve, reject) => {
          finish = () => {
            state.file = ok
            if (ok) resolve()
            else reject(Error('failed'))
          }
        }),
    )
    const side = document.createElement('div')
    const content = document.createElement('div')
    const main = createRoot(content)
    const panel = createRoot(side)
    try {
      await act(async () => {
        main.render(<HomeWorkspace account={state.account} />)
        panel.render(<HomePanel />)
      })
      await act(async () => side.querySelector<HTMLButtonElement>('details:last-of-type button')!.click())
      await act(async () => panel.render(null))
      await act(async () => panel.render(<HomePanel />))
      await act(async () => finish())
      if (ok) {
        expect(content.textContent).toContain('/Brief.dashboard.md')
        expect(side.querySelector('[aria-current]')?.textContent).toContain('space.muse')
        await act(async () =>
          side.querySelector<HTMLButtonElement>('details:last-of-type .home-more')!.click(),
        )
        expect(document.querySelector('.home-menu')?.textContent).not.toContain('homeFiles.manage')
      } else {
        expect(side.querySelector('[role=alert]')).toBeTruthy()
        expect(content.textContent).toContain('/One.dashboard.md')
      }
    } finally {
      await act(async () => {
        main.unmount()
        panel.unmount()
      })
      localStorage.removeItem('forsion.home.default.' + JSON.stringify([state.account, state.root]))
      state.muse = false
    }
  },
)

it('requires explicit backup selection if a dashboard cannot be shared', async () => {
  Object.assign(state, { root: 'private', connState: 'ok', detached: false, muse: false })
  const panel = createRoot(document.createElement('div'))
  const { HomeTransfer } = await import('./HomeTransfer')
  try {
    await act(async () =>
      panel.render(
        <HomeTransfer
          name="Private.dashboard.md"
          templates={[]}
          databases={[]}
          names={[]}
          vault=""
          muse={false}
          available={() => true}
          create={vi.fn()}
          close={vi.fn()}
        />,
      ),
    )
    expect(document.querySelector('.home-transfer a')).toBeNull()
    expect(document.querySelector('.home-transfer .home-option')?.getAttribute('aria-pressed')).toBe('false')
  } finally {
    await act(async () => panel.unmount())
  }
})

it.each([
  'new',
  'existing',
  'custom',
  'classic',
  'plugin',
  'bad-pref',
  'read-failure',
  'conflict',
  'unrelated',
  'other-account',
  'deleted',
])('initializes a home without an open sidebar and respects %s state', async (mode) => {
  Object.assign(state, {
    root: mode,
    connState: 'ok',
    detached: false,
    muse: false,
    claimed: mode === 'plugin',
  })
  const key = 'forsion.home.default.' + JSON.stringify([state.account, mode])
  const today = '今日安排.dashboard.md'
  const custom = JSON.stringify({ owner: 'human', name: 'One.dashboard.md' })
  const before =
    mode === 'custom'
      ? custom
      : mode === 'classic'
        ? 'null'
        : mode === 'bad-pref'
          ? '{'
          : mode === 'deleted'
            ? JSON.stringify({ owner: 'human', name: today, automatic: true })
            : null
  if (before !== null) localStorage.setItem(key, before)
  state.save.mockReset()
  state.list.mockReturnValue(
    mode === 'new'
      ? []
      : ['existing', 'read-failure', 'unrelated', 'other-account'].includes(mode)
        ? [today]
        : ['One.dashboard.md'],
  )
  const starterKey = 'forsion.home.starter.' + JSON.stringify(state.account)
  localStorage.removeItem(starterKey)
  const record = JSON.stringify({ name: today, id: 'pg_first' })
  if (['existing', 'read-failure', 'unrelated'].includes(mode)) localStorage.setItem(starterKey, record)
  if (mode === 'other-account') localStorage.setItem('forsion.home.starter."another"', record)
  state.read.mockReturnValue({ text: '---\namadeus_page: pg_first\ntype: home-welcome', version: 'v' })
  if (mode === 'unrelated') state.read.mockReturnValueOnce({ text: 'type: home-clock', version: 'v' })
  if (mode === 'read-failure') state.read.mockRejectedValueOnce(Error('offline'))
  if (mode === 'deleted') state.read.mockResolvedValueOnce(null)
  if (mode === 'conflict')
    state.save.mockImplementationOnce(async () => {
      localStorage.setItem(starterKey, record)
      throw Error('conflict')
    })
  const el = document.createElement('div')
  const main = createRoot(el)
  try {
    await act(async () => main.render(<HomeWorkspace account={state.account}>plugin page</HomeWorkspace>))
    // 'classic' = the JSON null left by the removed classic home: it opens the planner like a new device
    const creates = ['new', 'classic', 'conflict', 'unrelated', 'other-account'].includes(mode)
    expect(state.save).toHaveBeenCalledTimes(creates ? 1 : 0)
    const name = ['unrelated', 'other-account'].includes(mode) ? '今日安排 2.dashboard.md' : today
    if (creates) expect(state.save).toHaveBeenCalledWith('test', 'human', name, 'test', null)
    if (mode === 'new') expect(JSON.parse(localStorage.getItem(starterKey)!)).toMatchObject({ name, version: 1 })
    if (creates || mode === 'existing') {
      expect(el.textContent).toContain('/' + name)
      expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({ owner: 'human', name, automatic: true })
    } else {
      expect(localStorage.getItem(key)).toBe(before)
      if (mode === 'custom') expect(el.textContent).toContain('/One.dashboard.md')
      else if (mode === 'plugin') expect(el.textContent).toContain('plugin page')
      else if (mode === 'read-failure') expect(el.textContent).toContain('homeFiles.startFailed')
      else expect(el.textContent).toContain(mode === 'deleted' ? 'homeFiles.gone' : 'homeFiles.CannotOpenThisHome')
    }
  } finally {
    await act(async () => main.unmount())
    localStorage.removeItem(starterKey)
    localStorage.removeItem('forsion.home.starter."another"')
    state.claimed = false
    state.list.mockReset()
    state.read.mockReset()
    localStorage.removeItem(key)
  }
})

it('records what a new home was made from when the engine keeps bases', async () => {
  Object.assign(state, { root: 'with-base', connState: 'ok', detached: false, muse: false, claimed: false })
  state.save.mockReset(); state.list.mockReturnValue([]); state.base.mockReturnValue({ known: true, base: null })
  const main = createRoot(document.createElement('div'))
  try {
    await act(async () => main.render(<HomeWorkspace account={state.account} />))
    expect(state.save).toHaveBeenCalledTimes(1)
    expect(state.save).toHaveBeenCalledWith('test', 'human', '今日安排.dashboard.md', 'test',
      { from: null, base: { template: 'today', version: 1, options: { calendar: false, muse: false }, text: 'test' } })
  } finally {
    await act(async () => main.unmount())
    localStorage.clear()
    state.list.mockReset(); state.base.mockReset()
  }
})

it('keeps a home picked while the planner is still being prepared', async () => {
  Object.assign(state, { root: 'slow', connState: 'ok', detached: true, muse: false })
  const key = 'forsion.home.default.["person","slow"]'
  let finish!: () => void
  const pending = new Promise<string[]>((resolve) => { finish = () => resolve([]) })
  state.list.mockImplementationOnce(() => ['One.dashboard.md']).mockReturnValue(pending)
  state.save.mockReset()
  const el = document.createElement('div')
  const main = createRoot(el)
  try {
    await act(async () => main.render(<HomeWorkspace account={state.account} />))
    await act(async () => el.querySelector<HTMLButtonElement>('[title="One"]')!.click())
    await act(async () => finish())
    expect(state.save).not.toHaveBeenCalled()
    expect(localStorage.getItem(key)).toBeNull()
    expect(el.querySelector('.home-content')?.textContent).toContain('/One.dashboard.md')
  } finally {
    await act(async () => main.unmount())
    state.list.mockReset()
    state.detached = false
    localStorage.removeItem(key)
  }
})

describe('when no home can be drawn', () => {
  const mount = async (root: string, pref: string | null) => {
    Object.assign(state, { root, connState: 'ok', detached: false, muse: false, claimed: false, unknown: false })
    returnToHome()
    localStorage.clear()
    state.save.mockReset(); state.list.mockReset(); state.read.mockReset()
    state.list.mockReturnValue([])
    const key = 'forsion.home.default.' + JSON.stringify([state.account, root])
    if (pref !== null) localStorage.setItem(key, pref)
    const el = document.createElement('div')
    const main = createRoot(el)
    const render = () => act(async () => main.render(<HomeWorkspace account={state.account} />))
    await render()
    return { el, key, render, click: () => act(async () => el.querySelector<HTMLButtonElement>('.home-notice button')!.click()),
      done: async () => { await act(async () => main.unmount()); state.unknown = false; state.connState = 'ok'; localStorage.clear(); state.list.mockReset(); state.read.mockReset(); returnToHome() } }
  }
  it('a deleted planner is not recreated on its own; the button makes a new default', async () => {
    const pref = JSON.stringify({ owner: 'human', name: '今日安排.dashboard.md', automatic: true })
    state.read.mockReset()
    const h = await (async () => { const run = mount('gone', pref); state.read.mockResolvedValueOnce(null); return run })()
    try {
      expect(state.save).not.toHaveBeenCalled()
      expect(h.el.textContent).toContain('homeFiles.gone')
      await h.click()
      expect(state.save).toHaveBeenCalledTimes(1)
      expect(h.el.textContent).toContain('/今日安排.dashboard.md')
      expect(JSON.parse(localStorage.getItem(h.key)!)).toMatchObject({ automatic: true })
    } finally { await h.done() }
  })
  it('a deleted planner stays deleted when making a new one fails', async () => {
    const pref = JSON.stringify({ owner: 'human', name: '今日安排.dashboard.md', automatic: true })
    const h = await (async () => { const run = mount('gone-offline', pref); state.read.mockResolvedValueOnce(null); return run })()
    try {
      state.save.mockRejectedValueOnce(Error('offline'))
      await h.click()
      expect(h.el.textContent).toContain('homeFiles.startFailed')
      expect(localStorage.getItem(h.key)).toBe(pref)
    } finally { await h.done() }
  })
  it('an unparseable preference stays untouched even after the planner is opened', async () => {
    const h = await mount('bad', '{')
    try {
      expect(state.save).not.toHaveBeenCalled()
      await h.click()
      expect(h.el.textContent).toContain('/今日安排.dashboard.md')
      expect(localStorage.getItem(h.key)).toBe('{')
    } finally { await h.done() }
  })
  it('shows the planner while Muse is off and keeps her home as the default', async () => {
    const pref = JSON.stringify({ owner: 'muse', name: 'Brief.dashboard.md' })
    const h = await mount('muse-off', pref)
    try {
      expect(h.el.textContent).toContain('/今日安排.dashboard.md')
      expect(localStorage.getItem(h.key)).toBe(pref)
      state.muse = true
      await h.render()
      expect(h.el.textContent).toContain('/Brief.dashboard.md')
    } finally { state.muse = false; await h.done() }
  })
  it('an engine that cannot name its brief writers still gets a planner', async () => {
    state.briefs = () => Promise.reject(Error('Unavailable'))
    const h = await mount('no-writers', null)
    try {
      expect(h.el.textContent).toContain('/今日安排.dashboard.md')
      expect(state.options).toMatchObject({ muse: false })
    } finally { state.briefs = undefined; await h.done() }
  })
  it('a failed start offers a retry, and a dropped engine says so and recovers', async () => {
    const h = await mount('retry', JSON.stringify({ owner: 'human', name: 'One.dashboard.md' }))
    try {
      localStorage.removeItem(h.key)
      state.save.mockRejectedValueOnce(Error('offline'))
      await act(async () => { window.dispatchEvent(new Event('storage')) })
      expect(h.el.textContent).toContain('homeFiles.startFailed')
      state.connState = 'err'
      await h.render()
      expect(h.el.textContent).toContain('homeFiles.Unavailable')
      state.connState = 'ok'
      await h.render()
      expect(h.el.textContent).toContain('/今日安排.dashboard.md')
    } finally { await h.done() }
  })
  it('never seeds for an account that was not reported, but offers it after a wait', async () => {
    vi.useFakeTimers()
    Object.assign(state, { asked: true })
    const h = await mount('unknown', JSON.stringify({ owner: 'human', name: 'One.dashboard.md' }))
    try {
      state.unknown = true
      state.root = 'unknown-2'
      state.account = ''
      await h.render()
      expect(h.el.querySelector('[data-skeleton]')).not.toBeNull()
      await act(async () => { vi.advanceTimersByTime(3100) })
      expect(state.save).not.toHaveBeenCalled()
      expect(h.el.textContent).toContain('homeFiles.noAccount')
      await h.click()
      expect(state.save).toHaveBeenCalledTimes(1)
    } finally { vi.useRealTimers(); state.account = 'person'; state.asked = false; await h.done() }
  })
})

it('defers an automatic home to a plugin', async () => {
  Object.assign(state, {
    root: 'plugin-switch',
    connState: 'ok',
    detached: true,
    muse: false,
    claimed: false,
  })
  const key = 'forsion.home.default.' + JSON.stringify([state.account, state.root])
  localStorage.setItem(key, JSON.stringify({ name: 'One.dashboard.md', owner: 'human', automatic: true }))
  const el = document.createElement('div')
  const main = createRoot(el)
  const render = () =>
    act(async () => main.render(<HomeWorkspace account={state.account}>plugin</HomeWorkspace>))
  try {
    await render()
    // The automatic home is what the default falls back to: nothing to reset
    await act(async () => el.querySelector<HTMLButtonElement>('.home-more')!.click())
    expect(document.querySelector('[data-home-default]')).toBeNull()
    state.claimed = true
    await render()
    expect(el.querySelector('.home-content')?.textContent).toBe('plugin')
  } finally {
    await act(async () => main.unmount())
    state.detached = false
    state.claimed = false
    localStorage.removeItem(key)
  }
})

it('portable Home always has today; a stored classic choice reads as today and is left alone', async () => {
  const {default:PortableHome} = await import('./PortableHome')
  const el = document.createElement('div')
  const root = createRoot(el)
  const key = 'forsion.home.portable.' + JSON.stringify(['web-a', vaultScopeKey({ vaultRoot: state.root } as never)])
  localStorage.setItem(key, 'classic')
  state.save.mockClear()
  try {
    await act(async()=>root.render(<PortableHome account="web-a" />))
    expect(el.textContent).toContain('Today.dashboard.md')
    const select = el.querySelector<HTMLSelectElement>('main select')!
    expect([...select.options].map(o => o.value)).toEqual(['today'])
    expect(localStorage.getItem(key)).toBe('classic')
    expect(state.save).not.toHaveBeenCalled()
  } finally {
    await act(async()=>root.unmount())
    localStorage.removeItem(key)
  }
})

it('onboarding rejects stale choices and creates an explicitly chosen starter only on continue', async () => {
  Object.assign(state, { root: 'guide', account: 'guest', connState: 'ok', claimed: false, muse: false })
  const key = 'forsion.home.default.["guest","guide"]'
  localStorage.setItem(key, 'null')
  state.save.mockClear()
  const host = document.createElement('div')
  const root = createRoot(host)
  const ref = { current: null as (() => Promise<void | boolean>) | null }
  const render = () => act(async () => root.render(<HomeChoice commitRef={ref} />))
  const select = () => act(async () => host.querySelector<HTMLButtonElement>('[data-ob-home=writing]')!.click())
  try {
    await render()
    expect(ref.current).toBeNull()
    await select()
    expect(state.save).not.toHaveBeenCalled()
    state.account = 'other'
    await expect(ref.current!()).rejects.toThrow('guide.homeChanged')
    expect(state.save).not.toHaveBeenCalled()
    expect(localStorage.getItem(key)).toBe('null')
    state.account = 'guest'
    localStorage.setItem(key, JSON.stringify({ owner: 'human', name: 'Other.dashboard.md' }))
    await act(async () => { window.dispatchEvent(new Event('storage')) })
    expect(ref.current).toBeNull()
    expect(state.save).not.toHaveBeenCalled()
    state.claimed = true
    await render()
    expect(host.querySelector('[data-ob-home]')).toBeNull()
    expect(ref.current).toBeNull()
    state.claimed = false
    await render()
    await select()
    await act(async () => { await ref.current!() })
    expect(state.save).toHaveBeenCalledWith('test', 'human', 'guide.writing.dashboard.md', 'test', null)
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ owner: 'human', name: 'guide.writing.dashboard.md' })
  } finally {
    await act(async () => root.unmount())
    localStorage.removeItem(key)
    localStorage.removeItem('forsion.home.starter.writing."guest"')
  }
})

it.each(['untouched', 'opened-during-read', 'edited', 'removed', 'unknown', 'unreadable', 'conflict', 'not-auto'])(
  'upgrades only an untouched automatic planner with verified history (%s)', async mode => {
    Object.assign(state, { root: 'upgrade-' + mode, account: 'person', connState: 'ok', claimed: false, detached: false })
    const key = 'forsion.home.default.' + JSON.stringify([state.account, state.root])
    const starter = 'forsion.home.starter.' + JSON.stringify(state.account)
    const name = 'Daily.dashboard.md'
    localStorage.setItem(key, JSON.stringify({ name, owner: 'human', automatic: mode !== 'not-auto' }))
    localStorage.setItem(starter, JSON.stringify({ name, id: 'pg_old' }))
    state.read.mockReturnValue({ text: mode === 'edited' ? 'custom' : 'old', version: 'v1' })
    const toggleSidebar = vi.fn()
    const layout = { leftVisible: true, sideProfileKey: 'home', leftTabs: [{ type: 'home-workspace' }],
      mainTabs: [{ type: 'homepage' }], sideWidths: { left: null }, toggleSidebar }
    state.sidebar.mockReturnValue(layout)
    if (mode === 'opened-during-read') state.sidebar.mockReturnValueOnce({ ...layout, leftVisible: false })
    state.history.mockResolvedValue({ previous: mode !== 'unknown', file: mode === 'removed' ? { text: 'with print' } : null })
    if (mode === 'unreadable') state.history.mockRejectedValueOnce(Error('offline'))
    state.save.mockReset().mockResolvedValue({ version: 'v2' })
    if (mode === 'conflict') state.save.mockRejectedValueOnce(Error('changed'))
    const el = document.createElement('div')
    const main = createRoot(el)
    try {
      await act(async () => main.render(<HomeWorkspace account={state.account} />))
      expect(el.textContent).toContain('/' + name)
      expect(toggleSidebar).toHaveBeenCalledTimes(mode === 'untouched' ? 1 : 0)
      if (mode === 'untouched' || mode === 'conflict' || mode === 'opened-during-read') {
        expect(state.save).toHaveBeenCalledTimes(1)
        expect(state.save).toHaveBeenCalledWith('test', 'human', name, 'with print', { untouched: 'v1' })
        if (mode === 'conflict') expect(state.read).toHaveBeenCalledTimes(2)
      } else expect(state.save).not.toHaveBeenCalled()
    } finally {
      await act(async () => main.unmount())
      localStorage.removeItem(key)
      localStorage.removeItem(starter)
      state.read.mockReset()
      state.sidebar.mockReset()
      state.history.mockReset()
      state.save.mockReset()
    }
  },
)

it('mounts the Spaces section on human homes only, not on the Muse home', async () => {
  Object.assign(state, { root: 'first', connState: 'ok', muse: true, detached: false })
  const content = document.createElement('div')
  const main = createRoot(content)
  try {
    await act(async () => main.render(<MuseDashboard fallback={null}/>))
    expect(content.querySelector('main')).not.toBeNull()
    expect(content.querySelector('[data-home-spaces-mock]')).toBeNull()
  } finally {
    act(() => main.unmount())
  }
})

describe('home cache', () => {
  const name = 'Cached.dashboard.md'
  const vaultOf = (root: string) => vaultScopeKey({ vaultRoot: root, files: [] } as never)
  const cacheOf = (account: string, root: string) => homeCacheKey(account, vaultOf(root), 'human', undefined, name)
  const pin = (account: string, root: string) => localStorage.setItem('forsion.home.default.' + JSON.stringify([account, root]), JSON.stringify({ owner: 'human', name }))
  let el: HTMLDivElement
  let root: ReturnType<typeof createRoot>
  const render = () => act(async () => root.render(<HomeWorkspace account={state.account} />))
  const grid = () => el.querySelector('main')
  beforeEach(() => {
    Object.assign(state, { account: 'person', connState: 'idle', detached: false, claimed: false, muse: false })
    state.stores.length = 0
    state.read.mockReset(); state.save.mockReset().mockResolvedValue({ version: 'v9' })
    el = document.createElement('div')
    root = createRoot(el)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    localStorage.clear()
    state.read.mockReset(); state.save.mockReset()
  })

  it('paints the cached home on the first frame, read-only until the real file attaches in place', async () => {
    state.root = 'cache-hit'
    pin('person', state.root)
    writeHomeCache(cacheOf('person', state.root), { text: 'same', version: 'v0', tag: 't' })
    await act(async () => root.render(<HomeWorkspace account={state.account} />))
    expect(grid()?.textContent).toContain('/' + name)
    expect(grid()?.hasAttribute('data-frozen')).toBe(true)
    expect(grid()?.parentElement?.hasAttribute('inert')).toBe(true)
    expect(el.querySelector('[data-skeleton]')).toBeNull()
    const scope = grid()!.getAttribute('data-scope')
    state.read.mockReturnValue({ text: 'same', version: 'v1' })
    state.connState = 'ok'
    await render()
    expect(grid()?.getAttribute('data-scope')).toBe(scope)
    expect(grid()?.hasAttribute('data-frozen')).toBe(false)
    expect(grid()?.parentElement?.hasAttribute('inert')).toBe(false)
    expect(state.stores).toHaveLength(1)
    expect(state.save).not.toHaveBeenCalled()
    // Only now does a save reach the file, against the version just read.
    await act(async () => { await state.stores[0].sink?.('p', {}, {}) })
    expect(state.save).toHaveBeenCalledWith('test', 'human', name, 'compiled', 'v1')
  })

  it('never writes or recovers what the cached copy tried to save', async () => {
    state.root = 'cache-sink'
    pin('person', state.root)
    writeHomeCache(cacheOf('person', state.root), { text: 'same', version: 'v0', tag: 't' })
    await render()
    await act(async () => { await state.stores[0].sink?.('p', {}, {}) })
    expect(state.save).not.toHaveBeenCalled()
    expect(el.querySelector('[role=alert]')).toBeNull()
    state.read.mockReturnValue({ text: 'same', version: 'v1' })
    state.connState = 'ok'
    await render()
    // Replaced by a fresh store read from the file; the cached attempt is dropped, not replayed.
    expect(grid()?.getAttribute('data-scope')).toBe(state.stores[1].id)
    expect(disposePageStoreScope).toHaveBeenCalledWith(state.stores[0].id)
    expect(state.save).not.toHaveBeenCalled()
  })

  it('replaces a stale cache with the file and refreshes the cache', async () => {
    state.root = 'cache-stale'
    pin('person', state.root)
    const key = cacheOf('person', state.root)
    writeHomeCache(key, { text: 'old layout', version: 'v0', tag: 't' })
    state.read.mockReturnValue({ text: 'new layout', version: 'v1' })
    state.connState = 'ok'
    await render()
    expect(state.stores).toHaveLength(2)
    expect(grid()?.getAttribute('data-scope')).toBe(state.stores[1].id)
    expect(grid()?.hasAttribute('data-frozen')).toBe(false)
    expect(disposePageStoreScope).toHaveBeenCalledWith(state.stores[0].id)
    expect(readHomeCache(key)?.text).toBe('new layout')
    expect(JSON.parse(localStorage.getItem(key)!).text).toBe('new layout')
    expect(state.save).not.toHaveBeenCalled()
  })

  it('drops the cache when the read fails and never writes the file', async () => {
    state.root = 'cache-fail'
    pin('person', state.root)
    const key = cacheOf('person', state.root)
    writeHomeCache(key, { text: 'same', version: 'v0', tag: 't' })
    state.read.mockImplementation(() => { throw Error('offline') })
    state.connState = 'ok'
    await render()
    expect(grid()).toBeNull()
    expect(el.querySelector('[role=alert]')?.textContent).toBe('homeFiles.CannotOpenThisHome')
    expect(localStorage.getItem(key)).toBeNull()
    expect(state.save).not.toHaveBeenCalled()
  })

  it.each([['another account', 'stranger', 'cache-a'], ['another vault', 'person', 'cache-b']])('does not serve %s the cache', async (_, account, vault) => {
    writeHomeCache(cacheOf('person', 'cache-a'), { text: 'mine', version: 'v0', tag: 't' })
    Object.assign(state, { account, root: vault })
    pin(account, vault)
    await render()
    expect(grid()).toBeNull()
    expect(el.querySelector('.home-skeleton [data-skeleton]')).not.toBeNull()
    state.account = 'person'
  })

  it('treats an unreadable cache as missing', async () => {
    state.root = 'cache-broken'
    pin('person', state.root)
    localStorage.setItem(cacheOf('person', state.root), '{not json')
    await render()
    expect(el.querySelector('.home-skeleton')).not.toBeNull()
    writeHomeCache(cacheOf('person', 'cache-broken2'), { text: 'broken', version: 'v0', tag: 't' })
    state.root = 'cache-broken2'
    pin('person', state.root)
    await render()
    expect(el.querySelector('.home-skeleton')).not.toBeNull()
  })

  it('keeps the grid on screen while re-reading the same home', async () => {
    state.root = 'cache-reread'
    pin('person', state.root)
    state.read.mockReturnValue({ text: 'first', version: 'v1' })
    state.connState = 'ok'
    await render()
    const first = grid()!.getAttribute('data-scope')
    let finish!: (file: { text: string; version: string }) => void
    state.read.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    await act(async () => { window.dispatchEvent(new CustomEvent(boardEvent, { detail: { name } })) })
    expect(grid()?.getAttribute('data-scope')).toBe(first)
    expect(el.querySelector('.home-skeleton')).toBeNull()
    expect(grid()?.hasAttribute('data-frozen')).toBe(true)
    await act(async () => finish({ text: 'first', version: 'v2' }))
    expect(grid()?.getAttribute('data-scope')).toBe(first)
    expect(grid()?.hasAttribute('data-frozen')).toBe(false)
    state.read.mockReturnValueOnce({ text: 'second', version: 'v3' })
    await act(async () => { window.dispatchEvent(new CustomEvent(boardEvent, { detail: { name } })) })
    expect(grid()?.getAttribute('data-scope')).not.toBe(first)
    expect(disposePageStoreScope).toHaveBeenCalledWith(first)
  })

  it('flushes a queued edit before re-reading, then reattaches against the version just read', async () => {
    state.root = 'reread-flush'
    pin('person', state.root)
    state.read.mockReturnValue({ text: 'first', version: 'v1' })
    state.connState = 'ok'
    await render()
    const store = state.stores[0]
    store.pending = true
    let finish!: (file: { text: string; version: string }) => void
    state.read.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    await act(async () => { window.dispatchEvent(new CustomEvent(boardEvent, { detail: { name } })) })
    // The legitimate flush: the queued edit goes to its own file through the writer still attached.
    expect(state.save).toHaveBeenCalledTimes(1)
    expect(state.save).toHaveBeenLastCalledWith('test', 'human', name, 'compiled', 'v1')
    expect(grid()?.hasAttribute('data-frozen')).toBe(true)
    await act(async () => finish({ text: 'compiled', version: 'v10' }))
    expect(grid()?.getAttribute('data-scope')).toBe(store.id)
    expect(grid()?.hasAttribute('data-frozen')).toBe(false)
    await act(async () => { await store.sink?.('p', {}, {}) })
    expect(state.save).toHaveBeenLastCalledWith('test', 'human', name, 'compiled', 'v10')
  })

  it('never writes what changed during a re-read that then fails', async () => {
    state.root = 'reread-fail'
    pin('person', state.root)
    state.read.mockReturnValue({ text: 'first', version: 'v1' })
    state.connState = 'ok'
    await render()
    const store = state.stores[0]
    let reject!: (error: Error) => void
    state.read.mockReturnValueOnce(new Promise((_, fail) => { reject = fail }))
    await act(async () => { window.dispatchEvent(new CustomEvent(boardEvent, { detail: { name } })) })
    expect(grid()?.hasAttribute('data-frozen')).toBe(true)
    // An edit while read-only: its debounced save fires, and another one is still queued.
    await act(async () => { await store.getState().save(); store.pending = true })
    await act(async () => reject(Error('offline')))
    expect(disposePageStoreScope).toHaveBeenCalledWith(store.id)
    await act(async () => {})
    expect(store.pending).toBe(false)
    expect(state.save).not.toHaveBeenCalled()
    expect(el.querySelector('.home-recovery')).toBeNull()
    expect(el.querySelector('[role=alert]')?.textContent).toBe('homeFiles.CannotOpenThisHome')
  })

  describe('after a template update', () => {
    const notice = () => el.querySelector('.home-update')
    const button = (label: string) => [...notice()!.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') ?? b.textContent) === label)!
    const open = async (root: string) => {
      state.root = root
      pin('person', state.root)
      state.read.mockReturnValue({ text: 'first', version: 'v1' })
      state.update.mockReturnValueOnce({ file: { text: 'second', version: 'v2' }, undo: { text: 'first', after: 'v2', types: [], fresh: true } })
      state.connState = 'ok'
      await render()
    }
    afterEach(() => { state.update.mockReset(); state.toast.mockReset() })

    it('undoes by saving the earlier page over exactly the updated one', async () => {
      await open('update-undo')
      expect(notice()?.getAttribute('data-motion')).toBe('enter')
      await act(async () => button('homeUpdate.undo').click())
      expect(state.save.mock.calls).toEqual([['test', 'human', name, 'first', 'v2']])
      expect(notice()).toBeNull()
      expect(state.stores.at(-1)!.setState).toHaveBeenCalled()
      expect(grid()?.hasAttribute('data-frozen')).toBe(false)
    })
    it('keeps an edit made before the undo and says the undo did not happen', async () => {
      await open('update-undo-edited')
      state.stores[0].pending = true
      state.save.mockResolvedValueOnce({ version: 'v3' }).mockRejectedValueOnce(Error('conflict'))
      await act(async () => button('homeUpdate.undo').click())
      expect(state.save.mock.calls.map(c => [c[3], c[4]])).toEqual([['compiled', 'v2'], ['first', 'v2']])
      expect(state.toast).toHaveBeenCalledWith('homeUpdate.undoFailed', true)
      expect(notice()).toBeNull()
    })
    it('goes away with the first edit, or for good when dismissed', async () => {
      await open('update-edit')
      await act(async () => { await state.stores[0].sink?.('p', {}, {}) })
      expect(notice()).toBeNull()
      await act(async () => root.unmount())
      root = createRoot(el)
      await open('update-dismiss')
      await act(async () => button('homeUpdate.dismiss').click())
      expect(notice()).toBeNull()
      await act(async () => root.unmount())
      root = createRoot(el)
      await open('update-dismiss')
      expect([grid() !== null, notice()]).toEqual([true, null])
    })
  })

  it('flushes a queued edit to the file when the grid unmounts', async () => {
    state.root = 'unmount-flush'
    pin('person', state.root)
    state.read.mockReturnValue({ text: 'first', version: 'v1' })
    state.connState = 'ok'
    await render()
    state.stores[0].pending = true
    await act(async () => root.render(<p>elsewhere</p>))
    expect(state.save).toHaveBeenCalledTimes(1)
    expect(state.save).toHaveBeenLastCalledWith('test', 'human', name, 'compiled', 'v1')
  })

  it('rejects writes once the identity is unknown and holds the grid read-only', async () => {
    state.root = 'identity-lost'
    pin('person', state.root)
    state.read.mockReturnValue({ text: 'first', version: 'v1' })
    state.connState = 'ok'
    await render()
    const reads = state.read.mock.calls.length
    state.stores[0].pending = true
    state.unknown = true
    try {
      await render()
      await act(async () => {})
      expect(state.save).not.toHaveBeenCalled()
      // The queued edit is kept for download, but the banner waits for the real identity.
      expect(el.querySelector('.home-recovery')).toBeNull()
      expect(grid()?.hasAttribute('data-frozen')).toBe(true)
      expect(state.read.mock.calls.length).toBe(reads)
    } finally { state.unknown = false }
    await render()
    expect(el.querySelector('.home-recovery')).not.toBeNull()
  })

  it('shows recoveries only for the account they belong to', async () => {
    state.root = 'identity-recovery'
    pin('person', state.root)
    state.read.mockReturnValue({ text: 'first', version: 'v1' })
    state.connState = 'ok'
    await render()
    state.save.mockRejectedValueOnce(Error('conflict'))
    await act(async () => { await Promise.resolve(state.stores[0].sink?.('p', {}, {})).catch(() => {}) })
    expect(el.querySelector('.home-recovery')).not.toBeNull()
    // Signed in as someone else now.
    state.account = 'stranger'
    await render()
    expect(el.querySelector('.home-recovery')).toBeNull()
    state.account = 'person'
  })
})

describe('signed-in cold start', () => {
  // Mirrors HomepageSlot in builtins/homepage.tsx.
  function Slot() {
    const account = useHomeAccount().account
    return <HomeWorkspace key={account} account={account}>classic</HomeWorkspace>
  }
  const name = 'Mine.dashboard.md'
  const cacheKey = () => homeCacheKey('u1', vaultScopeKey({ vaultRoot: 'signed', files: [] } as never), 'human', undefined, name)
  let el: HTMLDivElement
  let root: ReturnType<typeof createRoot>
  const look = () => {
    const main = el.querySelector('main')
    return main ? (main.hasAttribute('data-frozen') ? 'cached ' : 'real ') + main.getAttribute('data-scope') : el.querySelector('.home-skeleton') ? 'placeholder' : el.textContent
  }
  beforeEach(() => {
    Object.assign(state, { account: 'u1', root: 'signed', connState: 'idle', unknown: true, detached: false, claimed: false, muse: false })
    state.stores.length = 0
    state.read.mockReset().mockReturnValue({ text: 'mine', version: 'v1' })
    state.save.mockReset()
    localStorage.setItem('forsion.home.default.' + JSON.stringify(['u1', 'signed']), JSON.stringify({ owner: 'human', name }))
    localStorage.setItem('forsion.home.lastAccount', JSON.stringify('u1'))
    el = document.createElement('div')
    root = createRoot(el)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    localStorage.clear()
    Object.assign(state, { unknown: false, asked: false, account: 'person' })
    state.read.mockReset()
  })

  it('keeps the cached cards on screen until the account arrives, then attaches in place', async () => {
    writeHomeCache(cacheKey(), { text: 'mine', version: 'v0', tag: 't' })
    await act(async () => root.render(<Slot/>))
    const scope = state.stores[0].id
    expect(look()).toBe('cached ' + scope)
    state.connState = 'ok'
    await act(async () => root.render(<Slot/>))
    expect(look()).toBe('cached ' + scope)
    // Unknown identity: nothing read, nothing cached.
    expect(state.read).not.toHaveBeenCalled()
    expect(readHomeCache(cacheKey())?.version).toBe('v0')
    state.unknown = false
    await act(async () => root.render(<Slot/>))
    expect(look()).toBe('real ' + scope)
    expect(state.stores).toHaveLength(1)
    expect(state.read).toHaveBeenCalledTimes(1)
    expect(readHomeCache(cacheKey())?.version).toBe('v1')
    expect(state.save).not.toHaveBeenCalled()
  })

  it('still reads exactly once on a cold start without a cache', async () => {
    await act(async () => root.render(<Slot/>))
    expect(look()).toBe('placeholder')
    state.connState = 'ok'
    await act(async () => root.render(<Slot/>))
    expect(look()).toBe('placeholder')
    expect(state.read).not.toHaveBeenCalled()
    state.unknown = false
    await act(async () => root.render(<Slot/>))
    expect(look()).toBe('real ' + state.stores[0].id)
    expect(state.read).toHaveBeenCalledTimes(1)
  })

  // appStore marks the identity as asked when authStatus rejects or the account bridge (Extend) is absent.
  it.each([['authStatus rejected'], ['no account bridge']])('treats an identity asked without answer (%s) as signed out: reads once and saves', async () => {
    localStorage.setItem('forsion.home.default.' + JSON.stringify(['', 'signed']), JSON.stringify({ owner: 'human', name }))
    state.connState = 'ok'
    state.asked = true
    state.save.mockResolvedValue({ version: 'v2' })
    await act(async () => root.render(<Slot/>))
    expect(look()).toBe('real ' + state.stores[0].id)
    expect(state.read).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem('forsion.home.lastAccount')).toBe(JSON.stringify(''))
    await act(async () => { await state.stores[0].sink?.('p', {}, {}) })
    expect(state.save).toHaveBeenCalledWith('test', 'human', name, 'compiled', 'v1')
    expect(el.querySelector('.home-recovery')).toBeNull()
  })

  it('reset to unknown and not asked yet: neither reads nor writes', async () => {
    state.connState = 'ok'
    state.asked = true
    state.unknown = false
    await act(async () => root.render(<Slot/>))
    expect(state.read).toHaveBeenCalledTimes(1)
    state.stores[0].pending = true
    state.unknown = true
    state.asked = false
    await act(async () => root.render(<Slot/>))
    await act(async () => {})
    expect(state.read).toHaveBeenCalledTimes(1)
    expect(state.save).not.toHaveBeenCalled()
    expect(el.querySelector('main')?.hasAttribute('data-frozen')).toBe(true)
  })

  it('waits for the identity before mounting a vault home', async () => {
    localStorage.setItem('forsion.home.default.' + JSON.stringify(['u1', 'signed']), JSON.stringify({ vault: true, owner: 'human', name: 'Notes/Home.md' }))
    state.connState = 'ok'
    await act(async () => root.render(<Slot/>))
    expect(el.querySelector('[data-vault-home]')).toBeNull()
    expect(el.querySelector('.home-skeleton')).not.toBeNull()
    state.unknown = false
    await act(async () => root.render(<Slot/>))
    await act(async () => {})
    expect(el.querySelector('[data-vault-home]')?.getAttribute('data-vault-home')).toBe('Notes/Home.md')
  })

  it('remembers the last account only once it is known', async () => {
    localStorage.removeItem('forsion.home.lastAccount')
    await act(async () => root.render(<Slot/>))
    expect(localStorage.getItem('forsion.home.lastAccount')).toBeNull()
    state.unknown = false
    await act(async () => root.render(<Slot/>))
    expect(localStorage.getItem('forsion.home.lastAccount')).toBe(JSON.stringify('u1'))
  })
})

it('returns from a temporary Muse page to the saved dashboard after remount without rewriting the preference', async () => {
  Object.assign(state, {root: 'test', account: 'person', connState: 'ok', muse: true, file: true})
  const pref = 'forsion.home.default.["person","test"]'
  const dest = { owner: 'human', name: 'Two.dashboard.md' }
  localStorage.setItem(pref, JSON.stringify(dest))
  const page = document.createElement('div')
  const main = createRoot(page)
  const render = () => act(async () => main.render(<HomeWorkspace account="person">classic</HomeWorkspace>))
  try {
    await render()
    expect(page.textContent).toContain('/Two.dashboard.md')
    await act(async () => selectMuseHome())
    await act(async () => main.render(null))
    await render()
    expect(page.textContent).toContain('/Brief.dashboard.md')
    await act(async () => page.querySelector<HTMLButtonElement>('.home-return')!.click())
    expect(page.textContent).toContain('/Two.dashboard.md')
    await act(async () => selectMuseHome())
    await act(async () => returnToHome())
    expect(page.textContent).toContain('/Two.dashboard.md')
    expect(JSON.parse(localStorage.getItem(pref)!)).toEqual(dest)
  } finally { await act(async () => main.unmount()) }
})
