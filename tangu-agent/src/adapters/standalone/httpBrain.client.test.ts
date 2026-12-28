/**
 * 引擎必须把客户端面标识(`desktop/2.7.9`)随请求发给云端 brain ——
 * 否则 `api_usage_logs.client` 恒空,admin「API 用量」的「端/版本」列永远是「—」。
 *
 * 这条钉的是**转发本身**:httpBrain 靠 `{modelId, ...opts}` 整体展开把 opts 带过去,
 * 一旦有人改成逐字段挑选(很容易顺手做的"清理"),client 会静默消失,而 typecheck 与
 * 任何单测都不会红 —— 2026-08-09 那轮就是靠这个展开才做到零改动接线的。
 *
 * F1 之后 buildProviderPayload 不再自己发请求(返回惰性描述符),所以两条落地路径都要钉:
 * 新服务端 → 合并端点 /brain/llm/build-and-stream 的请求体;老服务端(合并端点 404)→
 * 回落的 /brain/llm/build-payload 请求体。
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import http from 'node:http'
import { createHttpBrain } from './httpBrain.js'
import { hostOriginHeaders } from '../../core/hostOrigin.js'
import { backgroundClientTag, engineVersion } from '../../core/version.js'

const buildOpts = {
  model: { id: 'm', name: 'M', provider: 'openai' } as any,
  apiModelId: 'm',
  messages: [],
  projectSource: 'tangu',
  client: 'desktop/9.9.9',
  cacheKey: 'existing-cache-key',
  usageSessionKey: 'a'.repeat(64),
}

const done = 'data: ' + JSON.stringify({
  t: 'done', content: 'ok', toolCalls: [], usage: { prompt_tokens: 1, completion_tokens: 1 },
}) + '\n\n'

/** combined=true 时合并端点回 SSE;false 时回 404(模拟老服务端)。返回每个路径收到的请求体。 */
async function runOnce(combined: boolean, heads: Record<string, http.IncomingHttpHeaders> = {}, extra: Record<string, unknown> = {}): Promise<Record<string, any>> {
  const seen: Record<string, any> = {}
  const srv = http.createServer((req, res) => {
    let body = ''
    req.on('data', (d) => (body += d))
    req.on('end', () => {
      const path = (req.url || '').replace(/^.*\/api\/brain\/llm\//, '')
      seen[path] = JSON.parse(body || '{}')
      heads[path] = req.headers
      if (path === 'build-and-stream' && !combined) {
        res.writeHead(404, { 'Content-Type': 'text/html' })
        return res.end('Cannot POST')
      }
      if (path === 'build-payload') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        return res.end(JSON.stringify({ payload: { __forsion_model_id: 'm', built: true } }))
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.end(done)
    })
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
  const port = (srv.address() as any).port
  try {
    const brain = createHttpBrain({ cloudUrl: `http://127.0.0.1:${port}`, token: 'test' })
    const payload = await brain.llm.buildProviderPayload({ ...buildOpts, ...extra })
    const r = await brain.llm.streamProviderCompletion({ apiKey: 'x', baseUrl: '', payload })
    expect(r.content).toBe('ok')
  } finally {
    srv.close()
  }
  return seen
}

describe('httpBrain 上报 client', () => {
  it('client 原样出现在合并端点的请求体里(新服务端)', async () => {
    const seen = await runOnce(true)
    expect(seen['build-and-stream']?.client).toBe('desktop/9.9.9')
    expect(seen['build-and-stream']?.projectSource).toBe('tangu')
    expect(seen['build-and-stream']?.modelId).toBe('m')
    expect(seen['build-and-stream']?.usageSessionKey).toBe(buildOpts.usageSessionKey)
    expect(seen['build-and-stream']?.cacheKey).toBe(buildOpts.cacheKey)
    expect(seen['build-payload']).toBeUndefined() // 合并端点可用时不再走老两步
  })

  it('client 原样出现在 build-payload 的请求体里(老服务端回落)', async () => {
    const seen = await runOnce(false)
    expect(seen['build-payload']?.client).toBe('desktop/9.9.9')
    expect(seen['build-payload']?.projectSource).toBe('tangu')
    expect(seen['build-payload']?.usageSessionKey).toBeUndefined()
    expect(seen['build-payload']?.cacheKey).toBe(buildOpts.cacheKey)
    expect(seen['stream']?.payload?.built).toBe(true)
    expect(seen['stream']?.payload?.usageSessionKey).toBeUndefined()
    expect(seen['stream']?.usageSessionKey).toBe(buildOpts.usageSessionKey)
  })
})

describe('httpBrain 上报后台调用属于哪个 agent', () => {
  const muse = backgroundClientTag('muse')
  it.each([
    ['内置 agent 报 slug', { client: muse, backgroundAgent: 'aria' }, 'aria'],
    ['自建 agent 报 custom', { client: muse, backgroundAgent: 'my-diary' }, 'custom'],
    ['形状像内置副本的自建名也报 custom', { client: muse, backgroundAgent: 'aria-personal-42' }, 'custom'],
    ['认不出的值报 custom', { client: muse, backgroundAgent: '' }, 'custom'],
    ['没传 agent 的 muse 标签 = 卜算子', { client: muse }, 'muse'],
    ['自动化不带', { client: backgroundClientTag('automation') }, undefined],
    ['自动化就算传了也不带', { client: backgroundClientTag('automation'), backgroundAgent: 'aria' }, undefined],
    ['用户 run 不带', {}, undefined],
  ])('%s', async (_name, extra, want) => {
    for (const [combined, path] of [[true, 'build-and-stream'], [false, 'build-payload']] as const) {
      const body = (await runOnce(combined, {}, extra))[path]
      expect(body.backgroundAgent).toBe(want)
      expect('backgroundAgent' in body).toBe(want !== undefined)
      expect(body.client).toBe((extra as { client?: string }).client ?? buildOpts.client)
      expect(body.cacheKey).toBe(buildOpts.cacheKey)
      if (want === 'custom') expect(JSON.stringify(body)).not.toMatch(/my-diary|aria-personal/)
    }
  })

  it.each([['后台', backgroundClientTag('muse')], ['用户 run', 'desktop/9.9.9']])('%s:出站整包里没有自建 slug(agentId 不发)', async (_name, client) => {
    for (const combined of [true, false]) {
      const seen = await runOnce(combined, {}, { client, agentId: 'my-diary', backgroundAgent: 'my-diary' })
      expect(JSON.stringify(seen)).not.toContain('my-diary')
      expect(JSON.stringify(seen)).not.toContain('"agentId"')
    }
  })

  it('后台标签本身仍是 muse/<引擎版本>:额度分桶和版本门槛读它', () => {
    expect(muse).toBe(`muse/${engineVersion()}`)
  })
})

describe('httpBrain 上报宿主客户端与系统', () => {
  afterEach(() => { vi.unstubAllEnvs() })

  it('宿主注入了 TANGU_HOST_CLIENT:每个云端请求都带 X-Forsion-Client 与 X-Forsion-Env', async () => {
    vi.stubEnv('TANGU_HOST_CLIENT', 'desktop/2.13.8')
    const heads: Record<string, http.IncomingHttpHeaders> = {}
    await runOnce(false, heads)
    for (const p of ['build-and-stream', 'build-payload', 'stream']) {
      expect(heads[p]?.['x-forsion-client']).toBe('desktop/2.13.8')
      expect(heads[p]?.['x-forsion-env']).toBe(hostOriginHeaders()['X-Forsion-Env'])
    }
  })

  it('实时语音的 WebSocket 握手也带这两个头', () => {
    vi.stubEnv('TANGU_HOST_CLIENT', 'desktop/2.13.8')
    const brain = createHttpBrain({ cloudUrl: 'http://127.0.0.1:1', token: 't' })
    const ep = brain.realtime!.endpoint('qwen-omni')
    expect(ep.headers['X-Forsion-Client']).toBe('desktop/2.13.8')
    expect(ep.headers.Authorization).toBe('Bearer t')
    expect(ep.headers['Content-Type']).toBeUndefined()
  })

  it('没有宿主(云端节点 / 命令行):两个头都不发', async () => {
    vi.stubEnv('TANGU_HOST_CLIENT', '')
    const heads: Record<string, http.IncomingHttpHeaders> = {}
    await runOnce(true, heads)
    expect(heads['build-and-stream']?.['x-forsion-client']).toBeUndefined()
    expect(heads['build-and-stream']?.['x-forsion-env']).toBeUndefined()
  })

  it('hostOriginHeaders:宿主标签走严格形状,系统名映射成闭集', () => {
    expect(hostOriginHeaders({ TANGU_HOST_CLIENT: 'desktop/2.13.8' }, 'darwin')).toEqual({ 'X-Forsion-Client': 'desktop/2.13.8', 'X-Forsion-Env': 'macos' })
    expect(hostOriginHeaders({ TANGU_HOST_CLIENT: 'desktop/2.13.8' }, 'win32')).toEqual({ 'X-Forsion-Client': 'desktop/2.13.8', 'X-Forsion-Env': 'windows' })
    expect(hostOriginHeaders({ TANGU_HOST_CLIENT: 'desktop/2.13.8' }, 'freebsd')).toEqual({ 'X-Forsion-Client': 'desktop/2.13.8' })
    expect(hostOriginHeaders({ TANGU_HOST_CLIENT: 'muse/2.13.14' }, 'linux')).toEqual({})
    expect(hostOriginHeaders({ TANGU_HOST_CLIENT: 'desktop/2.13.8\r\nX-Evil: 1' }, 'linux')).toEqual({})
    expect(hostOriginHeaders({}, 'linux')).toEqual({})
  })
})

// 11-23:商店列表带 include=collected(老服务端忽略这个参数);收录条目的详情仍是同一路径 /api/market/items/src_25aae625_<itemId>。
// 只在宿主注入 TANGU_MARKET_COLLECTED=1 时带:引擎能脱离桌面外壳热更新,老外壳的卡片安装认不了 src_ 编号。
describe('marketplace 请求', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })
  it('宿主没开收录(老外壳 / 命令行 / 云端节点):列表不带 include=collected', async () => {
    const urls: string[] = []
    vi.stubEnv('TANGU_MARKET_COLLECTED', '')
    vi.stubGlobal('fetch', vi.fn(async (url: string) => { urls.push(String(url)); return new Response(JSON.stringify({ items: [] }), { status: 200 }) }))
    const brain = createHttpBrain({ cloudUrl: 'http://127.0.0.1:1', token: 't' })
    await brain.marketplace!.list()
    vi.stubEnv('TANGU_MARKET_COLLECTED', '0')
    await brain.marketplace!.list()
    expect(urls).toEqual(['http://127.0.0.1:1/api/market/items?include=storefront', 'http://127.0.0.1:1/api/market/items?include=storefront'])
  })
  it('列表要上收录条目,详情按卡片 ID 原样取', async () => {
    vi.stubEnv('TANGU_MARKET_COLLECTED', '1')
    const urls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string) => { urls.push(String(url)); return new Response(JSON.stringify({ items: [] }), { status: 200 }) }))
    const brain = createHttpBrain({ cloudUrl: 'http://127.0.0.1:1', token: 't' })
    await brain.marketplace!.list()
    await brain.marketplace!.detail('src_25aae625_trailmap')
    expect(urls).toEqual(['http://127.0.0.1:1/api/market/items?include=collected,storefront', 'http://127.0.0.1:1/api/market/items/src_25aae625_trailmap'])
  })
})
