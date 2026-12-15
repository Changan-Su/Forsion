// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { HomePanel, HomeWorkspace } from './HomeWorkspace'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const state = vi.hoisted(() => ({ open: vi.fn(), root: 'first', account: 'person', connState: 'idle', detached: false, save: vi.fn(), muse: false, file: false }))
vi.mock('@lcl/engine', () => ({ getView: () => undefined, useWorkspace: { getState: () => ({ openView: state.open }) } }))
vi.mock('@lcl/engine/uiMode', () => ({ get IS_VIEW_WINDOW() { return state.detached } }))
vi.mock('../stores/homeCatalog', () => ({ useHomeAgentAvatars: () => ({}) }))
vi.mock('../builtins', () => ({ useBuiltins: () => state.muse }))
vi.mock('../amadeusPlugins', () => ({}))
vi.mock('../amadeusNav', () => ({}))
vi.mock('../features/runtime', () => ({ museAvailable: () => true }))
vi.mock('../services/engine/targets', () => ({ homeTarget: () => 'test' }))
vi.mock('../i18n', () => ({ registerMessages: vi.fn(), useI18n: () => ({ t: (key: string) => key }) }))
vi.mock('../stores/appStore', () => {
  const getState = () => ({ authInfo: { accountId: state.account }, cfgLoaded: true, desktopMode: 'managed', connState: state.connState })
  return { useApp: Object.assign((select: (s: unknown) => unknown) => select(getState()), { getState }) }
})
vi.mock('@amadeus/store/pageStore', () => ({
  usePageStore: Object.assign((select: (s: unknown) => unknown) => select({ vaultRoot: state.root, files: [] }),
    { getState: () => ({ vaultRoot: state.root }) }),
  pageStoreFor: () => ({ setState: vi.fn() }), disposePageStoreScope: vi.fn(),
}))
vi.mock('@amadeus/plugins/dashboardSurface', () => ({ Surface: ({ dashPath }: { dashPath: string }) => <main>{dashPath}</main> }))
vi.mock('./homeFile', () => ({ homeTemplate: () => 'test', museFile: 'Brief.dashboard.md', decodeHome: () => ({ manifest: {} }), projectVaultTag: () => 'hash', matchesProjectVault: () => true }))
vi.mock('../services/backendService', () => ({
  previousHome: async () => null,
  saveHomeDashboard: state.save,
  listHomeDashboards: async (_target: string, owner: string) => owner === 'muse' ? (state.file ? ['Brief.dashboard.md'] : []) : ['One.dashboard.md', 'Two.dashboard.md'],
  readHomeDashboard: async () => ({ text: 'private content', version: 'v' }),
}))

it('keeps a native sidebar selection through folding, separate from the saved default and other vaults', async () => {
  Object.assign(state, { root: 'first', connState: 'idle', muse: false, detached: false })
  const content = document.createElement('div')
  const side = document.createElement('div')
  const main = createRoot(content)
  const panel = createRoot(side)
  const render = async () => act(async () => {
    main.render(<HomeWorkspace account={state.account}>classic</HomeWorkspace>)
    panel.render(<HomePanel/>)
  })
  try {
    await render()
    expect(side.querySelector('[title="Two"]')).toBeNull()
    state.connState = 'ok'
    await render()
    expect(content.textContent).toBe('classic')
    expect(content.querySelector('nav, aside')).toBeNull()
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
    state.root = 'second'
    await render()
    expect(content.textContent).toBe('classic')
    expect(side.querySelector('[aria-pressed=true]')).toBeNull()
  } finally {
    await act(async () => { main.unmount(); panel.unmount() })
    localStorage.removeItem('forsion.home.default.["person","first"]')
  }
})

it('lets a detached tab reset a missing default without a shell sidebar', async () => {
  Object.assign(state, { root: 'detached', connState: 'ok', detached: true, muse: false })
  const key = 'forsion.home.default.["person","detached"]'
  localStorage.setItem(key, JSON.stringify({ owner: 'human', name: 'gone.dashboard.md' }))
  const el = document.createElement('div')
  const main = createRoot(el)
  try {
    await act(async () => main.render(<HomeWorkspace account={state.account}>classic</HomeWorkspace>))
    const reset = [...el.querySelectorAll('details.home-detached button')].find(b => b.textContent === 'homeFiles.Reset')
    await act(async () => (reset as HTMLButtonElement).click())
    expect(localStorage.getItem(key)).toBeNull()
    expect(el.querySelector('.home-content')?.textContent).toBe('classic')
  } finally {
    await act(async () => main.unmount())
    state.detached = false
    localStorage.removeItem(key)
  }
})

it.each([true, false])('preserves the write outcome across folding and reopening (success %s)', async ok => {
  Object.assign(state, { root: 'write-' + ok, connState: 'ok', detached: false, muse: true, file: false })
  let finish!: () => void
  state.save.mockImplementationOnce(() => new Promise<void>((resolve, reject) => {
    finish = () => { state.file = ok; if (ok) resolve(); else reject(Error('failed')) }
  }))
  const side = document.createElement('div')
  const content = document.createElement('div')
  const main = createRoot(content)
  const panel = createRoot(side)
  try {
    await act(async () => {
      main.render(<HomeWorkspace account={state.account}>classic</HomeWorkspace>)
      panel.render(<HomePanel/>)
    })
    await act(async () => side.querySelector<HTMLButtonElement>('details:last-of-type button')!.click())
    await act(async () => panel.render(null))
    await act(async () => panel.render(<HomePanel/>))
    await act(async () => finish())
    if (ok) {
      expect(content.textContent).toContain('/Brief.dashboard.md')
      expect(side.querySelector('[aria-current]')?.textContent).toContain('space.muse')
      await act(async()=>side.querySelector<HTMLButtonElement>('details:last-of-type .home-more')!.click())
      expect(document.querySelector('.home-menu')?.textContent).not.toContain('homeFiles.manage')
    } else {
      expect(side.querySelector('[role=alert]')).toBeTruthy()
      expect(content.textContent).toBe('classic')
    }
  } finally {
    await act(async () => { main.unmount(); panel.unmount() })
    state.muse = false
  }
})

it('requires explicit backup selection if a dashboard cannot be shared',async()=>{
  Object.assign(state,{root:'private',connState:'ok',detached:false,muse:false})
  const panel=createRoot(document.createElement('div'))
  const {HomeTransfer}=await import('./HomeTransfer')
  try {
    await act(async()=>panel.render(<HomeTransfer name="Private.dashboard.md" templates={[]} databases={[]}
      names={[]} vault="" muse={false} available={()=>true} create={vi.fn()} close={vi.fn()}/>))
    expect(document.querySelector('.home-transfer a')).toBeNull()
    expect(document.querySelector('.home-transfer .home-option')?.getAttribute('aria-pressed')).toBe('false')
  }finally{
    await act(async()=>panel.unmount())
  }
})
