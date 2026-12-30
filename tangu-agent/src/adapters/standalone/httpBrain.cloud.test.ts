/**
 * brain.cloud.request —— 账号面的通用出口(forsion_account 两个工具经它读额度 / 用重置卡)。
 * 钉四件:
 *   - 身份由 brain 自己带(字符串令牌或每次现取的函数),调用方拿不到令牌,结果里也没有;
 *   - 路径闸只收规整形态:本云端 /api/ 之下,没有点段 / 空段 / 编码(前面的反代会合并斜杠、解码);/api/auth/ 整段拒(那里能把当前令牌原样换出来);
 *   - 没有云端凭据 → 不发请求,回 401 + not_signed_in(与服务端回的 401 = 令牌失效分得开);
 *   - 永不抛:状态码与 JSON 原样交回,网络断 / 超时 / 中止 → status 0 + error。
 * 负对照(实跑):去掉 /api/auth/ 那条判断 → 「/api/auth/ 整段拒」那条红(假服务器收到了请求)。
 */
import { describe, it, expect, afterEach } from 'vitest'
import http from 'node:http'
import { createHttpBrain } from './httpBrain.js'
import { createMultiBrain } from './multiBrain.js'
import { createProviderRegistry } from '../../llm/providerRegistry.js'
import { AMADEUS_MAX_FILE_BYTES, AmadeusTooLargeError, HumanCalendarConflictError } from '../../seams/cloudBrain.js'
import { bindRunCloudAccount, enterRunContext } from '../../seams/runContext.js'

interface Seen { method: string; url: string; auth: string; body: string }
let srv: http.Server | undefined
const seen: Seen[] = []
let respond: (req: http.IncomingMessage, res: http.ServerResponse) => void = (_req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify({ ok: true }))
}

async function start(): Promise<string> {
  seen.length = 0
  srv = http.createServer((req, res) => {
    let body = ''
    req.on('data', (d) => (body += d))
    req.on('end', () => {
      seen.push({ method: req.method || '', url: req.url || '', auth: String(req.headers.authorization || ''), body })
      respond(req, res)
    })
  })
  await new Promise<void>((r) => srv!.listen(0, '127.0.0.1', () => r()))
  return `http://127.0.0.1:${(srv.address() as any).port}`
}
afterEach(async () => {
  respond = (_req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: true })) }
  if (srv) { srv.closeAllConnections(); await new Promise<void>((r) => srv!.close(() => r())); srv = undefined }
})

describe('brain.cloud.request', () => {
  it('带上 brain 的身份发出去,状态码与 JSON 原样交回;令牌是函数时每次现取;结果里没有令牌', async () => {
    const base = await start()
    let token = 'tok-1'
    const brain = createHttpBrain({ cloudUrl: `${base}/`, token: () => token })
    const a = await brain.cloud!.request({ path: '/api/token-quota/my' })
    expect(a).toEqual({ status: 200, json: { ok: true } })
    token = 'tok-2'
    respond = (_req, res) => { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'no_reset_card' })) }
    const b = await brain.cloud!.request({ path: '/api/token-quota/reset-card/use', method: 'POST', body: { type: 'both' } })
    expect(b).toEqual({ status: 400, json: { error: 'no_reset_card' } })
    expect(seen).toEqual([
      { method: 'GET', url: '/api/token-quota/my', auth: 'Bearer tok-1', body: '' },
      { method: 'POST', url: '/api/token-quota/reset-card/use', auth: 'Bearer tok-2', body: '{"type":"both"}' },
    ])
    expect(JSON.stringify([a, b])).not.toContain('tok-')
  })

  it.each([
    '/api/wellness/agent/summary',
    '/api/market/submit',
    '/api/market/submit?dryRun=1',
    '/api/market/mine/item-1/update',
    '/api/market/mine/item-1/update?dryRun=1',
  ])('POST %s 绑定 run 的云账号，切换后拦请求并丢弃在途响应', async (path) => {
    let token = 'account-A'
    const cloud = createHttpBrain({ cloudUrl: await start(), token: () => token }).cloud!
    enterRunContext('local', 'cloud-account-run')
    bindRunCloudAccount(cloud.accountBinding!())
    const req = { path, method: 'POST' as const }
    expect((await cloud.request(req)).status).toBe(200)
    respond = (_req, res) => { token = 'account-B'; res.end('{"ok":true}') }
    expect(await cloud.request(req)).toEqual({ status: 403, error: 'account_changed' })
    expect(await cloud.request(req)).toEqual({ status: 403, error: 'account_changed' })
    expect(seen).toHaveLength(2)
    expect(seen.map((s) => s.auth)).toEqual(['Bearer account-A', 'Bearer account-A'])
  })

  it('multipart:只给 POST /api/market/submit,到达服务端是 multipart/form-data 带文件字段', async () => {
    const base = await start()
    let ctype = ''
    respond = (req, res) => { ctype = String(req.headers['content-type'] || ''); res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"ok":true}') }
    const cloud = createHttpBrain({ cloudUrl: base, token: 't' }).cloud!
    enterRunContext('local', 'multipart-run')
    bindRunCloudAccount(cloud.accountBinding!())
    const data = new TextEncoder().encode('PK-zip-bytes')
    const r = await cloud.request({ path: '/api/market/submit?dryRun=1', method: 'POST', multipart: { fields: { kind: 'plugin', name: 'Demo' }, file: { field: 'file', name: 'demo.zip', data } } })
    expect(r).toEqual({ status: 200, json: { ok: true } })
    expect(seen).toHaveLength(1)
    expect(seen[0].url).toBe('/api/market/submit?dryRun=1')
    expect(seen[0].auth).toBe('Bearer t')
    expect(ctype).toMatch(/^multipart\/form-data; boundary=/)
    expect(seen[0].body).toContain('name="kind"')
    expect(seen[0].body).toContain('name="file"; filename="demo.zip"')
    expect(seen[0].body).toContain('Content-Type: application/zip')
    expect(seen[0].body).toContain('PK-zip-bytes')
  })

  it('multipart:非 submit 路径 / 非 POST / 与 body 同给 / 超 50MB / 不合法 → 不发请求', async () => {
    const { CLOUD_MULTIPART_MAX_BYTES } = await import('../../seams/cloudBrain.js')
    const cloud = createHttpBrain({ cloudUrl: await start(), token: 't' }).cloud!
    const file = { field: 'file', name: 'x.zip', data: new Uint8Array([1]) }
    expect(await cloud.request({ path: '/api/market/mine/x/update', method: 'POST', multipart: { fields: {}, file } })).toEqual({ status: 0, error: 'multipart_not_allowed' })
    expect(await cloud.request({ path: '/api/market/submit', method: 'PUT', multipart: { fields: {}, file } })).toEqual({ status: 0, error: 'multipart_not_allowed' })
    expect(await cloud.request({ path: '/api/market/submit', method: 'POST', body: {}, multipart: { fields: {}, file } })).toEqual({ status: 0, error: 'body_and_multipart' })
    expect(await cloud.request({ path: '/api/market/submit', method: 'POST', multipart: { fields: {}, file: { ...file, data: new Uint8Array(CLOUD_MULTIPART_MAX_BYTES + 1) } } })).toEqual({ status: 0, error: 'file_too_large' })
    expect(await cloud.request({ path: '/api/market/submit', method: 'POST', multipart: { fields: {}, file: { ...file, data: [1] as any } } })).toEqual({ status: 0, error: 'invalid_multipart' })
    expect(seen).toEqual([])
  })

  it('查询串保留;响应不是 JSON → json 为 null,不抛', async () => {
    const base = await start()
    respond = (_req, res) => { res.writeHead(502, { 'Content-Type': 'text/html' }); res.end('<html>bad gateway</html>') }
    const r = await createHttpBrain({ cloudUrl: base, token: 't' }).cloud!.request({ path: '/api/usage/stats?days=7' })
    expect(r).toEqual({ status: 502, json: null })
    expect(seen[0].url).toBe('/api/usage/stats?days=7')
  })

  it('/api/auth/ 整段拒、/api/ 之外拒、换源拒、需要规整才合法的写法拒 —— 一个请求都不发', async () => {
    const base = await start()
    const brain = createHttpBrain({ cloudUrl: base, token: 't' })
    for (const path of [
      '/api/auth/handoff', '/api/auth/refresh', '/api/auth', '/API/AUTH/me', '/api/Auth/handoff',
      '/api/token-quota/../auth/handoff', '/api/token-quota/%2e%2e/auth/handoff', '/api//auth/handoff/../handoff',
      '/v1/images/generations', '/apix/thing', 'api/token-quota/my', '//evil.example/api/token-quota/my',
      'https://evil.example/api/token-quota/my', '/api/../admin/users',
      '/api/git/credential', '/api/Git/Credential', '/api/github/credential',
    ]) {
      const r = await brain.cloud!.request({ path, method: 'POST', body: {} })
      expect(r, path).toEqual({ status: 0, error: 'path_not_allowed' })
    }
    expect(await brain.cloud!.request({ path: '/api/x', method: 'PATCH' as any })).toEqual({ status: 0, error: 'invalid_method' })
    expect(seen).toEqual([])
  })

  it('不跟重定向:合法路径回 307 指向 /api/auth/refresh → 3xx 原样交回,第二个请求不发', async () => {
    const base = await start()
    respond = (req, res) => {
      if (req.url === '/api/token-quota/my') { res.writeHead(307, { Location: '/api/auth/refresh' }); res.end(); return }
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ token: 'tok-leaked' }))
    }
    const r = await createHttpBrain({ cloudUrl: base, token: 't' }).cloud!.request({ path: '/api/token-quota/my', method: 'POST', body: {} })
    expect(r).toEqual({ status: 307, json: null })
    expect(seen.map((s) => s.url)).toEqual(['/api/token-quota/my'])
  })

  it('没有云端凭据(桌面没登录)→ 不发请求,回 401 + not_signed_in;没配云端地址 → no_cloud_url', async () => {
    const base = await start()
    for (const token of ['', '   ', () => '']) {
      expect(await createHttpBrain({ cloudUrl: base, token }).cloud!.request({ path: '/api/token-quota/my' }))
        .toEqual({ status: 401, json: null, error: 'not_signed_in' })
    }
    expect(seen).toEqual([])
    expect(await createHttpBrain({ cloudUrl: '', token: 't' }).cloud!.request({ path: '/api/token-quota/my' })).toEqual({ status: 0, error: 'no_cloud_url' })
  })

  it('连不上 / 超时 / 调用方中止:status 0 + 原因,不抛', async () => {
    const base = await start()
    const brain = createHttpBrain({ cloudUrl: base, token: 't' })
    respond = () => { /* 不应答 */ }
    expect(await brain.cloud!.request({ path: '/api/token-quota/my', timeoutMs: 1_000 })).toEqual({ status: 0, error: 'timeout' })
    const ac = new AbortController()
    const p = brain.cloud!.request({ path: '/api/token-quota/my', signal: ac.signal })
    setTimeout(() => ac.abort(), 30)
    expect(await p).toEqual({ status: 0, error: 'aborted' })
    const dead = await createHttpBrain({ cloudUrl: 'http://127.0.0.1:1', token: 't' }).cloud!.request({ path: '/api/token-quota/my' })
    expect(dead.status).toBe(0)
    expect(typeof dead.error).toBe('string')
  })
})

describe('brain.amadeus 默认日历(/api/agent/human/CALENDAR.db)', () => {
  const answer = (status: number, json: unknown) => {
    respond = (_req, res) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(json)) }
  }
  const facet = async () => createHttpBrain({ cloudUrl: await start(), token: 't' }).amadeus!

  it('读:ok 带版本与旧位置;missing = 还没有文件', async () => {
    const a = await facet()
    answer(200, { status: 'ok', data: { rows: [] }, version: '3:abc', legacy: 'cloud://v/Calendar.db' })
    expect(await a.readHumanCalendar!()).toEqual({ data: { rows: [] }, version: '3:abc', legacy: 'cloud://v/Calendar.db' })
    expect(seen[0]).toMatchObject({ method: 'GET', url: '/api/agent/human/CALENDAR.db', auth: 'Bearer t' })
    answer(200, { status: 'missing', legacy: null })
    expect(await a.readHumanCalendar!()).toEqual({ data: null, version: null, legacy: null })
  })

  it('旧云端(401/403/404)和坏文件(422)= 用不了;其余失败抛错,不当成没有', async () => {
    const a = await facet()
    for (const status of [401, 403, 404, 422]) {
      answer(status, { error: 'x' })
      expect(await a.readHumanCalendar!()).toBeNull()
    }
    answer(503, { error: 'x' })
    await expect(a.readHumanCalendar!()).rejects.toThrow('503')
  })

  it('写:带 data + version,新建时 version 是 null;409 → 冲突错误;超限不发', async () => {
    const a = await facet()
    answer(200, { ok: true, version: '1:abc' })
    await a.writeHumanCalendar!({ rows: [] }, null)
    expect(seen[0]).toMatchObject({ method: 'PUT', url: '/api/agent/human/CALENDAR.db' })
    expect(JSON.parse(seen[0].body)).toEqual({ data: { rows: [] }, version: null })
    answer(409, { error: 'HUMAN_CONFLICT' })
    await expect(a.writeHumanCalendar!({ rows: [] }, '1:abc')).rejects.toBeInstanceOf(HumanCalendarConflictError)
    answer(500, { error: 'HUMAN_FAILED' })
    await expect(a.writeHumanCalendar!({ rows: [] }, '1:abc')).rejects.toThrow('500')
    const sent = seen.length
    await expect(a.writeHumanCalendar!({ pad: 'x'.repeat(AMADEUS_MAX_FILE_BYTES) }, null)).rejects.toBeInstanceOf(AmadeusTooLargeError)
    expect(seen).toHaveLength(sent)
  })
})

describe('brain.amadeus.viewPublishes', () => {
  it('asks by view id; without an account or the feature the answer is null, and what is not known throws', async () => {
    const base = await start()
    let token = 'tok'
    // The way the engine builds it: the brain of the account wrapped by the one with the local providers.
    const { amadeus } = createMultiBrain(createHttpBrain({ cloudUrl: base, token: () => token }), createProviderRegistry([]))
    const reply = (status: number, body: unknown) => { respond = (_q, res) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)) } }
    reply(200, { publishes: [{ path: 'Amadeus/x/T.db', viewId: 'v 1', kind: 'form' }] })
    expect(await amadeus!.viewPublishes!('v 1')).toMatchObject([{ path: 'Amadeus/x/T.db', viewId: 'v 1' }])
    expect(seen).toMatchObject([{ method: 'GET', url: '/api/amadeus/view-publishes?viewId=v%201', auth: 'Bearer tok' }])
    reply(404, {}); expect(await amadeus!.viewPublishes!('v')).toBeNull()
    for (const status of [401, 503]) { reply(status, {}); await expect(amadeus!.viewPublishes!('v')).rejects.toThrow() }
    reply(200, { ok: true }); await expect(amadeus!.viewPublishes!('v')).rejects.toThrow()
    const n = seen.length; token = ''
    expect(await amadeus!.viewPublishes!('v')).toBeNull(); expect(seen).toHaveLength(n)
  })
})
