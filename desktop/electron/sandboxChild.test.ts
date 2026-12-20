import { describe, expect, it, vi } from 'vitest'
import type { WebContents } from 'electron'
import type { DeepTrialRequest } from '../shared/addonDeepSource'
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, toNamespacedPath } from 'node:path'

const channels = vi.hoisted(() => {
  const ports: { close: ReturnType<typeof vi.fn>; reply(data: unknown): void }[] = []
  class MessageChannelMain {
    listener?: (event: { data: unknown }) => void
    port1 = {
      once: (_name: string, fn: typeof this.listener) => { this.listener = fn },
      start: vi.fn(), close: vi.fn(),
    }
    port2 = { close: vi.fn(), reply: (data: unknown) => this.listener?.({ data }) }
    constructor() { ports.push({ close: this.port1.close, reply: this.port2.reply }) }
  }
  return { MessageChannelMain, ports }
})
vi.mock('electron', () => ({ app: {}, BrowserWindow: class {}, dialog: {}, ipcMain: {}, MessageChannelMain: channels.MessageChannelMain }))
const { rendererDeepTrial, commandAnswer, hookMissText, keyEvents, samplesMessageBoxCancel, sandboxFilePath, sandboxSelf } = await import('./sandboxChild')

describe('private sample channel', () => {
  it('correlates concurrent replies by port and closes the port on success, send failure or timeout', async () => {
    const postMessage = vi.fn()
    const run = rendererDeepTrial({ postMessage } as unknown as WebContents)
    const request = { runtimeId: 'reading' } as DeepTrialRequest
    vi.useFakeTimers()
    try {
      const first = run(request)
      const second = run(request)
      expect(postMessage).toHaveBeenCalledWith('pluginSandbox:deepTrial', request, [expect.any(Object)])
      const result = { side: 'before', declarationHash: '1'.repeat(64), values: [10] }
      channels.ports[1].reply(result)
      expect(await second).toEqual(result)
      expect(channels.ports[0].close).not.toHaveBeenCalled()
      postMessage.mockImplementationOnce(() => { throw new Error('closed') })
      expect(await run(request)).toBeNull()
      await vi.advanceTimersByTimeAsync(12_000)
      expect(await first).toBeNull()
      for (const port of channels.ports) expect(port.close).toHaveBeenCalledTimes(1)
      expect(vi.getTimerCount()).toBe(0)
    } finally { vi.useRealTimers() }
  })
})

describe('press 的键', () => {
  it('普通键带字符事件(真打进输入框);带 Meta / Ctrl 的是快捷键,不打字;Mod 跟平台走', () => {
    expect(keyEvents('a')).toEqual([{ type: 'keyDown', keyCode: 'a', modifiers: [] }, { type: 'char', keyCode: 'a', modifiers: [] }, { type: 'keyUp', keyCode: 'a', modifiers: [] }])
    expect(keyEvents('Enter')?.[1]).toEqual({ type: 'char', keyCode: '\r', modifiers: [] })
    expect(keyEvents('ArrowDown')?.map((e) => e.type)).toEqual(['keyDown', 'keyUp'])
    expect(keyEvents('ArrowDown')?.[0].keyCode).toBe('Down')
    expect(keyEvents('Mod+K', 'darwin')).toEqual([{ type: 'keyDown', keyCode: 'K', modifiers: ['meta'] }, { type: 'keyUp', keyCode: 'K', modifiers: ['meta'] }])
    expect(keyEvents('Mod+K', 'win32')?.[0].modifiers).toEqual(['control'])
    expect(keyEvents('Shift+a')?.map((e) => e.type)).toEqual(['keyDown', 'char', 'keyUp'])
  })
  it('认不出的键 / 修饰键 → null', () => {
    expect(keyEvents('Hyper+K')).toBeNull()
    expect(keyEvents('NotAKey')).toBeNull()
    expect(keyEvents('')).toBeNull()
  })
})

describe('files 的路径', () => {
  const setup = () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'sbxc-')))
    const dir = join(base, 'plugin'), root = join(base, 'sandbox', 'reading-log'), outside = join(base, 'secret')
    for (const d of [dir, root, outside]) mkdirSync(d, { recursive: true })
    writeFileSync(join(dir, 'books.csv'), 'a'); writeFileSync(join(root, 'in.csv'), 'b'); writeFileSync(join(outside, 'key.txt'), 'c')
    symlinkSync(outside, join(dir, 'link'))
    return { dir, root, outside }
  }
  it('插件目录 / 沙箱目录里的认(相对路径按插件目录);外面的、软链指出去的、../ 绕出去的不认', () => {
    const b = setup()
    expect(sandboxFilePath('books.csv', b, true)).toBe(join(b.dir, 'books.csv'))
    expect(sandboxFilePath(join(b.root, 'in.csv'), b, true)).toBe(join(b.root, 'in.csv'))
    expect(sandboxFilePath(join(b.outside, 'key.txt'), b, true)).toBeNull()
    expect(sandboxFilePath('link/key.txt', b, true)).toBeNull()
    expect(sandboxFilePath('../secret/key.txt', b, true)).toBeNull()
    expect(sandboxFilePath('missing.csv', b, true)).toBeNull()
  })
  it('save:文件可以还不存在,父目录得在里面', () => {
    const b = setup()
    expect(sandboxFilePath('out.csv', b, false)).toBe(join(b.dir, 'out.csv'))
    expect(sandboxFilePath('link/out.csv', b, false)).toBeNull()
    symlinkSync(join(b.outside, 'key.txt'), join(b.dir, 'export.csv')) // 已经在的软链指出去:save 会写穿(Codex 评审)
    expect(sandboxFilePath('export.csv', b, false)).toBeNull()
    symlinkSync(join(b.outside, 'nope.txt'), join(b.dir, 'dangling.csv')) // 悬空软链同理
    expect(sandboxFilePath('dangling.csv', b, false)).toBeNull()
    expect(sandboxFilePath('', b, false)).toBeNull()
  })
  it.runIf(process.platform === 'win32')('canonicalizes Windows paths and still rejects escapes through junctions', () => {
    const b = setup()
    const inside = join(b.dir, 'books.csv')
    expect(sandboxFilePath(toNamespacedPath(inside), b, true)).toBe(inside)
    expect(sandboxFilePath(inside[0].toLowerCase() + inside.slice(1), b, true)).toBe(inside)
    const junction = join(b.dir, 'junction')
    symlinkSync(b.outside, junction, 'junction')
    expect(sandboxFilePath(toNamespacedPath(join(junction, 'key.txt')), b, true)).toBeNull()
    expect(sandboxFilePath(toNamespacedPath(join(junction, 'new.txt')), b, false)).toBeNull()
  })
})

// 11-15:钩子没拿到值的四种原因各说各的(以前一律「还在启动」,命令只是在等自己弹的框)
describe('钩子没做成时的说法', () => {
  it('没开 / 还在启动 / 超时 / 调用失败各不相同;超时带秒数;设置窗口说成设置窗口', () => {
    const texts = (['closed', 'starting', 'timeout', 'failed'] as const).map((miss) => hookMissText({ ok: false, miss, ms: 10_000 }))
    expect(new Set(texts).size).toBe(4)
    expect(texts[1]).toBe('the sandbox window is still starting')
    expect(texts[2]).toMatch(/did not answer within 10s/)
    expect(texts[2]).not.toMatch(/starting/)
    expect(hookMissText({ ok: false, miss: 'closed' }, 'settings')).toMatch(/settings window is not open/)
  })
})

// 12-09:宿主自动跑拓展样例的那个子进程(samples 段)
describe('样例子进程', () => {
  const env = (info: Record<string, unknown>) => ({ FORSION_SANDBOX: '1', FORSION_SANDBOX_SOCK: 's', FORSION_SANDBOX_TOKEN: 't', FORSION_SANDBOX_PLUGIN: '/p', FORSION_SANDBOX_INFO: JSON.stringify({ pluginId: 'next', ...info }) })
  it('accepts the disposable role only with a sample grant outside stage mode', () => {
    const samples = { baseData: false }
    expect(sandboxSelf(env({ deepTrial: true }))?.deepTrial).toBeUndefined()
    expect(sandboxSelf(env({ samples }))?.deepTrial).toBeUndefined()
    expect(sandboxSelf(env({ samples, deepTrial: true, stage: {} }))?.deepTrial).toBeUndefined()
    expect(sandboxSelf(env({ samples, deepTrial: true }))?.deepTrial).toBe(true)
  })
  it('samples 段:只有样例实例带;baseData 只认 true', () => {
    expect(sandboxSelf(env({}))?.samples).toBeUndefined()
    expect(sandboxSelf(env({ samples: { baseData: true } }))?.samples).toEqual({ baseData: true })
    expect(sandboxSelf(env({ samples: { baseData: 'yes' } }))?.samples).toEqual({ baseData: false })
    expect(sandboxSelf(env({ samples: {} }))?.samples).toEqual({ baseData: false })
  })

  it('samples 段的 baseDataBy(12-09 适配拓展):原样透传给渲染层;只收包名样的键、布尔值,最多两项;没有 / 一项也不剩 = 不带这个键', () => {
    expect(sandboxSelf(env({ samples: { baseData: false, baseDataBy: { flashcards: false, 'reading-log': true } } }))?.samples)
      .toEqual({ baseData: false, baseDataBy: { flashcards: false, 'reading-log': true } })
    expect(sandboxSelf(env({ samples: { baseData: true, baseDataBy: { 'Bad Key': true, x: 'yes', ok: false } } }))?.samples).toEqual({ baseData: true, baseDataBy: { ok: false } })
    expect(sandboxSelf(env({ samples: { baseData: false, baseDataBy: { a: true, b: true, c: true } } }))?.samples).toEqual({ baseData: false, baseDataBy: { a: true, b: true } })
    for (const by of [{}, [], 'x', null, { 'Bad Key': true }]) expect(sandboxSelf(env({ samples: { baseData: false, baseDataBy: by } }))?.samples, JSON.stringify(by)).toEqual({ baseData: false })
  })

  it('消息框按「用户取消」答:cancelId 优先;没给照 Esc 规则(标着 cancel / no / 取消 / 否 的第一个),都没有时 defaultId 是 0 且不止一个按钮取 1,否则取 0', () => {
    expect(samplesMessageBoxCancel({ buttons: ['删除', '保留'], cancelId: 1 })).toEqual({ response: 1, checkboxChecked: false })
    expect(samplesMessageBoxCancel({ buttons: ['OK', 'Cancel'] })).toEqual({ response: 1, checkboxChecked: false })
    expect(samplesMessageBoxCancel({ buttons: ['确定', '取消'] }).response).toBe(1)
    expect(samplesMessageBoxCancel({ buttons: ['Yes', 'No', 'Cancel'] }).response).toBe(1)
    expect(samplesMessageBoxCancel({ buttons: ['OK'] }).response).toBe(0)
    expect(samplesMessageBoxCancel(undefined).response).toBe(0)
    expect(samplesMessageBoxCancel({ cancelId: -1, buttons: ['a', 'no'] }).response).toBe(1)
    // 渲染层崩溃后的「重新加载 / 退出」框(defaultId 0、没给 cancelId):Esc = 退出,不能回 0(会重载崩溃的页、清掉崩溃计数)(12-09 Codex)
    expect(samplesMessageBoxCancel({ buttons: ['Reload', 'Quit'], defaultId: 0 }).response).toBe(1)
    expect(samplesMessageBoxCancel({ buttons: ['重新加载', '退出'], defaultId: 0 }).response).toBe(1)
    expect(samplesMessageBoxCancel({ buttons: ['OK'], defaultId: 0 }).response).toBe(0)
    expect(samplesMessageBoxCancel({ buttons: ['A', 'B'], defaultId: 1 }).response).toBe(0)
  })

  it('command 的回答:setup 等不到 = timeout(样例判跑不起来,不判没过);跑不完 = timeout;钩子没做成 = infra;命令自己的回答原样', () => {
    expect(commandAnswer({ ok: true, value: { ok: false, setupPending: true, error: 'the add-on or its base plugin was still setting up' } }))
      .toEqual({ error: 'the add-on or its base plugin was still setting up', timeout: true })
    expect(commandAnswer({ ok: false, miss: 'timeout', ms: 20_000 })).toMatchObject({ timeout: true, error: expect.stringMatching(/within 20s/) })
    expect(commandAnswer({ ok: false, miss: 'starting' })).toEqual({ error: 'the sandbox window is still starting', infra: true })
    expect(commandAnswer({ ok: true, value: { ok: false, error: 'no command "x"' } })).toEqual({ ok: false, error: 'no command "x"' })
    expect(commandAnswer({ ok: true, value: null })).toMatchObject({ error: expect.any(String) })
  })
})
