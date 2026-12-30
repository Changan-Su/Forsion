import { once } from 'node:events'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createEngineDiagnostics } from './engineDiagnostics'

const token = 'local-' + 'fixture'
const backend = (url: string) => ({ getStatus: () => ({ state: 'ready', url }), getToken: () => token })
const servers: http.Server[] = []

async function serve(handler: http.RequestListener) {
  let calls = 0
  const server = http.createServer((req, res) => {
    calls++
    handler(req, res)
  })
  servers.push(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return { server, url, calls: () => calls, read: createEngineDiagnostics(backend(url)) }
}

afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  for (const server of servers.splice(0)) {
    if (!server.listening) continue
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})

describe('engineDiagnostics', () => {
  it('只向本机汇总接口发一次带引擎凭据的 GET，保留各段错误和未知字段', async () => {
    const summary = { version: 1, runs: { error: { code: 'READ_FAILED' } }, sessions: { sessions: [] }, extra: [null, '记录'] }
    const query = {
      sections: 'sessions,runs', sessionsSince: '2026-01-01', runsSince: '2026-01-02', until: '2026-01-08',
      runCursorAt: '2026-01-05 12:00:00', runCursorId: '', runBefore: '2026-01-07',
      ledgerAfter: '2026-01-01', ledgerBefore: '2026-01-06', museUsageAfter: '2026-01-03', accountId: 'Work+1&other=2#data',
    }
    let method: string | undefined
    let target = ''
    let authorized = false
    const engine = await serve((req, res) => {
      method = req.method
      target = req.url ?? ''
      authorized = req.headers.authorization === `Bearer ${token}`
      if (!authorized) return res.writeHead(401).end()
      if (req.socket.remoteAddress !== '127.0.0.1' || Object.keys(req.headers).some(name =>
        name === 'origin' || name === 'referer' || name.startsWith('sec-fetch-') || name.startsWith('x-forsion-remote')
      )) return res.writeHead(403).end()
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(summary))
    })
    const read = createEngineDiagnostics(backend(engine.url + '/other?extra=1'))
    const request = { ...query, path: '/other', method: 'POST', headers: { Origin: 'https://example.com' }, extra: 'ignored' }
    expect(await read(request)).toEqual({ status: 'ok', summary })
    expect(engine.calls()).toBe(1)
    expect(authorized).toBe(true)
    expect(method).toBe('GET')
    const url = new URL(target, engine.url)
    expect(url.pathname).toBe('/agent/diagnostics/summary')
    expect([...url.searchParams]).toEqual(Object.entries(query))
  })

  it('不把数组、对象或继承来的值拼进查询串', async () => {
    let target: string | undefined
    const engine = await serve((req, res) => { target = req.url; res.end('{}') })
    const input = Object.assign(Object.create({ accountId: 'inherited' }), {
      sections: ['runs'], runCursorId: { toString: () => 'bad' }, runBefore: null, ledgerAfter: '2026-01-01',
    })
    expect(await engine.read(input)).toEqual({ status: 'ok', summary: {} })
    expect(target).toBe('/agent/diagnostics/summary?ledgerAfter=2026-01-01')
  })

  it('环境代理和全局 Agent 都收不到引擎请求', async () => {
    const proxy = await serve((_req, res) => res.writeHead(502).end())
    const engine = await serve((_req, res) => res.end('{}'))
    vi.stubEnv('HTTP_PROXY', proxy.url)
    vi.stubEnv('NODE_USE_ENV_PROXY', '1')
    // Node 启动时已创建全局 Agent，改环境变量不会让它重新读取代理。
    const original = http.globalAgent
    const options = { keepAlive: false, proxyEnv: { HTTP_PROXY: proxy.url } }
    http.globalAgent = new http.Agent(options)
    try {
      const connect = vi.spyOn(http.globalAgent, 'createConnection')
      expect(await engine.read({})).toEqual({ status: 'ok', summary: {} })
      expect(engine.calls()).toBe(1)
      expect(proxy.calls()).toBe(0)
      expect(connect).not.toHaveBeenCalled()
    } finally {
      http.globalAgent.destroy()
      http.globalAgent = original
    }
  })

  it('允许完整的 404 带非 JSON 正文', async () => {
    const engine = await serve((_req, res) => res.writeHead(404).end('Not found'))
    expect(await engine.read({})).toEqual({ status: 'missing' })
    expect(engine.calls()).toBe(1)
  })

  it.each([200, 404])('收到不完整的 %i 时返回失败', async status => {
    const engine = await serve((_req, res) => res.writeHead(status, { 'Content-Length': '8' }).end('{}'))
    expect(await engine.read({})).toMatchObject({ status: 'failed', reason: expect.any(String) })
  })

  it.each([
    [500, '{}'], [403, '{}'], [201, '{}'], [204, ''], [200, 'invalid'], [200, 'null'], [200, '[]'], [200, '1'],
  ] as const)('拒绝不符合汇总约定的响应 %# (HTTP %i)', async (status, body) => {
    const engine = await serve((_req, res) => res.writeHead(status).end(body))
    expect(await engine.read({})).toMatchObject({ status: 'failed', reason: expect.any(String) })
    expect(engine.calls()).toBe(1)
  })

  it('不跟随重定向，也不把凭据发给目标端口', async () => {
    const other = await serve((_req, res) => res.end('{}'))
    const engine = await serve((_req, res) => res.writeHead(302, { Location: other.url }).end())
    expect(await engine.read({})).toMatchObject({ status: 'failed' })
    expect(engine.calls()).toBe(1)
    expect(other.calls()).toBe(0)
  })

  it('拒绝协议升级并关闭交给客户端的连接', async () => {
    const engine = await serve((_req, res) => {
      res.writeHead(101, { Connection: 'Upgrade', Upgrade: 'test' })
      res.flushHeaders()
    })
    const closed = once(engine.server, 'connection').then(([socket]) => once(socket, 'close'))
    expect(await engine.read({})).toMatchObject({ status: 'failed' })
    await closed
    expect(engine.calls()).toBe(1)
  })

  it('连接被拒时返回失败', async () => {
    const engine = await serve((_req, res) => res.end('{}'))
    await new Promise<void>(resolve => engine.server.close(() => resolve()))
    expect(await engine.read({})).toMatchObject({ status: 'failed', reason: expect.any(String) })
    expect(engine.calls()).toBe(0)
  })

  it('没有就绪的本机 HTTP 地址时，在取凭据之前停止', async () => {
    const getToken = vi.fn(() => { throw new Error('unexpected') })
    expect(await createEngineDiagnostics(null)({})).toMatchObject({ status: 'failed' })
    for (const status of [
      { state: 'starting', url: 'http://127.0.0.1' }, { state: 'ready', url: null },
      { state: 'ready', url: 'https://127.0.0.1' }, { state: 'ready', url: 'http://192.0.2.1' },
      { state: 'ready', url: 'http://127.0.0.1.example.com' }, { state: 'ready', url: 'invalid' },
    ]) {
      const read = createEngineDiagnostics({ getStatus: () => status, getToken })
      expect(await read({})).toMatchObject({ status: 'failed', reason: expect.any(String) })
    }
    expect(getToken).not.toHaveBeenCalled()
  })

  it('取状态或凭据抛错时只返回固定原因', async () => {
    const unavailable = (): never => { throw new Error('details') }
    const ready = backend('http://127.0.0.1')
    for (const source of [{ ...ready, getStatus: unavailable }, { ...ready, getToken: unavailable }]) {
      expect(await createEngineDiagnostics(source)({})).toEqual({ status: 'failed', reason: 'read-failed' })
    }
  })

  it.each([200, 404])('按收到的字节中止超限的 %i，后续仍能读取', async status => {
    const block = Buffer.from('é'.repeat(128 * 1024))
    const engine = await serve((_req, res) => {
      if (engine.calls() > 1) return res.end('{"version":1}')
      res.writeHead(status)
      res.write('{"value":"')
      for (let i = 0; i < 64; i++) res.write(block)
      // 故意不结束响应。客户端必须在超限时就中止。
      res.write('"}')
    })
    expect(await engine.read({})).toEqual({ status: 'failed', reason: 'response-too-large' })
    expect(await engine.read({})).toEqual({ status: 'ok', summary: { version: 1 } })
    expect(engine.calls()).toBe(2)
  })

  it.each(['silent', 'partial'] as const)('总超时覆盖等待响应和读正文的过程（%s）', async mode => {
    const engine = await serve((_req, res) => {
      if (mode === 'partial') res.writeHead(404).write('part')
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const received = once(engine.server, 'request')
    const pending = engine.read({})
    await received
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await pending).toEqual({ status: 'failed', reason: 'timeout' })
    expect(engine.calls()).toBe(1)
  })
})
