import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { abortRun, checkRunReceipt, sendRunPartial, startRun, steerRun } from './agentRunService'
import { connectionTarget } from './engine/targets'
import { __resetClientSurfacesForTest, registerClientSurface } from './clientSurfaces'
import { uiRendererCapabilities } from './uiRendererCapabilities'

// 各端的渲染能力清单由 uiRendererCapabilities.test.ts 逐项钉死;这里只钉「startRun 把它原样带上、排在 marketplace 卡之后」,
// 不再抄一份清单(新增能力时这里曾漏改)。
const DESKTOP = ['marketplace-cards.v2', ...uiRendererCapabilities('desktop')]
const WEB = ['marketplace-cards.v2', ...uiRendererCapabilities('web')]

const cfg = {
  backendUrl: 'https://example.test',
  token: 'token',
  modelId: 'model',
} as any

async function sentBody(target = connectionTarget(cfg)): Promise<any> {
  await startRun(target, { sessionId: 's', message: 'hello' })
  const init = vi.mocked(fetch).mock.calls.find(([url]) => String(url).endsWith('/agent/runs'))?.[1]
  return JSON.parse(String(init?.body || '{}'))
}

describe('startRun client tag', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ runId: 'r' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })))
  })

  afterEach(() => { vi.unstubAllGlobals(); __resetClientSurfacesForTest() })

  it('only sends the voice hint for an explicit voice run', async () => {
    expect(await sentBody()).not.toHaveProperty('ephemeral_hint')
    await startRun(connectionTarget(cfg), { sessionId: 's', message: 'hello', ephemeralHint: 'Speak briefly.' })
    const body = JSON.parse(String(vi.mocked(fetch).mock.calls.at(-1)?.[1]?.body))
    expect(body.ephemeral_hint).toBe('Speak briefly.')
  })

  it('posts transient partials and preserves tool delivery on final steering', async () => {
    const target = connectionTarget(cfg)
    const http = vi.mocked(fetch)
    http.mockResolvedValueOnce(Response.json({ accepted: false }))
    const address = { readerId: 'reader', utteranceId: 'item' }
    expect(await sendRunPartial(target, 'run/a', 'go', 7, address)).toBe(false)
    const [url, init] = http.mock.calls[0]
    expect(url).toBe('https://example.test/agent/runs/run%2Fa/partial')
    expect(init?.method).toBe('POST')
    expect(JSON.parse(String(init?.body))).toEqual({ text: 'go', seq: 7, ...address })
    http.mockResolvedValueOnce(Response.json({ accepted: false }, { status: 500 }))
    expect(await sendRunPartial(target, 'r', 'here', 8, address)).toBeUndefined()
    http.mockRejectedValueOnce(new Error('offline'))
    expect(await sendRunPartial(target, 'r', 'here', 9, address)).toBeUndefined()
    http.mockResolvedValueOnce(Response.json({ ok: true, delivered: 'tool', userMessageId: 'm' }))
    expect(await steerRun(target, 'r', { message: 'go here', voiceCall: true, ...address })).toEqual({ ok: true, delivered: 'tool', userMessageId: 'm' })
    expect(JSON.parse(String(http.mock.calls.at(-1)?.[1]?.body))).toMatchObject({ ...address, voice_call: true })
    expect(String(http.mock.calls.at(-1)?.[0])).toMatch(/runs\/r\/steer$/)
    http.mockResolvedValueOnce(new Response('{'))
    expect(await steerRun(target, 'r', { message: 'go there' })).toEqual({ ok: true, receiptUnknown: true })
    http.mockResolvedValueOnce(Response.json({ ok: true }))
    expect(await steerRun(target, 'r', { message: 'go there', voiceCall: true })).toEqual({ ok: true, receiptUnknown: true })
    await abortRun(target, 'r', true)
    expect(http.mock.calls.at(-1)?.[1]?.keepalive).toBe(true)
  })

  it('includes retry_of only when looking up a retry receipt', async () => {
    await checkRunReceipt(connectionTarget(cfg), 's', 'id', 'failed-run')
    await checkRunReceipt(connectionTarget(cfg), 's', 'id')
    const urls = vi.mocked(fetch).mock.calls.map(([url]) => String(url)).filter(url => url.includes('/runs/receipt?'))
    expect(urls).toEqual([
      expect.stringContaining('session_id=s&client_request_id=id&retry_of=failed-run'),
      expect.stringMatching(/session_id=s&client_request_id=id$/),
    ])
  })

  it.each([
    [{ cloudWeb: true }, 'web/'],
    [{ cloudWeb: true, mobile: true }, 'mobile/'],
  ])('在宿主垫片就位后按请求时环境识别端类型 %#', async (tangu, prefix) => {
    // agentRunService 可能先被其它共享模块求值；端类型不能在模块加载时永久冻结。
    vi.stubGlobal('window', { tangu })

    const body = await sentBody()
    expect(body.client).toMatch(new RegExp(`^${prefix.replace('/', '\\/')}`))
  })

  it('desktop 声明原生 Intelligent UI 渲染能力与小组件', async () => {
    const body = await sentBody()
    expect(body.client_capabilities).toEqual(DESKTOP)
  })

  it('web 有 Intelligent UI、没有小组件(引擎在云端,没有 agents/ 文件夹)', async () => {
    vi.stubGlobal('window', { tangu: { cloudWeb: true } })
    expect((await sentBody()).client_capabilities).toEqual(WEB)
  })

  it('移动端只报原生卡能力:不报 HTML 卡库与小组件，也不发 app 卡目录(#1085)', async () => {
    vi.stubGlobal('window', { tangu: { mobile: true } })
    const body = await sentBody()
    expect(body.client_capabilities).toEqual(['marketplace-cards.v2', ...uiRendererCapabilities('mobile')])
    expect(body).not.toHaveProperty('ui_cards')
  })

  it('client_capabilities 取请求时已注册能力面的并集', async () => {
    let on = false
    registerClientSurface('board', { capabilities: () => (on ? ['board.agent'] : []), exec: () => {} })
    expect((await sentBody()).client_capabilities).toEqual(DESKTOP)
    on = true // 端上开关随时会变:不能在注册时冻结
    vi.mocked(fetch).mockClear()
    expect((await sentBody()).client_capabilities).toEqual(['board.agent', ...DESKTOP])
  })

  it('手机能力只报给原生够得着的引擎:云端和这台手机,不报给别的电脑', async () => {
    registerClientSurface('phone', { capabilities: () => ['phone.intents', 'phone.ui'], exec: () => {} })
    const phoneCaps = async (target: Parameters<typeof startRun>[0]) => {
      vi.mocked(fetch).mockClear()
      return ((await sentBody(target)).client_capabilities as string[]).filter((c) => c.startsWith('phone.'))
    }
    const at = (via: string) => ({ ...connectionTarget(cfg), via }) as Parameters<typeof startRun>[0]
    expect(await phoneCaps(at('cloud'))).toEqual(['phone.intents', 'phone.ui'])
    expect(await phoneCaps(at('phone'))).toEqual(['phone.intents', 'phone.ui'])
    expect(await phoneCaps(at('unit'))).toEqual([])
    expect(await phoneCaps(at('local'))).toEqual([])
  })
})
