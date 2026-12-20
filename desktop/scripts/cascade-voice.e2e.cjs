/**
 * 语音通话「主模型语音」桌面整链 e2e:真 Electron × 真 Mini 通话卡 × 真主进程听写(asr:streamStart)× 假麦克风 × 假云端听写 × 可编剧的假引擎。
 *
 * 假云端听写照百炼 server_vad 的样子:按电平判开口(speech_started + 部分转写)/ 说完(committed + completed),
 * 第 k 段说完回剧本里第 k 句的转写(say 合成的话不靠识别)。假引擎记下 run / steer / abort / 合成请求,按剧本推 token。
 *
 * 覆盖:
 *   C1 通话卡开在主模型模式:分段行在、实时操控那行收起、状态带模型名
 *   C2 第一句 → POST /agent/runs:带 ephemeral_hint(原文)、不带 user_message_id;回复逐句合成、放出来,「正在念的那句」显示
 *   C3 放音中开口 → 当场停放音;改口 → steer + expedite;引擎读到插话(turn_boundary)前的旧话不念,之后的念
 *   C4 交任务 → 工具跑满 1.5 s 念进度句、状态「正在做」;要审批 → 状态「等你确认」、念审批句
 *   C5 整句停止词 → abort 这一轮,念「好，停了」
 *   C6 主窗打字照常发出(不进电话),这边发现那一轮并念;那一轮在收尾时插话(steer 409)→ 等它结束作新一轮发出,不丢
 *   C7 通话中切到实时语音再切回:换连接、计时不断、选择记进 config.json(tts.callMode)
 *   C8 挂断:听写连接关掉,Mini 关窗;在跑的 run 不停
 *   C9 主窗对话里有:说的话、念的回复、插的话(引擎落库的样子由假引擎照搬:POST 插用户行、turn_boundary 插插话行)
 * 要 macOS(say 合成假麦克风)。需先 npm run build。用法:npm run e2e:cascadevoice   截图落在输出目录。
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const http = require('http')
const { spawn } = require('child_process')
const { chromium } = require('playwright-core')
const { WebSocketServer } = require('ws')
const { MAC_FLAGS } = require('./lib/launch-electron.cjs')
const { startStubEngine, HANDLED } = require('./lib/stub-engine.cjs')
const { synthMic, fakeMicSwitches } = require('./lib/voice-fixture.cjs')

const ROOT = path.join(__dirname, '..')
const results = []
const check = (name, ok, detail) => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  | ' + detail : ''}`) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(fn, ms, every = 200) {
  const end = Date.now() + ms
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) return null; await sleep(every) }
}

const HINT = /export const CASCADE_VOICE_HINT = `([^`]+)`/.exec(fs.readFileSync(path.join(ROOT, 'frontend/src/services/voiceCascadeHint.ts'), 'utf8'))?.[1]
const RT_MODEL = 'bailian/qwen3.8-omni-flash-realtime'
// 假麦克风从通话接通开始放。第 2 句落在第一轮回复放音中途(= 插话);第 4 句「停」落在第 3 句那轮等审批时;
// 第 5 句落在主窗打字起的那一轮收尾时。
const LINES = ['你好', '等一下，用英文说', '帮我整理一下桌面', '停', '再查一下明天的天气']
// 假麦克风只放一句、循环用不着:证明麦克风帧真经主进程送到了听写;转写由 asr.say 点播
const MIC_LINES = ['你好']
const MIC_GAPS = [1.0, 60.0]

/** 24 kHz 单声道 16-bit WAV 的正弦音:假合成结果,每句 1 秒。 */
function toneWav(sec = 1) {
  const rate = 24000, n = Math.round(rate * sec), h = Buffer.alloc(44), d = Buffer.alloc(n * 2)
  for (let i = 0; i < n; i++) d.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 8000), i * 2)
  h.write('RIFF', 0); h.writeUInt32LE(36 + d.length, 4); h.write('WAVE', 8); h.write('fmt ', 12)
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(rate, 24)
  h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(d.length, 40)
  return Buffer.concat([h, d])
}

/**
 * 假云端听写(/api/brain/realtime?mode=transcription):麦克风帧照常收(核实真在送),转写由剧本点播 ——
 * say(text) 依次发 speech_started → 部分转写 → committed → completed,和百炼 server_vad 的事件同序。
 * 不按假麦克风的电平判断开口:假麦克风按固定时间放,台架等事件的时长不定,两者对不齐(首版就栽在这)。
 */
function fakeCloudAsr() {
  const asr = { connections: 0, closed: 0, frames: 0, ws: null, n: 0 }
  const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'application/json'); req.resume(); res.end('{}') })
  const wss = new WebSocketServer({ noServer: true })
  server.on('upgrade', (req, socket, head) => {
    if (!req.url.startsWith('/api/brain/realtime?mode=transcription') || req.headers.authorization !== 'Bearer cascade-fixture') {
      socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n'); return
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      asr.connections++
      asr.ws = ws
      ws.send(JSON.stringify({ type: 'dictation.supported' }))
      ws.send(JSON.stringify({ type: 'session.updated' }))
      ws.on('message', (_data, binary) => { if (binary) asr.frames++ })
      ws.on('close', () => { asr.closed++; if (asr.ws === ws) asr.ws = null })
    })
  })
  const send = (type, f = {}) => asr.ws?.send(JSON.stringify({ type, ...f }))
  /** 说一句:开口 →(partialMs)部分转写 →(finalMs)定稿。 */
  asr.say = async (text, { partialMs = 300, finalMs = 900 } = {}) => {
    const item = `i${++asr.n}`
    send('input_audio_buffer.speech_started', { item_id: item })
    await sleep(partialMs)
    send('conversation.item.input_audio_transcription.text', { item_id: item, text: '', stash: text.slice(0, 3) })
    await sleep(finalMs - partialMs)
    send('input_audio_buffer.speech_stopped', { item_id: item })
    send('input_audio_buffer.committed', { item_id: item })
    send('conversation.item.input_audio_transcription.completed', { item_id: item, transcript: text })
  }
  asr.server = server
  return asr
}

async function main() {
  if (process.platform !== 'darwin') { console.error('要 macOS(say 合成假麦克风)'); process.exit(1) }
  if (!fs.existsSync(path.join(ROOT, 'out/main/main.js'))) { console.error('缺 out/main/main.js —— 先跑 npm run build'); process.exit(1) }
  if (!HINT) { console.error('voiceCascadeHint.ts 里读不到提示原文'); process.exit(1) }
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-cascade-'))
  const asr = fakeCloudAsr()
  await new Promise((r) => asr.server.listen(0, '127.0.0.1', r))
  const cloudUrl = `http://127.0.0.1:${asr.server.address().port}`
  fs.writeFileSync(path.join(home, 'auth.json'), JSON.stringify({ cloudUrl, token: 'cascade-fixture' }))
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({
    providers: [{ providerId: 'bailian', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', apiKey: 'sk-e2e-placeholder', modelIds: [] }],
    tts: { realtimeModel: RT_MODEL, modelId: 'bailian/qwen3-tts-flash', voice: 'Cherry', callMode: 'chat' },
    asr: { backend: 'cloud', modelId: '' },
  }))
  const mic = synthMic(home, MIC_LINES, MIC_GAPS)
  console.log(`假麦克风 ${mic.file}(${mic.seconds.toFixed(1)}s)`)

  // ── 假引擎 ──
  const log = { posts: [], steers: [], tts: [], aborts: [], rtStarts: 0 }
  const runs = new Map() // runId → { events, subs(SSE 订阅者,Mini 和主窗各一条), ended }
  const active = new Set() // 在跑的 runId(listActiveRuns 读它)
  const closing = new Set() // 在收尾、steer 回 409 的
  let stub = null
  const WAV = toneWav(1)
  const rtWss = new WebSocketServer({ noServer: true })
  rtWss.on('connection', (ws) => {
    ws.on('message', (data, bin) => { if (!bin) { const m = JSON.parse(String(data)); if (m.type === 'start') { log.rtStarts++; ws.send(JSON.stringify({ type: 'ready' })) } } })
  })
  stub = await startStubEngine({
    sessions: [{ id: 's1', title: '通话测试', model_id: 'm1', created_at: new Date().toISOString(), updated_at: new Date().toISOString() }],
    messages: [],
    upgrade: (req, socket, head) => {
      if (!req.url.startsWith('/agent/realtime')) return socket.destroy()
      rtWss.handleUpgrade(req, socket, head, (ws) => rtWss.emit('connection', ws, req))
    },
    override: async ({ path: p, method, url, body, res }) => {
      if (p === '/agent/runs' && method === 'GET') {
        return { runs: [...active].map((id) => ({ id, status: 'running', session_id: url.searchParams.get('session_id'), assistant_message_id: `a-${id}` })) }
      }
      if (p === '/agent/runs' && method === 'POST') {
        const b = await body()
        const id = `r${runs.size + 1}`
        log.posts.push({ id, at: Date.now(), message: b.message, hint: b.ephemeral_hint, userMessageId: b.user_message_id, model: b.model_id })
        runs.set(id, { events: [], subs: new Set(), ended: false, assistant: `a-${id}` })
        const ts = Date.now()
        stub.state.messages.push({ id: `u-${id}`, session_id: 's1', role: 'user', content: b.message, timestamp: ts },
          { id: `a-${id}`, session_id: 's1', role: 'model', content: '', timestamp: ts + 1 })
        active.add(id)
        return { runId: id, assistantMessageId: `a-${id}`, userMessageId: `u-${id}` }
      }
      const ev = /^\/agent\/runs\/([^/]+)\/events$/.exec(p)
      if (ev && runs.has(ev[1])) {
        const r = runs.get(ev[1])
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' })
        const from = Number(url.searchParams.get('fromSeq') || 0)
        for (const e of r.events) if (e.seq > from) res.write(`data: ${JSON.stringify(e)}\n\n`)
        if (r.ended) res.end()
        else { r.subs.add(res); res.on('close', () => r.subs.delete(res)) }
        return HANDLED
      }
      const ab = /^\/agent\/runs\/([^/]+)\/abort$/.exec(p)
      if (ab && method === 'POST') {
        log.aborts.push(ab[1])
        if (runs.has(ab[1])) finishRun(ab[1], [{ type: 'error', payload: { error: 'aborted', aborted: true, content: '' } }])
        return { success: true, settled: true, status: 'aborted' }
      }
      const steer = /^\/agent\/runs\/([^/]+)\/steer$/.exec(p)
      if (steer && method === 'POST') {
        const b = await body()
        log.steers.push({ runId: steer[1], at: Date.now(), ...(b.flush ? { flush: true } : { message: b.message }) })
        if (!active.has(steer[1]) || closing.has(steer[1])) return { __code: 409, body: { ok: false, reason: 'not_active' } }
        return b.flush ? { ok: true } : { ok: true, userMessageId: `u-steer-${log.steers.length}` }
      }
      if (p === '/agent/tts' && method === 'POST') {
        const b = await body()
        log.tts.push({ text: b.text, model: b.model, voice: b.voice, at: Date.now() })
        return { __buffer: WAV, contentType: 'audio/wav' }
      }
      return undefined
    },
  })
  function emit(runId, events) {
    const r = runs.get(runId)
    if (!r || r.ended) return false
    for (const e of events) {
      const f = { seq: r.events.length + 1, type: e.type, payload: e.payload || {} }
      // 落库的样子跟真引擎一致:token 累进助手行,turn_boundary 插进插话的用户行、另起一条助手行
      if (e.type === 'token') { const m = stub.state.messages.find((x) => x.id === r.assistant); if (m) m.content += f.payload.delta }
      if (e.type === 'turn_boundary') {
        const ts = Date.now()
        for (const u of f.payload.userMessages || []) stub.state.messages.push({ id: u.id, session_id: 's1', role: 'user', content: u.content, timestamp: ts })
        r.assistant = f.payload.newAssistantId
        stub.state.messages.push({ id: r.assistant, session_id: 's1', role: 'model', content: '', timestamp: ts + 1 })
      }
      r.events.push(f)
      for (const res of r.subs) res.write(`data: ${JSON.stringify(f)}\n\n`)
    }
    return true
  }
  const tokens = (text) => [...text].reduce((acc, ch, i) => { if (i % 4 === 0) acc.push(''); acc[acc.length - 1] += ch; return acc }, []).map((d) => ({ type: 'token', payload: { delta: d } }))
  function finishRun(runId, events = [{ type: 'done', payload: {} }]) {
    active.delete(runId); closing.delete(runId)
    const r = runs.get(runId)
    if (!r || r.ended) return
    emit(runId, events)
    r.ended = true
    for (const res of r.subs) res.end()
    r.subs.clear()
  }

  const port = 9400 + Math.floor(Math.random() * 400)
  const child = spawn(require('electron'), [...fakeMicSwitches(mic.file), `--remote-debugging-port=${port}`, `--user-data-dir=${path.join(home, 'userdata')}`, '--lang=zh-CN', ROOT, ...MAC_FLAGS], {
    cwd: ROOT, env: { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: stub.url, TANGU_HARNESS_QUIET: '1' }, stdio: 'ignore',
  })
  const shot = (win, name) => win.screenshot({ path: path.join(home, `${name}.png`) }).catch(() => {})
  let browser = null
  try {
    await until(() => fetch(`http://127.0.0.1:${port}/json/version`).then((r) => r.ok).catch(() => false), 30_000, 300)
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`)
    const win = await until(async () => {
      for (const ctx of browser.contexts()) for (const pg of ctx.pages()) if (await pg.locator('#root').count().catch(() => 0)) return pg
      return null
    }, 30_000, 500)
    if (!win) throw new Error('30s 内没找到主窗口')
    await win.waitForTimeout(2500)
    for (const label of ['跳过引导', 'Skip']) {
      const b = win.locator(`text=${label}`).first()
      if (await b.count().catch(() => 0)) { await b.click().catch(() => {}); break }
    }
    await win.waitForSelector('.dv-groupview', { timeout: 30_000 })
    await win.waitForTimeout(1500)

    // Mini 里的放音与音量(外部观测,不往产品代码里埋钩子)
    await browser.contexts()[0].addInitScript(() => {
      if (!location.search.includes('window=mini')) return
      const w = window
      w.__srcStart = 0; w.__srcStop = 0; w.__gains = []
      const P = AudioBufferSourceNode.prototype
      const st = P.start, sp = P.stop
      P.start = function (...a) { w.__srcStart++; return st.apply(this, a) }
      P.stop = function (...a) { w.__srcStop++; return sp.apply(this, a) }
      const desc = Object.getOwnPropertyDescriptor(AudioParam.prototype, 'value')
      Object.defineProperty(AudioParam.prototype, 'value', { configurable: true, get() { return desc.get.call(this) }, set(v) { w.__gains.push(v); desc.set.call(this, v) } })
    })
    await win.evaluate(() => {
      window.__callEvts = []
      window.addEventListener('storage', (e) => { if (e.key === 'forsion_voice_call_evt' && e.newValue) window.__callEvts.push(JSON.parse(e.newValue)) })
    })
    // 电话键在拨号时算的同一组参数(主模型模式要的 chat 一段)。测试资料没登录 Forsion Extend,电话键会把云端听写判成不可用,
    // 所以这里直接把通话卡开在会话 s1 上;Composer2 那半的判定由 voiceCallMode.test.ts 管。
    await win.evaluate(({ RT_MODEL }) => window.tangu.openMini({
      view: { type: 'voice-call', params: { sessionId: 's1', model: RT_MODEL, title: '语音通话', agentSlug: '', run: { model_id: 'm1', agent_config: {} },
        mode: 'chat', chat: { asr: true, tts: { model: 'bailian/qwen3-tts-flash', voice: 'Cherry' }, modelName: 'Stub' } } },
      mainView: { type: 'chat', params: { sessionId: 's1' } }, title: '语音通话',
    }), { RT_MODEL })
    const mini = await until(async () => {
      for (const ctx of browser.contexts()) for (const pg of ctx.pages()) if (pg.url().includes('window=mini')) return pg
      return null
    }, 15_000, 300)
    if (!mini) throw new Error('没有 Mini 卡片')
    const status = () => mini.locator('.vc-status-text').first().textContent().catch(() => '')
    const line = () => mini.locator('.vc-line').first().textContent().catch(() => '')

    // C1
    const ui = await until(async () => {
      const r = await mini.evaluate(() => ({
        seg: [...document.querySelectorAll('.vc-mode-seg button')].map((b) => `${b.textContent}${b.classList.contains('on') ? '*' : ''}${b.disabled ? '(x)' : ''}`),
        live: !!document.querySelector('.vc-live'),
        status: document.querySelector('.vc-status-text')?.textContent || '',
      })).catch(() => null)
      return r && r.seg.length === 2 && /Stub/.test(r.status) ? r : null
    }, 10_000, 200)
    check('C1 主模型模式:分段行「实时语音 / 主模型」选中主模型、实时操控那行收起、状态带模型名', !!ui && ui.seg[1] === '主模型*' && !ui.live, JSON.stringify(ui))
    await shot(mini, 'c1-connected')

    // C2 第一句
    await until(async () => /正在听/.test(await status()), 10_000, 100)
    const framesAt = asr.frames
    await sleep(600)
    check('C2a 麦克风帧经主进程送到听写', asr.frames > framesAt, `帧 ${asr.frames}`)
    await asr.say(LINES[0])
    const p1 = await until(() => log.posts[0], 10_000, 100)
    check('C2 说完第一句 → 起一轮:带语音提示原文、不带 user_message_id、用药丸上的模型',
      !!p1 && p1.message === LINES[0] && p1.hint === HINT && p1.userMessageId === undefined && p1.model === 'm1', JSON.stringify(p1 && { ...p1, hint: p1.hint?.slice(0, 40) }))
    if (!p1) throw new Error('没起 run')
    emit(p1.id, tokens('你好！很高兴和你聊天。今天想做点什么？我可以帮你查资料。也可以整理文件。还能帮你写点东西。'))
    const said1 = await until(async () => log.tts.some((x) => x.text === '你好！') && (await line()) ? await line() : null, 10_000, 100)
    check('C2b 回复按句合成(首句「你好！」先送)、放出来时显示正在念的那句', !!said1 && log.tts.find((x) => x.text === '你好！')?.voice === 'Cherry', `念:${said1};合成 ${log.tts.map((x) => x.text).filter((x) => !/…|确认|停了/.test(x)).join(' | ')}`)
    const evts = await win.evaluate(() => window.__callEvts.filter((e) => e.kind === 'activity').length)
    check('C2c 起了一轮就叫主窗拉(activity)', evts > 0, `activity ${evts}`)
    await shot(mini, 'c2-speaking')

    // C3 插话:念到第二句时开口
    await until(async () => (await line()) === '很高兴和你聊天。', 10_000, 50)
    const stop0 = await mini.evaluate(() => window.__srcStop)
    const saying = asr.say(LINES[1], { partialMs: 400, finalMs: 1200 })
    await sleep(200)
    const duckedEarly = await mini.evaluate((s0) => ({ ducked: window.__gains.some((g) => g > 0.2 && g < 0.4), stoppedYet: window.__srcStop > s0 }), stop0)
    await saying
    const steer = await until(() => log.steers.find((s) => s.message), 8000, 100)
    const flush = await until(() => log.steers.find((s) => s.flush), 5000, 100)
    const stops = await mini.evaluate(() => ({ stop: window.__srcStop, start: window.__srcStart, ducked: window.__gains.some((g) => g > 0.2 && g < 0.4) }))
    check('C3 放音中开口:先压音量(还没停)、出字后停放音;改口 → steer + expedite,run 不停',
      !!steer && steer.message === LINES[1] && !!flush && duckedEarly.ducked && !duckedEarly.stoppedYet && stops.stop > stop0 && !log.aborts.includes(p1.id), JSON.stringify({ steer, flush: !!flush, duckedEarly, stops }))
    const ttsBefore = log.tts.length
    emit(p1.id, tokens('这是插话之前的旧话。'))
    await sleep(800)
    emit(p1.id, [{ type: 'turn_boundary', payload: { finalizedAssistantId: `a-${p1.id}`, finalizedContent: '…', userMessages: [{ id: 'u-steer-1', content: LINES[1] }], newAssistantId: 'a2' } }, ...tokens('Sure, I will speak English now.')])
    await until(() => log.tts.some((x) => /English/.test(x.text)), 8000, 100)
    finishRun(p1.id)
    const after = log.tts.slice(ttsBefore).map((x) => x.text)
    check('C3b 引擎读到插话之前的旧话不念,之后的念', !after.some((x) => /旧话/.test(x)) && after.some((x) => /English/.test(x)), after.join(' | '))
    // 主窗的对话正文:逐个 frame 读(面板可能不在顶层文档里)
    const mainText = async () => (await Promise.all(win.frames().map((f) => f.evaluate(() => document.body?.innerText || '').catch(() => '')))).join('\n')
    const mainHas = (texts) => until(async () => {
      const body = await mainText()
      return texts.every((x) => body.includes(x)) ? true : null
    }, 10_000, 300)
    // 主窗停在主页:先关掉同步提示,到 Tangu 的「无项目会话」里点开这个会话
    { const b = win.locator('button:has-text("稍后")').first(); if (await b.count().catch(() => 0)) await b.click().catch(() => {}) }
    await win.locator('text=通话测试').first().click().catch(() => {})
    await win.waitForTimeout(800)
    if (!(await mainText()).includes(LINES[1])) {
      await win.locator('text=无项目会话').first().click().catch(() => {})
      await win.waitForTimeout(800)
      await win.locator('text=通话测试').first().click().catch(() => {})
    }
    const transcript = await mainHas([LINES[0], '很高兴和你聊天', LINES[1], 'Sure, I will speak English now.'])
    check('C9 主窗对话里有说的话、回复、插的话', !!transcript, transcript ? '' : (await mainText()).slice(-600))
    await shot(win, 'c9-main')

    // C4 交任务 → 进度句 + 审批
    await sleep(1500)
    await asr.say(LINES[2])
    const p2 = await until(() => log.posts[1], 10_000, 100)
    check('C4 第三句起新一轮', !!p2 && p2.message === LINES[2], JSON.stringify(p2))
    if (p2) {
      emit(p2.id, tokens('好，我去整理。'))
      await sleep(1500)
      emit(p2.id, [{ type: 'tool_call', payload: { id: 't1', name: 'act_ui', arguments: JSON.stringify({ actions: [{ action: 'click' }] }) } }])
      const doing = await until(async () => (await status())?.startsWith('正在做') || (await line()) === '正在点击…' ? { s: await status(), l: await line() } : null, 8000, 100)
      check('C4b 工具跑满 1.5 s:状态「正在做」、念进度句「正在点击…」', !!doing && (await until(async () => (await line()) === '正在点击…', 4000, 100)) !== null, JSON.stringify(doing))
      await shot(mini, 'c4-working')
      emit(p2.id, [{ type: 'approval_request', payload: { approvalId: 'ap1', name: 'act_ui', arguments: '{}' } }])
      const saidApproval = await until(async () => (await line()) === '有一步要你在屏幕上确认。', 8000, 100)
      const waiting = await until(async () => /^等你确认/.test(await status()), 8000, 100)
      check('C4c 要审批:念「有一步要你在屏幕上确认。」,念完状态「等你确认」(不做语音批准)', !!saidApproval && !!waiting, `${await status()} / ${await line()}`)
      await shot(mini, 'c4-approval')
    }

    // C5 停
    await asr.say(LINES[3], { partialMs: 200, finalMs: 600 })
    const aborted = await until(() => log.aborts.includes(p2?.id), 20_000, 100)
    const stopped = await until(async () => (await line()) === '好，停了。', 6000, 100)
    check('C5 整句「停」→ abort 这一轮,念「好，停了。」', !!aborted && !!stopped, `aborts ${JSON.stringify(log.aborts)};念 ${await line()}`)
    active.delete(p2?.id)

    // C6 主窗打字 → 这边念;收尾时插话不丢
    const ta = win.locator('.t2c-ta:visible').first()
    await ta.fill('写个今天的总结')
    await ta.press('Enter')
    const p3 = await until(() => log.posts.find((x) => x.message === '写个今天的总结'), 8000, 100)
    check('C6 通话中主窗打字照常发出(不进电话、不带语音提示)', !!p3 && !p3.hint, JSON.stringify(p3))
    if (p3) {
      await sleep(2000) // 等 Mini 轮询发现这一轮
      emit(p3.id, tokens('今天的总结放在屏幕上了。'))
      const read = await until(() => log.tts.some((x) => x.text === '今天的总结放在屏幕上了。'), 8000, 100)
      check('C6b 主窗打字起的那一轮也念出来', !!read)
      closing.add(p3.id)
      await asr.say(LINES[4])
      const deferred = await until(() => log.steers.find((s) => s.runId === p3.id && s.message === LINES[4]), 8000, 100)
      await sleep(500)
      const early = log.posts.find((x) => x.message === LINES[4])
      finishRun(p3.id)
      const p4 = await until(() => log.posts.find((x) => x.message === LINES[4]), 8000, 100)
      check('C6c 那一轮收尾时插话(steer 409):等它结束再作新一轮发出,不丢、不提前', !!deferred && !early && !!p4 && p4.hint === HINT, JSON.stringify({ deferred: !!deferred, early: !!early, p4 }))
      if (p4) finishRun(p4.id)
    }

    // C7 切模式
    const at0 = await mini.locator('.vc-timer').first().textContent().catch(() => '')
    await mini.locator('.vc-mode-seg button', { hasText: '实时语音' }).click()
    const rtUp = await until(() => log.rtStarts > 0, 8000, 100)
    const cfgMode = () => JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8')).tts?.callMode
    const savedRt = await until(() => cfgMode() === 'realtime', 4000, 100)
    const liveRow = await mini.locator('.vc-live').count()
    await sleep(1200)
    const at1 = await mini.locator('.vc-timer').first().textContent().catch(() => '')
    await shot(mini, 'c7-realtime')
    await mini.locator('.vc-mode-seg button', { hasText: '主模型' }).click()
    const savedChat = await until(() => cfgMode() === 'chat', 4000, 100)
    const toSec = (s) => { const [m, x] = String(s || '0:0').split(':').map(Number); return m * 60 + x }
    check('C7 通话中切到实时语音:连上实时那条、实时操控那行回来、计时不断;切回主模型;选择记进 config.json',
      !!rtUp && !!savedRt && liveRow === 1 && toSec(at1) >= toSec(at0) && !!savedChat, JSON.stringify({ rt: log.rtStarts, at0, at1, liveRow }))
    await shot(mini, 'c7-switched')

    // C8 挂断:在跑的那一轮不停
    await until(async () => /正在听/.test(await status()), 10_000, 100)
    await asr.say('再说一句')
    const p5 = await until(() => log.posts.find((x) => x.message === '再说一句'), 10_000, 100)
    if (p5) emit(p5.id, tokens('好的，'))
    const asrClosedBefore = asr.closed
    const closed = mini.waitForEvent('close').catch(() => {})
    await mini.locator('.vc-hangup').click()
    await Promise.race([closed, sleep(5000)])
    const asrClosed = await until(() => asr.closed > asrClosedBefore, 5000, 100)
    await sleep(800)
    check('C8 挂断:听写连接关掉、Mini 关窗、在跑的那一轮不停', !!asrClosed && mini.isClosed() && !!p5 && !log.aborts.includes(p5.id), `asr closed ${asr.closed};p5 ${p5?.id};aborts ${JSON.stringify(log.aborts)}`)
    if (p5) finishRun(p5.id)
  } catch (e) {
    console.error('台架中断:', e?.message || e)
    results.push(false)
  } finally {
    await browser?.close().catch(() => {})
    child.kill()
    stub.close()
    asr.server.close()
    console.log(`\n截图 / 假麦克风:${home}`)
    const pass = results.filter(Boolean).length
    console.log(`${pass}/${results.length} PASS`)
    process.exit(pass === results.length && results.length > 0 ? 0 : 1)
  }
}

main()
