// @vitest-environment happy-dom
/** 组织的 Unit 第一次打开:商业版从商店装好以后,什么时候把人带进它的 Space。 */
import { beforeEach, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ installed: false, finish: () => {} }))
vi.mock('./businessPlace', async (load) => ({
  ...await load<typeof import('./businessPlace')>(),
  businessPlugin: () => (h.installed ? { id: 'market-a' } : undefined),
  businessSpace: () => (h.installed ? 'business' : null),
}))
vi.mock('./components/localUnits', () => ({
  useLocalUnits: { getState: () => ({ refresh: async () => {}, snapshot: { units: [{ current: true, org: { id: 'o1' } }] } }) },
  currentUnitLook: () => null, localUnitName: () => '', switchToUnit: vi.fn(),
}))
vi.mock('./services/marketService', () => ({ installMarket: () => new Promise((ok) => { h.finish = () => { h.installed = true; ok({ type: 'amadeus-plugin' }) } }) }))
vi.mock('./marketPostInstall', () => ({ afterMarketInstall: async () => {} }))

let engine: typeof import('@lcl/engine')
const active = () => engine.useSpaceStore.getState().activeSpaceId
const open = async (host: Record<string, unknown> = {}) => {
  vi.stubGlobal('tangu', { orgUnit: true, localUnits: { reportBusiness: vi.fn(), reportUnread: vi.fn(), onHandOver: vi.fn() }, ...host })
  const { startOrgUnitDesk } = await import('./orgUnitDesk')
  startOrgUnitDesk(Promise.resolve())
  await vi.waitFor(() => expect(h.finish).not.toBe(idle))
}
const done = async () => { h.finish(); await vi.waitFor(() => expect(localStorage.getItem('forsion_org_unit_business')).toBe('1')) }
const idle = () => {}

beforeEach(async () => {
  vi.resetModules() // 「换过没有」是每次启动一份的模块状态
  engine = await import('@lcl/engine')
  localStorage.clear()
  Object.assign(h, { installed: false, finish: idle })
  const space = (id: string) => engine.registerSpace({ id, name: id, sidebarDefaults: { left: [], right: [] }, build: () => {} } as never)
  ;['home', 'tangu', 'business'].forEach(space)
  engine.useSpaceStore.setState({ activeSpaceId: 'home' })
})

it('opens Business once it is installed', async () => {
  await open(); await done()
  expect(active()).toBe('business')
})

it('stays where the user went while it was installing', async () => {
  await open()
  engine.setActiveSpace('tangu'); engine.setActiveSpace('home')
  await done()
  expect(active()).toBe('home')
})

it.each([
  ['a chosen start page', { forsion_default_space: '__home__' }, {}],
  ['a named launch target', {}, { unitPage: true, unitLaunchSpace: 'home' }],
])('respects %s', async (_, prefs, host) => {
  for (const [k, v] of Object.entries(prefs)) localStorage.setItem(k, v)
  await open(host); await done()
  expect(active()).toBe('home')
})
