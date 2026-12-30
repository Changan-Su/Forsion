/**
 * 手机操控 × 本机引擎(模拟器):run 跑在「这台手机」上时,原生要向本机引擎领取、回报指令,一次都不碰云端。
 * 引擎是真的:APK 自带基座,引擎按正式流程从 npm 装(签名、自检照走);只有模型和云端是假的。
 *
 *   假模型 → load_tools → phone_control(volume)→ 引擎发 client_cmd → 页面转交 PhoneControl.exec → 原生 claim / 执行 / result
 *
 * 判据:引擎给模型的工具结果、媒体音量、假云端收到的请求数。负对照:同一条链不标 local(= 把指令送去云端领取),
 * 必须得到 "never picked this up",且假云端收到了那次领取。
 * 页面侧「哪条 run 该标 local」由 desktop 的 appStore.clientCmd.test.ts 钉,这里直接调原生插件。
 *
 * 前置:arm64 AVD 已开机、能上网;
 *   cd mobile && VITE_API_ORIGIN=http://localhost:8787 npm run build && npx cap sync android \
 *     && (cd android && ./gradlew :app:assembleDebug -PlocalEngine)
 * 用法:ANDROID_SERIAL=emulator-5584 [APK=<apk>] [KEEP=1] node scripts/phone-local-engine-emu.cjs
 *   KEEP=1:保留已装的引擎,只重跑手机指令。
 */
const http = require('node:http')
const { adb, connect, pause } = require('./lib/emu-cdp.cjs')
const { fakeJwt, accountDirs } = require('./lib/local-engine-fixtures.cjs')

const PKG = 'com.forsion.tangu'
const PHONE_ID = '00000000-0000-4000-8000-000000000001' // = UnitRelay.PHONE_ENGINE_ID
const USER = 'emu-phone-local'
const results = []
const ok = (name, pass, detail = '') => { results.push(!!pass); console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`) }

// ── 假云端:只记账,一律 404(本机引擎的 run 云端不认识) ──
const cloud = []
const cloudSrv = http.createServer((req, res) => {
  cloud.push(`${req.method} ${req.url}`)
  res.writeHead(404, { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' })
  res.end('{"detail":"not found"}')
})
const cloudClaims = () => cloud.filter((r) => r.includes('/inquiries/')).length

// ── 假模型(OpenAI 兼容,流式):load_tools → phone_control → 收尾 ──
let toolResults = []
const modelSrv = http.createServer((req, res) => {
  let raw = ''
  req.on('data', (c) => { raw += c })
  req.on('end', () => {
    const msgs = JSON.parse(raw || '{}').messages || []
    const since = msgs.slice(msgs.map((m) => m.role).lastIndexOf('user') + 1).filter((m) => m.role === 'tool')
    toolResults = since.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const send = (delta, finish = null) => res.write(`data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', model: 'echo', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`)
    const call = (name, args) => { send({ role: 'assistant', tool_calls: [{ index: 0, id: `call_${since.length}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }); send({}, 'tool_calls') }
    if (since.length === 0) call('load_tools', { names: ['phone_control'] })
    else if (since.length === 1) call('phone_control', { action: 'volume_up' })
    else { send({ role: 'assistant', content: 'done' }); send({}, 'stop') }
    res.end('data: [DONE]\n\n')
  })
})

const plug = (cdp, call, args = {}) => cdp.eval(`Capacitor.Plugins.ForsionLocalEngine.${call}(${JSON.stringify(args)}).then((r) => r, (e) => ({ rejected: e.code || e.message }))`)
async function waitState(cdp, pred, timeoutMs, label) {
  const end = Date.now() + timeoutMs
  let s
  while (Date.now() < end) {
    s = await plug(cdp, 'state')
    if (pred(s)) return s
    await pause(1000)
  }
  throw new Error(`timeout waiting for ${label}: ${JSON.stringify(s)}`)
}

/** 经原生中继打本机引擎。onCmd = 'local' | 'cloud':事件流里遇到 client_cmd 时怎么转交给原生。 */
const relay = (cdp, method, path, body, onCmd) => cdp.eval(`(() => {
  const opts = ${JSON.stringify({ id: `p${Date.now()}${Math.random().toString(36).slice(2, 6)}`, unitId: PHONE_ID, method, path, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })}
  const onCmd = ${JSON.stringify(onCmd || null)}
  const slot = '__relay_' + opts.id
  const st = window[slot] = { text: '', status: 0, done: false, error: null, cmds: 0 }
  const seen = new Set()
  Capacitor.Plugins.ForsionUnit.request(opts, (m, err) => {
    if (err) { st.error = String(err.message || err); st.done = true; return }
    if (m.type === 'head') st.status = m.status
    else if (m.type === 'chunk') {
      st.text += atob(m.b64)
      if (onCmd) for (const line of st.text.split('\\n').slice(0, -1)) {
        if (!line.startsWith('data:') || !line.includes('client_cmd')) continue
        let ev; try { ev = JSON.parse(line.slice(5)) } catch { continue }
        const p = ev.payload || ev
        if (!p.ackId || seen.has(p.ackId)) continue
        seen.add(p.ackId); st.cmds++
        const runId = JSON.parse(p.body).runId
        Capacitor.Plugins.PhoneControl.exec({ runId, ackId: p.ackId, body: p.body, ...(onCmd === 'local' ? { local: true } : {}) })
      }
    } else if (m.type === 'end') st.done = true
    else if (m.type === 'error') { st.error = m.code; st.done = true }
  })
  return slot
})()`)
async function finish(cdp, slot, timeoutMs = 60000) {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    const st = await cdp.eval(`window[${JSON.stringify(slot)}]`)
    if (st.done) return st
    await pause(300)
  }
  throw new Error(`timeout waiting for ${slot}`)
}
const call = async (cdp, ...a) => finish(cdp, await relay(cdp, ...a))

async function tapButton(re, ms = 15000) {
  for (const end = Date.now() + ms; Date.now() < end; await pause(400)) {
    adb('shell', 'uiautomator dump /sdcard/pl.xml >/dev/null 2>&1; true')
    for (const m of adb('shell', 'cat', '/sdcard/pl.xml').matchAll(/<node [^>]*text="([^"]*)"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/g)) {
      if (!re.test(m[1])) continue
      adb('shell', 'input', 'tap', String((+m[2] + +m[4]) >> 1), String((+m[3] + +m[5]) >> 1))
      return true
    }
  }
  return false
}
const volume = () => Number((adb('shell', 'cmd', 'media_session', 'volume', '--stream', '3', '--get').match(/volume is (\d+)/) || [])[1])

async function turn(cdp, onCmd) {
  const s = await call(cdp, 'POST', '/engine/agent/sessions', { title: 'phone', app_id: 'tangu', model_id: 'emu/echo' })
  const sj = JSON.parse(s.text)
  const run = await call(cdp, 'POST', '/engine/agent/runs', {
    session_id: sj.id || sj.sessionId || sj.session?.id, model_id: 'emu/echo', message: 'turn the volume up', client: 'mobile/emu', client_capabilities: ['phone.intents'],
    agent_config: { execMode: 'host', cwd: '/root/workspace', approvalMode: 'full-auto' },
  })
  const rj = JSON.parse(run.text)
  const runId = rj.runId || rj.run_id || rj.id
  if (!runId) throw new Error(`no run: ${run.status} ${run.text.slice(0, 200)}`)
  const ev = await finish(cdp, await relay(cdp, 'GET', `/engine/agent/runs/${runId}/events`, null, onCmd))
  return { cmds: ev.cmds, last: toolResults[toolResults.length - 1] || '' }
}

async function main() {
  await Promise.all([[cloudSrv, 8787], [modelSrv, 18901]].map(([s, p]) => new Promise((r, j) => { s.on('error', j); s.listen(p, '127.0.0.1', r) })))
  adb('reverse', 'tcp:8787', 'tcp:8787')
  if (process.env.APK) adb('install', '-r', '-t', process.env.APK)
  adb('shell', 'pm', 'grant', PKG, 'android.permission.POST_NOTIFICATIONS')
  adb('shell', 'am', 'force-stop', PKG)
  adb('shell', 'am', 'start', '-n', `${PKG}/.MainActivity`)
  const cdp = await connect(PKG, 9352, 40000)
  await pause(2500)
  await cdp.eval(`Capacitor.Plugins.Preferences.set({ key: 'forsion_token', value: '${fakeJwt(USER)}' }).then(() => true)`)

  let s = await plug(cdp, 'state')
  if (!s.available) throw new Error('this APK carries no launcher: build with -PlocalEngine')
  if (!process.env.KEEP || !s.installed) {
    await plug(cdp, 'check')
    const r = await plug(cdp, 'install')
    if (r && r.rejected) throw new Error(`install: ${r.rejected}`)
    await waitState(cdp, (x) => x.phase === 'failed' || (x.installed && x.phase === 'idle'), 900000, 'installed')
  }
  const home = accountDirs(USER).home
  const cfg = Buffer.from(JSON.stringify({ providers: [{ providerId: 'emu', baseUrl: 'http://10.0.2.2:18901/v1', apiKey: 'x', modelIds: ['echo'] }] })).toString('base64')
  adb('shell', 'run-as', PKG, 'sh', '-c', `'mkdir -p ${home} && echo ${cfg} | base64 -d > ${home}/config.json'`)
  await plug(cdp, 'stop')
  await cdp.eval(`(Capacitor.Plugins.ForsionLocalEngine.start().catch(() => {}), true)`)
  s = await waitState(cdp, (x) => x.engine === 'running' || x.engine === 'failed', 240000, 'engine')
  ok('the published engine runs on this phone', s.engine === 'running', `engine ${s.engineVersion || ''} ${s.engineError || ''}`)

  // 手机操控开关:原生确认框点「允许」(先发起、不等它返回)
  if (!(await cdp.eval('Capacitor.Plugins.PhoneControl.status()')).enabled) {
    await cdp.eval('(Capacitor.Plugins.PhoneControl.setEnabled({ enabled: true }).catch(() => {}), true)')
    await tapButton(/^(允许|Allow)$/i)
    await pause(800)
  }
  const st = await cdp.eval('Capacitor.Plugins.PhoneControl.status()')
  ok('phone control is on', st.enabled === true && st.capabilities.includes('phone.intents'), JSON.stringify(st))

  adb('shell', 'cmd', 'media_session', 'volume', '--stream', '3', '--set', '3')
  let before = volume(), claims = cloudClaims()
  let t = await turn(cdp, 'local')
  ok('local run: the engine gets the phone\'s own result', t.cmds === 1 && /Media volume is now/.test(t.last), `cmds=${t.cmds} result=${t.last.slice(0, 160)}`)
  ok('local run: the volume really changed', volume() === before + 1, `${before} → ${volume()}`)
  ok('local run: nothing was asked of the cloud', cloudClaims() === claims, `cloud claims ${cloudClaims() - claims}`)

  before = volume(); claims = cloudClaims()
  t = await turn(cdp, 'cloud')
  ok('negative control: claiming at the cloud is never picked up', t.cmds === 1 && /never picked this up/.test(t.last), t.last.slice(0, 160))
  ok('negative control: the claim went to the cloud and the volume stayed', cloudClaims() > claims && volume() === before, `cloud claims ${cloudClaims() - claims}, volume ${volume()}`)

  // 引擎停了:标了 local 的指令不执行,也不许改去云端
  await plug(cdp, 'stop')
  claims = cloudClaims()
  const ackId = 'cc_stoppedengine_1_aaaaaaaaaaaa'
  const body = JSON.stringify({ v: 1, runId: 'run_gone', sessionId: 's', ackId, ns: 'phone', op: 'volume', args: { dir: 'up' }, iat: Date.now(), target: { kind: 'origin' } })
  const ex = await cdp.eval(`Capacitor.Plugins.PhoneControl.exec(${JSON.stringify({ runId: 'run_gone', ackId, body, local: true })})`)
  await pause(3000)
  const after = await plug(cdp, 'state')
  ok('stopped engine: no fallback to the cloud, engine not started, nothing done', ex.accepted === true && cloudClaims() === claims && after.engine === 'stopped' && volume() === before, `accepted=${ex.accepted} engine=${after.engine}`)

  cdp.close()
  console.log(`\n${results.filter(Boolean).length}/${results.length} passed`)
  process.exit(results.every(Boolean) ? 0 : 1)
}

main().catch((e) => { console.error(e); process.exit(1) })
