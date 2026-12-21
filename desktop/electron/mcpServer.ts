/**
 * Forsion Desktop MCP 端点(HTTP transport,本地聚合器)。
 *
 * 两类消费者、两把钥匙(08-24 引擎原生路 P1):
 *   - **外部 agent**(Claude Code 等)经 `claude mcp add --transport http` 连上 —— 凭 `localSecret`,
 *     仅设置「高级」开关开启时被接受;发现文件 forsion-mcp.json 也只在开启时存在、关闭即删。
 *     开关守的是「外部 agent 的知情启用」这个同意语义(同用户进程本就拿得到引擎 token,这不是安全边界)。
 *   - **Tangu 引擎**(transcribe_audio 桥)—— 凭 `bridgeSecret`(每次启动随机生成),常年被接受;
 *     发现文件 desktop-bridge.json 每次启动重写。服务器因此**常驻**(App 启动即起,不随开关起停)。
 *
 * 住在 Electron 主进程:既能代理引擎 HTTP(inbox),又能直达主进程能力(ASR;后续日历/笔记)。
 * 这是引擎够不着的那些「Forsion Desktop 能力」的唯一聚合层。
 * 安全基线:绑 127.0.0.1 + Bearer 守门 + DNS-rebinding 保护;两份发现文件都 0600。
 *
 * ponytail: 工具 = inbox_send + transcribe_audio,无状态每请求一套 server+transport。日历/笔记/Space 按需加。
 */
import { createServer as createHttpServer, type IncomingMessage, type Server } from 'node:http'
import { randomUUID } from 'node:crypto'
import { writeFileSync, mkdirSync, chmodSync, rmSync, readFileSync, renameSync } from 'node:fs'
import { join, dirname, isAbsolute } from 'node:path'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { type CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { createSerialQueue } from './configWrite'

const DEFAULT_PORT = 3591
const HOST = '127.0.0.1'
// Native Creo calls can wait for a user approval card. Keep the MCP request
// short enough to avoid the transport's 60s request timeout, while preserving
// the old synchronous response for fast read/execute paths and tests.
// Leave room for the MCP transport round trip so callers observe the ack
// within the 750ms confirmation budget.
const CREO_JOB_ACK_MS = 600

export interface EngineAccess {
  /** 引擎就绪时 http://127.0.0.1:<port>,否则 null(App 未起/后端崩) */
  url: string | null
  /** 引擎 authMiddleware 认的本机引擎令牌(TANGU_LOCAL_TOKEN,= 渲染端用的那个;与 forsion_token 分离,契约 C2) */
  token: string
}

export interface McpDeps {
  /** 取当前引擎地址+本机令牌,每次调用现取(引擎端口是动态探测的,重启会换) */
  getEngine: () => EngineAccess
  /** 外部 agent 那一跳的守门密钥:桌面本地密钥,稳定、不随云登录轮换。仅 externalEnabled() 时被接受。 */
  localSecret: string
  /** 引擎桥那一跳的密钥:每次桌面启动随机生成(限制陈旧凭据寿命),写 desktop-bridge.json,常年被接受。 */
  bridgeSecret: string
  /** 外部 agent 面是否开启(设置「高级」开关);桥面不受它管。 */
  externalEnabled: () => boolean
  /** 主进程 ASR 的路径面(main.ts runTranscribe 包装)。缺席时 transcribe_audio 回错误。 */
  transcribeFile?: (
    path: string,
    req: { timestamps?: boolean; language?: string },
  ) => Promise<string | { text: string; segments?: Array<{ start: number; end: number; text: string }> }>
  /** ~/.forsion 目录(落发现文件) */
  homeDir: string
  log?: (msg: string) => void
}

const ok = (text: string): CallToolResult => ({ content: [{ type: 'text', text }] })
const err = (text: string): CallToolResult => ({ content: [{ type: 'text', text }], isError: true })

type CreoJobRecord = {
  jobId: string
  engineJobId?: string
  state: 'queued' | 'running' | 'succeeded' | 'failed'
  result?: Record<string, unknown>
  error?: string
  idempotencyKey?: string
  updatedAt: string
}

type CreoJobStore = {
  byJobId: Map<string, CreoJobRecord>
  byIdempotency: Map<string, CreoJobRecord>
  pending: Map<string, Promise<void>>
  save: () => void
}

function createCreoJobStore(homeDir: string): CreoJobStore {
  const byJobId = new Map<string, CreoJobRecord>()
  const byIdempotency = new Map<string, CreoJobRecord>()
  const file = join(homeDir, 'creo-mcp-jobs.json')
  try {
    const rows = JSON.parse(readFileSync(file, 'utf8'))
    if (Array.isArray(rows)) for (const row of rows) {
      if (row && typeof row.jobId === 'string' && ['queued', 'running', 'succeeded', 'failed'].includes(row.state)) {
        byJobId.set(row.jobId, row as CreoJobRecord)
        if (typeof row.idempotencyKey === 'string' && row.idempotencyKey) byIdempotency.set(row.idempotencyKey, row as CreoJobRecord)
      }
    }
  } catch { /* missing or damaged cache does not block the MCP bridge */ }
  return {
    byJobId,
    byIdempotency,
    pending: new Map(),
    save() {
      try {
        mkdirSync(homeDir, { recursive: true })
        const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
        writeFileSync(tmp, JSON.stringify([...byJobId.values()].slice(-100), null, 2), { mode: 0o600 })
        renameSync(tmp, file)
        chmodSync(file, 0o600)
      } catch { /* the engine result remains available in this process */ }
    },
  }
}

const parseStructured = (value: unknown): unknown => {
  if (typeof value !== 'string') return value
  try { return JSON.parse(value) } catch { return value }
}

type RawPluginResult = { data: unknown; isError: boolean; message: string }

async function callPluginRaw(deps: McpDeps, name: string, args: Record<string, unknown> = {}, signal?: AbortSignal): Promise<RawPluginResult> {
  if (!deps.externalEnabled()) return { data: null, isError: true, message: 'External Desktop MCP tools are disabled' }
  const { url, token } = deps.getEngine()
  if (!url) return { data: null, isError: true, message: 'Forsion engine not ready' }
  try {
    const response = await fetch(`${url}/agent/plugins/external-tools/call`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, arguments: args }),
      signal,
    })
    const value = await response.json() as { result?: unknown; isError?: boolean; detail?: string }
    if (!response.ok) return { data: null, isError: true, message: String(value.detail || `Plugin request failed: ${response.status}`) }
    const data = parseStructured(value.result)
    return { data, isError: value.isError === true, message: typeof data === 'string' ? data : JSON.stringify(data) }
  } catch (e) {
    return { data: null, isError: true, message: (e as Error).message }
  }
}

function structured(data: unknown, isError = false): CallToolResult {
  const text = typeof data === 'string' ? data : JSON.stringify(data)
  return { content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}), ...(data && typeof data === 'object' && !Array.isArray(data) ? { structuredContent: data as Record<string, unknown> } : {}) }
}

function publicCreoJob(record: CreoJobRecord): Record<string, unknown> {
  return {
    ...(record.result || {}),
    jobId: record.jobId,
    state: record.state,
    ...(record.error ? { error: record.error } : {}),
  }
}

function setCreoJob(store: CreoJobStore, record: CreoJobRecord): void {
  store.byJobId.set(record.jobId, record)
  if (record.idempotencyKey) store.byIdempotency.set(record.idempotencyKey, record)
  store.save()
}

function updateCreoJobFromPlugin(store: CreoJobStore, record: CreoJobRecord, out: RawPluginResult): void {
  if (out.isError) {
    record.state = 'failed'
    record.error = out.message
    record.result = { state: 'failed', error: out.message, errorCode: 'CREO_JOB_FAILED' }
    setCreoJob(store, record)
    return
  }
  const result = (out.data && typeof out.data === 'object' ? out.data : { result: out.data }) as Record<string, unknown>
  const engineJobId = typeof result.jobId === 'string' ? result.jobId : ''
  if (!engineJobId) {
    record.state = 'failed'
    record.error = 'Creo returned no jobId'
    record.result = { ...result, state: 'failed', error: record.error, errorCode: 'CREO_JOB_ID_MISSING' }
    setCreoJob(store, record)
    return
  }
  record.engineJobId = engineJobId
  const state = result.state === 'queued' || result.state === 'running' || result.state === 'failed' ? result.state : 'succeeded'
  record.state = state === 'failed' || typeof result.error === 'string' ? 'failed' : state
  record.error = typeof result.error === 'string' ? result.error : undefined
  record.result = result
  setCreoJob(store, record)
}

function startCreoNativeJob(
  deps: McpDeps,
  store: CreoJobStore,
  nativeArgs: Record<string, unknown>,
  idempotencyKey: string,
  signal?: AbortSignal,
): { record: CreoJobRecord; work: Promise<void> } {
  const record: CreoJobRecord = {
    jobId: randomUUID(),
    state: 'queued',
    ...(idempotencyKey ? { idempotencyKey } : {}),
    updatedAt: new Date().toISOString(),
  }
  setCreoJob(store, record)
  const work = callPluginRaw(deps, 'creo_native', nativeArgs, signal)
    .then((out) => updateCreoJobFromPlugin(store, record, out))
    .catch((error: unknown) => updateCreoJobFromPlugin(store, record, {
      data: null,
      isError: true,
      message: error instanceof Error ? error.message : String(error),
    }))
  store.pending.set(record.jobId, work)
  void work.finally(() => store.pending.delete(record.jobId)).catch(() => {})
  return { record, work }
}

async function callCreoTool(deps: McpDeps, store: CreoJobStore, name: string, args: Record<string, unknown> = {}, signal?: AbortSignal): Promise<CallToolResult> {
  if (name === 'creo_drawing_job') {
    const key = typeof args.idempotencyKey === 'string' ? args.idempotencyKey.trim() : ''
    if (key) {
      const prior = store.byIdempotency.get(key)
      if (prior) return structured(publicCreoJob(prior), prior.state === 'failed')
    }
    const nativeArgs = { ...args }
    delete nativeArgs.idempotencyKey
    const { record, work } = startCreoNativeJob(deps, store, nativeArgs, key, signal)
    const settled = await Promise.race([
      work.then(() => true),
      new Promise<false>((resolve) => setTimeout(() => resolve(false), CREO_JOB_ACK_MS)),
    ])
    if (!settled) return structured(publicCreoJob(record))
    // Fast calls keep the engine's job id for backwards compatibility. Once a
    // queued response has been returned, the wrapper id remains stable and the
    // engine id is kept internally for subsequent creo_result polling.
    if (record.state !== 'failed' && record.engineJobId && record.jobId !== record.engineJobId) {
      store.byJobId.delete(record.jobId)
      record.jobId = record.engineJobId
      setCreoJob(store, record)
    }
    return structured(publicCreoJob(record), record.state === 'failed')
  }
  if (name === 'creo_result') {
    const jobId = String(args.jobId || '')
    const cached = store.byJobId.get(jobId)
    if (cached && (cached.state === 'succeeded' || cached.state === 'failed')) {
      return structured(publicCreoJob(cached), cached.state === 'failed')
    }
    if (cached && (cached.state === 'queued' || cached.state === 'running')) {
      const refreshed = cached.engineJobId
        ? await callPluginRaw(deps, 'creo_result', { jobId: cached.engineJobId }, signal)
        : null
      if (refreshed && !refreshed.isError && refreshed.data && typeof refreshed.data === 'object') {
        const result = refreshed.data as Record<string, unknown>
        const state = result.state === 'queued' || result.state === 'running' || result.state === 'failed' ? result.state : 'succeeded'
        const updated: CreoJobRecord = { ...cached, result, state, ...(typeof result.error === 'string' ? { error: result.error } : {}), updatedAt: new Date().toISOString() }
        setCreoJob(store, updated)
        return structured(publicCreoJob(updated), state === 'failed')
      }
    }
    if (cached && !cached.engineJobId && !store.pending.has(cached.jobId)) {
      cached.state = 'failed'
      cached.error = 'Creo job was interrupted before the engine job id was received'
      cached.result = { state: 'failed', error: cached.error, errorCode: 'CREO_JOB_INTERRUPTED' }
      setCreoJob(store, cached)
    }
    if (cached) return structured(publicCreoJob(cached), cached.state === 'failed')
  }
  const out = await callPluginRaw(deps, name, args)
  return structured(out.isError ? { error: out.message, errorCode: 'CREO_TOOL_FAILED' } : out.data, out.isError)
}

/** inbox_send 的实体:代理引擎 POST /agent/inbox。导出供单测直打(不经 MCP transport 仪式)。 */
export async function callInboxSend(
  deps: McpDeps,
  args: { title?: unknown; body?: unknown },
): Promise<CallToolResult> {
  const { url, token } = deps.getEngine()
  if (!url) return err('Forsion engine not ready — is the desktop app running?')
  const title = String(args.title ?? '').trim()
  if (!title) return err('title is required')
  const body = String(args.body ?? '')
  try {
    const r = await fetch(`${url}/agent/inbox`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ title, body, sender_id: 'mcp' }),
    })
    const j = (await r.json().catch(() => ({}))) as { id?: string; detail?: string }
    if (!r.ok) return err(`inbox POST ${r.status}: ${j.detail ?? r.statusText}`)
    return ok(`Sent to inbox (id=${j.id ?? '?'})`)
  } catch (e) {
    return err(`inbox request failed: ${(e as Error).message}`)
  }
}

/** transcribe_audio 的实体:主进程按路径读盘 + 跑桌面 ASR 链路。导出供单测直打(不经 MCP transport 仪式)。 */
const AUDIO_EXT = /\.(wav|mp3|m4a|aac|ogg|opus|flac|webm)$/i
export async function callTranscribeAudio(
  deps: McpDeps,
  args: { path?: unknown; timestamps?: unknown; language?: unknown },
): Promise<CallToolResult> {
  if (!deps.transcribeFile) return err('ASR not available in this desktop build')
  const p = String(args.path ?? '').trim()
  if (!p || !isAbsolute(p)) return err('path must be an absolute local file path')
  if (!AUDIO_EXT.test(p)) return err('unsupported file type — expected an audio file (wav/mp3/m4a/aac/ogg/opus/flac/webm)')
  try {
    const r = await deps.transcribeFile(p, {
      timestamps: args.timestamps === true,
      language: args.language ? String(args.language) : undefined,
    })
    const out = typeof r === 'string' ? { text: r } : { text: r.text, ...(r.segments?.length ? { segments: r.segments } : {}) }
    return ok(JSON.stringify(out))
  } catch (e) {
    return err(`transcribe failed: ${(e as Error).message}`)
  }
}

/** Plugin opt-in definitions and native approval remain owned by the engine. */
export async function callPluginTool(deps: McpDeps, name?: string, args?: Record<string,unknown>): Promise<CallToolResult> {
  if(!deps.externalEnabled())return err('External Desktop MCP tools are disabled');
  const {url,token}=deps.getEngine();if(!url)return err('Forsion engine not ready');
  try {
    const response=await fetch(`${url}/agent/plugins/external-tools${name?'/call':''}`,{method:name?'POST':'GET',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},...(name?{body:JSON.stringify({name,arguments:args||{}})}:{})});
    const value=await response.json() as any;
    if(!response.ok)return err(value.detail||`Plugin request failed: ${response.status}`);
    return value.isError?err(String(value.result)):ok(name?String(value.result):JSON.stringify(value));
  }catch(e){return err((e as Error).message);}
}

function buildServer(deps: McpDeps, creoStore: CreoJobStore, requestSignal?: AbortSignal): McpServer {
  const server = new McpServer({ name: 'forsion-desktop', version: '0.1.0' })
  server.registerTool(
    'inbox_send',
    {
      description:
        'Send a message to the Forsion Desktop inbox (shows up in the running app). Use for notifications, reminders, or handoff notes to the user.',
      inputSchema: {
        title: z.string().max(200).describe('Message title. Required.'),
        body: z.string().max(4000).optional().describe('Optional message body.'),
      },
    },
    async (args) => callInboxSend(deps, args),
  )
  server.registerTool(
    'transcribe_audio',
    {
      description:
        'Transcribe a local audio file via the desktop speech-recognition pipeline (local offline model or the ASR provider configured in desktop settings). Returns JSON {text, segments?}.',
      inputSchema: {
        path: z.string().describe('Absolute path to a local audio file (wav/mp3/m4a/aac/ogg/opus/flac/webm).'),
        timestamps: z.boolean().optional().describe('Also return timed segments [{start,end,text}].'),
        language: z.string().optional().describe('Optional language hint, e.g. "zh".'),
      },
    },
    async (args) => callTranscribeAudio(deps, args),
  )
  server.registerTool('plugin_tools',{description:'List tools explicitly exposed by enabled Forsion plugins. Use their returned schemas with plugin_call.',inputSchema:{}},()=>callPluginTool(deps));
  server.registerTool('plugin_call',{description:'Call an opt-in Forsion plugin tool. Writes wait for a native desktop approval; no filesystem or shell tools are implicitly exposed.',inputSchema:{name:z.string().max(150),arguments:z.record(z.string(),z.unknown()).optional()}},args=>callPluginTool(deps,args.name,args.arguments));
  const creoPath = z.string().min(1).refine(isAbsolute, 'path must be an absolute local file path').describe('Absolute local path to the Creo PRT or ASM file.')
  const creoWrite = {
    path: creoPath,
    flangeViews: z.enum(['main', 'main-left']).optional(),
    coneHalfAngle: z.number().optional(),
    profile: z.enum(['linked']).optional(),
    allowance: z.union([z.literal(5), z.literal(6)]).optional(),
    length: z.number().optional(),
    radius: z.number().optional(),
    wall: z.number().optional(),
    angle: z.number().optional(),
    od: z.number().optional(),
    format: z.string().optional(),
    idempotencyKey: z.string().max(200).optional().describe('Stable caller key used to avoid duplicate drawing jobs.'),
  }
  server.registerTool('creo_space_status',{description:'Read Creo Space readiness. Does not open a model or check out a license.',inputSchema:{}},()=>callCreoTool(deps,creoStore,'creo_space_status',{},requestSignal));
  server.registerTool('creo_status',{description:'Read local Creo and SDK installation status.',inputSchema:{}},()=>callCreoTool(deps,creoStore,'creo_status',{},requestSignal));
  server.registerTool('creo_inspect',{description:'Inspect an unfamiliar local Creo PRT or ASM and return a geometry-based drawing strategy. Does not create a drawing.',inputSchema:{path:creoPath}},args=>callCreoTool(deps,creoStore,'creo_inspect',args,requestSignal));
  server.registerTool('creo_drawing_job',{description:'Create one native Creo drawing job from an absolute PRT or ASM path. Returns a stable jobId, structured checks, files and audit fields. Use creo_result to query a completed job.',inputSchema:creoWrite},args=>callCreoTool(deps,creoStore,'creo_drawing_job',args,requestSignal));
  server.registerTool('creo_result',{description:'Read a Creo drawing result by jobId. Use this after a timeout or MCP reconnect instead of repeating a write.',inputSchema:{jobId:z.string().min(1)}},args=>callCreoTool(deps,creoStore,'creo_result',args,requestSignal));
  server.registerTool('creo_history',{description:'List recent Creo drawing jobs and paths.',inputSchema:{}},()=>callCreoTool(deps,creoStore,'creo_history',{},requestSignal));
  server.registerTool('creo_preview',{description:'Generate a parametric Creo preview. This is not a native DRW.',inputSchema:{kind:z.enum(['bend','straight','flange','assembly']),od:z.number().optional(),id:z.number().optional(),radius:z.number().optional(),angle:z.number().optional(),length:z.number().optional(),holes:z.number().int().optional(),locale:z.enum(['zh','en']).optional()}},args=>callCreoTool(deps,creoStore,'creo_preview',args,requestSignal));
  server.registerTool('creo_bend',{description:'Read or update the shared elbow draft in Creo Space.',inputSchema:{radius:z.number().optional(),od:z.number().optional(),wall:z.number().optional(),angle:z.number().optional()}},args=>callCreoTool(deps,creoStore,'creo_bend',args,requestSignal));
  return server
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  for await (const c of req) chunks.push(c as Buffer)
  const raw = Buffer.concat(chunks).toString('utf8')
  return raw ? JSON.parse(raw) : undefined
}

/** 直接拿真服务器绑定,绑不上就顺延(共试 tries 个口)。不先开临时服务器探测:探测放掉端口到真绑定之间会被别的进程抢走,
 *  而没挂 'error' 的 listen 撞上 EADDRINUSE = 主进程未捕获异常 + promise 永不落定(await 它的 config:set 跟着挂死)。
 *  任何绑定错误都顺延(同原探测):Windows 上 Hyper-V/WSL 保留端口段报的是 EACCES 而不是 EADDRINUSE。 */
async function listenFrom(server: Server, first: number, tries: number): Promise<number> {
  for (let port = first; ; port++) {
    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (e: Error) => { server.off('listening', onListening); reject(e) }
        const onListening = () => { server.off('error', onError); resolve() }
        server.once('error', onError).once('listening', onListening).listen(port, HOST)
      })
      // 实际绑上的口:first = 0(系统随机分,文件夹 Unit 用)时 port 还是 0,要从 address() 取
      const bound = server.address()
      return bound && typeof bound === 'object' ? bound.port : port
    } catch (e) {
      if (port >= first + tries - 1) throw e
    }
  }
}

function writeEndpointFile(f: string, endpoint: string, secret: string, log: (m: string) => void): void {
  try {
    mkdirSync(dirname(f), { recursive: true })
    writeFileSync(f, JSON.stringify({ url: endpoint, token: secret }, null, 2), 'utf8')
    chmodSync(f, 0o600)
  } catch (e) {
    log(`[mcp] publish endpoint failed: ${(e as Error).message}`)
  }
}

/** 外部 agent 的发现文件(forsion-mcp.json):仅开关开启时存在 —— 开=发布,关=删除(见文件头「同意语义」)。 */
export function publishExternalEndpoint(homeDir: string, endpoint: string, secret: string, log: (m: string) => void = () => {}): void {
  writeEndpointFile(join(homeDir, 'forsion-mcp.json'), endpoint, secret, log)
  log(`[mcp] claude mcp add --transport http forsion ${endpoint} --header "Authorization: Bearer ${secret}"`)
}
export function unpublishExternalEndpoint(homeDir: string, log: (m: string) => void = () => {}): void {
  try {
    rmSync(join(homeDir, 'forsion-mcp.json'), { force: true })
  } catch (e) {
    log(`[mcp] unpublish endpoint failed: ${(e as Error).message}`)
  }
}

export async function startForsionMcp(
  deps: McpDeps,
  { port: firstPort = DEFAULT_PORT, tries = 20 } = {},
): Promise<{ url: string; port: number; close: () => void }> {
  const log = deps.log ?? (() => {})
  const creoStore = createCreoJobStore(deps.homeDir)
  let allowedHosts: string[] = [] // 绑定成功后按实际端口填(请求只可能在那之后到)

  const httpServer = createHttpServer(async (req, res) => {
    try {
      if (!(req.url ?? '').startsWith('/mcp')) {
        res.writeHead(404).end('Not found')
        return
      }
      // 守门(双钥,见文件头):引擎桥密钥常年有效;外部 localSecret 仅开关开启时被接受。
      const auth = req.headers.authorization
      const authorized =
        auth === `Bearer ${deps.bridgeSecret}` || (deps.externalEnabled() && auth === `Bearer ${deps.localSecret}`)
      if (!authorized) {
        res.writeHead(401, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'unauthorized' }))
        return
      }
      if (req.method !== 'POST') {
        res.writeHead(405).end('Method not allowed')
        return
      }
      const body = await readBody(req)
      const requestAbort = new AbortController()
      req.once('aborted', () => requestAbort.abort())
      // 无状态:每请求一套 server+transport(避免并发客户端的 request-id 撞车)。
      const server = buildServer(deps, creoStore, requestAbort.signal)
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableDnsRebindingProtection: true,
        allowedHosts,
      })
      res.on('close', () => {
        if (!res.writableFinished) requestAbort.abort()
        void transport.close()
        void server.close()
      })
      await server.connect(transport)
      await transport.handleRequest(req, res, body)
    } catch (e) {
      log(`[mcp] request error: ${(e as Error).message}`)
      if (!res.headersSent) res.writeHead(500).end('Internal error')
    }
  })

  const port = await listenFrom(httpServer, firstPort, tries)
  httpServer.on('error', (e) => log(`[mcp] server error: ${e.message}`)) // 绑定后的错误(如 accept 报 EMFILE)无监听 = 主进程崩
  allowedHosts = [`${HOST}:${port}`, `localhost:${port}`]
  const endpoint = `http://${HOST}:${port}/mcp`
  // 引擎桥的发现文件:常驻、每次启动重写(端口/密钥都会变);外部面的 forsion-mcp.json 由 createMcpLifecycle 按开关发布/删除。
  writeEndpointFile(join(deps.homeDir, 'desktop-bridge.json'), endpoint, deps.bridgeSecret, log)
  log(`[mcp] Forsion Desktop MCP on ${endpoint}`)
  return { url: endpoint, port, close: () => httpServer.close() }
}

type McpHandle = Awaited<ReturnType<typeof startForsionMcp>>

/** main.ts applyForsionMcp 的实体:服务常驻、只起一次;开关只管外部面(forsion-mcp.json + 守门)。
 *  所有 apply 串行 —— 启动期再来一次开关(启动那次 × config:set)不会起第二个服务、漏一个句柄;启动失败不缓存,
 *  下一次 apply 重试。按调用顺序,**被更新的请求取代的那次直接跳过**(不发布、不启动,交给最新那次)→ 最终态 = 最后一次请求,
 *  中途也不会先发布再撤销。enabled 可传「在队列里现读配置」的函数(启动那次):读配置慢于用户切开关时,读到的旧值作废。
 *  守门读的开关在 apply(boolean) 当下就改(关 = 立刻拒外部密钥);撤销发现文件不等服务起来(起不来也得撤)。 */
export function createMcpLifecycle(o: {
  start: (externalEnabled: () => boolean) => Promise<McpHandle>
  homeDir: () => string
  localSecret: () => string
  log?: (m: string) => void
}): { apply: (enabled: boolean | (() => Promise<boolean>)) => Promise<void>; externalUrl: () => string | null } {
  const queue = createSerialQueue()
  let handle: McpHandle | null = null
  let externalOn = false
  let latest = 0
  return {
    apply(enabled) {
      const me = ++latest
      if (typeof enabled === 'boolean') externalOn = enabled
      return queue(async () => {
        if (me !== latest) return
        const on = typeof enabled === 'boolean' ? enabled : await enabled()
        if (me !== latest) return // 读配置期间用户又切了开关
        externalOn = on
        if (!on) unpublishExternalEndpoint(o.homeDir(), o.log)
        const h = (handle ??= await o.start(() => externalOn))
        if (on && me === latest) publishExternalEndpoint(o.homeDir(), h.url, o.localSecret(), o.log)
      })
    },
    /** 外部面开着且服务已起 → 端点;启动中 / 关着 → null(设置页据此才显示连接信息) */
    externalUrl: () => (externalOn && handle ? handle.url : null),
  }
}
