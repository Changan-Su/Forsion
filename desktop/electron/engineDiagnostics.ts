import { Agent, get, type IncomingMessage } from 'node:http'

const QUERY_KEYS = [
  'sections', 'sessionsSince', 'runsSince', 'until', 'runCursorAt', 'runCursorId',
  'runBefore', 'ledgerAfter', 'ledgerBefore', 'museUsageAfter', 'accountId',
] as const
type Request = Partial<Record<typeof QUERY_KEYS[number], string>>
type Result =
  | { status: 'ok'; summary: Record<string, unknown> }
  | { status: 'missing' }
  | { status: 'failed'; reason: string }
export type EngineDiagnostics = (request: Request) => Promise<Result>

interface Backend {
  getStatus(): { state: string; url: string | null }
  getToken(): string
}

// 与引擎的回环地址一致。URL 会把 IPv4 映射地址规范成十六进制。
const LOOPBACK = new Set(['127.0.0.1', '[::1]', '[::ffff:7f00:1]'])
// 全局 Agent 可能读取环境代理。本机令牌只能经独立的直连送到引擎。
const direct = new Agent({ keepAlive: false })
// 引擎默认汇总七天的会话和运行事件，行数不限。给多日明细留 16 MiB，限制主进程拼接和解析的内存开销。
const MAX_BYTES = 16 * 1024 * 1024
const TIMEOUT_MS = 10_000

const failed = (reason: string): Result => ({ status: 'failed', reason })

async function readResponse(response: IncomingMessage): Promise<Result> {
  if (response.statusCode !== 200 && response.statusCode !== 404) return failed('http-error')
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of response) {
    bytes += chunk.length
    if (bytes > MAX_BYTES) return failed('response-too-large')
    if (response.statusCode === 200) chunks.push(chunk)
  }
  if (!response.complete) return failed('incomplete-response')
  if (response.statusCode === 404) return { status: 'missing' }
  const summary = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)))
  if (!summary || typeof summary !== 'object' || Array.isArray(summary)) return failed('invalid-summary')
  return { status: 'ok', summary }
}

export function createEngineDiagnostics(backend: Backend | null): EngineDiagnostics {
  return async (request) => {
    try {
      const status = backend?.getStatus()
      if (!backend || status?.state !== 'ready' || !status.url) return failed('engine-not-ready')
      const url = new URL('/agent/diagnostics/summary', status.url)
      if (url.protocol !== 'http:' || !LOOPBACK.has(url.hostname) || url.username || url.password) return failed('invalid-endpoint')
      for (const key of QUERY_KEYS) {
        if (!Object.hasOwn(request, key)) continue
        const value = request[key]
        if (typeof value === 'string') url.searchParams.set(key, value)
      }
      const token = backend.getToken()
      if (!token) return failed('engine-not-ready')

      return await new Promise<Result>(resolve => {
        const req = get(url, { agent: direct, headers: { Authorization: `Bearer ${token}` } })
        // 总时限覆盖整个响应，不因收到部分正文而续期。
        const timer = setTimeout(() => finish(failed('timeout')), TIMEOUT_MS)
        function finish(result: Result) {
          clearTimeout(timer)
          resolve(result)
          if (result.status === 'failed') req.destroy()
        }
        const onError = () => finish(failed('read-failed'))
        req.on('error', onError)
        req.once('upgrade', (_res, socket) => {
          socket.destroy()
          finish(failed('unexpected-upgrade'))
        })
        req.once('response', response => {
          void readResponse(response).then(finish, onError)
        })
      })
    } catch {
      return failed('read-failed')
    }
  }
}
