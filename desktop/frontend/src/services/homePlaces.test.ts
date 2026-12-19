import { beforeEach, describe, expect, it, vi } from 'vitest'

// 「放到主页」的写路径:落点钉死、读不懂不写、只有 409 才重放、被删了不重建
const app = vi.hoisted(() => ({ state: {} as Record<string, unknown> }))
const page = vi.hoisted(() => ({ state: {} as Record<string, unknown> }))
const io = vi.hoisted(() => ({ readTextFile: vi.fn(), writeTextFile: vi.fn(), readHome: vi.fn(), saveHome: vi.fn() }))

vi.mock('../stores/appStore', () => ({ useApp: Object.assign(() => undefined, { getState: () => app.state }) }))
vi.mock('../amadeus/store/pageStore', () => ({
  usePageStore: Object.assign(() => undefined, { getState: () => page.state, subscribe: () => () => {} }),
  reconcileLocalWrite: () => {},
}))
vi.mock('../amadeus/api', () => ({ amadeus: { readTextFile: io.readTextFile, writeTextFile: io.writeTextFile } }))
vi.mock('./backendService', () => ({ readHomeDashboard: io.readHome, saveHomeDashboard: io.saveHome }))
const engine = vi.hoisted(() => ({ base: 'http://engine-a', via: 'local' }))
vi.mock('./engine/targets', () => ({ homeTarget: () => ({ key: 'home', get base() { return engine.base }, get via() { return engine.via } }) }))
vi.mock('../views/homeDestination', () => ({ homeChangedEvent: 'forsion-home-changed' }))

;(globalThis as { window?: unknown }).window ??= new EventTarget()
const { setOnHomeFile } = await import('./homePlaces')
const { homeTemplate, projectVaultTag } = await import('../views/homeFile')
const { vaultScopeKey } = await import('../amadeus/store/vaultKind')

const W = 'w_widget1'
const HOME = { kind: 'object' as const, name: 'Mine.dashboard.md' }
const VAULT = { kind: 'vault' as const, path: 'Dashboards/Home.dashboard.md' }
const text = (id = 'p1'): string => homeTemplate('blank', id)
const withWidget = async (t: string): Promise<string> => {
  const { addWidgetToBoard } = await import('@amadeus-shared/widgetBoard')
  const r = addWidgetToBoard(t, 'x', '', { id: W })
  if (!r.ok) throw Error(r.error)
  return r.text
}
const conflict = (): Error => Object.assign(new Error('HTTP 409'), { status: 409 })

beforeEach(() => {
  engine.base = 'http://engine-a'
  app.state = { authInfo: { accountId: 'acc' }, authAsked: true, cfgLoaded: true, desktopMode: 'managed', cfg: { backendUrl: 'http://engine-a' } }
  page.state = { vaultRoot: '/vaults/a', refreshStructure: async () => {} }
  for (const f of Object.values(io)) f.mockReset()
  io.saveHome.mockResolvedValue({ version: 'v2' })
  io.writeTextFile.mockResolvedValue({ ok: true })
})

describe('对象库主页', () => {
  it('读的途中换了引擎:不写', async () => {
    io.readHome.mockImplementation(async () => { engine.base = 'http://engine-b'; return { text: text(), version: 'v1' } })
    await expect(setOnHomeFile(HOME, W, true, 'acc')).rejects.toThrow('home changed')
    expect(io.saveHome).not.toHaveBeenCalled()
  })
  it('同名主页删了又重建(页 id 变了):重试时放弃', async () => {
    io.readHome.mockResolvedValueOnce({ text: text('p1'), version: 'v1' }).mockResolvedValue({ text: text('p2'), version: 'v9' })
    io.saveHome.mockRejectedValueOnce(conflict())
    await expect(setOnHomeFile(HOME, W, true, 'acc')).rejects.toThrow('home changed')
    expect(io.saveHome).toHaveBeenCalledTimes(1)
  })
  it('账号身份还没确定:不读不写', async () => {
    app.state = { ...app.state, authInfo: null, authAsked: false }
    await expect(setOnHomeFile(HOME, W, true, 'acc')).rejects.toThrow('home identity pending')
    expect(io.readHome).not.toHaveBeenCalled()
  })
  it('原文过不了主页的解码器(编辑后重新序列化就能过):先验原文,不写', async () => {
    // 布局 JSON 键序和编译器写的不一样:原文过不了逐字回环,改完重新编译后却能过 —— 先规范化再校验就会放行
    const bad = text().replace('"id":"col_1","width":1', '"width":1,"id":"col_1"')
    expect(bad).not.toBe(text())
    io.readHome.mockResolvedValue({ text: bad, version: 'v1' })
    await expect(setOnHomeFile(HOME, W, true, 'acc')).rejects.toThrow('home is not understood')
    expect(io.saveHome).not.toHaveBeenCalled()
  })
  it('409 重读重放', async () => {
    io.readHome.mockResolvedValue({ text: text(), version: 'v1' })
    io.saveHome.mockRejectedValueOnce(conflict())
    await setOnHomeFile(HOME, W, true, 'acc')
    expect(io.saveHome).toHaveBeenCalledTimes(2)
  })
  it('非 409(响应丢了):不重放;重读已有 = 成功,没有 = 报失败', async () => {
    const t = text()
    io.readHome.mockResolvedValueOnce({ text: t, version: 'v1' }).mockResolvedValueOnce({ text: await withWidget(t), version: 'v2' })
    io.saveHome.mockRejectedValueOnce(new Error('network'))
    await setOnHomeFile(HOME, W, true, 'acc')
    expect(io.saveHome).toHaveBeenCalledTimes(1)

    io.saveHome.mockReset()
    io.readHome.mockReset()
    io.readHome.mockResolvedValueOnce({ text: t, version: 'v1' }).mockResolvedValueOnce({ text: t, version: 'v3' })
    io.saveHome.mockRejectedValueOnce(Object.assign(new Error('HTTP 500'), { status: 500 }))
    await expect(setOnHomeFile(HOME, W, true, 'acc')).rejects.toThrow('home save failed')
    expect(io.saveHome).toHaveBeenCalledTimes(1)
  })
  it('项目主页的库标签不是当前库:不写', async () => {
    const other = await projectVaultTag(vaultScopeKey({ vaultRoot: '/vaults/b' }))
    io.readHome.mockResolvedValue({ text: text().replace(/^dashboard3:/m, 'home_project_vault: ' + other + '\ndashboard3:'), version: 'v1' })
    await expect(setOnHomeFile(HOME, W, true, 'acc')).rejects.toThrow('home belongs to another vault')
    expect(io.saveHome).not.toHaveBeenCalled()
  })
})

describe('智库仪表盘主页', () => {
  it('读的途中换了库:不写', async () => {
    io.readTextFile.mockImplementation(async () => { page.state = { ...page.state, vaultRoot: '/vaults/b' }; return text() })
    await expect(setOnHomeFile(VAULT, W, true, 'acc')).rejects.toThrow('home changed')
    expect(io.writeTextFile).not.toHaveBeenCalled()
  })
  it('账号身份还没确定:不写', async () => {
    app.state = { ...app.state, authInfo: null, authAsked: false }
    await expect(setOnHomeFile(VAULT, W, true, 'acc')).rejects.toThrow('home identity pending')
    expect(io.writeTextFile).not.toHaveBeenCalled()
  })
  it('零字节 / 布局 JSON 坏了:读不懂,不写', async () => {
    io.readTextFile.mockResolvedValue('')
    await expect(setOnHomeFile(VAULT, W, true, 'acc')).rejects.toThrow('home is not understood')
    io.readTextFile.mockResolvedValue(text().replace(/^amadeus_layout: .*$/m, 'amadeus_layout: {"type":"stack","children":[{'))
    await expect(setOnHomeFile(VAULT, W, true, 'acc')).rejects.toThrow('home is not understood')
    expect(io.writeTextFile).not.toHaveBeenCalled()
  })
  it('只改现有文件:钉住库根;别处删了 = 报失败,不重建不另存', async () => {
    io.readTextFile.mockResolvedValue(text())
    io.writeTextFile.mockResolvedValue({ ok: false, current: null })
    await expect(setOnHomeFile(VAULT, W, true, 'acc')).rejects.toThrow('home is gone')
    expect(io.writeTextFile).toHaveBeenCalledTimes(1)
    expect(io.writeTextFile.mock.calls[0][2]).toMatchObject({ strictExisting: true, expectedRoot: '/vaults/a' })
    expect(io.writeTextFile.mock.calls[0][2]).not.toHaveProperty('create')
  })
})
