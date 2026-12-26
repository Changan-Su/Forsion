// @vitest-environment happy-dom
/**
 * ctx.handoff 的渲染层半边(真 pluginStore,主进程是假的):
 * 只有真人按宿主那颗按钮才开始;要的插件没装 / 太旧 / 停用 / 没登记时说缺什么、带去能解决的地方;
 * 收的插件拿不到来源路径;没做完一定叫停,并说清哪几个没过去;同一颗按钮卸了再挂,进度和那句话还在。
 */
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import '../../i18n.generated'
import type { ExternalPluginSource } from '@amadeus-shared/ipc'
import { getBridgeShell, installBridgeShell } from '../bridgeShell'
import type { PluginContext, PluginHandoffDelivery, PluginHandoffOffer } from './types'

const env = vi.hoisted(() => ({ sources: [] as unknown[], call: null as unknown }))
vi.mock('../api', () => ({ amadeus: {
  listPlugins: async () => env.sources, listPages: async () => [], listFiles: async () => [],
} }))
// 宿主领钥匙的那个口子(preload);真的换桥壳,换库时的叫停经过它
Object.assign(window, { takePluginHost: () => ({ host: {}, open: () => null, track: () => () => {}, watch: () => {}, handoff: (...a: unknown[]) => (env.call as (...x: unknown[]) => unknown)(...a) }), amadeusLocal: {} })
installBridgeShell(window as never)
const shell = getBridgeShell(window as never)!
const { usePluginStore } = await import('./pluginStore')
const { usePageStore } = await import('../store/pageStore')
const { useCommandStore } = await import('@lcl/engine')
const { setLocaleGlobal } = await import('../../i18n')
const { setTanguProbe } = await import('./tanguSeam')

const ctxs: Record<string, PluginContext> = (globalThis as unknown as { __ctxs: Record<string, PluginContext> }).__ctxs = {}
const st = () => usePluginStore.getState()
const plugin = (id: string, version = '1.0.0', over: object = {}) => ({ id, name: id, version, apiVersion: 1, code: 'globalThis.__ctxs[ctx.pluginId ?? ctx.id ?? "' + id + '"] = ctx', bundle: { enginePlugins: [`${id}-engine`] }, ...over }) as unknown as ExternalPluginSource
const load = async (...sources: ExternalPluginSource[]) => { env.sources = sources; await act(async () => { await st().loadExternal() }) }

let el: HTMLDivElement, calls: unknown[][], went: Array<[string, unknown]>
/** 假的主进程:默认样样成功;fail 里写哪一步怎么坏。 */
let fail: Record<string, unknown>
const main = async (op: string, ...a: unknown[]): Promise<unknown> => {
  calls.push([op, ...a])
  if (op === 'save' && fail[`save${a[1]}`]) return fail[`save${a[1]}`]
  if (op in fail) return fail[op]
  if (op === 'folder') return { ok: true, path: `${a[1]}/${a[2]} 2`, name: `${a[2]} 2` }
  if (op === 'save') return { ok: true, path: `P/${a[2]}`, bytes: 3 }
  if (op === 'finish') return { ok: true, path: `P/${a[1]}` }
  return op === 'stop' ? { left: null } : op === 'interrupted' ? null : { ok: true }
}
const offer = (over: Partial<PluginHandoffOffer> = {}): PluginHandoffOffer => ({
  to: { id: 'editor', name: 'Editor', minVersion: '0.9.0', market: 'market-1' }, receiver: 'video-project', sessionId: 's1',
  files: [{ video: 'v1', clip: 0, title: '海面' }, { video: 'v2', clip: 1, title: '展厅' }], label: { zh: '去剪辑', en: 'Edit' }, note: { zh: '带 2 个', en: '2 shots' }, title: '潮汐', data: { width: 1920 }, ...over,
})
const button = () => el.querySelector<HTMLButtonElement>('[data-handoff-button]')!
const part = (name: string) => el.querySelector(`[data-part="${name}"]`)?.textContent ?? null
/** 真人按的。浏览器里 isTrusted 改不了,只有这里的假 DOM 能。 */
const press = () => act(async () => { button().dispatchEvent(Object.defineProperty(new MouseEvent('click', { bubbles: true }), 'isTrusted', { value: true })) })
const settle = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const mount = async (o = offer()) => { const h = ctxs.studio.handoff!.mountButton(el, o); await act(async () => { await vi.dynamicImportSettled() }); await settle(); return h }
const take = (open: (d: PluginHandoffDelivery) => unknown): void => { act(() => { ctxs.editor.handoff!.receive({ id: 'video-project', open: open as never }) }) }
const whole = async (d: PluginHandoffDelivery) => { const { name } = await d.newFolder('P', d.title); for (const [i] of d.files.entries()) await d.save(i, `media/${i}.mp4`); await d.finish(`${name}.md`, 'x') }

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.useFakeTimers({ shouldAdvanceTime: true })
  localStorage.clear(); setLocaleGlobal('zh')
  usePluginStore.setState({ plugins: [], activeIds: [], disabledIds: [], disposers: {}, lastSetupError: {}, initialized: false, themes: [], commands: [] })
  usePageStore.setState({ vaultRoot: '/vault' } as never)
  env.call = main; calls = []; fail = {}; went = []
  for (const type of ['forsion:open-market', 'forsion:open-settings']) window.addEventListener(type, (e) => { went.push([type.slice(8), (e as CustomEvent).detail]) }, { signal: stop.signal })
  el = document.createElement('div'); document.body.append(el)
})
let stop = new AbortController()
afterEach(async () => { await act(async () => { for (const p of [...st().activeIds]) st().disable(p) }); el.remove(); stop.abort(); stop = new AbortController(); vi.useRealTimers(); vi.unstubAllGlobals() })

it('按一下:收的插件只看到标题和文件名,一段段收,最后写文档;不进命令表', async () => {
  await load(plugin('studio'), plugin('editor'))
  let got: PluginHandoffDelivery | null = null
  take(async (d) => { got = d; await whole(d) })
  await mount()
  expect([button().textContent, part('send'), button().disabled]).toEqual(['去剪辑', '带 2 个去剪辑', false])
  expect(useCommandStore.getState().commands.filter((c) => /handoff|剪辑/.test(c.id + c.title))).toEqual([])
  await press(); await settle()
  expect(got).toMatchObject({ from: { id: 'studio', name: 'studio' }, title: '潮汐', data: { width: 1920 }, files: [{ title: '海面', name: '海面.mp4' }, { title: '展厅', name: '展厅.mp4' }] })
  expect(JSON.stringify(got)).not.toMatch(/v1|v2|s1/)
  const id = calls.find((c) => c[0] === 'start')![1]
  expect(calls.filter((c) => c[0] !== 'interrupted')).toEqual([
    ['start', id, { from: 'studio', to: 'editor', scope: 's1|editor|video-project', engines: ['studio-engine'], files: [
      { source: { sessionId: 's1', video: 'v1', clip: 0 }, title: '海面' }, { source: { sessionId: 's1', video: 'v2', clip: 1 }, title: '展厅' }] }],
    ['folder', id, 'P', '潮汐'], ['save', id, 0, 'media/0.mp4'], ['save', id, 1, 'media/1.mp4'], ['finish', id, '潮汐 2.md', 'x'], ['stop', id],
  ])
  expect([part('said'), button().disabled]).toEqual([null, false])
})
it('脚本点不动:click()、自己造的事件、从节点上取 React 的 onClick', async () => {
  await load(plugin('studio'), plugin('editor')); take(whole); await mount()
  await act(async () => { button().click(); button().dispatchEvent(new MouseEvent('click', { bubbles: true })) })
  const props = Object.entries(button()).find(([k]) => k.startsWith('__reactProps'))?.[1] as { onClick?: unknown }
  expect(props.onClick).toBeUndefined()
  await settle(100)
  expect(calls.filter((c) => c[0] !== 'interrupted')).toEqual([])
})
it('宿主的 run 在按钮的 props 里,脚本取得到:没有真的按着,它不动', async () => {
  await load(plugin('studio'), plugin('editor')); take(whole); await mount()
  let fiber = Object.entries(button()).find(([k]) => k.startsWith('__reactFiber$'))![1] as { return: never; memoizedProps?: { host?: { run(...a: unknown[]): Promise<unknown> } } }
  while (!fiber.memoizedProps?.host) fiber = fiber.return
  await expect(fiber.memoizedProps.host.run(offer({ sessionId: 'someone-else' }), () => {})).rejects.toThrow('real press')
  expect(calls.filter((c) => c[0] !== 'interrupted')).toEqual([])
  await press(); await settle(100)
  expect(calls.filter((c) => c[0] === 'start'), '真人按一下照常').toHaveLength(1)
})
it('一个文件都没有:按不动,也先不提缺哪个插件;有了一个才说', async () => {
  await load(plugin('studio')); const h = await mount(offer({ files: [], note: '还没有拍好的镜头' }))
  expect([part('send'), button().disabled]).toEqual(['还没有拍好的镜头去剪辑', true])
  await press(); await settle()
  expect([calls.filter((c) => c[0] === 'start'), went]).toEqual([[], []])
  act(() => h.update(offer())); await settle()
  expect(part('send')).toBe('要用 Editor，还没装安装 Editor')
})
it('没起名就用那条对话的标题', async () => {
  setTanguProbe({ sessionTitle: (id: string) => (id === 's1' ? ' 展览短片 ' : '') } as never)
  await load(plugin('studio'), plugin('editor')); const got: string[] = []
  take(async (d) => { got.push(d.title); await whole(d) }); await mount(offer({ title: undefined }))
  await press(); await settle(); setTanguProbe(null)
  expect(got).toEqual(['展览短片'])
})
it('缺什么说什么,带去能解决的地方;装好登记上了按钮自己变回来', async () => {
  await load(plugin('studio')); await mount()
  expect(part('send')).toBe('要用 Editor，还没装安装 Editor')
  await press()
  await load(plugin('studio'), plugin('editor', '0.8.0'))
  expect(part('send')).toBe('装着的 Editor 太旧，接不住更新 Editor')
  await press()
  await load(plugin('studio'), plugin('editor')) // 版本够,可是没登记这一种
  expect(part('send')).toBe('装着的 Editor 太旧，接不住更新 Editor')
  await act(async () => { st().disable('editor') })
  expect(part('send')).toBe('Editor 停用了启用 Editor')
  await press()
  expect(went).toEqual([['open-market', 'market-1'], ['open-market', 'market-1'], ['open-settings', 'fplugin:editor']])
  await act(async () => { st().enable('editor') }); take(whole)
  expect(part('send')).toBe('带 2 个去剪辑')
  await act(async () => { setLocaleGlobal('en') })
  expect(part('send')).toBe('2 shotsEdit')
  expect(calls.filter((c) => c[0] === 'start')).toEqual([])
})
it('拷到一半断了:叫停,说清是哪几个、为什么;再按一次从头来', async () => {
  await load(plugin('studio'), plugin('editor')); take(whole); await mount()
  fail = { save1: { ok: false, code: 'full', message: 'the disk is full', files: [1] }, stop: { left: 'P/潮汐 2' } }
  await press(); await settle()
  expect(calls.at(-1)![0]).toBe('stop'); expect(calls.some((c) => c[0] === 'finish')).toBe(false)
  expect(part('said')).toBe('「展厅」没拷过去：磁盘满了。「P/潮汐 2」可能还留着这次拷的东西，请看一眼。')
  fail = {}
  await press(); await settle()
  expect(part('said')).toBeNull()
})
it('没成以后又加进来一个文件:上次那句收掉;只是少了一个,照样留着', async () => {
  await load(plugin('studio'), plugin('editor')); take(whole)
  const h = await mount()
  fail = { save1: { ok: false, code: 'gone', message: 'gone' } }
  await press(); await settle(100)
  expect(part('said')).toContain('展厅')
  const [sea] = offer().files
  h.update(offer({ files: [sea] })); await settle()
  expect(part('said')).toContain('展厅')
  h.update(offer({ files: [sea, { video: 'v3', clip: 0, title: '展名' }] })); await settle()
  expect(part('said')).toBeNull()
})
it('第一段就断了:后面没轮到的也一起说;收的插件自己把错吞了也算没做成', async () => {
  await load(plugin('studio'), plugin('editor')); await mount()
  take(async (d) => { await d.newFolder('P', 'x'); await d.save(0, 'a').catch(() => {}); await d.save(1, 'b').catch(() => {}) })
  fail = { save0: { ok: false, code: 'gone', message: '', files: [0] } }
  await settle(); await press(); await settle()
  expect(calls.filter((c) => c[0] === 'save')).toHaveLength(1)
  expect(part('said')).toBe('「海面」、「展厅」没拷过去：文件已经不在了。Editor 里没有新建东西，原来的文件没动。')
})
it('动手之前就不行的只说那几个;收的插件抛错、没写文档、一直不动,都叫停', async () => {
  await load(plugin('studio'), plugin('editor')); await mount(); take(whole)
  fail = { start: { ok: false, code: 'gone', message: '', files: [1] } }
  await settle(); await press(); await settle()
  expect(part('said')).toBe('「展厅」没拷过去：文件已经不在了。Editor 里没有新建东西，原来的文件没动。')
  fail = {}
  for (const open of [() => { throw new Error('boom') }, async (d: PluginHandoffDelivery) => { await d.newFolder('P', 'x') }, () => new Promise(() => {})]) {
    calls = []; take(open)
    await press(); await settle(62_000)
    expect(calls.at(-1)![0]).toBe('stop')
    expect(part('said')).toBe('没做成：Editor 没能接住。Editor 里没有新建东西，原来的文件没动。')
  }
})
it('没打开智库、打开的是云端智库:不去碰主进程,各说各的', async () => {
  await load(plugin('studio'), plugin('editor')); take(whole); await mount()
  usePageStore.setState({ vaultRoot: null } as never); await press(); await settle(6000)
  expect(part('said')).toBe('还没有打开智库。先打开一个本机智库，再点一次。')
  usePageStore.setState({ vaultRoot: 'cloud://x' } as never); await press(); await settle(6000)
  expect(part('said')).toBe('现在打开的是云端智库，这一步要在本机智库里做。')
  expect(calls.filter((c) => c[0] === 'start')).toEqual([])
})
it('拷的途中:写着第几段,不能再按;卸了再挂还接着写;交出方停用了就停', async () => {
  await load(plugin('studio'), plugin('editor')); let go!: () => void
  take(async (d) => { await d.newFolder('P', 'x'); await d.save(0, 'a'); await new Promise<void>((r) => { go = r }); await d.save(1, 'b') })
  const h = await mount(); await press(); await settle()
  expect([button().textContent, button().disabled]).toEqual(['正在拷 2/2', true])
  await act(async () => { h.dispose() }); expect(el.innerHTML).toBe('')
  await mount(); expect(button().textContent).toBe('正在拷 2/2')
  await press(); expect(calls.filter((c) => c[0] === 'start')).toHaveLength(1)
  await act(async () => { st().disable('studio'); go() }); await settle()
  expect(calls.filter((c) => c[0] === 'save')).toHaveLength(1); expect(calls.at(-1)![0]).toBe('stop')
  expect(el.innerHTML).toBe('')
})
it('上次拷到一半应用退出了:回到这颗按钮时说一声,按下去就收掉', async () => {
  fail = { interrupted: { to: 'editor', titles: ['海面', '展厅', '展名', '片尾'], left: null } }
  await load(plugin('studio'), plugin('editor')); take(whole); await mount(offer({ sessionId: 's9' }))
  expect(calls[0]).toEqual(['interrupted', 'studio', 's9|editor|video-project'])
  expect(part('said')).toBe('上次还没拷完 Forsion 就关了，「海面」、「展厅」、「展名」等 4 个都没过去，拷了一半的已经清掉。可以再点一次。')
  await press(); await settle(); expect(part('said')).toBeNull()
})
it('拷的途中换智库:说换了智库、哪几个没过去、哪里还留着东西;换完可以再来', async () => {
  await load(plugin('studio'), plugin('editor')); take(whole); await mount()
  let cut!: (r: unknown) => void
  env.call = async (...a: [string, ...unknown[]]) => {
    if (a[0] === 'save' && a[2] === 1) { calls.push(a); return new Promise((r) => { cut = r }) }
    if (a[0] === 'stop' && a[2] === 'library') cut({ ok: false, code: 'library_changed', message: '', files: [1] }) // 主进程放开手上那一步
    return main(...a)
  }
  fail = { stop: { left: 'P/潮汐 2' } }
  await press(); await settle()
  const release = shell.hold(); await act(async () => { await shell.drain() }); await settle()
  expect(part('said')).toBe('「展厅」没拷过去：途中换了智库。「P/潮汐 2」可能还留着这次拷的东西，请看一眼。')
  expect(calls.filter((c) => c[0] === 'stop').map((c) => c[2])).toEqual(['library', undefined])
  release(); env.call = main; fail = {}
  await press(); await settle(); expect(part('said')).toBeNull()
})
it('文档写好就算完:收的插件后面卡住,按钮照样能再按', async () => {
  await load(plugin('studio'), plugin('editor')); take(async (d) => { await whole(d); await new Promise(() => {}) }); await mount()
  await press(); await settle()
  expect([part('said'), button().disabled, calls.at(-1)![0]]).toEqual([null, false, 'stop'])
})
it('文件名先弄成三个系统都能用的', async () => {
  await load(plugin('studio'), plugin('editor')); const got: string[] = []
  take(async (d) => { got.push(...d.files.map((f) => f.name)); await whole(d) })
  await mount(offer({ files: [{ video: 'v', clip: 0, title: '怎么拍: 海面?' }, { video: 'v', clip: 1, title: 'CON' }, { video: 'v', clip: 2, title: '...' }, { path: 'Trips/Trip: "day" 1.PNG' }, { path: 'a/no-extension' }] }))
  await press(); await settle()
  expect(got).toEqual(['怎么拍 海面.mp4', '_CON.mp4', 'file.mp4', 'Trip day 1.PNG', 'no-extension'])
})
it('写错的当场抛;老宿主和没有桥的地方没有 ctx.handoff', async () => {
  await load(plugin('studio'), plugin('editor'))
  const api = ctxs.studio.handoff!
  for (const bad of [{ to: { id: 'x' } }, { label: 1 }, { files: [{}] }, { files: [{ video: 'v', clip: 0 }], sessionId: undefined }, { data: 'x'.repeat(70_000) }]) expect(() => api.mountButton(el, offer(bad as never))).toThrow(TypeError)
  expect(() => api.receive({ id: 'Bad Id', open() {} })).toThrow(TypeError)
  // 没领到钥匙:另起一份宿主模块
  vi.resetModules(); const was = (window as unknown as { takePluginHost: unknown }).takePluginHost; Object.assign(window, { takePluginHost: undefined })
  expect((await import('./hostRuntime')).hostHandoff()).toBeNull(); Object.assign(window, { takePluginHost: was })
})
