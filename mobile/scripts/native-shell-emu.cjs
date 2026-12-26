/** Real-app acceptance for the Android native shell surfaces (NativeChrome top bar + NativeSheet sheets).
 *
 * Runs the REAL app shell (not the preview page) on one connected emulator/device with a debug APK
 * (`com.forsion.tangu`, WebView debugging on). Drives Compose through uiautomator (testTags exposed as
 * resource-ids: `nativeChrome.*`, `nativeSheet.*`) and the WebView through one persistent CDP session.
 * Backend: a fake token is seeded through the app's own storage (Capacitor Preferences `forsion_token`), the
 * onboarding flag is set, and every request to the API origin is answered by CDP Fetch interception —
 * `/auth/me`, `/health`, agents ×2, cloud projects ×2, two host-mode sessions (config GET/PATCH, messages, rename)
 * get fixtures, everything else fails like an unreachable backend. Nothing reaches a real server. The previous
 * token / locale / theme are restored at the end.
 * Covers: top bar + insets, tabs / more sheets, prompt + confirm kinds, context menus, and the chat consumers of
 * the sheet-menu seam (session ⋯ → rename, model key → approval tier page + mode page with nested agent page, rewind, add menu →
 * nested search + Files → system picker, project selector), settings as a native page (back / ×), zh light,
 * dark and an English pass. Plugins (feat/android-plugins): ⋯ → market as a native page (detail adds ×), install through
 * the native downloader from a host server (adb reverse; PLUGIN_HOST overrides), plugin commands in the native ⋯ under
 * the plugin's name (toggle state), the plugin view running in the WebView (CSP 'unsafe-eval' + new Function), a cold
 * restart (force-stop + relaunch), uninstall from Settings removing files/plugins/<slug>; plus the native model sheet. Web page taps go through real touches (zoom-aware) — never element.click() for
 * anything that needs user activation.
 * Review fixes (2026-10-02): a menu replaced by another keeps the second one open; a rewind request is withdrawn when
 * its session goes away (pending stat or open sheet); the prompt field clips at 100,000 chars and still answers;
 * oversized packages (declared / endless) are refused by the capped native download with nothing left in cache;
 * reinstalling over an installed plugin leaves no .staging- / .backup- directory; the native back on a plugin's
 * detail page returns to the plugin list. System file picker end to end: three fixture files are pushed to the
 * device's Download/ and Documents/ (removed again at the end); picks arrive in the composer with the right bytes
 * (content URIs streamed through https://localhost/_capacitor_content_/), the > 25 MB one is named in the toast and
 * not attached, cancel changes nothing. Needs an English system language (DocumentsUI labels).
 * Phone polish (2026-10-05): a tapped <select> opens on the native sheet (never the WebView's own dialog); "+" → Photos
 * goes through the system photo picker and "+" → Take photo through the permission question (refused once, then allowed)
 * and the device's camera app (com.android.camera2 on the emulator image) — an image fixture is pushed to Pictures/ and
 * the app's CAMERA grant is reset before the app starts; session rows end with a time; "Failed to fetch" is reworded.
 * System notifications (2026-10-05, three checks, `ONLY='island:,notifications:'`): a stubbed run in flight (events
 * stream + approvals) puts the island up with its answer buttons; what the buttons send is read from the system's own
 * records, Deny is sent the way the system sends it (root shell → needs an emulator image) and Allow is tapped in the
 * real shade, both with the app in the background; in-app notifications are mirrored only while the app is away; a
 * finished run always leaves "finished" (six rounds). The app gets POST_NOTIFICATIONS before it starts, and a shade
 * left open is closed.
 *
 * Windows takeover (2026-12-19, `ONLY=w1451,w1507,w1447`): the mode menu items the B2 check does not shoot (custom tier →
 * "edit rules", full access on the first level light + dark, plan mode, a sandbox session without approval, the web fallback),
 * the private chat's topic rename / move on the native sheet (dm-topics stubbed), and the layers block: the
 * capabilities a send carries, and the gallery document rendered in the chat page (light + dark, measured).
 *
 * Build + install (README「Android 原生外壳」): rm -rf dist && npm run build && npx cap sync android &&
 *   ./android/gradlew -p android :app:assembleDebug && adb install -r android/app/build/outputs/apk/debug/app-debug.apk
 * Run: OUT=/absolute/dir npm run emu:nativeshell   (Node 22+, one device; ANDROID_SERIAL picks one)
 */
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const http = require('node:http')
const JSZip = require('jszip')
const h = require('./lib/emu-cdp.cjs')

const PKG = process.env.PKG || 'com.forsion.tangu'
const OUT = path.resolve(process.env.OUT || path.join(__dirname, '../outputs/native-shell'))
const API_PATTERN = process.env.API_PATTERN || '*api.forsion.net*'
fs.mkdirSync(OUT, { recursive: true })
for (const f of fs.readdirSync(OUT)) if (/^fail-\d+\.png$/.test(f)) fs.rmSync(path.join(OUT, f))

const STARTED = Date.now()
const checks = []
const shots = []
let failed = 0
const ONLY = (process.env.ONLY || '').split(',').map((x) => x.trim()).filter(Boolean)
// HOLD=<minutes>: no checks. The app is left in the stubbed state (fake account, sessions, market with the fixture
// plugin) for a person to use by hand; then the device is put back as after any run. See the wait after the first reload.
const HOLD = Number(process.env.HOLD || 0)
async function check(name, fn) {
  if (HOLD || (ONLY.length && !ONLY.some((k) => name.includes(k)))) return
  try {
    await fn()
    checks.push({ name, ok: true })
    console.log('PASS', name)
  } catch (e) {
    failed++
    checks.push({ name, ok: false, error: String(e && e.message || e) })
    console.log('FAIL', name, '—', e && e.message || e)
    try { shots.push(h.screenshot(OUT, `fail-${checks.length}`)) } catch { /* no device */ }
    // … and the tree: a label or a rectangle is not in a picture (`h.nodes(OUT)` writes last-ui.xml)
    try { h.nodes(OUT); fs.copyFileSync(path.join(OUT, 'last-ui.xml'), path.join(OUT, `fail-${checks.length}.xml`)) } catch { /* no device */ }
    // Leave a clean stage for the next check: dismiss sheets / drawers left open by the failure.
    // (page mode — settings — keeps the bar: its back button means "still inside a page")
    for (let i = 0; i < 4; i++) {
      const l = h.nodes()
      if (h.byId(l, 'nativeChrome.bar') && !h.byId(l, 'nativeChrome.back') && !h.byId(l, 'nativeSheet.sheet')) break
      h.key(4); await h.pause(500)
    }
  }
}
const shot = (name) => { shots.push(h.screenshot(OUT, name)); return name }

// Chat fixtures (ASCII titles: the English pass asserts no CJK in sheets that list them). execMode 'host' so the
// composer shows the approval tiers — real Android cloud sessions are usually sandboxed and have none.
const T0 = Date.now()
const iso = (ago) => new Date(T0 - ago).toISOString()
const session = (id, title, ago) => ({ id, title, summary: null, model_id: null, archived: false, emoji: null, agent_config: { execMode: 'host', approvalMode: 'auto-edit' },
  project_path: null, project_name: null, projectless: true, created_at: iso(ago), updated_at: iso(ago) })
const sessions = [session('e2e-s1', 'E2E Session One', 60000), session('e2e-s2', 'E2E Session Two', 120000)]
const configs = Object.fromEntries(sessions.map((s) => [s.id, { ...s.agent_config }]))
// A private chat with e2e-agent and one topic it opened (私聊聊天化方案 A): only switched on inside the "direct chat" check,
// so no other check sees an extra row.
const dm = { on: false }
const dmSolo = { ...session('e2e-dm', 'E2E Agent', 30000), agent_config: { execMode: 'host', approvalMode: 'auto-edit', soloAgentSlug: 'e2e-agent', agentSlug: 'e2e-agent' } }
const dmTopic = { ...session('e2e-dm-t1', 'Tidy last week receipts', 40000), parent_session_id: 'e2e-dm', agent_config: { execMode: 'host', agentSlug: 'e2e-agent' } }
const dmMessages = [
  { id: 'e2e-d1', role: 'user', content: 'Sort last week\'s receipts into a sheet', reasoning: null, tool_calls: null, tool_results: null, attachments: null, timestamp: T0 - 45000, model_id: null, is_error: false },
  { id: 'e2e-d2', role: 'model', content: 'On it. I will tell you when it is done.', reasoning: null, tool_calls: null, tool_results: null, attachments: null, timestamp: T0 - 44000, model_id: null, is_error: false },
]
// Windows #1507: the private chat split into three topics (dm-topics answered by the stub; rename / move rewrite the tags)
const dmT = { on: false, tags: [] }
const dmTopicMsgs = (() => { const at = T0 - 20 * 60000, mk = (i, role, content) => ({ id: 'e2e-t' + i, role, content, reasoning: null, tool_calls: null, tool_results: null, attachments: null, timestamp: at + i * 60000, model_id: null, is_error: false })
  return [mk(1, 'user', 'Sort the receipts'), mk(2, 'model', 'Receipts sorted.'), mk(3, 'user', 'Plan the Kyoto trip'), mk(4, 'model', 'Three days is enough.'), mk(5, 'user', 'Gift ideas for Mia?'), mk(6, 'model', 'A tea set.')] })()
const dmTagsReset = () => { dmT.tags = [['e2e-t1', 'Receipts'], ['e2e-t2', 'Receipts'], ['e2e-t3', 'Trip plan'], ['e2e-t4', 'Trip plan'], ['e2e-t5', 'Gift ideas'], ['e2e-t6', 'Gift ideas']].map(([messageId, topic], i) => ({ messageId, topic, manual: false, at: T0 - 600000 + i })) }
// Windows #1447: the gallery's layers document as an intelligent_ui call in Session Two (only while the render check runs)
let layersChat = false
const layersDoc = JSON.parse(fs.readFileSync(path.join(__dirname, '../../desktop/scripts/fixtures/intelligent-ui-gallery.json'), 'utf8')).layers
const layersMessages = [
  { id: 'e2e-l1', role: 'user', content: 'Draw the four ways', reasoning: null, tool_calls: null, tool_results: null, attachments: null, timestamp: T0 - 30000, model_id: null, is_error: false },
  { id: 'e2e-l2', role: 'model', content: '', reasoning: null, tool_calls: [{ id: 'g-layers', type: 'function', function: { name: 'intelligent_ui', arguments: JSON.stringify({ document: JSON.stringify(layersDoc) }) }, ui_content_offset: 0 }],
    tool_results: [{ tool_call_id: 'g-layers', name: 'intelligent_ui', content: 'rendered', isError: false }], attachments: null, timestamp: T0 - 29000, model_id: null, is_error: false },
]
const messages = [
  { id: 'e2e-m1', role: 'user', content: 'Hello fixture', reasoning: null, tool_calls: null, tool_results: null, attachments: null, timestamp: T0 - 50000, model_id: null, is_error: false },
  { id: 'e2e-m2', role: 'model', content: 'Hi! This is the fixture reply.', reasoning: null, tool_calls: null, tool_results: null, attachments: null, timestamp: T0 - 49000, model_id: null, is_error: false },
]
// A quiet conversation for the phone's chat page (2026-11-19: no names in a one-agent chat, a time only after ≥ 5 min,
// the row of buttons only under the last reply — the others show theirs on a tap). Served for Session Two only while the
// "chat page is quiet" check turns it on: everything else expects Two to be empty.
let quietChat = false
const quietAt = T0 - 30 * 60000
const quietMessages = [
  { id: 'e2e-q1', role: 'user', content: 'Quiet one', reasoning: null, tool_calls: null, tool_results: null, attachments: null, timestamp: quietAt, model_id: null, is_error: false },
  { id: 'e2e-q2', role: 'model', content: 'The first answer, a little while ago.', reasoning: null, tool_calls: null, tool_results: null, attachments: null, timestamp: quietAt + 5000, model_id: null, is_error: false },
  { id: 'e2e-q3', role: 'user', content: 'Quiet two', reasoning: null, tool_calls: null, tool_results: null, attachments: null, timestamp: quietAt + 60000, model_id: null, is_error: false },
  { id: 'e2e-q4', role: 'model', content: 'The second answer, the last one.', reasoning: null, tool_calls: null, tool_results: null, attachments: null, timestamp: quietAt + 65000, model_id: null, is_error: false },
]
// Model catalog for the composer's model pill (the native model sheet needs something to list).
const MODELS = [
  { id: 'pr-' + 'a'.repeat(64), multiplier: 0.3, name: 'E2E Model Alpha', provider: 'E2E', source: 'forsion', modelType: 'llm' },
  { id: 'e2e-model-beta', multiplier: 2, tags: [{ text: 'new', color: 'blue' }], name: 'E2E Model Beta', provider: 'E2E', source: 'forsion', modelType: 'llm' },
]

// ── Android plugin flow: a fake market (CDP-stubbed API) + a REAL host HTTP server for the package download, so the
// native downloader (Capacitor Filesystem.downloadFile → HttpURLConnection, not the WebView) is what fetches it.
// Reachability: the emulator is normally reached at 10.0.2.2, but an emulator in airplane mode has no route there
// (and the harness never flips device settings) → `adb reverse` exposes the host port as the device's localhost.
// Debug builds allow cleartext to localhost / 10.0.2.2 (src/debug network_security_config). PLUGIN_HOST overrides.
const PLUGIN_ID = 'e2e-native-hello'
const PLUGIN_CMD = `amadeus:${PLUGIN_ID}:open-panel`
// The Space the fixture plugin ships (spaces/desk/space.json — the folder name differs from the recipe id on purpose:
// hosts go by the id). Its recipe has a left panel: on the phone a recipe Space still opens on its main view.
// `iconFile: icon.png` with no picture of its own = the plugin's icon.png, a solid colour the bottom bar must show.
const PLUGIN_SPACE = 'e2e-desk'
const PLUGIN_SPACE_JSON = JSON.stringify({
  id: PLUGIN_SPACE, name: 'E2E Desk', icon: 'boxes', iconFile: 'icon.png', version: '1.0.0',
  layout: { main: [{ type: `plugin:${PLUGIN_ID}:panel` }], left: [{ type: 'workspace' }], right: [] },
})
const PLUGIN_ICON_RGB = [0, 200, 255]
// A second Space of the same plugin with a name no bar can hold. The native side refuses a label over 128 characters —
// and with it the whole bar state: before the page cut labels at the bridge, one such recipe took the native bars down.
const PLUGIN_SPACE_LONG_JSON = JSON.stringify({
  id: 'e2e-long', name: `E2E ${'long '.repeat(40)}name`, icon: 'boxes', version: '1.0.0',
  layout: { main: [{ type: `plugin:${PLUGIN_ID}:panel` }], left: [], right: [] },
})
/** A real PNG, `side`×`side`, one opaque colour (zlib.crc32: Node 22.2+). */
function solidPng(side, [r, g, b]) {
  const zlib = require('node:zlib')
  const row = Buffer.alloc(1 + side * 3)
  for (let i = 0; i < side; i++) row.set([r, g, b], 1 + i * 3)
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length)
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(body))
    return Buffer.concat([len, body, crc])
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(side, 0); ihdr.writeUInt32BE(side, 4); ihdr[8] = 8; ihdr[9] = 2 // 8-bit RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(Buffer.concat(Array(side).fill(row)))), chunk('IEND', Buffer.alloc(0)),
  ])
}
const PLUGIN_TOGGLE = `amadeus:${PLUGIN_ID}:toggle-flag`
const PLUGIN_PORT = Number(process.env.PLUGIN_PORT || 5317)
const PLUGIN_HOST = process.env.PLUGIN_HOST || `http://localhost:${PLUGIN_PORT}`
// The plugin's own code also calls `new Function` at runtime (on top of the host evaluating main.js with it):
// a CSP without 'unsafe-eval' would stop it before the view ever mounts.
const PLUGIN_MAIN = `
let flag = false
ctx.registerView({
  id: 'panel',
  title: 'E2E native plugin panel',
  async mount(el) {
    const d = (await ctx.loadData()) || { runs: 0 }
    const box = document.createElement('div')
    box.setAttribute('data-e2e-plugin-view', '')
    box.setAttribute('data-e2e-runs', String(d.runs))
    box.setAttribute('data-e2e-eval', String(new Function('return 6 * 7')()))
    box.style.cssText = 'padding:24px;font:16px/1.5 system-ui'
    box.textContent = 'E2E native plugin view, runs=' + d.runs
    el.appendChild(box)
    return () => box.remove()
  },
})
ctx.registerCommand({
  id: 'open-panel',
  title: 'E2E plugin: open panel',
  async run() {
    const d = (await ctx.loadData()) || { runs: 0 }
    d.runs += 1
    await ctx.saveData(d)
    ctx.openView('panel')
  },
})
ctx.registerCommand({ id: 'toggle-flag', title: 'E2E plugin: toggle flag', checked: () => flag, run() { flag = !flag } })
`
const marketCards = [{
  id: PLUGIN_ID, type: 'amadeus-plugin', source: 'zip', name: 'E2E Native Hello', summary: 'Harness fixture plugin', author: 'e2e',
  installSlug: PLUGIN_ID, downloads: 10, latestVersion: '1.0.0', tags: ['e2e'], createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z',
}]
const pluginHits = [] // { url, ua }
let pluginZip = null
let pluginZipV2 = null // same plugin, version 1.0.1: the reinstall (update switch) check serves it
// Oversized packages for the capped native download (ForsionMarketDownload / CappedDownload.kt, cap 25 MB): one declares
// a Content-Length over the cap, one streams with no length until the client hangs up (hard stop: a broken cap must
// not hang the run). Not listed in the fake market: the check calls window.tangu.marketInstall(id) itself.
const BIG_DECLARED = 'e2e-too-large'
const BIG_ENDLESS = 'e2e-endless'
const BIG_DECLARED_BYTES = 30 * 1024 * 1024
const BIG_ENDLESS_STOP = 512 * 1024 * 1024 // far past what the adb tunnel buffers before the client's hang-up reaches the host
const bigServed = {} // url → { sent, closedEarly }
const pluginServer = http.createServer((req, res) => {
  pluginHits.push({ url: req.url, ua: String(req.headers['user-agent'] || '') })
  if (req.url === `/${PLUGIN_ID}.zip` && pluginZip) {
    res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': pluginZip.length })
    return res.end(pluginZip)
  }
  if (req.url === `/${BIG_DECLARED}.zip` || req.url === `/${BIG_ENDLESS}.zip`) {
    const declared = req.url === `/${BIG_DECLARED}.zip`
    const limit = declared ? BIG_DECLARED_BYTES : BIG_ENDLESS_STOP
    res.writeHead(200, { 'Content-Type': 'application/zip', ...(declared ? { 'Content-Length': limit } : {}) })
    const chunk = Buffer.alloc(256 * 1024, 0x50)
    const state = (bigServed[req.url] = { sent: 0, closedEarly: false })
    let open = true
    res.on('close', () => { open = false; state.closedEarly = state.sent < limit })
    const pump = () => {
      while (open && state.sent < limit) {
        state.sent += chunk.length
        if (!res.write(chunk)) return res.once('drain', pump)
      }
      if (open) res.end()
    }
    return pump()
  }
  res.writeHead(404); res.end('no')
})

const stubLog = [] // "METHOD /path body"
// Rewind stat (GET …/checkpoints): answered with an empty list; while `hold.checkpoints` is set the answers are parked
// in `hold.release` instead (the "user leaves while the stat is still loading" check lets them go later).
const hold = { checkpoints: false, release: [] }
// "Waiting for the user" index (GET …/agent/approvals/pending, polled by attentionStore): empty unless a check fills it.
const pending = { rev: 'e2e-0', sessions: [] }
// Cloud speech-to-text (POST …/brain/transcribe): answers a transcript, or the status a check sets.
const transcribe = { status: 200 }
// Voice calls: the catalog offers a call model only while the voice-call check runs (with one, an empty composer shows
// the call key in place of Send — the other checks were written against Send).
const callModel = { on: false }
const CALL_MODEL = { id: 'pr-e2e-voice', name: 'E2E Voice', apiModelId: 'qwen3.5-omni-flash-realtime' }
// The call's WebSocket (wss …/agent/realtime) cannot be answered by Fetch interception, so the page gets a stand-in for
// that one address: it opens, answers `start` with `ready`, counts what the page sends, and lets the check push frames
// (`__call.push`). Everything else keeps the real WebSocket. It also notes what the system said to the screen wake
// lock and keeps the AudioContexts the call makes, so the check can read their state.
const FAKE_CALL_SOCKET = `(() => {
  const Native = window.WebSocket
  const call = (window.__call = { opened: 0, closed: 0, frames: [], binary: 0, sockets: [], audio: [], wake: 'not asked' })
  class FakeCall {
    constructor(url, protocols) {
      call.opened++
      call.sockets.push({ url: String(url), protocols: protocols === undefined ? null : [].concat(protocols) })
      this.readyState = 0; this.binaryType = 'blob'; this.onopen = this.onclose = this.onmessage = this.onerror = null
      call.push = (data) => { if (this.readyState === 1 && this.onmessage) this.onmessage({ data }) }
      setTimeout(() => { if (this.readyState !== 0) return; this.readyState = 1; if (this.onopen) this.onopen({}) }, 50)
    }
    send(d) {
      if (typeof d !== 'string') { call.binary++; return }
      const f = JSON.parse(d)
      call.frames.push(f)
      if (f.type === 'start') setTimeout(() => call.push(JSON.stringify({ type: 'ready' })), 50)
    }
    close() {
      if (this.readyState === 3) return
      this.readyState = 3; call.closed++
      setTimeout(() => { if (this.onclose) this.onclose({ code: 1000, reason: '' }) }, 0)
    }
  }
  window.WebSocket = new Proxy(Native, { construct: (T, args) => (/\\/agent\\/realtime/.test(String(args[0])) ? new FakeCall(...args) : new T(...args)) })
  const Ctx = window.AudioContext
  window.AudioContext = new Proxy(Ctx, { construct: (T, args) => { const c = new T(...args); call.audio.push(c); return c } })
  if (navigator.wakeLock) {
    const ask = navigator.wakeLock.request.bind(navigator.wakeLock)
    navigator.wakeLock.request = (type) => { const p = ask(type); p.then(() => { call.wake = 'held' }, (e) => { call.wake = 'refused: ' + e.name }); return p }
  } else call.wake = 'no api'
})()`
// A run in flight, off unless a check names its session: the session then lists the run as running (GET …/agent/runs
// ?session_id=), its event stream (GET …/agent/runs/<id>/events?fromSeq=N) hands out `events` past N and ends — the
// client asks again 0.8 s later, like after any dropped stream — and answers to its approvals (POST …/approvals/<id>)
// are collected in `answers`.
const live = { sessionId: '', runId: 'e2e-run', assistantId: 'e2e-run-reply', events: [], answers: [] }
/** The account's cloud inbox, which is what the phone lists since 2026-11-12: the bundled Extend provides the inbox channel
 *  (`/brain/inbox/messages*`), and with it up the device-local list (`tangu_inbox_msgs`) is not read any more. Answered like
 *  the server (server/microserver/brain-api/cloudInbox.ts) and like the `stage:phone` fake (phone-stage.cjs): rows are
 *  broadcasts, ids `cloud:<broadcast id>`, sender forsion; `all` = not archived, newest first; the unread count's revision
 *  moves with every change. Empty until a check puts mail in. */
const cloudInbox = { rows: [] }
const utcStamp = (agoMs = 0) => new Date(Date.now() - agoMs).toISOString().slice(0, 19).replace('T', ' ')
const cloudMail = (id, title, body, createdAt = utcStamp()) => ({
  id: `cloud:${id}`, title, body, sender_kind: 'server', sender_id: 'forsion', origin_broadcast_id: id, read_at: null, archived_at: null, created_at: createdAt,
})
/** [status, body] for a route under /brain/inbox/messages, or undefined for one the server does not have. */
function cloudInboxAnswer(method, p, query, body) {
  const rows = cloudInbox.rows
  const live = rows.filter((m) => !m.archived_at)
  if (/\/brain\/inbox\/messages$/.test(p) && method === 'GET') {
    const filter = query.get('filter') || 'all'
    if (!['all', 'unread', 'archived'].includes(filter)) return [400, { detail: 'Invalid inbox filter' }]
    const out = filter === 'archived' ? rows.filter((m) => m.archived_at) : filter === 'unread' ? live.filter((m) => !m.read_at) : live
    return [200, { messages: [...out].sort((a, b) => b.created_at.localeCompare(a.created_at)), nextCursor: null }]
  }
  if (/\/brain\/inbox\/messages\/unread-count$/.test(p) && method === 'GET') {
    const latest = [...live].sort((a, b) => b.created_at.localeCompare(a.created_at))[0]
    return [200, { count: live.filter((m) => !m.read_at).length, latestId: latest?.id ?? null, latestCreatedAt: latest?.created_at ?? null, revision: rows.map((m) => `${m.id}:${m.read_at}:${m.archived_at}`).join('|') }]
  }
  if (/\/brain\/inbox\/messages\/read-all$/.test(p) && method === 'POST') { live.forEach((m) => { m.read_at = m.read_at || utcStamp() }); return [200, { ok: true }] }
  const one = p.match(/\/brain\/inbox\/messages\/([^/]+)$/)
  if (one && (method === 'PATCH' || method === 'DELETE')) {
    const raw = decodeURIComponent(one[1])
    if (!/^[0-9a-zA-Z-]{1,64}$/.test(raw)) return [400, { detail: 'Invalid message id' }]
    const keys = Object.keys(body || {})
    if (method === 'PATCH' && (!keys.length || keys.some((k) => !['read', 'archived'].includes(k) || typeof body[k] !== 'boolean'))) return [400, { detail: 'Expected read or archived booleans' }]
    const row = rows.find((m) => m.id === `cloud:${raw}`)
    if (!row) return [404, { detail: 'Message not found' }]
    if (method === 'DELETE') cloudInbox.rows = rows.filter((m) => m !== row)
    else {
      if ('read' in body) row.read_at = body.read ? utcStamp() : null
      if ('archived' in body) row.archived_at = body.archived ? utcStamp() : null
    }
    return [200, { ok: true }]
  }
  return undefined
}
let offerUpdate = false
const updateVersion = '99.0.0'
function installStub(cdp) {
  cdp.on('Fetch.requestPaused', (ev) => {
    const url = new URL(ev.request.url)
    const p = url.pathname
    const m = ev.request.method
    const body = ev.request.postData || ''
    stubLog.push(`${m} ${p}${body ? ' ' + body : ''}`)
    const json = (data) => cdp.send('Fetch.fulfillRequest', {
      requestId: ev.requestId, responseCode: 200,
      responseHeaders: [{ name: 'Content-Type', value: 'application/json' }, { name: 'Access-Control-Allow-Origin', value: '*' }],
      body: Buffer.from(JSON.stringify(data)).toString('base64'),
    }).catch(() => {})
    if (m === 'OPTIONS') {
      return cdp.send('Fetch.fulfillRequest', {
        requestId: ev.requestId, responseCode: 204,
        responseHeaders: [{ name: 'Access-Control-Allow-Origin', value: '*' }, { name: 'Access-Control-Allow-Headers', value: '*' }, { name: 'Access-Control-Allow-Methods', value: '*' }],
      }).catch(() => {})
    }
    if (offerUpdate && p.endsWith('/website/config')) return json({ platforms: {
      android: { version: updateVersion, filename: 'Forsion-android.apk' },
    } })
    if (p.endsWith('/website/releases')) return json({ releases: [{
      version: updateVersion, date: '2026-12-09',
      markdown: { zh: '## 找回本机项目\n\n打开在线智库后，在 Tangu 的「全部」里也能看到本机的 Agent、团队和项目。\n\n## 笔记块可以独立成页\n\n打开块菜单，就能把一段内容独立成页。改名时，相关双链会一起更新。' },
    }] })
    if (p.endsWith('/tags/v' + updateVersion)) return json({
      tag_name: 'v' + updateVersion, assets: [{ name: 'Forsion-android.apk', browser_download_url: 'https://example.test/Forsion-android.apk' }],
    })
    if (p.endsWith('/auth/me')) return json({ username: 'e2e', id: 'e2e', avatar: AVATAR })
    if (p.endsWith('/health')) return json({ ok: true, sandbox: 'e2e' })
    if (p.endsWith('/inbox/broadcasts')) return json({ broadcasts: [] }) // the old device-side pull; not used while the cloud channel is up
    if (/\/brain\/inbox\/messages(\/|$)/.test(p)) {
      let parsed = {}
      try { parsed = JSON.parse(body || '{}') } catch { parsed = null }
      const answer = parsed === null ? [400, { detail: 'Invalid JSON' }] : cloudInboxAnswer(m, p, url.searchParams, parsed)
      if (answer) {
        return cdp.send('Fetch.fulfillRequest', {
          requestId: ev.requestId, responseCode: answer[0],
          responseHeaders: [{ name: 'Content-Type', value: 'application/json' }, { name: 'Access-Control-Allow-Origin', value: '*' }],
          body: Buffer.from(JSON.stringify(answer[1])).toString('base64'),
        }).catch(() => {})
      }
    }
    if (p.endsWith('/agent/special/config')) return json({})
    if (dm.on && /\/agent\/solo\/agent\/e2e-agent\/open$/.test(p)) return json({ session: dmSolo, created: false })
    if (p.endsWith('/agent/agents') && m === 'GET') return json({ agents: [{ slug: 'e2e-agent', name: 'E2E Agent', description: 'Harness fixture', ...(dm.on ? { libraryDir: '/e2e/agent' } : {}) }, { slug: 'e2e-helper', name: 'E2E Helper', description: 'Second fixture' }] })
    if (p.endsWith('/agent/projects') && m === 'GET') return json({ projects: [{ name: 'E2E Alpha' }, { name: 'E2E Beta' }] })
    if (p.endsWith('/agent/sessions') && m === 'GET') return json({ sessions: url.searchParams.get('archived') === 'true' ? [] : sessions })
    const stream = p.match(/\/agent\/runs\/([^/]+)\/events$/)
    if (stream && live.sessionId && decodeURIComponent(stream[1]) === live.runId) {
      stubLog.pop() // asked for every 0.8 s while the run lasts: keep the log readable
      const from = Number(url.searchParams.get('fromSeq') || 0)
      return cdp.send('Fetch.fulfillRequest', {
        requestId: ev.requestId, responseCode: 200,
        responseHeaders: [{ name: 'Content-Type', value: 'text/event-stream' }, { name: 'Access-Control-Allow-Origin', value: '*' }],
        body: Buffer.from(live.events.filter((e) => e.seq > from).map((e) => `data: ${JSON.stringify(e)}\n\n`).join('')).toString('base64'),
      }).catch(() => {})
    }
    const decided = p.match(/\/agent\/runs\/([^/]+)\/approvals\/([^/]+)$/)
    if (decided && m === 'POST') {
      live.answers.push({ runId: decodeURIComponent(decided[1]), approvalId: decodeURIComponent(decided[2]), ...JSON.parse(body || '{}') })
      return json({ ok: true })
    }
    if (p.endsWith('/agent/runs')) {
      const running = live.sessionId && url.searchParams.get('session_id') === live.sessionId && !live.events.some((e) => e.type === 'done')
      return json({ runs: running ? [{ id: live.runId, status: 'running', assistant_message_id: live.assistantId }] : [] })
    }
    if (p.endsWith('/brain/transcribe') && m === 'POST') {
      if (transcribe.status === 200) return json({ text: ' e2e transcript ' })
      return cdp.send('Fetch.fulfillRequest', {
        requestId: ev.requestId, responseCode: transcribe.status,
        responseHeaders: [{ name: 'Content-Type', value: 'application/json' }, { name: 'Access-Control-Allow-Origin', value: '*' }],
        body: Buffer.from(JSON.stringify({ detail: '服务端的中文原话' })).toString('base64'),
      }).catch(() => {})
    }
    if (p.endsWith('/agent/approvals/pending')) return json(url.searchParams.get('rev') === pending.rev ? { rev: pending.rev, unchanged: true } : pending)
    if (p.endsWith('/agent/models') && m === 'GET') return json({ models: MODELS, directProviders: [], defaultModelId: MODELS[0].id, ...(callModel.on ? { realtimeModel: CALL_MODEL } : {}) })
    // fake market (only Forsion plugins are requested on the phone); install hands out the host download URL
    const mk = p.match(/\/market\/items(?:\/([^/]+))?(\/install)?$/)
    if (mk) {
      const type = url.searchParams.get('type')
      if (!mk[1]) return json({ items: marketCards.filter((c) => !type || c.type === type) })
      const card = marketCards.find((c) => c.id === decodeURIComponent(mk[1]))
      if (card && mk[2]) return json({ type: card.type, installSlug: card.installSlug, source: 'zip', downloadUrl: `${PLUGIN_HOST}/${card.id}.zip` })
      if (card) return json({ ...card, readme: `# ${card.name}\n\nA harness fixture: one view, two commands.` })
      const big = mk[1] && [BIG_DECLARED, BIG_ENDLESS].find((id) => id === decodeURIComponent(mk[1]))
      if (big && mk[2]) return json({ type: 'amadeus-plugin', installSlug: big, source: 'zip', downloadUrl: `${PLUGIN_HOST}/${big}.zip` })
    }
    if (/\/agent\/sessions\/[^/]+\/checkpoints$/.test(p) && m === 'GET') {
      const answer = () => json({ checkpoints: [] })
      if (hold.checkpoints) { hold.release.push(answer); return }
      return answer()
    }
    const cfg = p.match(/\/agent\/sessions\/([^/]+)\/config$/)
    if (cfg) {
      const id = decodeURIComponent(cfg[1])
      if (m === 'PATCH' || m === 'PUT') configs[id] = { ...(m === 'PUT' ? {} : configs[id]), ...JSON.parse(body || '{}') }
      return json({ agent_config: configs[id] || {} })
    }
    if (dmT.on && /\/agent\/sessions\/e2e-dm\/dm-topics$/.test(p) && m === 'GET') return json({ topics: dmT.tags })
    if (dmT.on && /\/agent\/sessions\/e2e-dm\/dm-topics\/rename$/.test(p) && m === 'POST') { const b = JSON.parse(body || '{}'); let n = 0; for (const t of dmT.tags) if (t.topic === b.from) { t.topic = b.to; t.manual = true; n++ } return json({ ok: true, changed: n }) }
    if (dmT.on && /\/agent\/sessions\/e2e-dm\/dm-topics\/move$/.test(p) && m === 'POST') { const b = JSON.parse(body || '{}'); let n = 0; for (const t of dmT.tags) if (b.messageIds.includes(t.messageId)) { t.topic = b.to; t.manual = true; n++ } return json({ ok: true, changed: n }) }
    if (/\/agent\/sessions\/[^/]+\/messages$/.test(p)) return json({ messages: layersChat && p.includes('/e2e-s2/') ? layersMessages : p.includes('/e2e-dm/') ? (dmT.on ? dmTopicMsgs : dmMessages) : p.includes('/e2e-s1/') ? messages : quietChat && p.includes('/e2e-s2/') ? quietMessages : [] })
    const one = p.match(/\/agent\/sessions\/([^/]+)$/)
    if (one && m === 'PATCH') {
      const s = sessions.find((x) => x.id === decodeURIComponent(one[1]))
      if (s) Object.assign(s, JSON.parse(body || '{}'), { updated_at: new Date().toISOString() })
      return json({ session: s })
    }
    return cdp.send('Fetch.failRequest', { requestId: ev.requestId, errorReason: 'ConnectionRefused' }).catch(() => {})
  })
  return cdp.send('Fetch.enable', { patterns: [API_PATTERN, 'https://forsion.net/api/website/releases*', 'https://api.github.com/repos/Changan-Su/Forsion/releases*'].map(urlPattern => ({ urlPattern, requestStage: 'Request' })) })
}
async function waitLog(since, pred, timeout = 5000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    const hit = stubLog.slice(since).find(pred)
    if (hit) return hit
    await h.pause(200)
  }
  return null
}

const dom = {
  shellUp: "!!document.querySelector('.shell-host .mb-shell')",
  view: "document.querySelector('.mb-main > .mb-view')?.dataset.view || ''",
  mode: 'document.documentElement.dataset.mode',
}
const ui = () => h.nodes(OUT)
// The activity class keeps its name under any applicationId (`-PnativePreview` installs com.forsion.tangu.nativepreview):
// PKG=com.forsion.tangu.nativepreview runs the same harness against the side-by-side preview package.
// AppActivity is the activity itself; `.MainActivity` is only the default home screen entry and goes away with the app icon.
// ACTIVITY_CLASS=MainActivity runs this harness against a build from before that (≤ 2.13.x), for comparisons.
const ACTIVITY_CLASS = process.env.ACTIVITY_CLASS || 'AppActivity'
const ACTIVITY = `${PKG}/com.forsion.tangu.${ACTIVITY_CLASS}`
/** From here on, count the native sheets presented (every plugin call goes through Capacitor.nativePromise). */
const presentCounter = `(() => { const C = window.Capacitor; if (!C.__countsPresents) { C.__countsPresents = true; const np = C.nativePromise.bind(C); C.nativePromise = (p, m, o) => { if (p === 'NativeSheet' && m === 'present') C.__presents = (C.__presents || 0) + 1; return np(p, m, o) } } C.__presents = 0; return true })()`
const resumed = () => h.adb('shell', 'dumpsys', 'activity', 'activities').split('\n').some((l) => l.includes('topResumedActivity=') && l.includes(` ${PKG}/`))
const webViewNode = (list) => list.find((n) => n.class === 'android.webkit.WebView')
const sheetOpen = (list) => !!h.byId(list, 'nativeSheet.sheet')
/** Poll uiautomator until the native sheet is (not) there. One dump normally takes ~1 s, but uiautomator first waits
 *  for the UI to go idle and a busy WebView can hold a single dump for several seconds: the window is generous, and a
 *  timeout reports how many dumps fit in it (1–2 dumps = the dumps were slow, not the sheet). */
async function waitSheet(open = true, timeout = 12000) {
  const start = Date.now()
  const took = []
  let list = []
  let hit = false
  while (!hit && Date.now() - start < timeout) {
    const t = Date.now()
    list = h.nodes(OUT)
    took.push(Date.now() - t)
    hit = sheetOpen(list) === open
    if (!hit) await h.pause(250)
  }
  assert.ok(hit, `native sheet did not ${open ? 'open' : 'close'} (${took.length} uiautomator dumps in ${Date.now() - start} ms: ${took.join(', ')} ms)`)
  if (Date.now() - start > 6000) console.log(`  (slow sheet wait: ${Date.now() - start} ms over ${took.length} dumps: ${took.join(', ')} ms)`)
  await h.pause(open ? 450 : 200) // let the slide-in settle before screenshots / taps
  return open ? ui() : list
}
async function tapId(id, list) {
  const n = h.byId(list || ui(), id)
  assert.ok(n, `node missing: ${id}`)
  h.tapNode(n)
}
/** The fixture account's picture: 8×8 solid magenta. The native top bar must show it (see pixelAt), not the initial. */
const AVATAR = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR42mP4z/AfK2IYWhIA0ad/gQofP30AAAAASUVORK5CYII='
/** One screen pixel (raw screencap: width, height, format[, colour space] header, then RGBA rows). */
function pixelAt(x, y) {
  const raw = h.adbBuffer('exec-out', 'screencap')
  const w = raw.readUInt32LE(0)
  const o = raw.length - w * raw.readUInt32LE(4) * 4 + (y * w + x) * 4
  return { r: raw[o], g: raw[o + 1], b: raw[o + 2] }
}
/** Vibrations the system recorded for the app ("Recent vibrations" of `dumpsys vibrator_manager`), one line each; null on
 *  a device that keeps no such list. Each carries the View haptic constant that asked for it: 4 = CLOCK_TICK, 0 = LONG_PRESS. */
function hapticLog() {
  const dump = h.adb('shell', 'dumpsys', 'vibrator_manager')
  const at = dump.indexOf('Recent vibrations:')
  if (at < 0) return null
  const end = dump.indexOf('Aggregated vibration history', at)
  return dump.slice(at, end < 0 ? undefined : end).split('\n').filter((l) => l.includes(PKG) && l.includes('performHapticFeedback(constant='))
}
/** The constants of the vibrations recorded since `before` (a hapticLog()); null where there is no list. A record is
 *  told apart by its creation + start times (its status and end are filled in later). */
function hapticsSince(before) {
  const now = hapticLog()
  if (!before || !now) return null
  const key = (l) => `${l.trim().slice(0, 18)}|${(l.match(/start: (\S+)/) || [])[1]}`
  const old = new Set(before.map(key))
  return now.filter((l) => !old.has(key(l))).map((l) => Number(l.match(/constant=(\d+)/)[1]))
}
const within = (outer, n) => n !== outer && n.rect.left >= outer.rect.left && n.rect.right <= outer.rect.right && n.rect.top >= outer.rect.top && n.rect.bottom <= outer.rect.bottom
/**
 * A merged Compose button with content of its own (the tab count) carries its label on a child node: read the node,
 * else its children — the untagged nodes that follow it in the dump. "Inside" is judged by the child's centre: the
 * child has the button's layout rectangle, the button reports the part of its touch target no neighbour claimed (a
 * 40dp button in a capsule: 48dp tall, cut at the side where the next button begins), so the child can stick out.
 */
const descOf = (list, id) => {
  const n = h.byId(list, id)
  if (!n || n['content-desc']) return n ? n['content-desc'] : ''
  for (const c of list.slice(list.indexOf(n) + 1)) {
    if (c['resource-id'] || c.rect.cx < n.rect.left || c.rect.cx > n.rect.right || c.rect.cy < n.rect.top || c.rect.cy > n.rect.bottom) break
    if (c['content-desc']) return c['content-desc']
  }
  return ''
}
const ids = (list, prefix = 'nativeSheet.item.') => h.byIdPrefix(list, prefix).map((n) => n['resource-id'].slice(prefix.length))
const hasCjk = (list) => list.some((n) => /[一-鿿]/.test(`${n.text || ''}${n['content-desc'] || ''}`))
const textOf = (list, id) => h.byId(list, id)?.text || ''
/** Visible label of a sheet row (merged Compose rows keep their text on child nodes). */
const rowLabel = (list, id) => { const n = h.byId(list, id); return n ? (n.text || list.filter((c) => within(n, c) && c.text).map((c) => c.text).join(' ')) : '' }
/** Clear a prefilled native text field and type ASCII (adb `input text` cannot type spaces: use %s). */
function retype(text) {
  h.adb('shell', 'input', 'keyevent', ...Array(40).fill('67'))
  h.adb('shell', 'input', 'text', text.replace(/ /g, '%s'))
}
const tabCountText = (list) => {
  const n = h.byId(list, 'nativeChrome.tabs')
  return n ? (n.text || list.find((c) => c !== n && c.text && /^\d+$/.test(c.text) && c.rect.left >= n.rect.left && c.rect.right <= n.rect.right && c.rect.top >= n.rect.top && c.rect.bottom <= n.rect.bottom)?.text || '') : ''
}

;(async () => {
  assert.ok(h.adb('shell', 'pm', 'path', PKG).includes('package:'), `${PKG} is not installed`)
  // Which build this run is about. The emulator is shared: `adb install -r` of a package with a lower version code is
  // refused ("version downgrade") and leaves whoever's build was there — the run then tests that one, without a word.
  { const info = h.adb('shell', 'dumpsys', 'package', PKG); const of = (re) => (info.match(re) || [])[1] || '?'
    console.log(`package: ${PKG} ${of(/versionName=(\S+)/)} (code ${of(/versionCode=(\d+)/)}), installed ${of(/lastUpdateTime=(.+)/)}`) }
  h.adb('shell', 'am', 'force-stop', PKG)
  try { h.adb('shell', 'cmd', 'statusbar', 'collapse') } catch { /* no shade service */ } // a shade left open covers the app: uiautomator would read the shade
  // The camera check walks the system's permission question (refuse once, then allow). It is only asked while the app
  // neither holds the permission nor was refused for good, so the app's own grant is reset here — before the app starts:
  // revoking a held permission ends the process.
  for (const args of [['revoke', PKG, 'android.permission.CAMERA'], ['clear-permission-flags', PKG, 'android.permission.CAMERA', 'user-set', 'user-fixed']]) {
    try { h.adb('shell', 'pm', ...args) } catch { /* not held / a shell without the command */ }
  }
  // The island asks for the notification permission on its first run. The notification checks read what the system
  // holds, so the app has it from the start (its own runtime permission, like the camera above).
  try { h.adb('shell', 'pm', 'grant', PKG, 'android.permission.POST_NOTIFICATIONS') } catch { /* before Android 13: not a runtime permission */ }
  h.adb('shell', 'am', 'start', '-n', ACTIVITY)
  let cdp = await h.connect(PKG)
  await cdp.send('Page.enable')
  // Remember what we overwrite; restored at the end.
  const saved = await cdp.eval(`(async () => ({
    token: (await Capacitor.Plugins.Preferences.get({ key: 'forsion_token' })).value,
    locale: localStorage.getItem('tangu_locale'), pref: localStorage.getItem('forsion_theme_pref'), legacy: localStorage.getItem('forsion_theme'),
    onboarding: localStorage.getItem('forsion_tangu_onboarding_done'),
  }))()`)
  const seed = (locale) => cdp.eval(`(async () => {
    await Capacitor.Plugins.Preferences.set({ key: 'forsion_token', value: 'e2e-native-shell.fake.token' })
    localStorage.setItem('forsion_tangu_onboarding_done', '1')
    localStorage.setItem('tangu_locale', '${locale}')
    localStorage.setItem('forsion_theme_pref', 'light'); localStorage.setItem('forsion_theme', 'light')
    return true
  })()`)
  await seed('zh')
  await installStub(cdp)
  // plugin flow: package zip (wrapped in a folder like a GitHub archive), host server, device → host port
  const runAs = (...args) => { try { return h.adb('shell', 'run-as', PKG, ...args) } catch (e) { return `${e.stdout || ''}${e.stderr || ''}` || String(e.message) } }
  const cleanPluginFiles = () => runAs('rm', '-rf', `files/plugins/${PLUGIN_ID}`, `files/plugins-data/${PLUGIN_ID}.json`, `files/plugins-data/${PLUGIN_ID}.json.alt`)
  {
    const z = new JSZip()
    z.file(`${PLUGIN_ID}-main/manifest.json`, JSON.stringify({ id: PLUGIN_ID, name: 'E2E Native Hello', version: '1.0.0', apiVersion: 1 }))
    z.file(`${PLUGIN_ID}-main/main.js`, PLUGIN_MAIN)
    z.file(`${PLUGIN_ID}-main/icon.png`, solidPng(64, PLUGIN_ICON_RGB))
    z.file(`${PLUGIN_ID}-main/spaces/desk/space.json`, PLUGIN_SPACE_JSON)
    z.file(`${PLUGIN_ID}-main/spaces/long/space.json`, PLUGIN_SPACE_LONG_JSON)
    pluginZip = Buffer.from(await z.generateAsync({ type: 'uint8array' }))
    z.file(`${PLUGIN_ID}-main/manifest.json`, JSON.stringify({ id: PLUGIN_ID, name: 'E2E Native Hello', version: '1.0.1', apiVersion: 1 }))
    pluginZipV2 = Buffer.from(await z.generateAsync({ type: 'uint8array' }))
  }
  // system file picker fixtures: generated here, pushed to shared storage, removed again at the end
  const crypto = require('node:crypto')
  const PICK = {
    small: { name: 'e2e-pick-small.txt', dir: 'Download', data: Buffer.from('Forsion native picker fixture: small\n') },
    // the multi-select step needs a name not in the composer yet: a second file of an existing name is skipped
    small2: { name: 'e2e-pick-small-2.txt', dir: 'Download', data: Buffer.from('Forsion native picker fixture: small, the second\n') },
    mid: { name: 'e2e-pick-1m.bin', dir: 'Documents', data: crypto.randomBytes(1024 * 1024) },
    big: { name: 'e2e-pick-big.bin', dir: 'Download', data: crypto.randomBytes(26 * 1024 * 1024) }, // past the 25 MB per-file cap
    photo: { name: 'e2e-pick-photo.png', dir: 'Pictures', data: Buffer.from(AVATAR.split(',')[1], 'base64') }, // the photo picker lists indexed images only
  }
  /** MediaStore learns about a pushed / removed file from this broadcast (deprecated for apps, still honoured from the shell). */
  const mediaScan = (f) => { try { h.adb('shell', 'am', 'broadcast', '-a', 'android.intent.action.MEDIA_SCANNER_SCAN_FILE', '-d', `file:///sdcard/${f.dir}/${f.name}`) } catch { /* best effort */ } }
  const pickTmp = path.join(OUT, 'pick-fixtures')
  const pushPickFixtures = () => {
    fs.mkdirSync(pickTmp, { recursive: true })
    for (const f of Object.values(PICK)) {
      fs.writeFileSync(path.join(pickTmp, f.name), f.data)
      f.sha256 = crypto.createHash('sha256').update(f.data).digest('hex')
      h.adb('push', path.join(pickTmp, f.name), `/sdcard/${f.dir}/${f.name}`)
    }
    fs.rmSync(pickTmp, { recursive: true, force: true })
    mediaScan(PICK.photo)
  }
  const removePickFixtures = () => {
    for (const f of Object.values(PICK)) { try { h.adb('shell', 'rm', '-f', `/sdcard/${f.dir}/${f.name}`) } catch { /* not there */ } }
    mediaScan(PICK.photo) // drops its MediaStore row
  }
  await new Promise((resolve, reject) => { pluginServer.once('error', reject); pluginServer.listen(PLUGIN_PORT, '127.0.0.1', resolve) })
  if (!process.env.PLUGIN_HOST) h.adb('reverse', `tcp:${PLUGIN_PORT}`, `tcp:${PLUGIN_PORT}`)
  cleanPluginFiles() // leftovers of an aborted earlier run
  const reload = async () => {
    await cdp.send('Page.reload', { ignoreCache: true })
    await h.pause(800)
    assert.ok(await h.waitPage(cdp, dom.shellUp, 20000), 'shell did not mount after reload')
    h.adb('shell', 'am', 'start', '-n', ACTIVITY) // back to front if anything else took it
    const r = await h.waitNodes((l) => h.byId(l, 'nativeChrome.bar'), { timeout: 10000 })
    assert.ok(r.hit, 'native bar did not appear')
    await h.pause(600)
  }
  await reload()
  if (HOLD) {
    // The stubs live in this process (it answers the app's requests): it has to stay. Ended by the clock or by
    // deleting the flag file — not by a signal, so that the restore below still runs.
    const flag = path.join(OUT, 'holding')
    fs.writeFileSync(flag, 'delete this file to end the hold\n')
    console.log(`holding the stubbed app for ${HOLD} min — delete ${flag} to end it sooner`)
    for (const end = Date.now() + HOLD * 60000; Date.now() < end && fs.existsSync(flag);) await new Promise((r) => setTimeout(r, 1000))
    fs.rmSync(flag, { force: true })
    console.log('hold over — putting the device back')
  }

  // ── WebView helpers. The page has CSS zooms (body 1.15, drawer body 1.15). With `currentCSSZoom` (WebView 128+, and older
  //    ones through src/legacyZoom.ts) rects are in screen dp: × dpr = device px. An app built without legacyZoom.ts on an
  //    older WebView reports them divided by the cumulative zoom, which `z` puts back.
  /** Tap a page element like a finger would (real touch → real user activation), once it stops moving. */
  async function tapEl(expr) { const p = await elPoint(expr); h.tapAt(p.x, p.y) }
  /** Device-pixel centre of a page element, once it stops moving. */
  async function elPoint(expr) {
    const measure = () => cdp.eval(`(() => { const el = ${expr}; if (!el) return null; el.scrollIntoView({ block: 'nearest' }); const r = el.getBoundingClientRect()
      let z = 1; if (!('currentCSSZoom' in Element.prototype)) for (let e = el; e; e = e.parentElement) z *= parseFloat(getComputedStyle(e).zoom) || 1
      return { x: (r.left + r.width / 2) * z, y: (r.top + r.height / 2) * z, dpr: devicePixelRatio } })()`)
    let r = await measure()
    for (let i = 0; i < 20 && r; i++) {
      await h.pause(150)
      const n = await measure()
      if (n && Math.abs(n.x - r.x) < 0.5 && Math.abs(n.y - r.y) < 0.5) { r = n; break }
      r = n
    }
    assert.ok(r, `element missing: ${expr}`)
    const wv = webViewNode(ui())
    return { x: Math.round(wv.rect.left + r.x * r.dpr), y: Math.round(wv.rect.top + r.y * r.dpr) }
  }
  /** Keep a finger on a page element (Android WebView → `contextmenu`): how a list row's menu opens on the phone,
   *  where the rows carry no ⋯ (layout two: long-press, or the tray a left swipe shows). */
  async function holdEl(expr, ms = 900) { const p = await elPoint(expr); await h.holdAt(p.x, p.y, ms) }
  /** Drag across a page element with a real finger: `dx` / `dy` in dp from its centre. */
  async function swipeEl(expr, dx, dy = 0, ms = 260) {
    const p = await elPoint(expr)
    h.adb('shell', 'input', 'swipe', String(p.x), String(p.y), String(Math.round(p.x + dx * density)), String(Math.round(p.y + dy * density)), String(ms))
    await h.pause(500)
  }
  /** The day section ('pinned' | 'today' | …) a phone list row sits under; null when the list has no sections. */
  const sectionOf = (rowE) => `(() => { let e = ${rowE}; e = e?.closest('.pl-swipe') || e
    while (e && !e.matches('.pl-sec')) e = e.previousElementSibling; return e ? e.dataset.section : null })()`
  const imeShown = () => /mInputShown=true/.test(h.adb('shell', 'dumpsys', 'input_method'))
  /** Home on the phone: the input is one pill until it is tapped. Fold an opened composer back (a touch outside it). */
  const homeFolded = "getComputedStyle(document.querySelector('.hp-root .hp-composer')).display === 'none'"
  async function foldHomeComposer() {
    if (await cdp.eval(homeFolded)) return
    const greet = await elPoint("document.querySelector('.hp-root .hp-greet')")
    h.tapAt(greet.x, greet.y)
    assert.ok(await h.waitPage(cdp, homeFolded, 4000), 'a touch on the page did not fold the composer back into the pill')
  }
  /** Notes vault side ('local' = the device's own vault, no server in it). Raced against a timer: a switch that never
   *  settles is reported as that, not as the bridge's "Promise was collected". */
  const switchVault = async (to) => {
    const r = await cdp.eval(`Promise.race([window.amadeusVaultMode.switch(${JSON.stringify(to)}).then(() => 'done', (e) => 'rejected: ' + e), new Promise((r) => setTimeout(() => r('still pending after 15 s'), 15000))])`)
    assert.equal(r, 'done', `vault switch to ${to}: ${r} (side now ${await cdp.eval('window.amadeusVaultMode.side')})`)
  }
  const drawerOpen = "!!document.querySelector('.mb-drawer--left.open')"
  // Two-level navigation (a Space with a left list): `.mb-shell[data-nav]` is 'list' (the Space's first level, the left
  // panel full-screen, bottom bar shown) or 'detail' (its main view, no bottom bar, the left button goes back).
  // Without the attribute the Space has no list level: its main view is the first level and a left panel is a drawer.
  const nav = "document.querySelector('.mb-shell')?.dataset.nav || ''"
  /** Show the left panel: a two-level Space's list (from its detail page: the back arrow) or a drawer Space's drawer.
   *  A Space without a left panel (Home) has neither: use Tangu's list. */
  /** The Apps / Me page covers the Space it was opened over (a row there — settings, the Unit switcher — returns to it):
   *  tap that Space (its dock cell, or its tile on Apps) to be on it again, with nothing on top. */
  async function leavePhonePage() {
    if (!(await cdp.eval(anyPhonePage))) return
    await tapSpace(await cdp.eval("document.querySelector('.mb-shell').dataset.space"))
    assert.ok(await h.waitPage(cdp, `!(${anyPhonePage})`, 5000), 'the Apps / Me page did not close')
    await h.pause(500)
  }
  async function openDrawer() {
    await leavePhonePage()
    if (await cdp.eval(drawerOpen)) return
    if (!h.byId(ui(), 'nativeChrome.left')) {
      // toSpace goes through here from a detail page: without the bar's back key there it would call back into this forever
      assert.notEqual(await cdp.eval(nav), 'detail', 'a detail page without the native back key: cannot get back to the list')
      await toSpace('tangu'); return
    }
    await tapId('nativeChrome.left')
    assert.ok(await h.waitPage(cdp, drawerOpen, 5000), 'drawer did not open')
    await h.pause(500)
  }
  /** Leave the left panel. On a two-level Space that means entering its main page — through the tabs sheet when there
   *  is one (two or more tabs), which needs no particular list item; on a drawer Space system back closes the drawer. */
  async function closeDrawer() {
    await leavePhonePage()
    if (!(await cdp.eval(drawerOpen))) return
    if ((await cdp.eval(nav)) === 'list') {
      if (h.byId(ui(), 'nativeChrome.tabs')) {
        await tapId('nativeChrome.tabs')
        const cur = h.byIdPrefix(await waitSheet(true), 'nativeSheet.item.tab:').find((n) => n.checked === 'true')
        assert.ok(cur, 'no active tab row to enter the main page with')
        h.tapNode(cur)
        await waitSheet(false)
      } else {
        // One tab = no count button. In the way a user gets there: the row of what is open, else the main button (new chat).
        const row = `(document.querySelector('.mb-drawer--left .t2s-srow.active') || document.querySelector('.mb-drawer--left [data-act="list-fab"], .mb-drawer--left [data-act="new-chat"]'))`
        assert.ok(await cdp.eval(`!!${row}`), 'one tab, no open row and no main button: nothing leads into the main page')
        await tapEl(row)
      }
    } else h.key(4)
    assert.ok(await h.waitPage(cdp, `!(${drawerOpen})`, 5000), 'drawer stayed open')
    await h.pause(500)
  }
  /** A phone's dock is five fixed cells since 2026-11-19 (Home · Chats · Notes · Apps · Me, lcl phoneDock.ts): the last two
   *  open whole pages drawn by the WebView (`.mb-phonepage[data-phone-page]`, mobile/src/phonePages.tsx). What the avatar
   *  menu held (account, settings, the Unit switcher, theme, command panel) is on Me; the store and the other launchers
   *  on Apps, achievements / events / feedback on Me. The dock is on first-level pages only: from a detail page go back
   *  to the Space's list first. */
  const phonePageOpen = (which) => `!!document.querySelector('.mb-phonepage[data-phone-page="${which}"]')`
  const anyPhonePage = "!!document.querySelector('.mb-phonepage')"
  async function openPhonePage(which) {
    if ((await cdp.eval(nav)) === 'detail') await openDrawer()
    if (await cdp.eval(phonePageOpen(which))) return
    const cell = h.byId(await waitDock(), `nativeChrome.space.@${which}`)
    assert.ok(cell, `the dock has no "${which}" cell (${dockCells(ui()).map(idOfCell)})`)
    h.tapNode(cell)
    assert.ok(await h.waitPage(cdp, phonePageOpen(which), 5000), `the ${which} page did not open`)
    await h.pause(500)
  }
  const pageRowExpr = (id) => `document.querySelector('.mb-phonepage [data-row=${JSON.stringify(id)}]')`
  const pageRows = () => cdp.eval("JSON.stringify([...document.querySelectorAll('.mb-phonepage [data-row]')].map((r) => r.dataset.row))")
  /** Tap a row of the Apps / Me page (its account rows arrive a moment after the page: the quota is asked for). */
  async function pageItem(which, id) {
    await openPhonePage(which)
    assert.ok(await h.waitPage(cdp, `!!${pageRowExpr(id)}`, 6000), `no "${id}" row on the ${which} page (${await pageRows()})`)
    await tapEl(pageRowExpr(id))
  }
  /** What the avatar menu held: a row of the Me page. */
  const accountItem = (id) => pageItem('me', id)
  /** The shell's own bar is up again (a page's bar is gone): no page back, and the dock (first level) or the left
   *  button (detail). On a phone ⋯ is no anchor any more: it holds only the page's own things and a first-level page
   *  has none (2026-11-18), so it is not drawn there. */
  const shellBar = (l) => !!h.byId(l, 'nativeChrome.bar') && !h.byId(l, 'nativeChrome.back') && !!(h.byId(l, 'nativeChrome.dock') || h.byId(l, 'nativeChrome.account') || h.byId(l, 'nativeChrome.left'))
  const shellBack = async (what = 'shell bar did not return') => assert.ok((await h.waitNodes((l) => (shellBar(l) ? l : null), { timeout: 5000 })).hit, what)
  /** Me → command panel (on a phone it left ⋯ with the theme switch for the avatar menu, 2026-11-18; that menu is the Me page since 11-19). */
  async function openPalette() {
    await accountItem('rb-cmd')
    assert.ok(await h.waitPage(cdp, "!!document.querySelector('.cmd-input')", 5000), 'the command panel did not open')
  }
  /** The command panel's field, ready to type into. Opened from a row of the Me page (a WebView tap) the field takes the
   *  focus at once and the keyboard comes up straight away, moving the panel while it rises: a tap measured before it
   *  settles lands on a command row and runs it. So wait for the keyboard; tap only when the field does not have it. */
  async function focusPaletteInput() {
    for (let i = 0; i < 15 && !imeShown(); i++) await h.pause(200)
    await h.pause(500)
    if (!imeShown() || !(await cdp.eval("document.activeElement === document.querySelector('.cmd-input')"))) await tapEl("document.querySelector('.cmd-input')")
    await h.pause(500)
  }
  /** Command panel → the first row whose text includes `match` (typed: `query`, ASCII). */
  async function paletteRun(query, match) {
    await openPalette()
    await focusPaletteInput()
    h.adb('shell', 'input', 'text', query.replace(/ /g, '%s'))
    const row = `[...document.querySelectorAll('.cmd-item')].find((r) => r.textContent.includes(${JSON.stringify(match)}))`
    assert.ok(await h.waitPage(cdp, `!!${row}`, 5000), `the command panel does not list "${match}" (${await cdp.eval("JSON.stringify([...document.querySelectorAll('.cmd-item')].map((r) => r.textContent.trim()).slice(0, 8))")}; panel ${await cdp.eval("JSON.stringify({ open: !!document.querySelector('.cmd-input'), value: document.querySelector('.cmd-input')?.value ?? null, focus: document.activeElement?.className || document.activeElement?.tagName, page: document.querySelector('.mb-phonepage')?.dataset.phonePage || null, space: document.querySelector('.mb-shell')?.dataset.space })")})`)
    if (imeShown()) { h.key(4); await h.pause(600) }
    await tapEl(row)
  }
  /** The dock's cells from left to right (a phone: home, tangu, amadeus, @apps, @me; a rail / an older build: Spaces + `nativeChrome.spacesAll`). */
  const dockCells = (list) => h.byIdPrefix(list, 'nativeChrome.space.').sort((a, b) => a.rect.left - b.rect.left)
  const idOfCell = (n) => n['resource-id'].slice('nativeChrome.space.'.length)
  /** Marked as the one you are in / the one that is on. A tab reports `selected`; any other role reports the same state as `checked`. */
  const isOn = (n) => n?.selected === 'true' || n?.checked === 'true'
  /** The name a dock cell shows: the cell is one button, its name a text node inside it. */
  const cellName = (list, cell) => list.find((n) => n !== cell && n.text && within(cell, n))?.text || ''
  const waitDock = async () => {
    // The dock is away while a keyboard or an overlay is up and returns a moment after it leaves: wait, do not judge the first dump.
    const up = await h.waitNodes((l) => (h.byId(l, 'nativeChrome.dock') ? l : null), { timeout: 8000 })
    assert.ok(up.hit, 'no native dock')
    return up.hit
  }
  /** The sheet behind the dock's "all" cell, opened: every Space is a tile `nativeSheet.item.space:<id>`. */
  async function openAllSpaces() {
    const all = h.byId(await waitDock(), 'nativeChrome.spacesAll')
    assert.ok(all, 'the dock has no "all" cell')
    h.tapNode(all)
    return waitSheet(true)
  }
  /** The launchers that left ⋯ on a phone: the store and the rest on the Apps page; achievements, events, feedback on Me. */
  async function allItem(id) {
    await openPhonePage('apps')
    await pageItem((await cdp.eval(`!!${pageRowExpr(id)}`)) ? 'apps' : 'me', id)
  }
  /** The Apps page's Spaces in the order drawn: the frequent row, then the rest. */
  const appsTiles = () => cdp.eval("[...document.querySelectorAll('.mb-phonepage .pp-tile[data-space]')].map((t) => t.dataset.space)")
  /** Ids of every Space, the dock's first (list order), then the Apps page's. Ends on Home when it had to open that page. */
  async function allSpaceIds() {
    const list = await waitDock()
    const inDock = dockCells(list).map(idOfCell).filter((id) => !id.startsWith('@'))
    if (!h.byId(list, 'nativeChrome.space.@apps')) return inDock
    await openPhonePage('apps')
    const ids = await appsTiles()
    h.key(4) // back on the Apps page = Home
    assert.ok(await h.waitPage(cdp, `!(${anyPhonePage})`, 5000), 'system back left the Apps page open')
    await h.pause(400)
    return [...inDock, ...ids.filter((id) => !inDock.includes(id))]
  }
  /** Tap a Space: its cell in the dock, or — when the dock does not hold it — its tile on the Apps page. */
  async function tapSpace(id) {
    const cell = h.byId(await waitDock(), `nativeChrome.space.${id}`)
    if (cell) { h.tapNode(cell); return }
    await openPhonePage('apps')
    const tile = `document.querySelector('.mb-phonepage .pp-tile[data-space=${JSON.stringify(id)}]')`
    assert.ok(await cdp.eval(`!!${tile}`), `Space "${id}" is neither in the native dock nor on the Apps page`)
    await tapEl(tile)
  }
  /** Which Spaces stand in the dock is the user's choice, kept on the device: `picks` = ids besides Home, null = as shipped.
   *  The bar is sent again on the next shell change — a Space switch does it. */
  const setDockPicks = (picks) => cdp.eval(`(${picks ? `localStorage.setItem('lcl_dock_pins_v1', ${JSON.stringify(JSON.stringify(picks))})` : "localStorage.removeItem('lcl_dock_pins_v1')"}, true)`)
  /** Switch Space. Ends on its first level: the list of a two-level Space (left panel open), else its main view. */
  async function toSpace(id) {
    // The bottom bar exists on a Space's first level only: from a detail page go back to the list first.
    if ((await cdp.eval(nav)) === 'detail') await openDrawer()
    if (await cdp.eval("!!document.querySelector('.mb-shell[data-nav=list] .mb-drawer--left .agents-roster')")) {
      await tapId('nativeChrome.left')
      assert.ok(await h.waitPage(cdp, "!!document.querySelector('.mb-drawer--left .t2o-agents-entry')", 6000), 'back from Agents did not show sessions')
      await h.pause(500)
    }
    // The shell mirrors the active Space on `.mb-shell[data-space]`.
    const active = `document.querySelector('.mb-shell')?.dataset.space === ${JSON.stringify(id)} && !(${anyPhonePage})`
    if (!(await cdp.eval(active))) {
      await tapSpace(id)
      assert.ok(await h.waitPage(cdp, active, 6000), `Space "${id}" did not become active`)
      await h.pause(1200)
    }
    assert.notEqual(await cdp.eval(nav), 'detail', `Space "${id}" did not land on its first level`)
  }
  /** Tangu Space with its drawer open and the fixture session rows listed. */
  async function tanguDrawer() {
    await toSpace('tangu')
    // a group collapsed by the user (or an earlier run) stays collapsed: expand the projectless group
    await cdp.eval(`(() => { if (document.querySelector('.mb-drawer--left .t2s-srow')) return true; try { localStorage.removeItem('forsion_tangu_collapsed_projects') } catch {}
      const g = [...document.querySelectorAll('.mb-drawer--left .t2s-group')].find((e) => e.textContent.includes('无项目') || /project/i.test(e.textContent)); g?.querySelector('button')?.click(); return true })()`)
    assert.ok(await h.waitPage(cdp, `!!${rowExpr('E2E Session One')}`, 10000), `fixture sessions not listed (stub: ${stubLog.slice(-8).join(' | ')})`)
    await h.pause(500)
  }
  const rowExpr = (title) => `[...document.querySelectorAll('.mb-drawer--left .t2s-srow')].find((e) => e.textContent.includes(${JSON.stringify(title)}))`
  async function openChat(title) {
    await tanguDrawer()
    await tapEl(rowExpr(title))
    assert.ok(await h.waitPage(cdp, `!(${drawerOpen}) && !!document.querySelector('.model-pill-btn')`, 8000), `chat "${title}" did not open`)
    await h.pause(800)
  }
  /** The model key's menu (rows: model / thinking effort / mode, each a page of its own): opens it, enters `row`'s
   *  page and waits for `landmark` there. The mode has no key of its own on the phone's input card. */
  async function hubPage(row, landmark) {
    await tapEl("document.querySelector('.model-pill-btn')")
    const root = await waitSheet(true)
    assert.ok(h.byId(root, `nativeSheet.item.${row}`), `the model key's menu has no "${row}" row: ${ids(root)}`)
    await tapId(`nativeSheet.item.${row}`, root)
    const page = await h.waitNodes((l) => (landmark(l) ? l : null), { timeout: 5000 })
    assert.ok(page.hit, `the "${row}" page did not open: ${ids(page.nodes)}`)
    await h.pause(400) // it slides in: a tap aimed at where a row was a moment ago lands on nothing
    return { root, page: ui() }
  }
  const sheetItem = (id) => (l) => h.byId(l, `nativeSheet.item.${id}`)
  const dangerKey = "document.querySelector('.model-pill-wrap').classList.contains('is-danger')"
  // The organizer and Continue live on Classic Home. The portable picker defaults to Daily planner.
  // Which home page shows is a preference (the picker; Daily planner unless chosen). Going back to Home is right with either.
  const onHome = "document.querySelector('.mb-shell')?.dataset.space === 'home' && !document.querySelector('.mb-phonepage')"
  const classicShown = `${onHome} && !!document.querySelector('.hp-root .hp-greet')`
  const homeShown = `${onHome} && !!document.querySelector('.hp-root .hp-greet, .home-portable-picker')`
  async function goHome() {
    if (await cdp.eval(classicShown)) return
    await toSpace('home')
    await closeDrawer()
    await h.waitPage(cdp, `(${classicShown}) || !!document.querySelector('.home-portable-picker')`, 6000)
    await cdp.eval(`(() => {
      const picker = document.querySelector('.home-portable-picker')
      if (!picker || picker.value === 'classic') return false
      // Select through React, then restore the preference immediately. Only this mount changes.
      const before = new Map(Object.keys(localStorage).filter(k => k.startsWith('forsion.home.portable.')).map(k => [k, localStorage.getItem(k)]))
      picker.value = 'classic'
      picker.dispatchEvent(new Event('change', { bubbles: true }))
      for (const k of Object.keys(localStorage)) {
        if (!k.startsWith('forsion.home.portable.') || localStorage.getItem(k) !== 'classic') continue
        if (before.has(k)) localStorage.setItem(k, before.get(k))
        else localStorage.removeItem(k)
      }
      return true
    })()`)
    assert.ok(await h.waitPage(cdp, classicShown, 6000), 'classic homepage did not come back')
  }
  /** Homepage "new folder": the button lives in the All-Spaces layer, opened the way a long-press on the blank page does. */
  const newFolderPrompt = () => cdp.eval(`(async () => {
    if (!document.querySelector('.hp-organizer-new')) document.querySelector('.hp-root').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    for (let i = 0; i < 30 && !document.querySelector('.hp-organizer-new'); i++) await new Promise((r) => setTimeout(r, 100))
    const b = document.querySelector('.hp-organizer-new'); if (!b) throw new Error('new folder button'); b.click(); return true })()`)

  let statusBar = 0
  let detailBottom = 0
  const density = Number(h.adb('shell', 'wm', 'density').match(/(\d+)\s*$/)[1]) / 160
  const barPx = Math.round(58 * density) // the capsules' room below the status bar (NATIVE_CHROME_HEIGHT)
  const dockPx = Math.round(80 * density) // the dock's room above the navigation inset (NATIVE_SPACE_BAR_HEIGHT)
  const screen = (() => { const m = h.adb('shell', 'wm', 'size').match(/(\d+)x(\d+)\s*$/); return { w: Number(m[1]), h: Number(m[2]) } })()
  /** A page element's box in device pixels (see elPoint for the zoom arithmetic); null when it is not there. */
  const elRect = async (expr) => {
    const r = await cdp.eval(`(() => { const el = ${expr}; if (!el) return null; const r = el.getBoundingClientRect()
      let z = 1; if (!('currentCSSZoom' in Element.prototype)) for (let e = el; e; e = e.parentElement) z *= parseFloat(getComputedStyle(e).zoom) || 1
      return { left: r.left * z, top: r.top * z, right: r.right * z, bottom: r.bottom * z, dpr: devicePixelRatio } })()`)
    if (!r) return null
    const wv = webViewNode(ui())
    const px = (v, o) => Math.round(o + v * r.dpr)
    return { left: px(r.left, wv.rect.left), top: px(r.top, wv.rect.top), right: px(r.right, wv.rect.left), bottom: px(r.bottom, wv.rect.top) }
  }
  /** What the page was told about the floating chrome (dp) and what it made of it: the room it keeps clear (device px,
   *  measured on a probe) and the plates it draws behind the capsules (device px). */
  const chromeOnPage = async () => {
    const page = await cdp.eval(`(() => { const cs = getComputedStyle(document.body), shell = document.querySelector('.mb-shell')
      const num = (k) => Number(cs.getPropertyValue(k)) || 0
      const probe = document.createElement('div'); probe.style.cssText = 'position:absolute;left:0;top:0;width:1px;height:var(--mb-top);padding-bottom:var(--mb-bottom);box-sizing:content-box'
      shell.appendChild(probe); const z = parseFloat(getComputedStyle(document.body).zoom) || 1
      const top = parseFloat(getComputedStyle(probe).height) * z, bottom = parseFloat(getComputedStyle(probe).paddingBottom) * z; probe.remove()
      const scrim = getComputedStyle(shell, '::before')
      return { nc: { top: num('--nc-top'), bottom: num('--nc-bottom'), status: num('--nc-status') }, clear: { top, bottom }, dpr: devicePixelRatio,
        scrim: scrim.display === 'none' ? 0 : parseFloat(scrim.height) * z,
        plates: [...document.querySelectorAll('#nc-plates .nc-plate')].map((e) => { const r = e.getBoundingClientRect(), k = 'currentCSSZoom' in Element.prototype ? 1 : z; const cs = getComputedStyle(e)
          return { id: e.dataset.plate, left: r.left * k, top: r.top * k, right: r.right * k, bottom: r.bottom * k, blur: cs.backdropFilter || cs.webkitBackdropFilter || '' } }) } })()`)
    const wv = webViewNode(ui())
    const px = (v, o) => Math.round(o + v * page.dpr)
    return { ...page, clearPx: { top: Math.round(page.clear.top * page.dpr), bottom: Math.round(page.clear.bottom * page.dpr) }, scrimPx: Math.round(page.scrim * page.dpr),
      plates: page.plates.map((p) => ({ id: p.id, blur: p.blur, rect: { left: px(p.left, wv.rect.left), top: px(p.top, wv.rect.top), right: px(p.right, wv.rect.left), bottom: px(p.bottom, wv.rect.top) } })) }
  }
  const near = (a, b, tol = 2) => Math.abs(a - b) <= tol
  const sameRect = (a, b, tol = 2) => near(a.left, b.left, tol) && near(a.top, b.top, tol) && near(a.right, b.right, tol) && near(a.bottom, b.bottom, tol)
  const fmt = (r) => `[${r.left},${r.top}][${r.right},${r.bottom}]`
  /** Closes every notification on screen (an error one stays until it is closed): the page's cards, and the phone's native
   *  banner (2026-11-15), which sits over the capsule row — a tap meant for a capsule lands on it while it is up. */
  const closeCards = async () => {
    await cdp.eval(`(async () => { for (let i = 0; i < 8; i++) { const b = document.querySelector('.ntf-close'); if (!b) break; b.click(); await new Promise((r) => setTimeout(r, 150)) } return true })()`)
    for (let i = 0; i < 8; i++) { const x = h.byId(ui(), 'nativeBanner.close'); if (!x) break; h.tapNode(x); await h.pause(600) }
    return true
  }

  await check('update-dialog: native chrome yields to the update and returns after system back', async () => {
    const before = ui()
    const bars = ['nativeChrome.bar', 'nativeChrome.dock'].filter(id => h.byId(before, id))
    assert.ok(bars.length)
    try {
      offerUpdate = true
      await cdp.eval('window.tangu.checkForUpdates()')
      assert.ok(await h.waitPage(cdp, "!!document.querySelector('.wn-modal .upd-src-switch')"))
      await h.pause(600)
      const tree = ui()
      for (const id of bars) assert.ok(!h.byId(tree, id), id + ' still covers the update')
      shot('update-full')
      await tapEl("document.querySelector('.wn-modal .upd-src-switch')")
      assert.ok(await h.waitPage(cdp, "!!document.querySelector('.wn-sheet')"))
      await h.pause(600) // wait for the WebView frame to reach the display
      shot('update-picker')
      h.key(4)
      assert.ok(await h.waitPage(cdp, "!document.querySelector('.wn-sheet') && !!document.querySelector('.wn-modal')"))
      await tapEl("document.querySelector('.wn-history')")
      assert.ok(await h.waitPage(cdp, "!!document.querySelector('.wn-vers.expanded')"))
      h.key(4)
      assert.ok(await h.waitPage(cdp, "!document.querySelector('.wn-vers.expanded') && !!document.querySelector('.wn-modal')"))
      h.key(4)
      assert.ok(await h.waitPage(cdp, "!document.querySelector('.wn-modal')"))
      assert.ok((await h.waitNodes(l => bars.every(id => h.byId(l, id)))).hit, 'native bars did not return')
      shot('update-restored')
    } finally {
      offerUpdate = false
      await cdp.eval('window.tangu.checkForUpdates()')
    }
  })

  await check('native top bar replaces the web .mb-topbar (zh, light)', async () => {
    const list = ui()
    for (const id of ['nativeChrome.bar', 'nativeChrome.title']) assert.ok(h.byId(list, id), `missing ${id}`)
    // a phone: Me is the dock's last cell, no avatar at the top (2026-11-19)
    if (h.byId(list, 'nativeChrome.dock')) assert.ok(h.byId(list, 'nativeChrome.space.@me') && !h.byId(list, 'nativeChrome.account'), `Me is not a dock cell (${dockCells(list).map(idOfCell)}), or an avatar is still at the top`)
    // a first-level page has no ⋯ on a phone (2026-11-18: ⋯ holds only the page's own things)
    if (h.byId(list, 'nativeChrome.dock')) assert.ok(!h.byId(list, 'nativeChrome.more'), 'a ⋯ on a first-level page')
    // the count button is there with two or more tabs only (the tabs check below walks both states)
    if (h.byId(list, 'nativeChrome.tabs')) assert.ok(Number(tabCountText(list)) > 1, `a count button showing ${tabCountText(list)}`)
    const web = await cdp.eval(`({ topbar: !!document.querySelector('.mb-topbar'), native: document.querySelector('.mb-shell').hasAttribute('data-native-chrome'), lang: document.documentElement.lang })`)
    assert.deepEqual(web, { topbar: false, native: true, lang: 'zh-CN' })
    shot('01-shell-light-zh')
  })

  // Units sheet = an overlay that still claims `hidden` (it draws its own header). Settings no longer does.
  await check('hidden overlay (units sheet) hides the bar; WebView then starts at the status bar (measured)', async () => {
    await accountItem('rb-units-mobile')
    assert.ok(await h.waitPage(cdp, "!!document.querySelector('[data-units-sheet]')", 5000), 'units sheet did not open')
    const r = await h.waitNodes((l) => (!h.byId(l, 'nativeChrome.bar') ? l : null), { timeout: 6000 })
    assert.ok(r.hit, 'bar still visible over the units sheet')
    await h.pause(500)
    const wv = webViewNode(ui())
    statusBar = wv.rect.top
    assert.ok(statusBar > 0, 'WebView must not extend under the status bar')
    shot('02-units-hidden-bar')
    h.key(4) // system back closes the sheet (forsion:mobile-back)
    const back = await h.waitNodes((l) => h.byId(l, 'nativeChrome.bar'), { timeout: 6000 })
    assert.ok(back.hit, 'bar did not return after closing the units sheet')
    await closeDrawer()
  })

  const settingsOpen = "!!document.querySelector('.settings-page--mobile')"
  const settingsWeb = `(() => { const p = document.querySelector('.settings-page--mobile'); if (!p) return null
    const d = (s) => { const e = p.querySelector(s); return e ? getComputedStyle(e).display : 'absent' }
    return { native: p.hasAttribute('data-native-chrome'), home: d('.settings-mobile-home-head'), detail: d('.settings-mobile-detail-head') } })()`
  /** Settings as a native page: home = title + back (back to app); a category = its label + back (to settings)
   *  + × (back to app). The web headers are hidden only while the native bar is in charge. */
  async function settingsPageMode(lang, tag) {
    const L = lang === 'en'
      ? { title: 'Settings', toApp: 'Back to app' }
      : { title: '设置', toApp: '返回应用' }
    await accountItem('rb-settings')
    assert.ok(await h.waitPage(cdp, settingsOpen, 5000), 'settings did not open')
    let r = await h.waitNodes((l) => (h.byId(l, 'nativeChrome.back') && textOf(l, 'nativeChrome.title') === L.title ? l : null), { timeout: 6000 })
    assert.ok(r.hit, `settings home: no page bar titled ${L.title} (title=${textOf(r.nodes, 'nativeChrome.title')})`)
    assert.equal(descOf(r.nodes, 'nativeChrome.back'), L.toApp)
    assert.ok(!h.byId(r.nodes, 'nativeChrome.close') && !h.byId(r.nodes, 'nativeChrome.more'), 'home page must show back only')
    assert.deepEqual(await cdp.eval(settingsWeb), { native: true, home: 'none', detail: 'none' }) // both heads mounted, neither shown
    await h.pause(400)
    if (tag) shot(`${tag}-settings-home`)
    // into the first plain category
    const cat = `document.querySelector('.settings-mobile-row:not([aria-expanded])')`
    const label = await cdp.eval(`${cat}?.querySelector('strong')?.textContent.trim()`)
    assert.ok(label, 'no settings category')
    await tapEl(cat)
    r = await h.waitNodes((l) => (textOf(l, 'nativeChrome.title') === label && h.byId(l, 'nativeChrome.close') ? l : null), { timeout: 6000 })
    assert.ok(r.hit, `category page: title ${label} + close expected (title=${textOf(r.nodes, 'nativeChrome.title')})`)
    assert.equal(descOf(r.nodes, 'nativeChrome.back'), L.title)
    assert.equal(descOf(r.nodes, 'nativeChrome.close'), L.toApp)
    assert.deepEqual(await cdp.eval(settingsWeb), { native: true, home: 'none', detail: 'none' })
    await h.pause(400)
    if (tag) shot(`${tag}-settings-detail`)
    if (lang === 'en') assert.ok(!hasCjk(r.nodes.filter((n) => (n['resource-id'] || '').startsWith('nativeChrome.'))), 'Chinese in the English bar')
    return { label }
  }
  await check('settings: native page mode — title/back, category adds ×, back + × + system back route right', async () => {
    const { label } = await settingsPageMode('zh', '02b')
    // back → settings home (still open)
    await tapId('nativeChrome.back')
    let r = await h.waitNodes((l) => (textOf(l, 'nativeChrome.title') === '设置' && !h.byId(l, 'nativeChrome.close') ? l : null), { timeout: 5000 })
    assert.ok(r.hit, 'back did not return to the settings home')
    assert.ok(await cdp.eval(settingsOpen), 'back closed settings instead of returning home')
    // into the category again, × closes settings entirely
    await tapEl(`document.querySelector('.settings-mobile-row:not([aria-expanded])')`)
    // the title changes a frame before the × is there: a tree read in between has the title and no × (seen once the
    // tree reader was fast again, 2026-10-13) — wait for both, as the first entry above does
    r = await h.waitNodes((l) => (textOf(l, 'nativeChrome.title') === label && h.byId(l, 'nativeChrome.close') ? l : null), { timeout: 5000 })
    assert.ok(r.hit, `category did not reopen with its × (title=${textOf(r.nodes, 'nativeChrome.title')})`)
    await tapId('nativeChrome.close', r.nodes)
    assert.ok(await h.waitPage(cdp, `!(${settingsOpen})`, 5000), '× did not close settings')
    await shellBack('shell bar did not return after ×')
    // system back from the settings home closes it (useNativeBack) and stays in the app
    await settingsPageMode('zh', null)
    await tapId('nativeChrome.back') // detail → home
    await h.waitNodes((l) => (!h.byId(l, 'nativeChrome.close') ? l : null), { timeout: 4000 })
    h.key(4)
    assert.ok(await h.waitPage(cdp, `!(${settingsOpen})`, 5000), 'system back did not close settings')
    await shellBack()
    assert.ok(resumed(), 'back left the app')
    await closeDrawer()
  })

  // 2026-10-09 (the user picked variant B of the mock-up): on the shell's own pages the WebView reaches the screen's top
  // edge and the chrome floats over it as two capsules; a first-level page also runs under the dock, down to the
  // screen's bottom edge. The page keeps clear of them and draws a frosted plate exactly behind each capsule.
  await check('floating chrome (detail page): the WebView starts at the screen top; two capsules over it; the page keeps their room clear and the status bar covered', async () => {
    await openChat('E2E Session One') // a main view under a list Space: back arrow on the left, no dock
    const list = ui()
    const bar = h.byId(list, 'nativeChrome.bar')
    const wv = webViewNode(list)
    assert.equal(bar.rect.top, 0)
    assert.ok(near(bar.rect.bottom, statusBar + barPx, 1), `chrome strip bottom ${bar.rect.bottom} vs ${statusBar}+${barPx}`)
    assert.equal(wv.rect.top, 0, 'the WebView does not start at the screen top')
    assert.ok(statusBar > 0, 'status bar height unknown: run the "hidden overlay" check first (it measures it)')
    detailBottom = wv.rect.bottom // compared with the navigation inset in the first-level check
    assert.ok(!h.byId(list, 'nativeChrome.spaces'), 'the dock is up on a detail page')
    const [capL, capR, left] = ['nativeChrome.capLeft', 'nativeChrome.capRight', 'nativeChrome.left'].map((id) => h.byId(list, id))
    assert.ok(capL && capR && left, 'capsules / back button missing')
    assert.ok(capL.rect.top >= statusBar && capR.rect.top >= statusBar, 'a capsule under the status bar')
    assert.ok(capL.rect.right < capR.rect.left, `the capsules touch (${fmt(capL.rect)} / ${fmt(capR.rect)})`)
    assert.ok(left.rect.bottom - left.rect.top >= 40 * density - 1 && left.rect.right - left.rect.left >= 40 * density - 1, 'touch target < 40dp')
    const page = await chromeOnPage()
    assert.ok(near(page.nc.status * density, statusBar, 1) && near(page.nc.top * density, statusBar + barPx, 1), `the page was told ${JSON.stringify(page.nc)} (status bar ${statusBar}px, capsules ${barPx}px)`)
    // no dock: the main view keeps nothing clear at the bottom. (The number on <body> is left standing for the list
    // behind — changing it restyles the whole page — so what is measured is the main view's own room.)
    const mainRoom = await cdp.eval(`(() => { const v = document.querySelector('.mb-main > .mb-view'); const p = document.createElement('div'); p.style.cssText = 'position:absolute;height:var(--mb-bottom)'; v.appendChild(p)
      const out = { probe: parseFloat(getComputedStyle(p).height) || 0, pad: parseFloat(getComputedStyle(v).paddingBottom) || 0 }; p.remove(); return out })()`)
    assert.deepEqual(mainRoom, { probe: 0, pad: 0 }, 'no dock, yet the main view keeps room clear at its bottom')
    assert.ok(near(page.clearPx.top, statusBar + barPx, 2), `--mb-top = ${page.clearPx.top}px, the capsules end at ${statusBar + barPx}px (zoom arithmetic)`)
    assert.ok(page.scrimPx >= statusBar, `the status bar is not covered (scrim ${page.scrimPx}px of ${statusBar}px)`)
    // one plate per capsule, exactly behind it, and it blurs
    assert.deepEqual(page.plates.map((p) => p.id).sort(), ['capLeft', 'capRight'])
    for (const [id, node] of [['capLeft', capL], ['capRight', capR]]) {
      const plate = page.plates.find((p) => p.id === id)
      assert.ok(sameRect(plate.rect, node.rect), `${id}: plate ${fmt(plate.rect)} vs capsule ${fmt(node.rect)}`)
      assert.match(plate.blur, /blur\(/, `${id}: the plate does not blur (${plate.blur})`)
    }
    // the stream starts below the capsules (its own padding), and its scroller reaches the screen top (content passes under)
    const stream = await elRect("document.querySelector('.mb-main .t2-stream')")
    const first = await elRect("document.querySelector('.mb-main .t2-stream > *')")
    assert.ok(stream && stream.top <= 1, `the stream does not reach the top (${stream && fmt(stream)})`)
    assert.ok(first && first.top >= capL.rect.bottom - 2, `the first message starts under a capsule (${first && first.top} < ${capL.rect.bottom})`)
    // no back / forward row on a phone (2026-11-18: system back walks the same history) and no room kept for it
    // (`.mb-view[data-navrow]` is what keeps its 40px): the stream starts at the capsules' row (--mb-top)
    const navRow = await cdp.eval("({ row: !!document.querySelector('.mb-main .lcl-viewnav-fallback'), attr: document.querySelector('.mb-main > .mb-view')?.hasAttribute('data-navrow') })")
    assert.deepEqual(navRow, { row: false, attr: false }, 'a back / forward row (or its room) on the conversation page')
    assert.ok(first.top < page.clearPx.top + Math.round(40 * density), `the first message starts ${first.top - page.clearPx.top}px under --mb-top (${page.clearPx.top}px): room is still kept for a back / forward row`)
    console.log(`  first message ${first.top - page.clearPx.top}px under --mb-top`)
    shot('03-floating-detail')
  })

  await check('floating chrome (first level): the page reaches both screen edges; the dock is one centred capsule; list rows end above it; Home keeps its wallpaper to the edges', async () => {
    await tanguDrawer()
    let list = ui()
    let wv = webViewNode(list)
    assert.deepEqual([wv.rect.top, wv.rect.bottom], [0, screen.h], 'the WebView does not span the whole screen on a first-level page')
    const strip = h.byId(list, 'nativeChrome.spaces')
    const dock = h.byId(list, 'nativeChrome.dock')
    assert.ok(strip && dock, 'dock missing')
    const navInset = screen.h - strip.rect.top - dockPx
    assert.equal(detailBottom, screen.h - navInset, `a detail page ends at the navigation inset (WebView bottom ${detailBottom}, inset ${navInset}px of ${screen.h})`)
    assert.ok(navInset >= 0 && near(dock.rect.bottom, screen.h - navInset - Math.round(6 * density), 2), `dock ${fmt(dock.rect)} does not sit 6dp above the navigation inset (${navInset}px)`)
    assert.ok(near((dock.rect.left + dock.rect.right) / 2, screen.w / 2, 2) && dock.rect.left >= Math.round(12 * density) - 1, `dock not centred / too wide: ${fmt(dock.rect)}`)
    let page = await chromeOnPage()
    assert.ok(near(page.nc.bottom * density, navInset + dockPx, 1), `the page was told bottom=${page.nc.bottom}dp (inset ${navInset}px + dock ${dockPx}px)`)
    assert.ok(near(page.clearPx.bottom, navInset + dockPx, 2), `--mb-bottom = ${page.clearPx.bottom}px`)
    const plate = page.plates.find((p) => p.id === 'dock')
    assert.ok(plate && sameRect(plate.rect, dock.rect), `dock plate ${plate && fmt(plate.rect)} vs ${fmt(dock.rect)}`)
    // the list: its scroller runs to the screen's bottom edge (rows pass under the dock), its last row can end above the dock
    const scroller = "document.querySelector('.mb-drawer--left .t2s-scroll')"
    await cdp.eval(`(() => { const s = ${scroller}; s.scrollTop = s.scrollHeight; return true })()`)
    await h.pause(300)
    const box = await elRect(scroller)
    const last = await elRect(`[...${scroller}.querySelectorAll('.t2s-srow, .t2s-viewmore, .t2s-foot')].pop()`)
    assert.ok(box && near(box.bottom, screen.h, 2), `the list does not reach the screen bottom (${box && fmt(box)})`)
    assert.ok(last && last.bottom <= dock.rect.top + 1, `the last row ends under the dock (${last && last.bottom} > ${dock.rect.top})`)
    const firstRow = await elRect(`${scroller}.firstElementChild`)
    const capL = h.byId(list, 'nativeChrome.capLeft')
    assert.ok(firstRow && firstRow.top >= capL.rect.bottom - 2, 'the list starts under the capsules')
    shot('03b-floating-list')
    // Home: wallpaper to both edges (no scrim over the status bar); its lowest piece (the folded input) ends above the dock
    await goHome()
    list = ui(); wv = webViewNode(list)
    assert.deepEqual([wv.rect.top, wv.rect.bottom], [0, screen.h])
    page = await chromeOnPage()
    assert.equal(page.scrimPx, 0, 'Home covers the status bar (the wallpaper should run to the top)')
    const root = await elRect("document.querySelector('.hp-root')")
    const lowest = await elRect("document.querySelector('.hp-root .hp-pill')")
    const nativeDock = h.byId(list, 'nativeChrome.dock')
    assert.ok(root && root.top <= 1 && near(root.bottom, screen.h, 2), `the homepage does not span the screen (${root && fmt(root)})`)
    assert.ok(lowest && lowest.bottom <= nativeDock.rect.top + 1, `homepage content under the dock (${lowest && lowest.bottom} > ${nativeDock.rect.top})`)
    // the back / forward row (LeafHost's .lcl-viewnav-fallback) is not drawn on a phone (2026-11-18), nor is room kept for it
    const navRow = await cdp.eval("({ row: !!document.querySelector('.mb-main .lcl-viewnav-fallback'), attr: document.querySelector('.mb-main > .mb-view')?.hasAttribute('data-navrow') })")
    assert.deepEqual(navRow, { row: false, attr: false }, 'a back / forward row (or its room) on Home')
    assert.ok(!h.byId(list, 'nativeChrome.more'), 'a ⋯ on Home (nothing of its own to hold)')
    shot('03c-floating-home')
  })

  // A ComposeView only takes the touches one of its pointer inputs is hit by: what misses a capsule must reach the page,
  // or the strip beside the capsules is a dead zone (and the edge swipe that opens the list dies with it).
  await check('floating chrome: touches between / beside the capsules reach the page; a capsule keeps its own', async () => {
    await openChat('E2E Session One')
    let list = ui()
    const [capL, capR] = ['nativeChrome.capLeft', 'nativeChrome.capRight'].map((id) => h.byId(list, id))
    const gap = { x: Math.round((capL.rect.right + capR.rect.left) / 2), y: capL.rect.cy }
    assert.ok(capR.rect.left - capL.rect.right >= 8 * density - 1, `no room between the capsules (${capL.rect.right}..${capR.rect.left})`)
    const arm = "(() => { window.__taps = []; window.__tapSpy ||= document.addEventListener('pointerdown', (e) => window.__taps.push([Math.round(e.clientX * devicePixelRatio), Math.round(e.clientY * devicePixelRatio)]), true) || 1; return true })()"
    const taps = () => cdp.eval('window.__taps')
    await cdp.eval(arm)
    h.tapAt(gap.x, gap.y)
    await h.pause(500)
    let got = await taps()
    assert.ok(got.length === 1 && near(got[0][0], gap.x, 3) && near(got[0][1], gap.y, 3), `a tap between the capsules (${gap.x},${gap.y}) reached the page as ${JSON.stringify(got)}`)
    // the title's capsule takes its own touch
    await cdp.eval(arm)
    const title = h.byId(list, 'nativeChrome.title')
    h.tapAt(title.rect.cx, title.rect.cy)
    await h.pause(500)
    assert.deepEqual(await taps(), [], 'a tap on a capsule fell through to the page')
    // a swipe that starts between the capsules still drags the list in
    h.adb('shell', 'input', 'swipe', String(gap.x), String(gap.y), String(Math.min(screen.w - 20, gap.x + Math.round(260 * density))), String(gap.y), '220')
    assert.ok(await h.waitPage(cdp, `${nav} === 'list'`, 5000), 'a swipe starting between the capsules did not bring the list back')
    await h.pause(500)
    // beside the dock
    list = ui()
    const dock = h.byId(list, 'nativeChrome.dock')
    assert.ok(dock && dock.rect.left > 30, 'no room beside the dock to test')
    await cdp.eval(arm)
    h.tapAt(Math.round(dock.rect.left / 2), dock.rect.cy)
    await h.pause(500)
    got = await taps()
    assert.ok(got.length === 1 && near(got[0][0], Math.round(dock.rect.left / 2), 3), `a tap beside the dock reached the page as ${JSON.stringify(got)}`)
  })

  // The selection is drawn, not a node: the switches are read from the tree, the droplet from frames (shots dock-*).
  await check('dock droplet: a slide along the dock switches once and only on release; it sinks away and comes back with its plate', async () => {
    await goHome()
    let list = await waitDock()
    const cells = dockCells(list)
    assert.ok(cells.length >= 3, `three cells to slide over (${cells.length})`)
    const from = cells.find(isOn) || cells[0]
    const to = cells.filter((c) => c !== from).pop()
    const y = from.rect.cy
    const swipe = new Promise((resolve, reject) => require('node:child_process').execFile(process.env.ADB || 'adb', ['shell', 'input', 'swipe', String(from.rect.cx), String(y), String(to.rect.cx), String(y), '2200'], (e) => (e ? reject(e) : resolve())))
    await h.pause(1000)
    shot('dock-1-sliding')
    assert.ok(isOn(h.byId(list, from['resource-id'])), 'the slide started somewhere else')
    await swipe
    await h.pause(1200)
    list = ui()
    assert.ok(isOn(h.byId(list, to['resource-id'])), `the slide did not land on ${to['resource-id']}`)
    shot('dock-2-landed')
    await goHome()
    const track = `(() => { const log = window.__plates = []; const t0 = performance.now(); const tick = () => { const el = document.querySelector('.nc-plate[data-plate="dock"]'); const s = el && getComputedStyle(el); log.push(el ? [Math.round(performance.now() - t0), +(+s.opacity).toFixed(2), s.transform] : [Math.round(performance.now() - t0), null]); if (performance.now() - t0 < 2500) requestAnimationFrame(tick) }; tick(); return true })()`
    await tanguDrawer()
    // Already on the list. Re-entering it via openChat spends the frame
    // recorder's window on setup rather than the actual transition.
    await cdp.eval(track)
    await tapEl(rowExpr('E2E Session One'))
    assert.ok(await h.waitPage(cdp, `!(${drawerOpen}) && !!document.querySelector('.model-pill-btn')`, 8000), 'chat did not open')
    await h.pause(1800)
    const out = await cdp.eval('window.__plates')
    assert.ok(out.some((f) => f[1] !== null && f[1] > 0.04 && f[1] < 0.96), `the plate did not fade on its way out: ${JSON.stringify(out.slice(0, 12))}`)
    assert.equal(out[out.length - 1][1], null, 'a plate stayed behind after the dock left')
    assert.ok(!h.byId(ui(), 'nativeChrome.spaces'), 'the dock stayed up on a detail page')
    shot('dock-3-gone')
    await cdp.eval(track)
    await tanguDrawer()
    await h.pause(1800)
    const back = await cdp.eval('window.__plates')
    const last = back[back.length - 1]
    assert.ok(back.some((f) => f[1] !== null && f[1] < 0.96), `the plate did not come back through a fade: ${JSON.stringify(back.slice(0, 12))}`)
    assert.ok(last[1] === 1 && last[2] === 'none', `the plate did not come to rest: ${JSON.stringify(last)}`)
    assert.ok(sameRect((await chromeOnPage()).plates.find((p) => p.id === 'dock').rect, h.byId(await waitDock(), 'nativeChrome.dock').rect), 'the plate is not under the dock')
  })

  await check('floating chrome is the shell\'s only: a page (settings) and a covering overlay keep the WebView between two strips; glass off → solid capsules, no blur', async () => {
    await accountItem('rb-settings')
    assert.ok(await h.waitPage(cdp, settingsOpen, 5000), 'settings did not open')
    let r = await h.waitNodes((l) => (h.byId(l, 'nativeChrome.back') ? l : null), { timeout: 6000 })
    assert.ok(r.hit, 'no page bar')
    await h.pause(600)
    let list = ui()
    const bar = h.byId(list, 'nativeChrome.bar')
    let wv = webViewNode(list)
    assert.ok(near(wv.rect.top, bar.rect.bottom, 1) && near(bar.rect.bottom, statusBar + barPx, 1), `settings: WebView top ${wv.rect.top}, strip bottom ${bar.rect.bottom}`)
    assert.ok(h.byId(list, 'nativeChrome.capLeft'), 'the page bar is not a capsule')
    let page = await chromeOnPage()
    assert.deepEqual([page.nc, page.plates.length, page.clearPx], [{ top: 0, bottom: 0, status: 0 }, 0, { top: 0, bottom: 0 }], 'a page was given room to keep clear / plates')
    await tapId('nativeChrome.back')
    assert.ok(await h.waitPage(cdp, `!(${settingsOpen})`, 5000), 'settings did not close')
    await shellBack('shell chrome did not return')
    await h.pause(600)
    page = await chromeOnPage()
    assert.ok(page.nc.top > 0 && page.plates.length >= 2, `back in the shell: ${JSON.stringify(page.nc)}, ${page.plates.length} plates`)
    // glass off (Settings → Appearance writes data-glass): the plates stop blurring; the capsules stay
    await cdp.eval("(document.documentElement.dataset.glass = 'off', true)")
    assert.ok(await h.waitPage(cdp, "[...document.querySelectorAll('#nc-plates .nc-plate')].every((e) => getComputedStyle(e).backdropFilter === 'none')", 4000), 'plates still blur with glass off')
    await h.pause(500)
    shot('03d-floating-glass-off')
    await cdp.eval("(delete document.documentElement.dataset.glass, true)")
    assert.ok(await h.waitPage(cdp, "[...document.querySelectorAll('#nc-plates .nc-plate')].every((e) => /blur/.test(getComputedStyle(e).backdropFilter))", 4000), 'plates did not blur again')
  })

  // A first level runs under the dock so that the page shows through the glass — but nothing may end up there for
  // good: a list scrolls its last row clear of the dock, and a view that never opted in to running underneath simply
  // ends above it (the shell's default). Every Space is visited (the dock's, then the ones behind "all"); what each one's panel is made of is
  // printed, so that a new Space's first level can be judged from the log.
  await check('floating chrome: on every Space\'s first level, scrolled to its end, nothing to read or tap stays behind the dock', async () => {
    /** What the dock covers once everything that scrolls is at its end: text and controls (a wallpaper is the point). */
    const behindDock = () => cdp.eval(`(async () => {
      const plate = document.querySelector('#nc-plates .nc-plate[data-plate="dock"]'); if (!plate) return null
      const shell = document.querySelector('.mb-shell')
      const panel = shell.dataset.nav === 'list' ? document.querySelector('.mb-drawer--left') : document.querySelector('.mb-main > .mb-view')
      const scrollers = [...panel.querySelectorAll('*')].filter((e) => /auto|scroll/.test(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight + 1)
      for (const e of scrollers) e.scrollTop = e.scrollHeight
      await new Promise((r) => setTimeout(r, 400))
      const z = 'currentCSSZoom' in Element.prototype ? 1 : parseFloat(getComputedStyle(document.body).zoom) || 1, b = plate.getBoundingClientRect()
      const box = { l: b.left * z, t: b.top * z, r: b.right * z, b: b.bottom * z }
      const name = (e) => (e.tagName.toLowerCase() + (typeof e.className === 'string' && e.className ? '.' + e.className.trim().split(/\\s+/).slice(0, 2).join('.') : ''))
      const hits = new Map()
      for (let i = 0; i < 11; i++) for (let j = 0; j < 4; j++) {
        const el = document.elementFromPoint(box.l + 8 + (box.r - box.l - 16) * i / 10, box.t + 6 + (box.b - box.t - 12) * j / 3); if (!el) continue
        const control = el.closest('button, a[href], input, textarea, select, summary, [role="button"], [role="tab"], [role="menuitem"], [role="option"], [role="link"], [role="switch"], [role="checkbox"]')
        const text = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())
        if (control || text) { const k = control || el; hits.set(k, name(k) + ' "' + (k.textContent || k.getAttribute('aria-label') || '').trim().slice(0, 24) + '"') }
      }
      return { panel: name(panel) + (panel.dataset.view ? '[' + panel.dataset.view + ']' : ''), padding: getComputedStyle(panel).paddingBottom, scrollers: scrollers.map(name), behind: [...hits.values()] } })()`)
    await goHome()
    const seen = []
    const bad = []
    for (const next of await allSpaceIds()) {
      seen.push(next)
      await toSpace(next)
      await h.pause(900)
      shot(`04-dock-${next}`)
      const got = await behindDock()
      if (!got) { bad.push(`${next}: no dock plate on its first level`); continue }
      console.log(`  ${next}: ${got.panel} · padding-bottom ${got.padding} · scrolls: ${got.scrollers.join(', ') || '—'}`)
      if (got.scrollers.length) { await h.pause(300); shot(`04-dock-${next}-end`) }
      if (got.behind.length) bad.push(`${next}: ${got.behind.join(' / ')}`)
    }
    assert.ok(seen.length >= 5, `only ${seen.length} Spaces were found (${seen.join(', ')})`)
    assert.deepEqual(bad, [], 'behind the dock with everything scrolled to its end')
  })

  // 2026-10-04 (user: "like WeChat"): a Space with a left list opens ON the list (full screen, bottom bar below);
  // tapping an item enters the main view (no bottom bar, back arrow); back returns to the list, back again leaves the app.
  await check('two-level navigation: a Space opens on its list; an item enters the main view (no bottom bar); back returns; back on the list leads Home, a second back on Home leaves the app', async () => {
    await tanguDrawer() // = Tangu's first level with the fixture sessions listed
    const level = async () => ({ nav: await cdp.eval(nav), list: ui() })
    let at = await level()
    assert.equal(at.nav, 'list')
    assert.ok(h.byId(at.list, 'nativeChrome.spaces'), 'no bottom bar on the list level')
    assert.ok(!h.byId(at.list, 'nativeChrome.left'), 'the list level shows a left button (nothing to go back to)')
    assert.ok(!h.byId(at.list, 'nativeChrome.right'), 'the list level shows the right-panel button')
    assert.equal(textOf(at.list, 'nativeChrome.title'), '对话', 'the list level is titled after its dock cell (Tangu = Chats)')
    const geo = await cdp.eval(`(() => { const d = document.querySelector('.mb-drawer--left').getBoundingClientRect(), b = document.querySelector('.mb-body').getBoundingClientRect()
      return { full: Math.abs(d.width - b.width) < 1 && Math.abs(d.left - b.left) < 1, bar: !!document.querySelector('.mb-drawer--left .mb-drawer-bar'), dim: getComputedStyle(document.querySelector('.mb-push-dim')).opacity,
        foot: !!document.querySelector('.mb-drawer-foot') } })()`)
    assert.deepEqual(geo, { full: true, bar: false, dim: '0', foot: false }, 'list level is not a plain full-screen page (no bar of its own, no row at its foot)')
    // no ⋯ on the list level (2026-11-18: it holds only the page's own things; a list has none), and no avatar on top:
    // the account is the Me page, the dock's last cell (2026-11-19)
    assert.ok(!h.byId(at.list, 'nativeChrome.more'), 'a ⋯ on the list level')
    assert.ok(!h.byId(at.list, 'nativeChrome.account'), 'an avatar at the top of the list level')
    const meCell = h.byId(at.list, 'nativeChrome.space.@me')
    assert.ok(meCell, `no Me cell in the dock (${dockCells(at.list).map(idOfCell)})`)
    assert.equal(cellName(at.list, meCell), '我')
    shot('03-list-level')
    h.tapNode(meCell)
    assert.ok(await h.waitPage(cdp, phonePageOpen('me'), 5000), 'the Me cell did not open the Me page')
    assert.ok(await h.waitPage(cdp, `!!${pageRowExpr('logout')}`, 6000), `the Me page has no sign-out row (${await pageRows()})`)
    const mePage = ui()
    assert.equal(textOf(mePage, 'nativeChrome.title'), '我')
    assert.ok(isOn(h.byId(mePage, 'nativeChrome.space.@me')), 'the Me cell is not the selected one on the Me page')
    // the head is the account: its name, and its picture (the fixture's is solid magenta), not the initial on a tinted disc
    assert.equal(await cdp.eval("document.querySelector('.mb-phonepage .pp-me-name strong')?.textContent"), 'e2e')
    const pic = await elPoint("document.querySelector('.mb-phonepage .pp-me-avatar img')")
    let px = pixelAt(Math.round(pic.x), Math.round(pic.y))
    for (let i = 0; i < 10 && !(px.r > 200 && px.g < 80 && px.b > 200); i++) { await h.pause(300); px = pixelAt(Math.round(pic.x), Math.round(pic.y)) }
    assert.ok(px.r > 200 && px.g < 80 && px.b > 200, `the Me page does not show the account picture (centre pixel ${JSON.stringify(px)})`)
    // settings and the Unit switcher are here (no row at the foot of the left panel to hold them), in that order; then the
    // two global switches that left ⋯ on a phone (theme, command panel); sign out last
    const rows = JSON.parse(await pageRows())
    assert.ok(rows.includes('rb-settings') && rows.indexOf('rb-units-mobile') === rows.indexOf('rb-settings') + 1, `settings + Unit switcher expected on the Me page (${rows})`)
    assert.equal(rows.at(-1), 'logout', `sign out must stay the last row (${rows})`)
    for (const id of ['rb-mode', 'rb-cmd']) assert.ok(rows.indexOf(id) > rows.indexOf('rb-settings') && rows.indexOf(id) < rows.indexOf('logout'), `"${id}" expected on the Me page after settings (${rows})`)
    const rowText = (id) => cdp.eval(`${pageRowExpr(id)}?.querySelector('.pp-row-title')?.textContent`)
    assert.equal(await rowText('rb-settings'), '设置')
    assert.equal(await rowText('rb-cmd'), '命令面板')
    shot('03b-me-page')
    h.key(4) // back on the Me page = Home
    assert.ok(await h.waitPage(cdp, `!(${anyPhonePage}) && document.querySelector('.mb-shell').dataset.space === 'home'`, 5000), 'system back on the Me page did not go Home')
    await tanguDrawer()
    at = await level()
    // a horizontal swipe over the list must not slide it away (only an item enters the main view)
    const wv = webViewNode(at.list).rect
    h.adb('shell', 'input', 'swipe', String(wv.right - 120), String(wv.cy), String(wv.left + 120), String(wv.cy), '200')
    await h.pause(900)
    assert.equal(await cdp.eval(nav), 'list', 'a swipe over the list left it')
    // tapping the active Space again does nothing (it used to open a drawer)
    await tapSpace('tangu')
    await h.pause(700)
    assert.equal(await cdp.eval(nav), 'list', 're-tapping the active Space left the list')
    // item → main view
    await tapEl(rowExpr('E2E Session One'))
    assert.ok(await h.waitPage(cdp, `(${nav}) === 'detail' && !!document.querySelector('.model-pill-btn')`, 8000), 'the session did not open')
    const gone = await h.waitNodes((l) => (!h.byId(l, 'nativeChrome.spaces') && h.byId(l, 'nativeChrome.left') ? l : null), { timeout: 8000 })
    assert.ok(gone.hit, 'the bottom bar stayed on the detail level, or there is no back button')
    assert.equal(descOf(gone.nodes, 'nativeChrome.left'), '返回')
    assert.ok(!h.byId(gone.nodes, 'nativeChrome.account'), 'the avatar stayed on the detail level')
    const screenH = Number(h.adb('shell', 'wm', 'size').match(/(\d+)x(\d+)\s*$/)[2])
    assert.ok(webViewNode(gone.nodes).rect.bottom > screenH * 0.93, 'the WebView did not take the room of the bottom bar')
    await h.pause(600)
    shot('03-detail-level')
    // the list behind the main view stays rendered (hiding it restyles every row, on the way in and on the way back):
    // the screen reader skips it, it holds no focus, and it is covered so nothing in it can be tapped. Focus arriving
    // in it (a keyboard's Tab) is turned away and the panel goes inert from then on — not before: that restyles it too.
    const listPanel = async (tryFocus) => JSON.parse(await cdp.eval(`(() => { const d = document.querySelector('.mb-drawer--left'); const held = d.contains(document.activeElement), inertBefore = !!d.inert
      if (${tryFocus ? 'true' : 'false'}) d.querySelector('button, a, [tabindex]')?.focus()
      return JSON.stringify({ hidden: d.getAttribute('aria-hidden'), covered: getComputedStyle(d, '::after').content !== 'none', held, took: d.contains(document.activeElement), inertBefore, inert: !!d.inert, visibility: getComputedStyle(d).visibility }) })()`))
    // No screen reader on (the emulator as it comes; this check changes no accessibility setting): the list is not
    // marked for one at all. Marking it rebuilds the list's whole accessibility tree for whatever accessibility service
    // is attached — a password filler, an auto-clicker, this bench's own tree reads — and that landed on the slide.
    await h.pause(300) // with the 600 above: well past the moment a reader would have been told
    // … and the right panel, which opens over the main view where there is no dock, keeps no room for one
    const behind = { ...(await listPanel(true)), reader: await cdp.eval("document.documentElement.hasAttribute('data-reader')"), rightPanelRoom: await cdp.eval("getComputedStyle(document.querySelector('.mb-drawer--right')).paddingBottom") }
    assert.deepEqual(behind, { hidden: null, covered: true, held: false, took: false, inertBefore: false, inert: true, reader: false, visibility: 'visible', rightPanelRoom: '0px' }, 'the panels behind the main view')
    // From here a screen reader is on, the way the page hears of it: every `layout` report from the native shell says so
    // on its way in. (Not by writing the page's own mark: the next real report — one comes with every change of level —
    // would take it away again.) The system setting itself is left alone, so the Kotlin side reading it is not covered here.
    const ariaHidden = (want) => `document.querySelector('.mb-drawer--left').getAttribute('aria-hidden') === ${want}`
    await cdp.eval(`(() => { const b = window.androidBridge; if (!b || window.__rd) return !!b; const real = window.__rd = b.onmessage
      b.onmessage = function (ev) { try { const r = JSON.parse(ev.data); if (r && r.pluginId === 'NativeChrome' && r.data && 'plates' in r.data) { r.data.reader = true; return real.call(this, { data: JSON.stringify(r) }) } } catch {} return real.call(this, ev) }; return true })()`)
    try {
      // back arrow → list
      await tapId('nativeChrome.left')
      assert.ok(await h.waitPage(cdp, `(${nav}) === 'list'`, 5000), 'the back arrow did not return to the list')
      assert.ok((await h.waitNodes((l) => !!h.byId(l, 'nativeChrome.spaces'), { timeout: 8000 })).hit, 'the bottom bar did not come back on the list')
      assert.ok(await h.waitPage(cdp, "document.documentElement.hasAttribute('data-reader')", 4000), 'a layout report saying a screen reader is on did not reach the page')
      const front = await listPanel(false)
      assert.deepEqual([front.hidden, front.covered, front.inert], [null, false, false], 'the list in front is hidden from the screen reader, covered or inert')
      // item again: with the reader on the list behind is hidden from it (once the slide is over — `MODE=trace npm run
      // emu:perf` is what times that; a poll from here cannot)
      await tapEl(rowExpr('E2E Session One'))
      assert.ok(await h.waitPage(cdp, `(${nav}) === 'detail'`, 8000), 'the session did not reopen')
      assert.ok(await h.waitPage(cdp, ariaHidden("'true'"), 4000), 'with a screen reader on, the list behind the main view is not hidden from it')
      await h.pause(300)
      // … then system back → list, the app is still in front, and the list is the reader's again
      h.key(4)
      assert.ok(await h.waitPage(cdp, `(${nav}) === 'list'`, 5000), 'system back did not return to the list')
      assert.ok(resumed(), 'system back from the main view left the app')
      assert.ok(await h.waitPage(cdp, ariaHidden('null'), 4000), 'the list in front stays hidden from the screen reader')
    } finally {
      await cdp.eval("(() => { const b = window.androidBridge; if (b && window.__rd) { b.onmessage = window.__rd; delete window.__rd } document.documentElement.removeAttribute('data-reader'); return true })()").catch(() => {})
    }
    // a swipe from the main view back to the list (same gesture as the drawer had)
    await tapEl(rowExpr('E2E Session One'))
    assert.ok(await h.waitPage(cdp, `(${nav}) === 'detail'`, 8000), 'the session did not reopen')
    await h.pause(600)
    await cdp.eval(`(() => {
      window.__swipeTrace = []
      for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) {
        window.addEventListener(type, e => window.__swipeTrace.push([type, e.changedTouches[0]?.clientX, e.target.tagName, document.querySelector('.mb-body')?.dataset.drag]), { capture: true, passive: true, once: true })
      }
    })()`)
    h.adb('shell', 'input', 'swipe', String(wv.left + 150), String(wv.cy), String(wv.right - 100), String(wv.cy), '200')
    const returned = await h.waitPage(cdp, `(${nav}) === 'list'`, 5000)
    if (!returned) console.log('swipe trace', await cdp.eval('JSON.stringify(window.__swipeTrace)'))
    assert.ok(returned, 'swiping right on the main view did not return to the list')
    await h.pause(600)
    // system back on the list = the first level of a Space that is not Home: it leads Home, the app stays in front
    h.key(4)
    assert.ok(await h.waitPage(cdp, `document.querySelector('.mb-shell')?.dataset.space === 'home' && ${homeShown}`, 6000), 'system back on the list level did not lead to Home')
    assert.ok(resumed(), 'system back on the list level left the app')
    // … and Home is the bottom of the chain: one back says "back again to exit" and stays, a second one within two
    // seconds sends the app to the background (and it comes back as it was)
    h.key(4)
    await h.pause(300)
    assert.ok(resumed(), 'one back on Home left the app (it should ask for a second one)')
    h.key(4)
    await h.pause(1200)
    assert.ok(!resumed(), 'a second back on Home did not leave the app')
    h.adb('shell', 'am', 'start', '-n', ACTIVITY)
    assert.ok((await h.waitNodes((l) => !!h.byId(l, 'nativeChrome.spaces'), { timeout: 10000 })).hit, 'the app did not come back with its bottom bar')
    assert.ok(await cdp.eval(homeShown), 'the app did not come back on Home')
    // a Space without a left list (Home): its main view is the first level — bottom bar, no left button, the avatar
    await toSpace('home')
    at = await level()
    assert.equal(at.nav, '')
    assert.ok(h.byId(at.list, 'nativeChrome.spaces') && !h.byId(at.list, 'nativeChrome.left'), 'Home: bottom bar expected, left button not')
    assert.ok(await h.waitPage(cdp, homeShown, 6000), 'Home does not show the homepage')
    await tapSpace('home') // re-tap: used to slide an empty drawer over the homepage
    await h.pause(700)
    assert.ok(!(await cdp.eval(drawerOpen)), 're-tapping Home opened a drawer')
    assert.ok(h.byId(at.list, 'nativeChrome.space.@me') && !h.byId(at.list, 'nativeChrome.account'), 'Home is a first-level page: the Me cell expected (no avatar on top)')
    // Home has nothing of its own for ⋯ (settings / the Unit switcher are on the Me page, the rest on Apps)
    assert.ok(!h.byId(ui(), 'nativeChrome.more'), 'a ⋯ on Home')
    // a start-up lands on the list too, not on the main view that was open (start-up Space pinned to Tangu for this:
    // the default start-up Space is Home, which has no list)
    await toSpace('tangu')
    await closeDrawer()
    assert.equal(await cdp.eval(nav), 'detail')
    await h.pause(600) // layout autosave (200 ms throttle)
    const startPref = await cdp.eval("(() => { const v = localStorage.getItem('forsion_default_space'); localStorage.setItem('forsion_default_space', 'tangu'); return v })()")
    try {
      await reload()
      assert.deepEqual(await cdp.eval(`({ space: document.querySelector('.mb-shell').dataset.space, nav: ${nav} })`), { space: 'tangu', nav: 'list' }, 'a start-up did not land on the Space list')
    } finally {
      await cdp.eval(`(${startPref === null ? "localStorage.removeItem('forsion_default_space')" : `localStorage.setItem('forsion_default_space', ${JSON.stringify(startPref)})`}, true)`)
    }
  })

  // 2026-10-05 (user: "why is the local | cloud capsule still there? wasn't it folded into Unit?"): on a phone the two
  // sides are rows of the Unit sheet (desktop moved them into its Unit switcher on 08-23); the capsule no longer takes
  // the top of every left panel.
  await check('vault side: no capsule on top of the left panel; the Unit sheet leads with Local / Cloud and switches both ways', async () => {
    await tanguDrawer()
    assert.ok(!(await cdp.eval("!!document.querySelector('.mb-drawer--left [aria-label=\"vault side\"]')")), 'the local | cloud capsule is still on top of the left panel')
    await accountItem('rb-units-mobile')
    const side = "(document.querySelector('[data-units-sheet] [data-vault-side]')?.dataset.vaultSide || '')"
    assert.ok(await h.waitPage(cdp, `!!${side}`, 5000), 'the Unit sheet has no vault section')
    // Same order as the desktop Unit switcher: Local / Cloud first, then where sessions run.
    assert.ok(await cdp.eval("document.querySelector('[data-units-sheet] .us-section')?.hasAttribute('data-vault-side') === true"), 'the vault section is not the first section of the Unit sheet')
    const start = await cdp.eval(side)
    const other = start === 'cloud' ? 'local' : 'cloud'
    const row = (s) => `document.querySelector('[data-units-sheet] [data-vault-row="${s}"]')`
    const settled = (s) => `${side} === '${s}' && ${row(s)}.getAttribute('aria-pressed') === 'true' && !${row(s)}.hasAttribute('aria-busy')`
    assert.ok(await cdp.eval(settled(start)), 'the current side is not the marked row')
    await h.pause(500)
    shot('02c-units-vault')
    await tapEl(row(other))
    assert.ok(await h.waitPage(cdp, settled(other), 20000), `tapping "${other}" did not switch the vault side`)
    assert.equal(await cdp.eval("localStorage.getItem('amadeus_vault_mode') || ''"), other, 'the choice was not remembered')
    await tapEl(row(start)) // and back: the rest of the run works on the fixture vault
    assert.ok(await h.waitPage(cdp, settled(start), 20000), `could not switch back to "${start}"`)
    h.key(4)
    assert.ok(await h.waitPage(cdp, "!document.querySelector('[data-units-sheet]')", 5000), 'the Unit sheet did not close')
    assert.ok((await h.waitNodes((l) => h.byId(l, 'nativeChrome.bar'), { timeout: 6000 })).hit, 'the bar did not return after the Unit sheet')
  })

  await check('quick access: Projects and native Back preserve the Apps page', async () => {
    await goHome()
    await openPhonePage('apps')
    await tapEl("document.querySelector('[data-quick=projects]')")
    assert.ok(await h.waitPage(cdp, "!!document.querySelector('dialog[open][data-quick-page=projects] input')", 8000), 'Projects did not open')
    await h.pause(600)
    shot('quick-projects')
    h.key(4)
    assert.ok(await h.waitPage(cdp, "!!document.querySelector('.mb-phonepage [data-quick=projects]') && !document.querySelector('dialog[open]')", 5000), 'Back did not return to Apps')
    await waitDock()
    await goHome()
  })

  await check('keyboard: the focused composer stays visible above the keyboard', async () => {
    await openChat('E2E Session One') // a conversation with a reply in it: the column's layout is measured with and without the keyboard
    const field = "document.querySelector('.composer textarea, .composer [contenteditable], textarea')"
    // The chat column is laid out by its width alone: the keyboard takes a third of the page's height, and the column's
    // tall-and-narrow rules used to let go at that moment — avatars back, the reply pushed right and re-wrapped, a short
    // conversation jumping from the input up to the top (and all of it back when the keyboard left).
    const column = `(() => {
      const root = document.querySelector('.mb-view[data-view="chat"]')
      const text = root && root.querySelector('.t2-asst .t2-content')
      const last = root && [...root.querySelectorAll('.t2-stream-inner > .t2-asst, .t2-stream-inner > .t2-userwrap')].pop()
      const box = root && root.querySelector('.t2c')
      if (!text || !last || !box) return null
      return { avatars: [...root.querySelectorAll('.t2-avatar')].filter((e) => e.getClientRects().length).length, textLeft: text.getBoundingClientRect().left, gap: box.getBoundingClientRect().top - last.getBoundingClientRect().bottom }
    })()`
    const rest = await h.waitPage(cdp, column, 8000)
    await tapEl(field)
    const shown = () => /mInputShown=true/.test(h.adb('shell', 'dumpsys', 'input_method'))
    for (let i = 0; i < 20 && !shown(); i++) await h.pause(300)
    assert.ok(shown(), 'the keyboard did not come up')
    await h.pause(1500)
    // Android 15 edge-to-edge: nothing resizes the window for the keyboard, the plugin ends the WebView at its top edge.
    const screenH = Number(h.adb('shell', 'wm', 'size').match(/(\d+)x(\d+)\s*$/)[2])
    const wv = webViewNode(ui())
    const p = await elPoint(field)
    assert.ok(wv.rect.bottom < screenH * 0.8, `the WebView kept its full height under the keyboard (bottom ${wv.rect.bottom} of ${screenH})`)
    assert.ok(p.y < wv.rect.bottom, `composer at y=${p.y}, below the WebView's visible bottom ${wv.rect.bottom}`)
    assert.ok(await cdp.eval(`document.activeElement === ${field}`), 'the composer lost focus')
    shot('03f-keyboard-composer')
    const up = await cdp.eval(column)
    assert.ok(rest && up, 'no chat with a reply on screen to measure')
    assert.ok(rest.avatars === 0 && up.avatars === 0 && Math.abs(up.textLeft - rest.textLeft) < 1, `the chat column changed its layout with the keyboard: avatars ${rest.avatars} → ${up.avatars}, the reply's left edge ${rest.textLeft} → ${up.textLeft}`)
    assert.ok(Math.abs(up.gap - rest.gap) < 3, `with the keyboard up the conversation no longer ends at the input: ${Math.round(rest.gap)} px between them at rest, ${Math.round(up.gap)} now`)
    h.key(4); await h.pause(800)
    await cdp.eval('(document.activeElement && document.activeElement.blur(), true)')
  })

  // The input travels with the keyboard (2026-10-13: "it should move up with a transition, not flash there"). Where the
  // plugin owns the margins (Android 15+) it holds the WebView's height until the keyboard has arrived and tells the
  // page how far and how fast (`ime`); what is marked data-kb-rise rides up meanwhile (mobile/src/keyboardRise.ts), and
  // slides down by itself when the page gets its height back. Sampled every frame in the page: the page's height,
  // where the input's bottom edge is on screen, and the gap to the last message — the conversation is at its end here,
  // so the column travels as one piece. Before this, the page was made shorter first and the input was already at its
  // end position on the keyboard's first frame (and under the keyboard on the first frame of it leaving).
  await check('keyboard: the input travels with it — up before the page is made shorter, down after it grew; the conversation keeps to the input', async () => {
    await openChat('E2E Session One')
    const field = "document.querySelector('.composer textarea, .composer [contenteditable], textarea')"
    const start = () => cdp.eval(`(() => {
      const root = document.querySelector('.mb-view[data-view="chat"]')
      const anchor = root && root.querySelector('.composer-anchor'), box = root && root.querySelector('.t2c')
      const last = root && [...root.querySelectorAll('.t2-stream-inner > .t2-asst, .t2-stream-inner > .t2-userwrap')].pop()
      if (!anchor || !box || !last) return false
      let z = 1; if (!('currentCSSZoom' in Element.prototype)) for (let e = anchor; e; e = e.parentElement) z *= parseFloat(getComputedStyle(e).zoom) || 1
      const K = (window.__kb = { on: true, s: [] })
      const tick = (t) => { if (!K.on) return
        K.s.push([Math.round(t), innerHeight, Math.round(anchor.getBoundingClientRect().bottom * z), Math.round((box.getBoundingClientRect().top - last.getBoundingClientRect().bottom) * z)])
        requestAnimationFrame(tick) }
      requestAnimationFrame(tick); return true })()`)
    const stop = () => cdp.eval('(() => { __kb.on = false; return __kb.s })()')
    const steps = (list) => new Set(list.map((x) => x[2])).size
    const bad = []
    assert.ok(await start(), 'no chat with a reply on screen to measure')
    await h.pause(300)
    await tapEl(field)
    for (let i = 0; i < 20 && !imeShown(); i++) await h.pause(300)
    assert.ok(imeShown(), 'the keyboard did not come up')
    await h.pause(1500)
    const up = await stop()
    const [h0, b0] = [up[0][1], up[0][2]]
    const travel = h0 - up[up.length - 1][1]
    assert.ok(travel > 100, `control: the page did not get shorter for the keyboard (${h0} → ${up[up.length - 1][1]})`)
    const cut = up.findIndex((x) => x[1] < h0 - 100)
    const before = up.slice(0, cut)
    const risen = b0 - Math.min(...before.map((x) => x[2]))
    if (risen < travel * 0.8) bad.push(`up: the input had risen ${risen} of ${travel} px when the page was made shorter (it jumped the rest)`)
    if (!before.some((x) => x[2] < b0 - 10 && x[2] > b0 - travel + 10)) bad.push(`up: the input was never seen between where it started and where it ends (${steps(before)} places in ${before.length} frames)`)
    if (Math.abs(up[cut][2] - up[cut - 1][2]) > 6) bad.push(`up: the input moved ${up[cut][2] - up[cut - 1][2]} px in the frame the page was made shorter`)
    if (Math.abs(up[up.length - 1][2] - (b0 - travel)) > 3) bad.push(`up: the input ends ${up[up.length - 1][2]}, expected ${b0 - travel}`)
    const gapsUp = up.map((x) => x[3])
    if (Math.max(...gapsUp) - Math.min(...gapsUp) > 4) bad.push(`up: the gap between the last message and the input went from ${Math.min(...gapsUp)} to ${Math.max(...gapsUp)} px (the conversation did not travel with it)`)
    console.log(`      up: page ${h0} → ${h0 - travel} at frame ${cut} of ${up.length} (+${up[cut][0] - up[0][0]}ms); input bottom ${before.filter((x, i) => !i || x[2] !== before[i - 1][2]).map((x) => x[2]).join(' ')} | ${up[cut][2]}`)

    await start()
    await h.pause(300)
    h.key(4)
    for (let i = 0; i < 15 && imeShown(); i++) await h.pause(200)
    await h.pause(1200)
    const down = await stop()
    const grew = down.findIndex((x) => x[1] > down[0][1] + 100)
    assert.ok(grew > 0, `control: the page did not get its height back (${down[0][1]} → ${down[down.length - 1][1]})`)
    const after = down.slice(grew)
    if (after[0][2] > down[0][2] + travel * 0.35) bad.push(`down: in the frame the page grew the input was already ${after[0][2] - down[0][2]} of ${travel} px down (it jumped)`)
    if (!after.some((x) => x[2] > down[0][2] + 10 && x[2] < b0 - 10)) bad.push(`down: the input was never seen between where it started and where it ends (${steps(after)} places in ${after.length} frames)`)
    if (Math.abs(down[down.length - 1][2] - b0) > 3) bad.push(`down: the input ends ${down[down.length - 1][2]}, expected ${b0}`)
    const gapsDown = down.map((x) => x[3])
    if (Math.max(...gapsDown) - Math.min(...gapsDown) > 4) bad.push(`down: the gap between the last message and the input went from ${Math.min(...gapsDown)} to ${Math.max(...gapsDown)} px`)
    console.log(`      down: page grew at frame ${grew} of ${down.length}; input bottom ${down[0][2]} | ${after.filter((x, i) => !i || x[2] !== after[i - 1][2]).map((x) => x[2]).join(' ')}`)
    await cdp.eval('(document.activeElement && document.activeElement.blur(), true)')
    for (let i = 0; i < 15 && imeShown(); i++) await h.pause(200)

    // Sent away before it has arrived (the field loses focus once the input has risen 40 px): the page may never be
    // made shorter, and then only the shell's word that the keyboard is leaving brings the input back down. Without
    // it the input finished its ride, stood above a keyboard that was gone until a watchdog dropped it, and jumped
    // (Codex review, 2026-10-13).
    await start()
    await cdp.eval(`(() => { const K = window.__kb; const watch = () => { if (!K.on) return
      const s = K.s; if (s.length && s[0][2] - s[s.length - 1][2] >= 40) { K.cutAt = s.length; document.activeElement && document.activeElement.blur(); return }
      requestAnimationFrame(watch) }; requestAnimationFrame(watch); return true })()`)
    await h.pause(300)
    await tapEl(field)
    await h.pause(2600)
    const mid = await stop()
    const cutAt = await cdp.eval('window.__kb.cutAt || 0')
    if (!cutAt) bad.push('midway: the input never rose 40 px, so the keyboard could not be sent away mid-rise')
    else {
      const rest = mid.slice(cutAt - 1)
      const peak = Math.min(...rest.map((x) => x[2]))
      const afterPeak = rest.slice(rest.findIndex((x) => x[2] === peak))
      if (Math.abs(mid[mid.length - 1][2] - b0) > 3) bad.push(`midway: the input ends ${mid[mid.length - 1][2]}, expected ${b0}`)
      if (!afterPeak.some((x) => x[2] > peak + 10 && x[2] < b0 - 10)) bad.push(`midway: the input did not come back down — it stood ${b0 - peak} px up and jumped (${afterPeak.filter((x, i) => !i || x[2] !== afterPeak[i - 1][2]).map((x) => x[2]).join(' ')})`)
      console.log(`      midway: focus taken away ${b0 - rest[0][2]} px up; the page ${Math.min(...mid.map((x) => x[1])) < h0 - 100 ? 'was' : 'was never'} made shorter; input bottom ${rest.filter((x, i) => !i || x[2] !== rest[i - 1][2]).map((x) => x[2]).join(' ')}`)
    }
    await cdp.eval('(document.activeElement && document.activeElement.blur(), true)')
    for (let i = 0; i < 15 && imeShown(); i++) await h.pause(200)
    assert.deepEqual(bad, [], 'the input does not travel with the keyboard')
  })

  // The Space switcher, native: a Material bar with a label under every icon until 2026-10-09, an icon-only dock for a few
  // hours, then a dock of five equal cells, icon over name: Home, the Spaces the user kept there, and "all" for the rest.
  // Since 2026-11-19 (direction E) the five cells are fixed on a phone: Home · Chats (Tangu) · Notes (Amadeus) · Apps · Me.
  // Every other Space is a tile on the Apps page, whose first row ("frequent") the user picks. Nothing scrolls.
  // (The check keeps its old first words: `ONLY='bottom space bar'` is in people's notes.)
  await check('bottom space bar: a native dock of five fixed cells (Home, Chats, Notes, Apps, Me); switches Space; other Spaces are on the Apps page, whose first row the user picks; away with the keyboard and in settings', async () => {
    await setDockPicks(null)
    await cdp.eval("(localStorage.removeItem('lcl_apps_frequent_v1'), true)")
    await goHome()
    let list = ui()
    const [bar, dock] = [h.byId(list, 'nativeChrome.spaces'), h.byId(list, 'nativeChrome.dock')]
    assert.ok(bar && dock, 'no native dock')
    const ids = await allSpaceIds()
    assert.ok(!ids.includes('agents'), 'Agents should open inside Tangu')
    for (const id of ['home', 'tangu']) assert.ok(ids.includes(id), `Space "${id}" missing (${ids.join(', ')})`)
    list = ui()
    const items = dockCells(list)
    assert.equal(bar.rect.bottom, screen.h, 'the dock\'s strip does not reach the screen edge')
    assert.ok(within(bar, dock) && near(dock.rect.bottom - dock.rect.top, 68 * density, 1), `the dock is not a 68dp capsule inside its strip (${dock.bounds} in ${bar.bounds})`)
    // five fixed cells, every one a place: no "all" cell (an older native build would draw one only past five)
    assert.deepEqual(items.map(idOfCell), ['home', 'tangu', 'amadeus', '@apps', '@me'], 'the dock is not Home · Chats · Notes · Apps · Me')
    assert.ok(!h.byId(list, 'nativeChrome.spacesAll'), 'an "all" cell beside five fixed ones')
    const fifth = (dock.rect.right - dock.rect.left - 12 * density) / 5
    for (const n of items) {
      assert.ok(near(n.rect.right - n.rect.left, fifth, 3) && near(n.rect.bottom - n.rect.top, 56 * density, 2), `dock cell ${n['resource-id']} is not a fifth of the dock × 56dp (${n.bounds}, a fifth = ${Math.round(fifth)}px)`)
      assert.ok(cellName(list, n) && !n['content-desc'], `dock cell ${n['resource-id']} does not show its name ("${cellName(list, n)}", spoken "${n['content-desc']}")`)
    }
    assert.deepEqual(items.map((n) => cellName(list, n)), ['主页', '对话', '笔记', '应用', '我'])
    assert.equal(await cdp.eval("document.querySelectorAll('.mb-spacebar, .mb-tab').length"), 0, 'the web Space row is still rendered')
    assert.equal(await cdp.eval("document.querySelector('.mb-shell').dataset.space"), 'home')
    const chosen = (l) => dockCells(l).filter(isOn).map((n) => n['resource-id'].replace('nativeChrome.', ''))
    assert.deepEqual(chosen(list), ['space.home'], 'the cell of the Space you are in is the selected one')
    shot('03c-dock-home')
    // keyboard (Home's input pill — a first-level page with a text field): the bar leaves, the WebView takes its room; back brings it back
    await tapEl(`document.querySelector('.hp-root [data-act="home-pill"]')`)
    assert.ok((await h.waitNodes((l) => !h.byId(l, 'nativeChrome.spaces'), { timeout: 12000 })).hit, 'the bar stayed up with the keyboard')
    shot('03e-space-bar-keyboard')
    h.key(4)
    assert.ok((await h.waitNodes((l) => !!h.byId(l, 'nativeChrome.spaces'), { timeout: 12000 })).hit, 'the bar did not come back after the keyboard')
    await cdp.eval('(document.activeElement && document.activeElement.blur(), true)')
    await foldHomeComposer()
    // Apps: a page with every other Space as a tile; first row "frequent" (as shipped: Calendar, Inbox, then list order)
    const places = (l) => dockCells(l).map((n) => n.bounds).join(' ')
    const homePlaces = places(ui())
    const others = ids.filter((id) => !['home', 'tangu', 'amadeus'].includes(id))
    const sections = () => cdp.eval("JSON.stringify([...document.querySelectorAll('.mb-phonepage .pp-section')].map((s) => ({ title: s.querySelector('.pp-section-title')?.textContent || '', tiles: [...s.querySelectorAll('.pp-tile[data-space]')].map((t) => t.dataset.space) })).filter((s) => s.tiles.length))").then(JSON.parse)
    await openPhonePage('apps')
    list = ui()
    assert.equal(textOf(list, 'nativeChrome.title'), '应用')
    assert.deepEqual(chosen(list), ['space.@apps'], 'on the Apps page the Apps cell is the selected one')
    let secs = await sections()
    assert.deepEqual(secs.map((x) => x.title), ['常用', '全部'], `the Apps page is not "frequent" then "all" (${JSON.stringify(secs)})`)
    assert.deepEqual([...secs[0].tiles, ...secs[1].tiles].sort(), [...others].sort(), 'the Apps page does not hold every Space but Home / Chats / Notes')
    const shipped = (() => { const start = ['calendar', 'inbox'].filter((id) => others.includes(id)); const pick = [...start, ...others.filter((id) => !start.includes(id))].slice(0, 4); return others.filter((id) => pick.includes(id)) })()
    assert.deepEqual(secs[0].tiles, shipped, 'as shipped "frequent" is Calendar, Inbox, then list order (four, shown in list order)')
    shot('03c-dock-apps-page')
    // a Space on the Apps page: reached through its tile; lands on its list, the bar stays, and Apps is the selected cell
    const target = 'image-studio'
    await tapEl(`document.querySelector('.mb-phonepage .pp-tile[data-space="${target}"]')`)
    assert.ok(await h.waitPage(cdp, `document.querySelector('.mb-shell').dataset.space === ${JSON.stringify(target)} && (${nav}) === 'list' && !(${anyPhonePage})`, 6000), `the tile did not switch to the ${target} list`)
    await h.pause(800)
    list = ui()
    assert.ok(h.byId(list, 'nativeChrome.spaces'), `the bar left on the ${target} list`)
    assert.deepEqual(chosen(list), ['space.@apps'], 'in a Space reached through Apps, Apps is the selected cell')
    assert.equal(places(list), homePlaces, 'the dock\'s cells moved when the Space changed')
    shot('03c-space-bar')
    // an Agents row enters the profile. That main view used to crash on the single-column shell (it read the dockview-only `stash`).
    await toSpace('tangu')
    await tapEl("document.querySelector('.mb-drawer--left .t2o-agents-entry')")
    const rosterShown = `(${nav}) === 'list' && !!document.querySelector('.mb-drawer--left .agents-roster')`
    assert.ok(await h.waitPage(cdp, rosterShown, 6000), 'the roster did not open')
    await h.pause(700)
    assert.equal(textOf(ui(), 'nativeChrome.title'), 'Agents')
    assert.ok(!h.byId(ui(), 'nativeChrome.spaces'), 'the dock stayed on the nested list')
    await tapEl("document.querySelector('.mb-drawer--left .agents-roster-list .agents-roster-item')")
    assert.ok(await h.waitPage(cdp, `(${nav}) === 'detail'`, 6000), 'an Agents row did not enter the main view')
    await h.pause(800)
    assert.equal(await cdp.eval("document.querySelector('.mb-main .sk-error')?.textContent || ''"), '', 'the Space main view failed to render')
    shot('03d-agents-detail')
    h.key(4)
    assert.ok(await h.waitPage(cdp, rosterShown, 6000), 'back from the profile skipped the roster')
    await h.pause(600)
    h.key(4)
    assert.ok(await h.waitPage(cdp, "!!document.querySelector('.mb-drawer--left .t2o-agents-entry')", 6000), 'back from the roster skipped sessions')
    await waitDock()
    // a Space whose left panel is not a list of things to open (Calendar: to-dos) opts out: its main view is the first level
    if (ids.includes('calendar')) {
      await toSpace('calendar')
      assert.equal(await cdp.eval(nav), '', 'Calendar must not be a two-level Space')
      list = ui()
      assert.ok(h.byId(list, 'nativeChrome.spaces') && h.byId(list, 'nativeChrome.left'), 'Calendar: bottom bar + drawer button expected')
      assert.equal(descOf(list, 'nativeChrome.left'), '左侧面板')
      await openDrawer()
      const d = await cdp.eval(`(() => { const d = document.querySelector('.mb-drawer--left').getBoundingClientRect(), b = document.querySelector('.mb-body').getBoundingClientRect(); return d.width < b.width - 40 })()`)
      assert.ok(d, 'Calendar\'s left panel is not a drawer')
      await closeDrawer() // system back closes a drawer and stays in the app
      assert.ok(resumed(), 'closing the drawer left the app')
      // … and once more on the main view: Calendar is a pinned view (cannot be closed) = this Space's first level, so
      // back leads Home (2026-10-13). It left the app before that, and did nothing at all before 2026-10-04 (the
      // handler stopped at the no-op close).
      h.key(4)
      assert.ok(await h.waitPage(cdp, homeShown, 6000), 'system back on a pinned main view did not lead to Home')
      assert.ok(resumed(), 'system back on a pinned main view left the app')
    }
    // … and a Space whose left panel became such a list keeps the default: Image Studio's left panel is its project
    // navigation since 2026-10-05 (it was the chat, and the Space opted out). It opens on that list; an entry enters the main view.
    await toSpace('image-studio')
    assert.equal(await cdp.eval(nav), 'list', 'Image Studio must open on its project navigation')
    // on the phone "new project" is the list's main button (layout two); the entries start with 「我的项目」
    assert.ok(await h.waitPage(cdp, "document.querySelectorAll('.mb-drawer--left .csn-item').length >= 1 && !!document.querySelector('.mb-drawer--left [data-act=\"list-fab\"]')", 8000), 'Image Studio: no navigation entry / main button on the list level')
    assert.ok(h.byId(ui(), 'nativeChrome.spaces'), 'the bar left on the Image Studio list')
    shot('03h-image-studio-list')
    await tapEl("document.querySelectorAll('.mb-drawer--left .csn-item')[0]") // 「我的项目」: the launchpad
    assert.ok(await h.waitPage(cdp, `(${nav}) === 'detail'`, 6000), 'an Image Studio navigation entry did not enter the main view')
    await h.pause(800)
    assert.equal(await cdp.eval("document.querySelector('.mb-main .sk-error')?.textContent || ''"), '', 'Image Studio\'s main view failed to render')
    shot('03h-image-studio-detail')
    await openDrawer() // the back arrow: its list again
    // the dock is away in page mode (settings, from the Me page) and comes back as it was, on the Me page
    await accountItem('rb-settings')
    assert.ok(await h.waitPage(cdp, settingsOpen, 5000), 'settings did not open')
    assert.ok((await h.waitNodes((l) => h.byId(l, 'nativeChrome.back') && !h.byId(l, 'nativeChrome.spaces'), { timeout: 12000 })).hit, 'the dock stayed up in page mode')
    await tapId('nativeChrome.back')
    const back = await h.waitNodes((l) => (h.byId(l, 'nativeChrome.spaces') ? l : null), { timeout: 12000 })
    assert.ok(back.hit, 'the dock did not come back after settings')
    await h.pause(600)
    assert.equal(places(ui()), homePlaces, 'the dock came back from page mode with other cells')
    assert.ok(await cdp.eval(phonePageOpen('me')), 'closing settings did not return to the Me page')
    // which Spaces lead the Apps page is the user's to choose (up to four); a full row offers nothing until one is taken out.
    // A dock choice from before the five fixed cells carries into that row once (nothing is written until the user picks).
    try {
      await openPhonePage('apps')
      await tapEl(pageRowExpr('choose-frequent'))
      let sheet = await waitSheet(true)
      assert.equal(textOf(sheet, 'nativeSheet.title'), '常用')
      await cdp.eval(presentCounter) // the picks sheet is up: from here on every present is one too many
      const pick = (l, id) => h.byId(l, `nativeSheet.item.pick:${id}`)
      for (const id of ['home', 'tangu', 'amadeus']) assert.ok(!pick(sheet, id), `"${id}" is offered (it has a dock cell of its own)`)
      assert.deepEqual(others.filter((id) => isOn(pick(sheet, id))), shipped, 'the picks shown are not the frequent row')
      const outside = others.find((id) => !shipped.includes(id))
      assert.ok(outside, 'every Space is already frequent: taking one out and another in cannot be tried')
      assert.equal(pick(sheet, outside)?.enabled, 'false', 'a full row still offers a fifth Space')
      shot('03g-frequent-picks')
      h.tapNode(pick(sheet, shipped[shipped.length - 1])) // out — the tick goes in place and a place is free
      let again = await h.waitNodes((l) => (h.byId(l, `nativeSheet.item.pick:${outside}`)?.enabled === 'true' && !isOn(h.byId(l, `nativeSheet.item.pick:${shipped[shipped.length - 1]}`)) ? l : null), { timeout: 12000 })
      assert.ok(again.hit, `taking "${shipped[shipped.length - 1]}" out did not free a place`)
      h.tapNode(pick(again.hit, outside)) // in
      again = await h.waitNodes((l) => (isOn(h.byId(l, `nativeSheet.item.pick:${outside}`)) ? l : null), { timeout: 12000 })
      assert.ok(again.hit, `${outside} was not ticked`)
      assert.equal(await cdp.eval('window.Capacitor.__presents'), 0, 'the picks sheet was presented again while ticking (it drops and slides back in on every tick)')
      await tapId(h.byId(again.hit, 'nativeSheet.done') ? 'nativeSheet.done' : 'nativeSheet.item.dock:done', again.hit)
      await waitSheet(false)
      const want = others.filter((id) => [...shipped.slice(0, -1), outside].includes(id)) // list order, not the order of picking
      assert.ok(await h.waitPage(cdp, `JSON.stringify([...document.querySelectorAll('.mb-phonepage .pp-section')][0]?.querySelectorAll('.pp-tile').length) === '${want.length}'`, 5000), 'the frequent row did not change')
      assert.deepEqual((await sections())[0].tiles, want, 'the frequent row is not the picks in list order')
      assert.deepEqual(dockCells(ui()).map(idOfCell), ['home', 'tangu', 'amadeus', '@apps', '@me'], 'picking frequent Spaces changed the dock')
      shot('03g-frequent-picked')
      await reload() // the choice is kept on the device
      await openPhonePage('apps')
      assert.deepEqual((await sections())[0].tiles, want, 'the frequent row did not survive a reload')
      // an older build's dock choice, no frequent choice yet: it leads the Apps page; the dock stays the five fixed cells
      const carried = others.filter((id) => ['inbox', 'image-studio'].includes(id))
      await cdp.eval("(localStorage.removeItem('lcl_apps_frequent_v1'), true)")
      await setDockPicks(carried)
      await reload()
      assert.deepEqual(dockCells(await waitDock()).map(idOfCell), ['home', 'tangu', 'amadeus', '@apps', '@me'], 'an older dock choice changed the five fixed cells')
      await openPhonePage('apps')
      assert.deepEqual((await sections())[0].tiles, carried, 'an older dock choice did not carry into the frequent row')
      assert.equal(await cdp.eval("localStorage.getItem('lcl_apps_frequent_v1')"), null, 'the carried choice was written down without the user picking')
      assert.equal(await cdp.eval("localStorage.getItem('lcl_dock_pins_v1')"), JSON.stringify(carried), 'the older dock choice was rewritten')
    } finally {
      await setDockPicks(null)
      await cdp.eval("(localStorage.removeItem('lcl_apps_frequent_v1'), true)")
      await reload()
    }
    assert.deepEqual(dockCells(await waitDock()).map(idOfCell), ['home', 'tangu', 'amadeus', '@apps', '@me'], 'the dock is not back to what it ships with')
  })

  // 2026-10-02 real-phone recording: every tap flashed the WebView's blue tap-highlight box. It is off now, and a press
  // tints the element instead (base.css, @media (pointer: coarse)). The pressed state is sampled while a finger is down.
  // Badges on the bottom bar's cells. Only "waiting for the user" is driven here: the stub token is no account, so the
  // per-account unread set does not survive a reload (cloudAccountCache: a fresh anonymous scope every boot), and a
  // running session needs a live run stream. The other two kinds are covered by the payload unit test (Kotlin).
  await check('bottom bar badge: no dot at rest; a session waiting for the user puts a warning dot on Tangu; answered → the dot leaves', async () => {
    // the Space cells' dots. The Me cell (an older build: the "all" cell) can carry the launchers' dot (an achievement
    // earned by the checks above to claim; 2026-11-18 it left ⋯, 11-19 it went to the Me page) — that one is the "more dot" check's.
    const badges = (l) => { const own = ['nativeChrome.spacesAll', 'nativeChrome.space.@me'].map((id) => h.byId(l, id)).filter(Boolean); return h.byIdPrefix(l, 'nativeChrome.badge').filter((n) => !own.some((c) => within(c, n))) }
    const refetch = () => cdp.eval("(document.dispatchEvent(new Event('visibilitychange')), true)") // attentionStore refetches when the page comes to the front
    const polled = () => stubLog.filter((l) => l.includes('/agent/approvals/pending')).slice(-3).join(' | ')
    await goHome()
    const list = ui()
    const [homeCell, tanguCell] = [h.byId(list, 'nativeChrome.space.home'), h.byId(list, 'nativeChrome.space.tangu')]
    assert.ok(homeCell && tanguCell && tanguCell.rect.left >= homeCell.rect.right - 2, `Tangu cell not fully on screen (${tanguCell?.bounds} beside ${homeCell?.bounds})`)
    assert.equal(badges(list).length, 0, 'a dot at rest')
    Object.assign(pending, { rev: 'e2e-1', sessions: [{ sessionId: 'e2e-s2', approvals: 1, inquiries: 0, localOnly: 0, oldestAt: iso(1000), remote: false }] })
    try {
      await refetch()
      const r = await h.waitNodes((l) => (badges(l).length ? l : null), { timeout: 12000 })
      assert.ok(r.hit, `no dot for a waiting session (index requests: ${polled() || 'none'})`)
      assert.equal(badges(r.hit).length, 1, 'more than one dot')
      const [dot, cell] = [badges(r.hit)[0], h.byId(r.hit, 'nativeChrome.space.tangu')]
      assert.ok(cell && within(cell, dot), `the dot is not on the Tangu cell (${dot.bounds} vs ${cell?.bounds})`)
      const c = pixelAt(dot.rect.cx, dot.rect.cy) // --warning: #806000 light, #e0b85b dark — warm either way
      assert.ok(c.r > c.b + 60 && c.g > c.b + 40, `the dot is not the warning colour: ${JSON.stringify(c)}`)
      shot('03f-space-bar-waiting')
    } finally {
      Object.assign(pending, { rev: 'e2e-2', sessions: [] })
    }
    await refetch()
    const r = await h.waitNodes((l) => (h.byId(l, 'nativeChrome.spaces') && !badges(l).length ? l : null), { timeout: 12000 })
    assert.ok(r.hit, `the dot stayed after the session was answered (index requests: ${polled()})`)
  })

  // RibbonItem.dot behind ⋯ (2026-10-18): the web capsule's ⋯ had the dot, the native one only the sheet row's subtitle.
  // On a phone achievements left ⋯ for the dock's "all" sheet (2026-11-18), then for the Me page (11-19): the dot goes
  // along, onto the Me cell (kind "notice", Kotlin NOTICE: a danger-red dot) and onto the row on that page.
  // The achievements store is seeded on disk and the page reloaded (it reads the disk once at boot).
  await check('more dot: nothing to claim → no dot; an achievement to claim → a red dot on the dock\'s Me cell and on its row', async () => {
    const KEY = 'forsion_tangu_achievements'
    const kept = await cdp.eval(`localStorage.getItem('${KEY}')`)
    const put = async (data) => { await cdp.eval(`(localStorage.setItem('${KEY}', ${JSON.stringify(JSON.stringify(data))}), true)`); await reload() }
    const meCell = (l) => h.byId(l, 'nativeChrome.space.@me')
    const dotOf = (l) => { const c = meCell(l); return c ? h.byIdPrefix(l, 'nativeChrome.badge').find((n) => within(c, n)) : null }
    try {
      await put({ v: 1, counters: {}, claimed: [] })
      await goHome()
      let list = await waitDock()
      assert.ok(meCell(list), 'control: the dock has no Me cell')
      assert.ok(!dotOf(list) && !h.byId(list, 'nativeChrome.moreDot'), 'a dot with nothing to claim')
      await put({ v: 1, counters: { 'theme.change': 1 }, claimed: [] })
      await goHome()
      const r = await h.waitNodes((l) => (dotOf(l) ? l : null), { timeout: 10000 })
      assert.ok(r.hit, `no dot on the Me cell with an achievement to claim (badges: ${h.byIdPrefix(r.nodes, 'nativeChrome.badge').map((n) => n.bounds)})`)
      assert.ok(!h.byId(r.hit, 'nativeChrome.more') && !h.byId(r.hit, 'nativeChrome.moreDot'), 'Home shows a ⋯ (or its dot)')
      assert.equal(h.byIdPrefix(r.hit, 'nativeChrome.badge').length, 1, 'more than one dot')
      const dot = dotOf(r.hit)
      const c = pixelAt(dot.rect.cx, dot.rect.cy) // the launchers' dot is a notice (--danger), red in every theme
      assert.ok(c.r > c.g + 60 && c.r > c.b + 60, `the Me cell's dot is not the danger colour: ${JSON.stringify(c)}`)
      shot('03g-more-dot')
      // the row on the Me page carries it (and the screen reader's label); the other rows carry none
      await openPhonePage('me')
      const dotted = await cdp.eval("JSON.stringify([...document.querySelectorAll('.mb-phonepage .pp-row .pp-dot')].map((d) => d.closest('[data-row]').dataset.row))")
      assert.deepEqual(JSON.parse(dotted), ['rb-achievements'], 'the achievements row carries no dot, or other rows do')
      const p = await elPoint(`${pageRowExpr('rb-achievements')}.querySelector('.pp-dot')`)
      const tc = pixelAt(p.x, p.y)
      assert.ok(tc.r > tc.g + 60 && tc.r > tc.b + 60, `the row's dot is not red: ${JSON.stringify(tc)}`)
      shot('03h-me-page-dot')
      h.key(4)
      assert.ok(await h.waitPage(cdp, `!(${anyPhonePage})`, 5000), 'system back left the Me page open')
    } finally {
      await cdp.eval(`(${JSON.stringify(kept)} === null ? localStorage.removeItem('${KEY}') : localStorage.setItem('${KEY}', ${JSON.stringify(kept)}), true)`)
      await reload()
    }
  })

  await check('haptics: switching Space ticks once (not on the Space you are on); the page-side seam ticks; an unknown kind is silent', async () => {
    const call = (kind) => cdp.eval(`Capacitor.Plugins.NativeChrome.haptic({ kind: ${JSON.stringify(kind)} }).then(() => 'ok', (e) => 'rejected: ' + (e && e.message))`)
    const onTangu = "document.querySelector('.mb-shell')?.dataset.space === 'tangu'"
    await goHome()
    let seen = hapticLog()
    if (!seen) console.log('  (this device keeps no vibration records: only the plugin calls are checked)')
    // the bottom bar (Kotlin): one CLOCK_TICK for a switch, none for the cell that is already active
    await tapSpace('tangu')
    assert.ok(await h.waitPage(cdp, onTangu, 6000), 'tap did not switch to Tangu')
    await h.pause(600)
    if (seen) assert.deepEqual(hapticsSince(seen), [4], 'switching Space')
    seen = hapticLog()
    await tapSpace('tangu')
    await h.pause(900)
    if (seen) assert.deepEqual(hapticsSince(seen), [], 'tapping the active Space')
    // the seam the page uses (a message was sent): "tick" vibrates, anything else is a silent no-op
    seen = hapticLog()
    assert.equal(await call('no-such-kind'), 'ok')
    await h.pause(400)
    if (seen) assert.deepEqual(hapticsSince(seen), [], 'an unknown kind')
    assert.equal(await call('tick'), 'ok')
    await h.pause(400)
    if (seen) assert.deepEqual(hapticsSince(seen), [4], 'the page-side tick')
    assert.match(String(await cdp.eval("Capacitor.Plugins.NativeChrome.noSuchMethod ? Capacitor.Plugins.NativeChrome.noSuchMethod({}).then(() => 'ok', () => 'rejected') : 'rejected'")), /rejected/, 'control: a method the plugin lacks also resolves — the calls above prove nothing')
    await goHome()
  })

  await check('settings on the phone: no Shortcuts / Status bar pages; the Space page drops the ribbon home slot', async () => {
    await accountItem('rb-settings')
    assert.ok(await h.waitPage(cdp, settingsOpen, 5000), 'settings did not open')
    await h.pause(600)
    const rows = await cdp.eval("[...document.querySelectorAll('.settings-mobile-row strong')].map((e) => e.textContent.trim())")
    for (const want of ['Space', '通知', '关于']) assert.ok(rows.includes(want), `control: "${want}" not among the settings rows (${rows.join(', ')})`)
    for (const gone of ['快捷键', '状态栏']) assert.ok(!rows.includes(gone), `"${gone}" is still listed on the phone`)
    shot('02c-settings-home-phone')
    await tapEl("[...document.querySelectorAll('.settings-mobile-row')].find((e) => e.querySelector('strong')?.textContent.trim() === 'Space')")
    assert.ok((await h.waitNodes((l) => (textOf(l, 'nativeChrome.title') === 'Space' ? l : null), { timeout: 6000 })).hit, 'the Space page did not open')
    await h.pause(500)
    const text = await cdp.eval("(() => { const el = document.querySelector('.settings-page--mobile'); return el.innerText + ' | ' + [...el.querySelectorAll('option')].map((o) => o.textContent).join(' | ') })()")
    assert.ok(text.includes('打开应用时进入'), 'control: the startup row is not on the page')
    assert.ok(!/ribbon|主位槽|右键/i.test(text), `desktop wording on the phone: ${(text.match(/.{0,12}(ribbon|主位槽|右键).{0,12}/i) || [''])[0]}`)
    assert.ok(text.includes('默认（当前是「'), 'the default startup option does not use the phone wording')
    shot('02d-settings-space-phone')
    await tapId('nativeChrome.close')
    assert.ok(await h.waitPage(cdp, `!(${settingsOpen})`, 5000), '× did not close settings')
    await shellBack()
  })

  // A <select> tapped in the WebView opens Chromium's own dialog (white, centred, untitled; rows are CheckedTextView
  // android:id/text1) whatever the theme. Under the native sheet host the same options come up on the sheet and the pick
  // reaches the control exactly like a browser pick (input + change), so the page's own onChange runs.
  await check('dropdown: a tapped <select> opens on the native sheet (not the WebView dialog), titled by its row; a pick changes the setting, cancel does not', async () => {
    const KEY = 'forsion_default_space' // what this select writes (spaces.tsx DEFAULT_SPACE_KEY)
    const select = "document.querySelector('.settings-page--mobile .settings-setting-row select')"
    const webDialog = (l) => l.some((n) => n['resource-id'] === 'android:id/text1' || /CheckedTextView$/.test(n.class || ''))
    /** What opened must be the sheet. */
    const opened = async () => {
      const r = await h.waitNodes((l) => (sheetOpen(l) || webDialog(l) ? l : null), { timeout: 6000 })
      assert.ok(r.hit, 'nothing opened')
      assert.ok(!webDialog(r.nodes), "the WebView's own dialog opened")
      return waitSheet(true)
    }
    const open = async () => { await tapEl(select); return opened() }
    await accountItem('rb-settings')
    assert.ok(await h.waitPage(cdp, settingsOpen, 5000), 'settings did not open')
    await h.pause(600)
    await tapEl("[...document.querySelectorAll('.settings-mobile-row')].find((e) => e.querySelector('strong')?.textContent.trim() === 'Space')")
    assert.ok((await h.waitNodes((l) => (textOf(l, 'nativeChrome.title') === 'Space' ? l : null), { timeout: 6000 })).hit, 'the Space page did not open')
    await h.pause(500)
    try {
      const options = await cdp.eval(`[...${select}.options].map((o) => ({ value: o.value, label: o.textContent.trim() }))`)
      const before = await cdp.eval(`${select}.value`)
      const chats = options.findIndex((o) => o.value === 'tangu')
      assert.ok(chats > 0 && before !== 'tangu', `control: unexpected options / start value (${before}; ${options.map((o) => o.value)})`)
      let list = await open()
      assert.equal(textOf(list, 'nativeSheet.title'), '打开应用时进入', 'the sheet is not titled by the row')
      const rows = ids(list)
      assert.deepEqual(rows, rows.map((_, i) => `opt:${i}`), `rows are not the options in order: ${rows}`)
      assert.ok(rows.length >= 4, `too few rows on screen: ${rows}`)
      rows.forEach((id, i) => assert.equal(rowLabel(list, `nativeSheet.item.${id}`), options[i].label, `row ${i}`))
      assert.deepEqual(rows.filter((id) => h.byId(list, `nativeSheet.item.${id}`).checked === 'true'), [`opt:${options.findIndex((o) => o.value === before)}`], 'the current option is not the checked row')
      shot('39-dropdown-sheet')
      h.key(4)
      await waitSheet(false)
      await h.pause(300)
      assert.deepEqual(await cdp.eval(`[${select}.value, localStorage.getItem('${KEY}')]`), [before, null], 'cancel changed something')
      await tapId(`nativeSheet.item.opt:${chats}`, await open())
      await waitSheet(false)
      assert.ok(await h.waitPage(cdp, `${select}.value === 'tangu' && localStorage.getItem('${KEY}') === 'tangu'`, 4000), `the pick did not reach the setting (${await cdp.eval(`[${select}.value, localStorage.getItem('${KEY}')].join()`)})`)
      list = await open()
      assert.equal(h.byId(list, `nativeSheet.item.opt:${chats}`).checked, 'true', 'the sheet does not show the new choice')
      // a hardware key opens the same sheet (Space on the focused control)
      h.key(4)
      await waitSheet(false)
      await cdp.eval(`(${select}.focus(), true)`)
      h.key(62)
      await tapId(`nativeSheet.item.opt:${options.findIndex((o) => o.value === before)}`, await opened())
      await waitSheet(false)
      assert.ok(await h.waitPage(cdp, `${select}.value === ${JSON.stringify(before)}`, 4000), 'picking the first choice back did not restore the control')
    } finally {
      if (sheetOpen(ui())) { h.key(4); await waitSheet(false) }
      if (webDialog(ui())) h.key(4)
      await cdp.eval(`(localStorage.removeItem('${KEY}'), true)`)
      await tapId('nativeChrome.close')
      assert.ok(await h.waitPage(cdp, `!(${settingsOpen})`, 5000), '× did not close settings')
      await shellBack()
    }
  })

  // Settings → Appearance → App icon. Inside the app any picture works; the icon on the home screen is a launcher entry,
  // and Android only lets an app switch between the entries its manifest declares (activity-alias): built-in icons follow,
  // an upload or a plugin icon cannot. The default entry keeps the component name `.MainActivity` so the icon people
  // already have on their home screen survives the update. The switch waits until the app is left: in front it would
  // take the user's task down with the old entry (scripts/launcher-icon-upgrade-emu.cjs starts the app the way a
  // launcher does and shows that; here the app was started by its activity name, which survives either way).
  await check('app icon: a built-in pick changes the mark in the app at once and the home screen icon once the app is left; anything else keeps the default entry; shortcuts move along', async () => {
    const KEY = 'forsion_startup_appearance_v2'
    const select = "document.querySelector('.settings-page--mobile #startup-icon')"
    const toggle = "[...document.querySelectorAll('.settings-page--mobile .startup-appearance [role=switch]')].find((e) => e.getAttribute('aria-label') === '同步到桌面图标')"
    const saved = () => cdp.eval(`(() => { const v = JSON.parse(localStorage.getItem('${KEY}') || 'null'); return v ? { icon: v.icon && v.icon.id, native: v.nativeIcon } : null })()`)
    const entry = () => h.adb('shell', 'cmd', 'package', 'resolve-activity', '--brief', '-c', 'android.intent.category.LAUNCHER', PKG).trim().split('\n').pop().trim().replace('/com.forsion.tangu.', '/.') // the classes' package, whatever the application id (see ACTIVITY)
    const DEFAULT = `${PKG}/.MainActivity`, ARIOSO = `${PKG}/.IconArioso`
    const pid = () => h.adb('shell', 'pidof', PKG).trim()
    const shortcuts = () => {
      const out = h.adb('shell', 'dumpsys', 'shortcut', '-p', PKG)
      const own = out.slice(out.indexOf(`Package: ${PKG} `))
      const blocks = own.slice(0, own.indexOf('\n  Package: ', 1) > 0 ? own.indexOf('\n  Package: ', 1) : undefined).split('ShortcutInfo {').slice(1)
      return blocks.map((b) => ({ id: /id=([^,]+)/.exec(b)?.[1], activity: /activity=ComponentInfo\{([^}]+)\}/.exec(b)?.[1], off: !/disabledReason=\[Not disabled\]/.test(b) }))
    }
    const back = async () => {
      h.adb('shell', 'am', 'start', '-n', ACTIVITY)
      assert.ok((await h.waitNodes((l) => (textOf(l, 'nativeChrome.title') === '外观' ? l : null), { timeout: 8000 })).hit, 'the app did not come back to the Appearance page')
      await h.pause(400)
    }
    /** Nothing changes while the app is in front; leaving it brings the entry asked for. */
    const afterLeaving = async (want, was) => {
      await h.pause(2000)
      assert.equal(entry(), was, 'the home screen entry changed while the app was in front')
      assert.ok(resumed(), 'the app left the foreground on its own')
      h.key(3)
      const end = Date.now() + 10000
      while (entry() !== want && Date.now() < end) await h.pause(300)
      assert.equal(entry(), want, 'the home screen entry after leaving the app')
    }
    const pick = async (value) => {
      const index = await cdp.eval(`[...${select}.options].findIndex((o) => o.value === ${JSON.stringify(value)})`)
      assert.ok(index >= 0, `control: no "${value}" among the icon options`)
      await tapEl(select)
      await tapId(`nativeSheet.item.opt:${index}`, await waitSheet(true))
      await waitSheet(false)
    }
    await accountItem('rb-settings')
    assert.ok(await h.waitPage(cdp, settingsOpen, 5000), 'settings did not open')
    await h.pause(600)
    await tapEl("[...document.querySelectorAll('.settings-mobile-row')].find((e) => e.querySelector('strong')?.textContent.trim() === '外观')")
    assert.ok((await h.waitNodes((l) => (textOf(l, 'nativeChrome.title') === '外观' ? l : null), { timeout: 6000 })).hit, 'the Appearance page did not open')
    assert.ok(await h.waitPage(cdp, `!!${select}`, 5000), 'no app icon control on the page')
    const app = pid()
    try {
      assert.equal(entry(), DEFAULT, 'control: the run starts on the default entry')
      const published = shortcuts().length
      assert.ok(published > 0, 'control: the app published no Space shortcuts')
      await pick('builtin:arioso')
      assert.ok(await h.waitPage(cdp, `(() => { const v = JSON.parse(localStorage.getItem('${KEY}') || 'null'); return !!v && !!v.icon && v.icon.id === 'builtin:arioso' })()`, 4000), `the pick was not saved (${JSON.stringify(await saved())})`)
      assert.ok(await cdp.eval("document.querySelector('.startup-appearance-icon-label img').src.startsWith('data:image/png')"), 'the mark in the app did not change')
      const text = await cdp.eval("document.querySelector('.settings-page--mobile .startup-appearance').innerText")
      assert.ok(text.includes('同步到桌面图标') && text.includes('离开应用后生效') && !/Dock|任务栏/.test(text), `the phone page does not explain the home screen icon (${text.replace(/\s+/g, ' ').slice(0, 160)})`)
      await cdp.eval("(document.querySelector('.settings-page--mobile .startup-appearance').scrollIntoView({ block: 'start' }), true)")
      await h.pause(900) // a screenshot taken while the page still scrolls mixes two positions
      shot('40-app-icon-arioso-settings')
      await afterLeaving(ARIOSO, DEFAULT)
      // Shortcuts hang on a launcher entry: the system drops those of an entry that goes away (and the launcher takes
      // pinned ones off the home screen). They are moved to the new entry before the old one is switched off.
      await h.pause(1500)
      const list = shortcuts()
      assert.ok(list.length === published && !list.some((x) => x.off || !x.activity.endsWith('.IconArioso')), `Space shortcuts were not moved to the new entry (${published} before): ${JSON.stringify(list)}`)
      // What the user looks at: the launcher's own drawing of the entry.
      h.adb('shell', 'input', 'swipe', '540', '1900', '540', '500', '300')
      // By the app's own name: the side-by-side preview build is "Forsion Preview" (android/app/build.gradle) and
      // sits next to an installed "Forsion" on a shared emulator — that one is somebody else's app.
      const LABEL = PKG === 'com.forsion.tangu' ? 'Forsion' : 'Forsion Preview'
      const drawn = await h.waitNodes((l) => l.find((n) => n.package !== PKG && (n.text === LABEL || n['content-desc'] === LABEL)), { timeout: 8000 })
      assert.ok(drawn.hit, `the launcher lists no "${LABEL}" entry`)
      shot('41-app-icon-arioso-launcher')
      h.tapNode(drawn.hit) // and it opens the app that is already running
      assert.ok((await h.waitNodes((l) => (textOf(l, 'nativeChrome.title') === '外观' ? l : null), { timeout: 8000 })).hit, 'the new entry did not bring the app back')
      assert.equal(pid(), app, 'the new entry started a second process')
      // The switch, then things Android cannot draw on the home screen: all leave for the default entry.
      await tapEl(toggle)
      await afterLeaving(DEFAULT, ARIOSO)
      await back()
      await tapEl(toggle)
      await afterLeaving(ARIOSO, DEFAULT)
      await back()
      await cdp.eval("Capacitor.Plugins.LauncherIcon.set({ id: 'upload' }).then(() => true)")
      await afterLeaving(DEFAULT, ARIOSO)
      await back()
      await cdp.eval("Capacitor.Plugins.LauncherIcon.set({ id: 'builtin:arioso' }).then(() => true)")
      await afterLeaving(ARIOSO, DEFAULT)
      await back()
      await pick('')
      assert.equal((await saved()).icon, null, 'the default pick was not saved')
      await afterLeaving(DEFAULT, ARIOSO)
      await h.pause(1500)
      assert.ok(shortcuts().length === published && !shortcuts().some((x) => x.off || !x.activity.endsWith('.MainActivity')), `Space shortcuts did not come back with the default entry: ${JSON.stringify(shortcuts())}`)
      await back()
      assert.equal(pid(), app, 'the app was restarted on the way')
    } finally {
      h.adb('shell', 'am', 'start', '-n', ACTIVITY)
      await h.pause(800)
      if (sheetOpen(ui())) { h.key(4); await waitSheet(false) }
      await cdp.eval(`Promise.resolve(Capacitor.Plugins.LauncherIcon && Capacitor.Plugins.LauncherIcon.set({ id: null })).catch(() => null).then(() => (localStorage.removeItem('${KEY}'), true))`)
      if (entry() !== DEFAULT) { h.key(3); await h.pause(2500); h.adb('shell', 'am', 'start', '-n', ACTIVITY); await h.pause(800) }
      await tapId('nativeChrome.close')
      assert.ok(await h.waitPage(cdp, `!(${settingsOpen})`, 5000), '× did not close settings')
      await shellBack()
    }
  })

  // The phone's settings keep "open the app in" (Settings → Space). It must do something there: the boot code that reads
  // it was written for the desktop shell (bootstrapEngine: `UI_MODE !== 'mobile'`, and UI_MODE is 'desktop' inside the app).
  await check('startup Space on the phone: a boot lands on the default (Home), on the Space the setting names, or on the last one — as set', async () => {
    const space = "document.querySelector('.mb-shell')?.dataset.space"
    const KEY = 'forsion_default_space' // spaces.tsx DEFAULT_SPACE_KEY; '__last__' = LAST_EXIT_SPACE
    const bootWith = async (value) => {
      await toSpace('tangu') // where the user "was"
      await cdp.eval(`(${value === null ? `localStorage.removeItem('${KEY}')` : `localStorage.setItem('${KEY}', ${JSON.stringify(value)})`}, true)`)
      await reload()
      return cdp.eval(space)
    }
    try {
      assert.equal(await bootWith('agents'), 'tangu', 'legacy Agents startup lands in Tangu')
      assert.equal(await cdp.eval(`localStorage.getItem('${KEY}')`), 'agents')
      assert.equal(await bootWith('__last__'), 'tangu', 'last Space on exit')
    } finally {
      assert.equal(await bootWith(null), 'home', 'the default: the home slot')
    }
  })

  await check('touch feedback: no WebView tap highlight; a press spreads a ripple from the finger over the pressed element (and nothing else tints it); long-press selects no text', async () => {
    await tanguDrawer()
    // held target = the selected category chip: a long-press there does nothing (a Space tab's long-press raises the
    // system "pin to home screen" dialog, a row's and the main button's open a menu — all would cover what is sampled)
    const tab = `document.querySelector('.mb-drawer--left .pl-chips button.on')`
    const probe = await cdp.eval(`(() => { const hl = (s) => getComputedStyle(document.querySelector(s)).webkitTapHighlightColor
      const match = 'button, a, summary, input, textarea, select, label, [role="button"], [role="tab"], [role="menuitem"], [role="option"]'
      // informational: what a finger can press that the press-tint selector does not cover (nearest cursor:pointer owner)
      const missed = new Set(); for (const e of document.querySelectorAll('.mb-shell *')) { if (getComputedStyle(e).cursor !== 'pointer' || e.closest(match)) continue
        if (e.parentElement && getComputedStyle(e.parentElement).cursor === 'pointer') continue
        missed.add(e.tagName.toLowerCase() + '.' + String(e.className && e.className.baseVal !== undefined ? e.className.baseVal : e.className).split(' ')[0]) }
      return { tab: hl('.mb-drawer--left .pl-chips button.on'), row: hl('.mb-drawer--left .t2s-srow'), coarse: matchMedia('(pointer: coarse)').matches, missed: [...missed] } })()`)
    console.log('  tappable elements outside the press-tint selector:', probe.missed.join(', ') || '(none)')
    assert.deepEqual({ tab: probe.tab, row: probe.row, coarse: probe.coarse }, { tab: 'rgba(0, 0, 0, 0)', row: 'rgba(0, 0, 0, 0)', coarse: true })
    // the ripple: one layer under <html>, laid over the pressed element (same rectangle, its corner radius), holding a
    // circle centred on the finger that grows to cover it. The flat tint (the :active inset shadow) steps aside for it.
    const layer = "document.querySelector('html > .tap-ripple')"
    assert.ok(await cdp.eval(`'ripple' in document.documentElement.dataset && !!${layer}`), 'the ripple is not installed in the app')
    const want = await elRect(tab)
    const p = { x: Math.round(want.left + (want.right - want.left) * 0.25), y: Math.round((want.top + want.bottom) / 2) } // off-centre: the circle must start there
    const lifted = h.holdAt(p.x, p.y, 2500)
    const pressed = await h.waitPage(cdp, `(() => { const e = ${tab}, b = ${layer}; if (getComputedStyle(b).display === 'none') return null
      const d = b.firstElementChild.getBoundingClientRect(), o = b.getBoundingClientRect()
      return { active: e.matches(':active'), shadow: getComputedStyle(e).boxShadow, radius: [getComputedStyle(b).borderTopLeftRadius, getComputedStyle(e).borderTopLeftRadius],
        centre: Math.round((d.left + d.width / 2 - o.left) / o.width * 100), covers: d.left <= o.left + 1 && d.right >= o.right - 1 && d.top <= o.top + 1 && d.bottom >= o.bottom - 1 } })()`, 2200)
    assert.ok(pressed, 'a held press drew no ripple')
    await h.pause(400) // grown
    const got = await elRect(layer)
    const grown = await cdp.eval(`(() => { const b = ${layer}, d = b.firstElementChild.getBoundingClientRect(), o = b.getBoundingClientRect(); return d.left <= o.left + 1 && d.right >= o.right - 1 && d.top <= o.top + 1 && d.bottom >= o.bottom - 1 })()`)
    shot('03b-press-feedback')
    await lifted
    assert.ok(sameRect(got, want, 3), `the ripple is not laid over the pressed element: ${fmt(got)} vs ${fmt(want)}`)
    assert.ok(grown, 'the ripple did not grow to cover the element')
    assert.ok(Math.abs(pressed.centre - 25) <= 6, `the ripple does not start under the finger (centre at ${pressed.centre}% of the width, the finger at 25%)`)
    assert.doesNotMatch(pressed.shadow, /inset/, `the flat tint is still drawn under the ripple (box-shadow: ${pressed.shadow})`)
    assert.ok(parseFloat(pressed.radius[0]) > 0 === parseFloat(pressed.radius[1]) > 0, `the ripple does not follow the element's corners (${pressed.radius})`)
    await h.pause(700)
    assert.equal(await cdp.eval(`getComputedStyle(${layer}).display`), 'none', 'the ripple stayed after the finger left')
    await h.pause(400)
    assert.equal(await cdp.eval('String(getSelection())'), '', 'long-press selected text')
    assert.ok(await cdp.eval(drawerOpen), 'the long-press was taken as a tap')
    await closeDrawer()
  })

  /** Home is one page (2026-10-11: no tabs, no "New tab" in it) — what is checked about tabs is checked on a Space that has them. */
  async function offHome() {
    // right after a reload the shell may not have said which Space it is in yet: wait for it before judging
    assert.ok(await h.waitPage(cdp, "!!document.querySelector('.mb-shell')?.dataset.space", 8000), 'control: the shell names no Space')
    if ((await cdp.eval("document.querySelector('.mb-shell')?.dataset.space")) === 'home') await toSpace('calendar')
  }
  /** A second tab in `space`, behind the one in front. The phone has no "New tab" any more (2026-11-18: one page, one
   *  thing; the tabs that are there can still be switched and closed), so it is put there the way an older build or the
   *  desktop leaves one: leave the Space (its layout goes into its slot), add a tab to that slot, come back. The slot is
   *  found like leaveHomeForItsSlot finds Home's: the layout in use that changed is this account's. Returns the tab id. */
  async function seedSecondTab(space) {
    assert.ok(space && space !== 'home', `control: no second tab can be seeded into "${space}" (Home drops stray tabs on entry)`)
    await toSpace(space)
    const before = Number(tabCountText(ui()) || '1')
    const inUse = "Object.fromEntries(Object.keys(localStorage).filter((k) => k.startsWith('lcl_sc_layout_v1')).map((k) => [k, localStorage.getItem(k)]))"
    const was = await cdp.eval(inUse)
    await toSpace(space === 'home' ? 'tangu' : 'home'); await h.pause(1300)
    const now = await cdp.eval(inUse)
    const live = Object.keys(now).filter((k) => now[k] !== was[k])
    assert.equal(live.length, 1, `control: exactly one layout slot is in use (changed: ${JSON.stringify(live)} of ${Object.keys(now).length})`)
    const key = live[0].replace('lcl_sc_layout_v1', 'lcl_sc_named_layouts_v1')
    const id = `e2e-tab-${Date.now() % 1000000}`
    const done = await cdp.eval(`(() => { const all = JSON.parse(localStorage.getItem(${JSON.stringify(key)}) || '{}'); const b = all[${JSON.stringify(`space:${space}`)}]
      if (!b || !Array.isArray(b.main)) return 'no slot (has: ' + Object.keys(all).join(', ') + ')'
      b.main = [...b.main, { id: ${JSON.stringify(id)}, type: 'launcher', loc: 'main', params: {}, title: 'New tab' }]
      localStorage.setItem(${JSON.stringify(key)}, JSON.stringify(all)); return 'ok' })()`)
    assert.equal(done, 'ok', `control: ${space}'s saved layout under ${key}: ${done}`)
    await toSpace(space)
    const r = await h.waitNodes((l) => (Number(tabCountText(l)) === before + 1 ? l : null), { timeout: 6000 })
    assert.ok(r.hit, `control: a second tab seeded into ${space}'s layout did not come back with it (count ${tabCountText(r.nodes) || 'none'})`)
    return id
  }
  /** The tabs sheet, opened for a look (screenshots in another theme / language). With one tab there is no count button
   *  to open it with: a second tab is seeded first (seedSecondTab) and closed again by the returned function, which also
   *  dismisses the sheet (and first hands the sheet's nodes to `look`, if given). */
  async function tabsSheet() {
    await offHome()
    const extra = !h.byId(ui(), 'nativeChrome.tabs') ? await seedSecondTab(await cdp.eval("document.querySelector('.mb-shell')?.dataset.space")) : null
    await tapId('nativeChrome.tabs')
    const list = await waitSheet(true)
    return async (look) => {
      if (look) look(list)
      if (extra) { // the seeded tab sits behind the open one: its × leaves the sheet up with the one tab that was there
        const mine = h.byId(list, `nativeSheet.trailing.tab:${extra}`)
        assert.ok(mine, `no close action on the seeded tab (${ids(list)})`)
        h.tapNode(mine)
        assert.ok((await h.waitNodes((l) => (sheetOpen(l) && h.byIdPrefix(l, 'nativeSheet.item.tab:').length === 1 ? l : null), { timeout: 6000 })).hit, 'the extra tab was not closed')
      }
      h.key(4)
      await waitSheet(false)
    }
  }

  let firstView = ''
  await check('tabs: no count button for a single tab and no "New tab" anywhere on a phone; the sheet lists tabs (no new-tab row), switch, close (re-presents), back cancels', async () => {
    await offHome()
    firstView = await cdp.eval(dom.view)
    const before = Number(tabCountText(ui()) || '1')
    // One tab: no count button (nothing to switch between), and nothing on the phone opens another (2026-11-18)
    assert.equal(!!h.byId(ui(), 'nativeChrome.tabs'), before > 1, 'the count button must be there with two or more tabs only')
    if (h.byId(ui(), 'nativeChrome.more')) {
      await tapId('nativeChrome.more')
      const more = await waitSheet(true)
      assert.ok(!ids(more).includes('tab:new'), `"New tab" in ⋯ (${ids(more)})`)
      h.key(4); await waitSheet(false)
    }
    // a second tab, as an older build leaves one: the count button comes with it
    const seeded = await seedSecondTab(await cdp.eval("document.querySelector('.mb-shell')?.dataset.space"))
    const r = await h.waitNodes((l) => (Number(tabCountText(l)) === before + 1 ? l : null), { timeout: 6000 })
    assert.ok(r.hit, `tab count did not become ${before + 1} (is ${tabCountText(r.nodes)})`)
    assert.equal(descOf(r.nodes, 'nativeChrome.tabs'), '标签页')
    assert.equal(await cdp.eval(dom.view), firstView, 'the seeded tab came in front')
    // the tabs sheet: every tab, the open one marked, and no "new tab" row
    await tapId('nativeChrome.tabs')
    let list = await waitSheet(true)
    const tabs = h.byIdPrefix(list, 'nativeSheet.item.tab:')
    assert.equal(tabs.length, before + 1, 'tab rows != tab count')
    assert.ok(tabs.some((n) => n.checked === 'true'), 'active tab not marked')
    assert.ok(!h.byId(list, 'nativeSheet.item.new'), `a "new tab" row in the tabs sheet (${ids(list)})`)
    shot('04-tabs-sheet-light')
    // switch to the seeded tab, then back to the first
    const other = h.byId(list, `nativeSheet.item.tab:${seeded}`)
    assert.ok(other && other.checked !== 'true', 'no inactive row for the seeded tab')
    h.tapNode(other)
    await waitSheet(false)
    assert.equal(await h.waitPage(cdp, `(${dom.view}) !== ${JSON.stringify(firstView)} && 'ok'`, 5000), 'ok', 'did not switch to the seeded tab')
    const newView = await cdp.eval(dom.view)
    await tapId('nativeChrome.tabs')
    list = await waitSheet(true)
    h.tapNode(h.byIdPrefix(list, 'nativeSheet.item.tab:').find((n) => n.checked !== 'true'))
    await waitSheet(false)
    assert.equal(await h.waitPage(cdp, `(${dom.view}) === ${JSON.stringify(firstView)} && 'ok'`, 5000), 'ok', `did not switch back from ${newView}`)
    // close the seeded tab with its trailing ×: the sheet re-presents with the shorter list
    await tapId('nativeChrome.tabs')
    list = await waitSheet(true)
    const closeBtn = h.byId(list, `nativeSheet.trailing.tab:${seeded}`)
    assert.ok(closeBtn, 'no close action on the inactive tab')
    h.tapNode(closeBtn)
    const again = await h.waitNodes((l) => (sheetOpen(l) && h.byIdPrefix(l, 'nativeSheet.item.tab:').length === before ? l : null), { timeout: 6000 })
    assert.ok(again.hit, 'sheet was not re-presented with the shorter list')
    h.key(4) // system back cancels the sheet without leaving the app
    await waitSheet(false)
    assert.ok(resumed(), 'back left the app')
    assert.equal(Number(tabCountText(ui()) || '1'), before)
    assert.equal(!!h.byId(ui(), 'nativeChrome.tabs'), before > 1, 'the count button did not follow the tab count back')
    assert.equal(await cdp.eval(dom.view), firstView)
  })

  // The native ⋯ sheet cannot always be presented (a ribbon item drawn by a React component, a host that fails): the web
  // sheet takes over, with the same rows — on a phone the page's own (a conversation: pin / rename / archive, find) and
  // no "New tab" (2026-11-18).
  await check('more sheet fallback: when the host cannot present, the web sheet opens with the page\'s own rows (a conversation\'s; no "New tab")', async () => {
    await openChat('E2E Session One')
    assert.ok((await h.waitNodes((l) => h.byId(l, 'nativeChrome.more'), { timeout: 6000 })).hit, 'no ⋯ on a conversation page')
    // the presenter's own bridge call fails → the sheet seam reports "not handled"
    await cdp.eval(`(() => { const cap = window.Capacitor, real = cap.nativePromise
      window.__e2eSheetBack = () => { cap.nativePromise = real; delete window.__e2eSheetBack }
      cap.nativePromise = (plugin, method, options) => (plugin === 'NativeSheet' && method === 'present' ? Promise.reject(new Error('e2e: cannot present')) : real.call(cap, plugin, method, options))
      return true })()`)
    try {
      await tapId('nativeChrome.more')
      const rows = "[...document.querySelectorAll('.mb-sheet [data-page-action]')].map((e) => e.dataset.pageAction)"
      assert.ok(await h.waitPage(cdp, `${rows}.length > 0`, 6000), `the web sheet has no rows of the page (sheet: ${await cdp.eval("document.querySelector('.mb-sheet')?.innerText || 'none'")})`)
      assert.ok(!sheetOpen(ui()), 'a native sheet opened although the host refused')
      const got = await cdp.eval(rows)
      assert.deepEqual(got.map((x) => x.replace(/^un/, '')), ['pin', 'rename', 'archive', 'find'], `the conversation's rows on the web sheet: ${JSON.stringify(got)}`)
      assert.ok(!(await cdp.eval("!!document.querySelector('.mb-sheet [data-act=\"new-tab\"]')")), 'a "New tab" row on the web sheet')
      shot('05b-more-web-fallback')
      h.key(4) // system back closes the web sheet (forsion:mobile-back)
      assert.ok(await h.waitPage(cdp, "!document.querySelector('.mb-sheet')", 3000), 'the web sheet stayed open')
      assert.ok(resumed(), 'back left the app')
    } finally {
      await cdp.eval('(window.__e2eSheetBack?.(), true)')
    }
  })

  // ── chat surfaces (T1 consumers): JS owns the state, the sheet only renders the same item list ──
  await check('session rows end with when the session was last touched (today → the time), in the caption size; no ⋯ on the row', async () => {
    await tanguDrawer()
    const at = sessions[0].updated_at
    const t = await cdp.eval(`(() => { const row = ${rowExpr('E2E Session One')}; const el = row?.querySelector('.t2s-srow-time'); if (!el) return null
      const d = new Date(${JSON.stringify(at)}), n = new Date(), r = el.getBoundingClientRect(), box = row.getBoundingClientRect(), title = row.querySelector('.t2s-srow-title, .t2s-srow-name, .grow')?.getBoundingClientRect()
      return { text: el.textContent, today: d.toDateString() === n.toDateString(), clock: String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'),
        display: getComputedStyle(el).display, size: getComputedStyle(el).fontSize, width: Math.round(r.width), inRow: r.right <= box.right + 1, afterTitle: !title || title.right <= r.left + 1,
        menu: getComputedStyle(row.querySelector('.t2s-srow-menu')).display } })()`)
    assert.ok(t, 'the row has no time element')
    assert.notEqual(t.display, 'none', 'the time is hidden under the native shell')
    assert.ok(t.width > 0, 'the time takes no room')
    if (t.today) assert.equal(t.text, t.clock, 'a session touched today shows its time')
    else assert.equal(t.text, '昨天', 'the run crossed midnight: the stub sessions are from yesterday')
    assert.equal(t.size, '11px', 'caption size')
    assert.ok(t.inRow && t.afterTitle, `the time is not at the row's end, after the title (${JSON.stringify(t)})`)
    assert.equal(t.menu, 'none', 'the row still shows a ⋯ (long-press and the swipe tray took its place)')
    shot('40-session-row-time')
  })

  // A failed request surfaces as the browser's own words ("TypeError: Failed to fetch"). On the phone the notification
  // says it plainly; the rest of the message (what failed) is kept. Since 2026-11-15 a phone's notification is a native
  // banner (nativeBanner.card, one at a time; the page draws no card): its words are read off that banner, and each one is
  // closed before the next — a banner left up covers the capsule row and every check after this one taps into it.
  await check('offline wording: "Failed to fetch" in an error notification reads as "network unavailable"', async () => {
    const bannerWords = (l) => { const c = h.byId(l, 'nativeBanner.card'); return c ? l.filter((n) => within(c, n)).map((n) => n.text || n['content-desc'] || '').filter(Boolean).join(' | ') : '' }
    const closeBanners = async () => { for (let i = 0; i < 8; i++) { const x = h.byId(ui(), 'nativeBanner.close'); if (!x) break; h.tapNode(x); await h.pause(600) } }
    await closeBanners()
    try {
      for (const [raw, want] of [['TypeError: Failed to fetch', '网络不可用，请稍后再试'], ['同步失败：Failed to fetch', '同步失败：网络不可用，请稍后再试'], ['同步失败：磁盘已满', '同步失败：磁盘已满']]) {
        await cdp.eval(`(window.dispatchEvent(new CustomEvent('amadeus:toast', { detail: { text: ${JSON.stringify(raw)}, level: 'error' } })), true)`)
        const r = await h.waitNodes((l) => (bannerWords(l).includes(want) ? l : null), { timeout: 6000 })
        assert.ok(r.hit, `"${raw}" was shown as: ${bannerWords(r.nodes) || '(no banner)'}`)
        assert.ok(!bannerWords(r.hit).includes('Failed to fetch'), "the browser's wording is still on screen")
        if (raw.startsWith('TypeError')) shot('41-offline-wording')
        await closeBanners()
      }
    } finally { await closeBanners() }
  })

  await check('session row menu (long-press): native sheet, rename through the native prompt reaches the server', async () => {
    await tanguDrawer()
    await holdEl(rowExpr('E2E Session Two'))
    let list = await waitSheet(true)
    assert.equal(await cdp.eval(nav), 'list', 'the long-press was also taken as a tap (the session opened)')
    const got = ids(list)
    for (const id of ['open-new-tab', 'rename', 'archive']) assert.ok(got.includes(id), `missing ${id} in ${got}`)
    assert.ok(!got.includes('delete'), 'delete is only offered for archived sessions')
    assert.equal(await cdp.eval("!!document.querySelector('.ctx-menu')"), false, 'web menu rendered as well')
    shot('17-session-menu-light')
    const sent = stubLog.length
    await tapId('nativeSheet.item.rename', list)
    list = await waitSheet(true) // the prompt replaces the menu
    assert.ok(h.byId(list, 'nativeSheet.prompt.field'), 'rename prompt missing')
    retype('E2E Renamed Two')
    await h.pause(300)
    shot('17c-rename-prompt-keyboard-light')
    await tapId('nativeSheet.prompt.ok')
    await waitSheet(false)
    const patch = await waitLog(sent, (l) => l.startsWith('PATCH ') && l.includes('/agent/sessions/e2e-s2 '))
    assert.ok(patch && JSON.parse(patch.slice(patch.indexOf('{'))).title === 'E2E Renamed Two', `rename PATCH: ${patch}`)
    assert.ok(await h.waitPage(cdp, `!!${rowExpr('E2E Renamed Two')}`, 5000), 'row title did not update')
  })

  await check('replaced menu: a second native menu opened while one is up stays open and is live (the withdrawn request closes nothing)', async () => {
    await tanguDrawer()
    await holdEl(rowExpr('E2E Session One'))
    let list = await waitSheet(true)
    assert.equal(textOf(list, 'nativeSheet.title'), 'E2E Session One')
    // The second menu while the first sheet is still up. A finger cannot reach the page under the modal sheet, so this
    // one is a dispatched event: the same state change (setMenu) a second long-press would cause.
    await cdp.eval(`(${rowExpr('Two')}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 200 })), true)`)
    const second = (l) => sheetOpen(l) && /Two$/.test(textOf(l, 'nativeSheet.title'))
    const r = await h.waitNodes((l) => (second(l) ? l : null), { timeout: 6000 })
    assert.ok(r.hit, `second menu did not replace the first (title=${textOf(r.nodes, 'nativeSheet.title')}, open=${sheetOpen(r.nodes)})`)
    await h.pause(2000) // the first request has been withdrawn by now: its onClose must not have closed this one
    list = ui()
    assert.ok(second(list), `second menu was closed by the withdrawn first request (open=${sheetOpen(list)}, title=${textOf(list, 'nativeSheet.title')})`)
    assert.equal(await cdp.eval("!!document.querySelector('.ctx-menu')"), false, 'web menu rendered as well')
    // …and it answers for ITS session: rename opens the prompt prefilled with the second session's title
    await tapId('nativeSheet.item.rename', list)
    list = await waitSheet(true)
    assert.match(textOf(list, 'nativeSheet.prompt.field'), /Two$/, 'the surviving menu is not bound to the second session')
    h.key(4) // IME first
    await h.pause(400)
    if (sheetOpen(ui())) h.key(4)
    await waitSheet(false)
  })

  await check('Orbits row menu (long-press; pin round-trip) and the main button\'s long-press menu open natively', async () => {
    await tanguDrawer()
    // The roster shortcut repeats the agent names in its subtitle. Long-press
    // the actual conversation row, including after it moves to Pinned.
    const row = `[...document.querySelectorAll('.mb-drawer--left .t2s-srow:not(.t2o-agents-entry)')].find(e => e.querySelector('.t2s-srow-title')?.textContent.trim() === 'E2E Agent')`
    assert.ok(await h.waitPage(cdp, `!!(${row})`, 5000), 'Agent conversation row not found')
    const pinned = `${sectionOf(row)} === 'pinned'`
    const before = await cdp.eval(pinned)
    for (const step of [1, 2]) { // pin, then unpin again (leaves the pin store as found)
      await holdEl(row)
      const list = await waitSheet(true)
      const got = ids(list)
      assert.ok(got.includes('agent-details') && got.includes(before === (step === 1) ? 'unpin' : 'pin'), `row ids: ${got} (pinned before: ${before}, step ${step})`)
      assert.equal(await cdp.eval("!!document.querySelector('.ctx-menu')"), false, 'web menu rendered as well')
      if (step === 1) shot('17b-orbit-row-menu')
      await tapId(`nativeSheet.item.${got.includes('pin') ? 'pin' : 'unpin'}`, list)
      await waitSheet(false)
      const want = step === 1 ? !before : before
      assert.ok(await h.waitPage(cdp, `(${pinned}) === ${want} || null`, 4000), `after step ${step} the row is ${want ? 'not ' : ''}under "pinned"`)
      await h.pause(400)
    }
    assert.equal(await cdp.eval(nav), 'list', 'a long-press on a row was also taken as a tap')
    // the other things to make: a long-press on the main button
    await holdEl(`document.querySelector('.mb-drawer--left [data-act="list-fab"]')`)
    const list = await waitSheet(true)
    assert.deepEqual(ids(list), ['new-agent', 'new-team', 'new-project'])
    h.key(4)
    await waitSheet(false)
    assert.equal(await cdp.eval("!!document.querySelector('.ctx-menu')"), false, 'cancel left a web menu behind')
    assert.equal(await cdp.eval(nav), 'list', 'the long-press on the main button also started a new chat')
  })

  // Layout two (2026-10-09): the list is the phone's own — one row per conversation with its last words, a tray under a
  // left swipe, one main button, search under a pull. Real fingers here; the layout itself is measured in the browser
  // stage (scripts/phone-stage.cjs), which has no real touch.
  await check('phone list: a left swipe shows a row\'s actions and pin moves it under "pinned"; a touch elsewhere closes the tray; pulling the list down opens search; the main button starts a chat', async () => {
    await tanguDrawer()
    const row = rowExpr('E2E Session One')
    const tray = `${row}.closest('.pl-swipe')`
    // the row rides a track that the finger moves (2026-10-14; it was a horizontal scroller with snap until then)
    const offset = `(() => { const m = getComputedStyle(${tray}.firstElementChild).transform; return m === 'none' ? 0 : Math.round(new DOMMatrixReadOnly(m).m41) })()`
    const open = `${tray}?.hasAttribute('data-open') && ${offset} < -40`
    const act = (id) => `${tray}.querySelector('[data-act="${id}"]')`
    assert.ok(await cdp.eval(`!!${tray}`), 'the session row has no swipe tray')
    for (const step of ['pin', 'unpin']) {
      // evidence, not a verdict: the row's offset every frame through the swipe and its release (the page's own clock)
      await cdp.eval(`(window.__rowTrace = [], (function f() { window.__rowTrace.push([Math.round(performance.now()), ${offset}]); if (window.__rowTrace.length < 150) requestAnimationFrame(f) })(), true)`)
      // the easing the release ran on, read when it starts (the transition is taken off again once it has settled)
      await cdp.eval(`(window.__rowEase = '', ${tray}.firstElementChild.addEventListener('transitionrun', (e) => { if (e.target === e.currentTarget && !window.__rowEase) window.__rowEase = getComputedStyle(e.target).transitionTimingFunction }), true)`)
      await swipeEl(row, -150)
      assert.ok(await h.waitPage(cdp, open, 3000), `a left swipe did not show the tray (offset ${await cdp.eval(offset)})`)
      if (step === 'pin') {
        await h.pause(700)
        const tr = JSON.parse(await cdp.eval('JSON.stringify(window.__rowTrace)'))
        const moving = tr.filter(([, x], i) => i === 0 || x !== tr[i - 1][1])
        console.log(`  TRACE row offset by frame (ms since the first sample → px): ${moving.map(([t, x]) => `${t - tr[0][0]}:${x}`).join(' ')}`)
      }
      // it got there on a spring (a sampled linear() easing), not on the browser's snap curve
      assert.ok(await h.waitPage(cdp, `/^linear\\(/.test(window.__rowEase) || null`, 2000), `the row did not settle on a spring (${await cdp.eval('window.__rowEase')})`)
      assert.equal(await cdp.eval(nav), 'list', 'the swipe was taken as a tap')
      const got = await cdp.eval(`[...${tray}.querySelectorAll('.pl-swipe-act')].map((b) => b.dataset.act)`)
      assert.deepEqual(got, [step, 'rename', 'archive'], 'delete is only offered for archived sessions')
      // icons only (no text under them); each still has a name; and once the row rests every button is fully shown
      // (until 2026-10-13 they grew in with the swipe through a scroll-driven animation — it kept the main thread
      // updating layers for the whole swipe and is gone; the buttons simply come in with the row)
      assert.equal(await cdp.eval(`[...${tray}.querySelectorAll('.pl-swipe-act')].filter((b) => b.getAnimations().length).length`), 0, 'a tray button is animated again: that work rides on every frame of the swipe (MODE=trace STEPS=row-swipe npm run emu:perf)')
      const looks = JSON.parse(await cdp.eval(`JSON.stringify([...${tray}.querySelectorAll('.pl-swipe-act')].map((b) => ({ text: b.textContent.trim(), name: b.getAttribute('aria-label') || '', opacity: getComputedStyle(b).opacity, scale: getComputedStyle(b).scale })))`))
      assert.ok(looks.every((b) => !b.text && b.name && b.opacity === '1' && (b.scale === 'none' || b.scale === '1')), `tray buttons: ${JSON.stringify(looks)}`)
      const last = await elRect(act('archive'))
      assert.ok(last && last.right <= screen.w + 1, `the tray is not fully on screen (${last && fmt(last)})`)
      if (step === 'pin') shot('17d-row-swipe-tray')
      await tapEl(act(step))
      assert.ok(await h.waitPage(cdp, `(${sectionOf(row)} === 'pinned') === ${step === 'pin'} || null`, 4000), `${step}: the row did not move`)
      await h.pause(500)
      assert.ok(await cdp.eval(`!(${open})`), 'the tray stayed open after its action')
    }
    // an open tray closes when another row is touched, and that touch opens nothing
    await swipeEl(row, -150)
    assert.ok(await h.waitPage(cdp, open, 3000), 'the tray did not open again')
    // the row itself, shifted left (its visible part; elPoint would scroll the whole row back into view): closes, opens nothing
    const box = await elRect(tray)
    h.tapAt(Math.round(40 * density), Math.round((box.top + box.bottom) / 2))
    assert.ok(await h.waitPage(cdp, `!(${open})`, 3000), 'a tap on the open row did not close its tray')
    await h.pause(400)
    assert.equal(await cdp.eval(nav), 'list', 'a tap that closes the tray also opened the session')
    // pull down at the top = search (the same palette the capsule's search button opens)
    const scroller = "document.querySelector('.mb-drawer--left .t2s-scroll')"
    await cdp.eval(`(${scroller}.scrollTop = 0, true)`)
    await swipeEl(row, 0, 190, 500)
    assert.ok(await h.waitPage(cdp, "!!document.querySelector('.amx-qf')", 4000), 'pulling the list down did not open search')
    // the palette covers the page: the capsules leave (they are native — they would sit on its input) and so does the dock
    assert.ok((await h.waitNodes((l) => !h.byId(l, 'nativeChrome.bar') && !h.byId(l, 'nativeChrome.spaces'), { timeout: 6000 })).hit, 'the capsules / dock stayed over the search palette')
    await h.pause(600)
    const field = await elRect("document.querySelector('.amx-qf-input')")
    assert.ok(field && field.top >= statusBar, `the search field is under the status bar (${field && fmt(field)}, status bar ${statusBar}px)`)
    assert.equal(await cdp.eval("!!document.querySelector('.amx-qf-foot')"), false, 'the keyboard hints are shown on the phone')
    shot('17e-pull-search')
    // back: the keyboard first (when it is up), then the palette — not the app
    if (imeShown()) { h.key(4); await h.pause(600) }
    h.key(4)
    assert.ok(await h.waitPage(cdp, "!document.querySelector('.amx-qf')", 4000), 'back did not close search')
    assert.ok(resumed(), 'back with search open left the app')
    assert.ok((await h.waitNodes((l) => !!h.byId(l, 'nativeChrome.bar') && !!h.byId(l, 'nativeChrome.spaces'), { timeout: 6000 })).hit, 'the capsules / dock did not come back after search')
    assert.equal(await cdp.eval(nav), 'list', 'closing search left the list')
    // the main button
    await tanguDrawer()
    await tapEl(`document.querySelector('.mb-drawer--left [data-act="list-fab"]')`)
    assert.ok(await h.waitPage(cdp, `${nav} === 'detail' && !!document.querySelector('.project-pill')`, 6000), 'the main button did not open a new chat')
    h.key(4)
    assert.ok(await h.waitPage(cdp, `${nav} === 'list'`, 5000), 'back did not return to the list')
  })

  // Home on a phone since 2026-11-19 (direction E): no Space cards — "Continue", the three most recent things (chats and
  // notes mixed, newest first; nothing at all when there is nothing); top right a search button only.
  await check('phone Home: Continue lists the most recent, no cards; top right only search; the input is one pill that opens the composer above the keyboard and folds back', async () => {
    await goHome()
    const rows = JSON.parse(await cdp.eval(`JSON.stringify([...document.querySelectorAll('.hp-root .hp-continue-row')].map((r) => [r.dataset.continue, r.querySelector('.hp-continue-name').textContent]))`))
    assert.ok(rows.length >= 1 && rows.length <= 3, `Continue does not list one to three things (${JSON.stringify(rows)})`)
    // newest first, whatever kind (a note an earlier check opened may lead); the conversations last worked on are there
    assert.ok(rows.some(([k, name]) => k.startsWith('chat:') && /E2E/.test(name)), `Continue lists no conversation last worked on (${JSON.stringify(rows)})`)
    assert.equal(await cdp.eval("document.querySelectorAll('.hp-root .hp-card').length"), 0, 'Space cards on a phone Home')
    assert.equal(await cdp.eval(`localStorage.getItem('forsion_home_cards_v1')`), null, 'Home stored a card choice')
    const top = ui()
    assert.ok(h.byId(top, 'nativeChrome.search') && !h.byId(top, 'nativeChrome.more') && !h.byId(top, 'nativeChrome.account'), `Home's top right is not a search button alone (${ids(top, 'nativeChrome.')})`)
    const hidden = homeFolded
    await foldHomeComposer() // whatever ran before may have left it open
    shot('03d-home-continue')
    await tapEl(`document.querySelector('.hp-root [data-act="home-pill"]')`)
    for (let i = 0; i < 20 && !imeShown(); i++) await h.pause(300)
    assert.ok(imeShown(), 'a tap on the pill did not bring the keyboard up')
    await h.pause(1200)
    assert.ok(await cdp.eval(`!(${hidden}) && document.activeElement === document.querySelector('.hp-root .hp-composer .t2c-ta')`), 'the composer did not open with the caret in it')
    const field = await elRect("document.querySelector('.hp-root .hp-composer .t2c-ta')")
    const wv = webViewNode(ui())
    assert.ok(wv.rect.bottom < screen.h * 0.8 && field.bottom <= wv.rect.bottom, `the composer is under the keyboard (field ${fmt(field)}, WebView bottom ${wv.rect.bottom})`)
    shot('03e-home-composer-keyboard')
    h.key(4) // the keyboard
    for (let i = 0; i < 15 && imeShown(); i++) await h.pause(200)
    await h.pause(500)
    assert.ok(!(await cdp.eval(hidden)), 'hiding the keyboard folded the composer (what was typed would be out of sight)')
    await foldHomeComposer() // a touch on the page folds it back into the pill
    assert.ok(resumed(), 'back left the app')
  })

  // A Continue row opens the thing itself (a conversation: Tangu's second level), and back from there — the bar's back
  // arrow or the system back — is Home again, not that Space's list (lcl listTrips' return trip). A conversation opened
  // from the list still goes back to the list.
  await check('phone Home: a Continue row opens the conversation itself; back (arrow or system) returns Home, not to the list', async () => {
    await closeCards() // a banner left up covers the bar's back arrow
    await goHome()
    await foldHomeComposer()
    const row = `document.querySelector('.hp-root .hp-continue-row[data-continue^="chat:"]')`
    assert.ok(await cdp.eval(`!!${row}`), 'control: no conversation in Continue')
    const title = await cdp.eval(`${row}.querySelector('.hp-continue-name').textContent`)
    const opened = `document.querySelector('.mb-shell').dataset.space === 'tangu' && (${nav}) === 'detail' && !!document.querySelector('.model-pill-btn')`
    for (const via of ['arrow', 'system']) {
      await goHome() // Continue is on the classic page only; coming back shows the preferred one
      await tapEl(row)
      assert.ok(await h.waitPage(cdp, opened, 8000), `the Continue row did not open the conversation (${via})`)
      await h.pause(800)
      const at = ui()
      assert.equal(textOf(at, 'nativeChrome.title'), title, 'the conversation\'s page is not titled with it')
      assert.ok(h.byId(at, 'nativeChrome.left') && !h.byId(at, 'nativeChrome.spaces'), 'not the second level (a back arrow, no dock)')
      if (via === 'arrow') { shot('03g-continue-chat'); await tapId('nativeChrome.left') } else h.key(4)
      assert.ok(await h.waitPage(cdp, homeShown, 6000), `back (${via}) from a conversation opened in Continue did not return Home (space ${await cdp.eval("document.querySelector('.mb-shell').dataset.space")}, nav ${await cdp.eval(nav)})`)
      assert.ok(resumed(), `back (${via}) left the app`)
      await h.pause(600)
    }
    // a note row: another way in (the note opens asynchronously, in the Notes Space) — back is Home just the same
    const noteRow = `document.querySelector('.hp-root .hp-continue-row[data-continue^="note:"]')`
    if (await cdp.eval(`!!${noteRow}`)) {
      for (const via of ['arrow', 'system']) {
        await goHome()
        await tapEl(noteRow)
        assert.ok(await h.waitPage(cdp, `document.querySelector('.mb-shell').dataset.space === 'amadeus' && (${nav}) === 'detail'`, 8000), `the Continue note row did not open the note (${via})`)
        await h.pause(900)
        if (via === 'arrow') { shot('03g-continue-note'); await tapId('nativeChrome.left') } else h.key(4)
        assert.ok(await h.waitPage(cdp, homeShown, 6000), `back (${via}) from a note opened in Continue did not return Home (space ${await cdp.eval("document.querySelector('.mb-shell').dataset.space")}, nav ${await cdp.eval(nav)})`)
        assert.ok(resumed(), `back (${via}) left the app`)
        await h.pause(600)
      }
    } else console.log('  (no note in Continue: the note leg is not tried)')
    // from the list it is the list again
    await openChat('E2E Session One')
    h.key(4)
    assert.ok(await h.waitPage(cdp, `document.querySelector('.mb-shell').dataset.space === 'tangu' && (${nav}) === 'list'`, 6000), 'back from a conversation opened in the list did not return to the list')
    await goHome()
  })

  // Home is Home (2026-10-11, reported on a phone: "I enter Home and it shows another workspace", then decided: Home
  // has no tabs). A view opened while standing on Home used to become a second tab of the Home Space; its saved layout
  // brought that tab back as the one in front on every entry, and a tap on Home's own dock cell did nothing. Now:
  //   1. no "New tab" in Home's ⋯;
  //   2. a layout saved by an older build with such a tab in front → entering Home shows the homepage and the tab is
  //      gone (the layout is written into the Space's saved slot here, the way that build left it);
  //   3. a conversation opened from Home (⋯ → Search → quick find) opens in Tangu — the one that was picked, not the one Tangu had
  //      open before — and Home keeps its one page.
  // Every point is looked at before the first failure is reported.
  // Not here: a restart. The saved layout is kept per account, and this harness's account has no identity, so every
  // boot starts from an empty layout (cloudAccountCache.syncCloudAccountCache). A restart lands through the same hook
  // as a Space switch (singleColumnStore.applySCBlob → afterLayout).
  /** Leaves Home for Tangu (which saves Home's layout) and returns the storage key of THIS account's saved layouts.
   *  Layouts are stored per account, and the app under test has a new anonymous account on every boot — the slots of
   *  older boots are still in localStorage, so "the first slot that has a Home layout" is usually a dead one and an
   *  edit there changes nothing (a check built on it passes on any build). The layout "in use" is rewritten when the
   *  Space changes: the one that changed is this account's, and its suffix names the slot of saved layouts. */
  async function leaveHomeForItsSlot() {
    await goHome()
    const inUse = "Object.fromEntries(Object.keys(localStorage).filter((k) => k.startsWith('lcl_sc_layout_v1')).map((k) => [k, localStorage.getItem(k)]))"
    const before = await cdp.eval(inUse)
    await tapSpace('tangu'); await h.pause(1300)
    const now = await cdp.eval(inUse)
    const live = Object.keys(now).filter((k) => now[k] !== before[k])
    assert.equal(live.length, 1, `control: exactly one layout slot is in use (changed: ${JSON.stringify(live)} of ${Object.keys(now).length})`)
    const key = live[0].replace('lcl_sc_layout_v1', 'lcl_sc_named_layouts_v1')
    const slots = JSON.parse(await cdp.eval(`localStorage.getItem(${JSON.stringify(key)})`) || '{}')
    assert.ok(slots['space:home'], `control: no saved layout for Home under ${key} (has: ${JSON.stringify(Object.keys(slots))})`)
    return key
  }

  await check('home stays home: no ⋯ (so no "New tab"); a stray tab left by an older build is gone on entry; a conversation opened from Home opens in Tangu', async () => {
    const bad = []
    const st = async () => JSON.parse(await cdp.eval(`JSON.stringify({ space: document.querySelector('.mb-shell')?.dataset.space, view: ${dom.view} })`))
    const tabs = () => Number(tabCountText(ui()) || '1')
    // 1
    await goHome()
    // Home has nothing of its own: no ⋯ at all on a phone (2026-11-18), so no "New tab" either
    if (h.byId(ui(), 'nativeChrome.more')) {
      await tapId('nativeChrome.more')
      const list = await waitSheet(true)
      bad.push(`Home has a ⋯${ids(list).includes('tab:new') ? ' offering "New tab"' : ''}: ${JSON.stringify(ids(list))}`)
      h.key(4); await waitSheet(false)
    }
    // 2: leaving Home saves its layout. Put a second tab in it, in front.
    const key = await leaveHomeForItsSlot()
    await cdp.eval(`(() => { const all = JSON.parse(localStorage.getItem(${JSON.stringify(key)})); const b = all['space:home']
      b.main = [...b.main.filter((r) => r.type === 'homepage'), { id: 'calendar', type: 'calendar', loc: 'main', params: {}, title: 'Calendar' }]; b.activeMainId = 'calendar'
      localStorage.setItem(${JSON.stringify(key)}, JSON.stringify(all)); return true })()`)
    await tapSpace('home'); await h.pause(1300)
    const landed = await st()
    if (landed.space !== 'home' || landed.view !== 'homepage') bad.push(`entering Home with a stray tab in front: ${JSON.stringify(landed)}`)
    if (tabs() !== 1) bad.push(`the stray tab is still there after entering Home (tabs ${tabs()})`)
    // 3
    const before3 = await cdp.eval("document.querySelector('.mb-shell')?.dataset.space")
    assert.equal(before3, 'home')
    if ((await st()).view !== 'homepage') { h.key(4); await h.pause(900) } // the build without the fix: get the stray tab out of the way
    // the command panel (avatar menu on a phone); quick find (conversations, notes) is one of its commands
    await openPalette()
    await focusPaletteInput()
    h.adb('shell', 'input', 'text', 'quick')
    const quick = "[...document.querySelectorAll('.cmd-item')].find((r) => r.textContent.includes('快速查找'))"
    assert.ok(await h.waitPage(cdp, `!!${quick}`, 5000), 'control: the command panel does not list quick find')
    if (imeShown()) { h.key(4); await h.pause(600) }
    await tapEl(quick)
    assert.ok(await h.waitPage(cdp, "!!document.querySelector('.amx-qf-input')", 5000), 'control: quick find did not open')
    await tapEl("document.querySelector('.amx-qf-input')"); await h.pause(500)
    const TWO = sessions.find((x) => x.id === 'e2e-s2').title // as listed now: the session-row check renames it
    h.adb('shell', 'input', 'text', 'Two')
    const hit = `[...document.querySelectorAll('.amx-qf-row')].find((r) => r.querySelector('.amx-qf-title')?.textContent.trim() === ${JSON.stringify(TWO)})`
    assert.ok(await h.waitPage(cdp, `!!${hit}`, 6000), `control: search does not list the conversation (${await cdp.eval("JSON.stringify([...document.querySelectorAll('.amx-qf-title')].map((e) => e.textContent))")})`)
    if (imeShown()) { h.key(4); await h.pause(600) }
    await tapEl(hit)
    await h.waitPage(cdp, `(${dom.view}) === 'chat'`, 6000)
    await h.pause(1200)
    const opened = await st()
    const title = textOf(ui(), 'nativeChrome.title')
    if (opened.space !== 'tangu' || opened.view !== 'chat') bad.push(`a conversation opened from Home: ${JSON.stringify(opened)}`)
    if (title !== TWO) bad.push(`the conversation that opened is "${title}", the one picked was "${TWO}"`)
    shot('05-home-opened-conversation')
    await toSpace('home'); await h.pause(900)
    const home = await st()
    if (home.view !== 'homepage' || tabs() !== 1) bad.push(`Home after a conversation was opened from it: ${JSON.stringify(home)} tabs ${tabs()}`)
    for (let i = 0; i < 4 && tabs() > 1; i++) { if ((await st()).view === 'homepage') break; h.key(4); await h.pause(1000) } // the build without the fix leaves its tab
    assert.deepEqual(bad, [], 'Home is not just Home')
  })

  // Home is one page on the phone — also when an older build left side panels in its saved layout. A left panel there
  // makes the two-level navigation treat Home as a list Space: every entry lands on that list ("工作区") and the homepage
  // is a level below it (2026-10-12, reported twice by the user: "一进去主页…是别的工作区").
  await check('home stays home: side panels an older build left in its layout do not turn Home into a list Space', async () => {
    const named = "Object.fromEntries(Object.keys(localStorage).filter((k) => k.startsWith('lcl_sc_named_layouts_v1')).map((k) => [k, localStorage.getItem(k)]))"
    const st = async () => JSON.parse(await cdp.eval(`JSON.stringify({ space: document.querySelector('.mb-shell')?.dataset.space, nav: document.querySelector('.mb-shell')?.dataset.nav || '', view: ${dom.view}, home: !!(${homeShown}), leftPanel: (document.querySelector('.mb-drawer--left')?.innerText || '').replace(/\\s+/g, ' ').slice(0, 60) })`))
    const key = await leaveHomeForItsSlot()
    const saved = JSON.parse((await cdp.eval(named))[key])['space:home']
    console.log(`  Home's saved layout as this build leaves it: ${JSON.stringify({ main: saved.main?.map((r) => r.type), left: saved.left?.map((r) => r.type), right: saved.right?.map((r) => r.type), leftVisible: saved.leftVisible })}`)
    await cdp.eval(`(() => { const all = JSON.parse(localStorage.getItem(${JSON.stringify(key)})); const b = all['space:home']
      b.left = [{ id: 'workspace', type: 'workspace', loc: 'left', params: { mode: 'orbits' }, title: 'Workspace' }]; b.leftActiveId = 'workspace'
      b.right = [{ id: 'outline', type: 'outline', loc: 'right', params: {}, title: 'Outline' }]; b.rightActiveId = 'outline'
      localStorage.setItem(${JSON.stringify(key)}, JSON.stringify(all)); return true })()`)
    await tapSpace('home'); await h.pause(1500)
    const landed = await st()
    console.log(`  entering Home with a left panel in its saved layout: ${JSON.stringify(landed)}`)
    shot('05c-home-with-old-side-panels')
    const bad = []
    if (landed.space !== 'home') bad.push(`not on Home: ${JSON.stringify(landed)}`)
    if (landed.nav) bad.push(`Home is a list Space now (nav "${landed.nav}"): the list is its first level, the homepage is behind it`)
    if (!landed.home) bad.push(`the homepage is not what is on screen: ${JSON.stringify(landed)}`)
    if (h.byId(ui(), 'nativeChrome.left')) bad.push('Home has a left-panel button')
    // leave things as a fresh Home has them, whatever the build did
    await tapSpace('tangu'); await h.pause(1200)
    await cdp.eval(`(() => { const all = JSON.parse(localStorage.getItem(${JSON.stringify(key)})); const b = all['space:home']; if (b) { b.left = []; b.right = []; b.leftActiveId = null; b.rightActiveId = null; b.leftVisible = false; b.rightVisible = false }
      localStorage.setItem(${JSON.stringify(key)}, JSON.stringify(all)); return true })()`)
    await tapSpace('home'); await h.pause(1200)
    assert.deepEqual(bad, [], 'Home is not just Home')
  })

  // What a launch restores. The fixture token names no account, so the app under test keeps no layout from one boot to
  // the next and a boot never restores anything — the one place this bug lives. Sign in as an account for this check.
  // The phone keeps ONE layout "in use" and restores it at boot; the startup Space (Home by default) is decided
  // separately. Leave the app in Tangu and the next launch is Home wearing Tangu's layout (reported 2026-10-11/12).
  // The launch hands the layouts over like the desktop does (2026-10-16, singleColumnStore.adoptSingleColumnLayoutCold):
  // the one in use goes into the slot of the Space it belongs to, and the startup Space's own slot comes in. Without
  // that, Tangu lost the tabs it was left with on every launch, and a startup Space other than Home wore Tangu's layout.
  await check('launch: left in another Space, the app opens on Home with the homepage on screen — not that Space\'s list or conversation; that Space keeps the tabs it was left with; legacy Agents startup keeps Tangu tabs and opens the profile', async () => {
    const ID_TOKEN = `e2e.${Buffer.from(JSON.stringify({ userId: 'e2e-layout' })).toString('base64url')}.sig`
    const setToken = (v) => cdp.eval(`Capacitor.Plugins.Preferences.set({ key: 'forsion_token', value: ${JSON.stringify(v)} }).then(() => true)`)
    const st = async () => JSON.parse(await cdp.eval(`JSON.stringify((() => { const sh = document.querySelector('.mb-shell'), at = document.elementFromPoint(innerWidth / 2, innerHeight / 2)
      return { space: sh?.dataset.space, nav: sh?.dataset.nav || '', view: ${dom.view}, onScreen: at?.closest('.hp-root') ? 'homepage' : at?.closest('.mb-drawer--left') ? 'left panel' : (at?.closest('[class]')?.className || '').toString().slice(0, 40),
        slots: Object.keys(localStorage).filter((k) => k.includes('e2e-layout') && k.startsWith('lcl_sc_')).length } })())`))
    const bad = []
    /** The layout in use for this account, as the app keeps it (written 200 ms after a change). */
    const layout = async () => JSON.parse(await cdp.eval(`JSON.stringify((() => { const k = Object.keys(localStorage).find((k) => k.startsWith('lcl_sc_layout_v1:') && k.includes('e2e-layout')); const b = k && JSON.parse(localStorage.getItem(k))
      return b ? { space: b.space || null, main: b.main.map((r) => r.type), front: b.main.find((r) => r.id === b.activeMainId)?.type || null, left: b.left.map((r) => r.type) } : null })())`))
    /** How a person leaves Tangu after working there: a conversation in front, a second tab behind it. */
    async function leaveTanguWithTabs() {
      await openChat('E2E Session One')
      if (Number(tabCountText(ui()) || '1') < 2) {
        // the phone opens no new tab (2026-11-18): the second one is seeded into Tangu's layout (see seedSecondTab)
        await seedSecondTab('tangu')
        await openChat('E2E Session One') // the conversation back in front
      }
      await h.pause(1200)
      const l = await layout()
      assert.ok(l && l.main.length === 2 && l.front === 'chat', `control: Tangu as it is left: ${JSON.stringify(l)}`)
    }
    const judgeTangu = async (how) => {
      await toSpace('tangu'); await h.pause(900)
      const l = await layout()
      console.log(`  Tangu after the ${how}: ${JSON.stringify(l)}`)
      if (!l || l.main.length !== 2 || l.front !== 'chat') bad.push(`${how}: Tangu lost the tabs it was left with (the conversation in front of a second tab): ${JSON.stringify(l)}`)
    }
    const judge = (how, got) => {
      if (got.space !== 'home') bad.push(`${how}: not on Home: ${JSON.stringify(got)}`)
      if (got.nav) bad.push(`${how}: Home came up as a list Space (nav "${got.nav}")`)
      if (got.onScreen !== 'homepage') bad.push(`${how}: on screen: ${got.onScreen} (view ${got.view})`)
      if (h.byId(ui(), 'nativeChrome.left')) bad.push(`${how}: Home has a left-panel button`)
      if (Number(tabCountText(ui()) || '1') !== 1) bad.push(`${how}: Home has ${tabCountText(ui())} tabs`)
    }
    const startPref = await cdp.eval("localStorage.getItem('forsion_default_space')")
    try {
      await cdp.eval("(Object.keys(localStorage).filter((k) => k.includes('e2e-layout')).forEach((k) => localStorage.removeItem(k)), localStorage.removeItem('forsion_default_space'), true)")
      await setToken(ID_TOKEN)
      await reload() // first launch of this account: nothing saved
      const first = await st()
      console.log(`  first launch: ${JSON.stringify(first)}`)
      assert.equal(first.space, 'home', 'control: the default startup Space is Home')
      await leaveTanguWithTabs() // Tangu, a conversation on screen: where the user leaves the app
      assert.ok((await st()).slots >= 1, `control: this account's layout is kept (${JSON.stringify(await st())})`)
      await reload() // the next launch
      await h.pause(1200)
      const next = await st()
      console.log(`  launch after leaving the app in a Tangu conversation: ${JSON.stringify(next)}`)
      shot('05d-launch-after-tangu')
      judge('page reload', next)
      // … and Tangu is still a Space of its own, with what it was left with
      await judgeTangu('page reload')
      // the same through a real launch: the process is killed with a Tangu conversation on screen and started again
      // (a page reload runs the same boot code; this is the path a person takes)
      await openChat('E2E Session One')
      await h.pause(1200)
      h.adb('shell', 'am', 'force-stop', PKG)
      h.adb('shell', 'am', 'start', '-n', ACTIVITY)
      cdp = await h.connect(PKG)
      await cdp.send('Page.enable')
      // the stub goes on the new connection at once: what is restored is local, but a request that reaches the real backend
      // with this token is answered 401 and the app signs out. (The requests sent before this line cannot be caught — as in
      // the plugin restart check, they go nowhere on the emulator this suite runs on: airplane mode.)
      await installStub(cdp)
      assert.ok(await h.waitPage(cdp, dom.shellUp, 30000), 'shell did not mount after the cold start')
      assert.ok((await h.waitNodes((l) => h.byId(l, 'nativeChrome.bar'), { timeout: 12000 })).hit, 'native bar did not appear after the cold start')
      await h.pause(1500)
      const cold = await st()
      console.log(`  cold start (process killed in a Tangu conversation): ${JSON.stringify(cold)}`)
      shot('05e-cold-start-after-tangu')
      judge('cold start', cold)
      await judgeTangu('cold start')
      // Legacy fixed startup target: add the profile to this Tangu layout, preserving both tabs.
      await cdp.eval("(localStorage.setItem('forsion_default_space', 'agents'), true)")
      await leaveTanguWithTabs()
      const prior = await layout()
      await reload()
      await h.pause(1200)
      const pinned = await st(), pl = await layout()
      console.log(`  launch with the startup Space set to Agents, left in Tangu: ${JSON.stringify(pinned)} ${JSON.stringify(pl)}`)
      shot('05f-launch-into-agents-after-tangu')
      if (pinned.space !== 'tangu') bad.push(`legacy Agents startup missed Tangu: ${JSON.stringify(pinned)}`)
      if (!pl || pl.space !== 'tangu' || pl.front !== 'agent-profile' ||
        JSON.stringify(pl.main.filter((type) => type !== 'agent-profile')) !== JSON.stringify(prior.main) ||
        !pl.left.includes('workspace') || pl.left.includes('agents-roster')) {
        bad.push(`legacy Agents startup lost the Tangu layout: ${JSON.stringify(pl)}`)
      }
      await toSpace('tangu')
    } finally {
      await cdp.eval(`(Object.keys(localStorage).filter((k) => k.includes('e2e-layout')).forEach((k) => localStorage.removeItem(k)), ${startPref === null ? "localStorage.removeItem('forsion_default_space')" : `localStorage.setItem('forsion_default_space', ${JSON.stringify(startPref)})`}, true)`)
      await setToken('e2e-native-shell.fake.token')
      await reload()
    }
    assert.deepEqual(bad, [], 'the launch did not open on the homepage')
  })

  // Where every system back leads (2026-10-13, user: 「侧滑返回逻辑有些诡异,甚至有时候一不小心就返回桌面了」), by key
  // and by a real swipe in from either screen edge — the full-screen back gesture. What is held:
  //   · the first level of a Space that is not Home leads Home; only Home leaves the app, and only on a second back
  //     within two seconds of the first (which shows the system toast "back again to exit");
  //   · back from a page reached through the list leads to that list, not to the page looked at before it;
  //   · a horizontal swipe that starts off the edge is the page's own (it follows the finger), not a back;
  //   · where the system reports the gesture as it happens (Android 14+), the page follows the finger during a back
  //     swipe from the edge too, and snaps back when the swipe is abandoned. Older systems: nothing moves until release.
  // The whole walk is printed and kept in OUT/back-trace.txt; `BACK_TRACE=1` reads a build without judging it.
  await check('back: the first level of a Space leads Home and only a second back on Home leaves the app; a page opened from the list goes back to the list; an edge swipe moves the page with the finger', async () => {
    const TRACE_ONLY = process.env.BACK_TRACE === '1'
    const rows = []
    const bad = []
    const say = (line) => { rows.push(line); console.log(`  TRACE ${line}`) }
    // `back` = how often the page was asked what a back would do (once when a gesture starts, once when a back completes)
    await cdp.eval(`(() => { if (window.__bk) return true; const k = window.__bk = { back: 0, start: 0, move: 0, cancel: 0, end: 0 }
      addEventListener('forsion:mobile-back', (e) => { if (e.detail && e.detail.probe) k.back++ }, true)
      for (const [ev, f] of [['touchstart', 'start'], ['touchmove', 'move'], ['touchcancel', 'cancel'], ['touchend', 'end']]) addEventListener(ev, () => k[f]++, { capture: true, passive: true })
      return true })()`)
    const counters = async () => JSON.parse(await cdp.eval('JSON.stringify(window.__bk)'))
    const zero = () => cdp.eval('(() => { for (const f in window.__bk) window.__bk[f] = 0; return true })()')
    const st = async () => {
      if (!resumed()) return { fg: false, at: 'left the app' }
      const s = JSON.parse(await cdp.eval(`JSON.stringify({ space: document.querySelector('.mb-shell')?.dataset.space, nav: document.querySelector('.mb-shell')?.dataset.nav || '', view: ${dom.view} })`))
      const title = s.nav === 'detail' && s.view === 'chat' ? textOf(ui(), 'nativeChrome.title') : ''
      return { ...s, fg: true, title, at: `${s.space}/${s.nav || 'page'}${title ? ` "${title}"` : ''}` }
    }
    /** Where we are after `step` (and, with `want`, where a person expects to be); an app that left is brought back. */
    const note = async (step, want, wait = 1200) => {
      await h.pause(wait)
      const s = await st()
      const k = s.fg ? await counters() : null
      say(`${step} → ${s.at}${k ? `   [page: asked about back ${k.back}×, touch start ${k.start} move ${k.move} cancel ${k.cancel} end ${k.end}]` : ''}`)
      if (want && s.at !== want) bad.push(`${step}: at ${s.at}, expected ${want}`)
      if (!s.fg) {
        h.adb('shell', 'am', 'start', '-n', ACTIVITY)
        assert.ok((await h.waitNodes(() => resumed(), { timeout: 10000 })).hit, 'the app did not come back')
        await h.pause(1500)
        say(`   (relaunched) → ${(await st()).at}`)
      }
      await zero()
      return s
    }
    const HOME = 'home/page', LIST = 'tangu/list', LEFT = 'left the app'
    const mid = Math.round(screen.h * 0.5)
    const sw = (x0, x1, ms = 250) => h.adb('shell', 'input', 'swipe', String(Math.round(x0)), String(mid), String(Math.round(x1)), String(mid), String(ms))
    const edgeL = () => sw(2, screen.w * 0.65)
    const edgeR = () => sw(screen.w - 3, screen.w * 0.35)
    const density = Number(h.adb('shell', 'wm', 'density').match(/(\d+)\s*$/)[1]) / 160
    const sdk = Number(h.adb('shell', 'getprop', 'ro.build.version.sdk').trim())
    const gestures = h.adb('shell', 'settings', 'get', 'secure', 'navigation_mode').trim() === '2'
    const reportsProgress = sdk >= 34 && gestures // the system tells the app where a back swipe is: Android 14+
    /** Back twice, close together: what leaves the app from Home. */
    const twice = (act = () => h.key(4)) => { act(); act() }
    /** The system toast is a window of its own while it shows. */
    const toastUp = () => /Toast/.test(h.adb('shell', 'dumpsys', 'window', 'windows'))
    const quiet = () => h.pause(2400) // past the two seconds in which a second back exits
    const TWO = sessions.find((x) => x.id === 'e2e-s2').title
    const open = async (title) => { await tapEl(rowExpr(title)); await h.waitPage(cdp, `(${nav}) === 'detail'`, 8000) }
    /** Home's search button (its only one, top right, 2026-11-19) → quick find → the conversation titled `title` (typed:
     *  `text`): opens it without the list. Elsewhere: Me → command panel → quick find. */
    const find = async (text, title) => {
      if (h.byId(ui(), 'nativeChrome.search') && (await cdp.eval("document.querySelector('.mb-shell').dataset.space")) === 'home') await tapId('nativeChrome.search')
      else await paletteRun('quick', '快速查找')
      assert.ok(await h.waitPage(cdp, "!!document.querySelector('.amx-qf-input')", 5000), 'quick find did not open')
      await tapEl("document.querySelector('.amx-qf-input')"); await h.pause(500); h.adb('shell', 'input', 'text', text)
      const hit = `[...document.querySelectorAll('.amx-qf-row')].find((r) => r.querySelector('.amx-qf-title')?.textContent.trim() === ${JSON.stringify(title)})`
      assert.ok(await h.waitPage(cdp, `!!${hit}`, 6000), `search does not list "${title}"`)
      if (imeShown()) { h.key(4); await h.pause(600) }
      await tapEl(hit); await h.waitPage(cdp, `(${dom.view}) === 'chat' && !document.querySelector('.amx-qf-input')`, 6000); await zero()
    }
    say(`screen ${screen.w}x${screen.h} @${density}x; Android SDK ${sdk}; ${gestures ? 'gesture' : 'button'} navigation; back swipe progress reported: ${reportsProgress}`)

    // A. Home is where the app leaves from — by key and by a swipe in from either edge
    await goHome(); await zero(); await quiet()
    await note('A0 Home', HOME, 300)
    h.key(4); await h.pause(250)
    const hinted = toastUp()
    say(`   the "back again to exit" toast is up: ${hinted}`)
    if (!hinted) bad.push('A1: one back on Home showed no toast')
    await note('A1 Home: back key once', HOME, 300)
    await quiet(); twice(); await note('A1 Home: back key twice', LEFT)
    if (gestures) {
      await goHome(); await quiet(); edgeL(); await note('A2 Home: one swipe in from the left edge', HOME)
      await quiet(); edgeR(); await note('A3 Home: one swipe in from the right edge', HOME)
      await quiet(); twice(edgeL); await note('A3 Home: two swipes in from the edge', LEFT)
    }
    // … and a Space entered from Home leads back to it
    await goHome(); await foldHomeComposer()
    await tapSpace('tangu'); await note('A4 Home: tap the Chats cell (Tangu)', LIST)
    h.key(4); await note('A5 back key', HOME)
    // … the first thing opened after entering a Space goes back to its list, whichever conversation the Space had up
    //    when it was entered (anything recorded while the list was on screen must not come first)
    for (const title of ['E2E Session One', TWO]) {
      await goHome(); await foldHomeComposer()
      await tapSpace('tangu'); await h.waitPage(cdp, `(${nav}) === 'list'`, 6000); await h.pause(900)
      await cdp.eval(`(() => { if (document.querySelector('.mb-drawer--left .t2s-srow')) return true; const g = [...document.querySelectorAll('.mb-drawer--left .t2s-group')].find((e) => e.textContent.includes('无项目') || /project/i.test(e.textContent)); g?.querySelector('button')?.click(); return true })()`)
      await h.waitPage(cdp, `!!${rowExpr(title)}`, 8000)
      await open(title); await note(`A6 Home → Tangu → tap "${title}"`, `tangu/detail "${title}"`)
      h.key(4); await note('A7 back key', LIST)
    }

    // B. the first level of a list Space: an edge swipe is a back (→ Home), a swipe across the list is not
    await tanguDrawer(); await zero()
    if (gestures) {
      edgeR(); await note('B1 list: swipe in from the right edge', HOME)
      await tanguDrawer(); edgeL(); await note('B2 list: swipe in from the left edge', HOME)
    }
    await tanguDrawer(); sw(screen.w * 0.8, screen.w * 0.2); await note('B3 list: swipe left across the middle', LIST)

    // C. list → conversation One → back arrow → conversation Two → back: the list (not One), then Home, then out
    await tanguDrawer()
    await open('E2E Session One'); await note('C1 list: tap conversation One', 'tangu/detail "E2E Session One"')
    await tapId('nativeChrome.left'); await note('C2 back arrow', LIST)
    await open(TWO); await note('C3 list: tap conversation Two', `tangu/detail "${TWO}"`)
    h.key(4); await note('C4 back key', LIST)
    h.key(4); await note('C5 back key', HOME)
    await quiet(); twice(); await note('C6 back key twice', LEFT)
    // (C7–C9 — a page reached from inside a trip: conversation Two → ⋯ → search → conversation One, walked back first —
    //  are gone: on a phone the command panel left ⋯ for the avatar menu (2026-11-18; the Me page since 11-19), which a
    //  conversation page does not reach, so nothing in a conversation opens another one any more. F below still opens one
    //  from Home's search, and the Home check "a Continue row opens the conversation itself" walks Continue's way back.)

    // D. a conversation: the same rightward swipe by where the finger starts. Up to the system's back inset it is the
    //    system's (the page gets a touchcancel and one back); past it the page's own drag. Both end on the list.
    for (const dp of gestures ? [1, 16, 24, 32, 60, 120] : [32, 60, 120]) {
      await tanguDrawer(); await open('E2E Session One'); await h.pause(700); await zero()
      sw(dp * density, screen.w * 0.7)
      await note(`D  conversation: swipe right starting ${dp}dp from the left edge`, LIST)
    }
    // … held half-way: what is on screen moves with the finger — the page's own drag everywhere, the system's back
    //    swipe where the system reports it as it happens (Android 14+; before that nothing can move until release)
    const me = (a, x) => h.adb('shell', 'input', 'motionevent', a, String(Math.round(x)), String(mid))
    const pageAt = async () => JSON.parse(await cdp.eval(`(() => { const m = document.querySelector('.mb-body > .mb-main'); const d = document.querySelector('.mb-drawer--left'); return JSON.stringify({ drag: document.querySelector('.mb-body')?.dataset.drag || '', main: m ? Math.round(m.getBoundingClientRect().left) : null, list: d ? Math.round(d.getBoundingClientRect().left) : null, w: innerWidth }) })()`))
    const held = async (x0, tag, { back = false } = {}) => {
      me('DOWN', x0); for (const f of [0.12, 0.25, 0.4, 0.5]) me('MOVE', x0 + screen.w * f)
      await h.pause(350)
      const at = resumed() ? await pageAt() : null
      shot(tag)
      if (back) { for (const f of [0.3, 0.1, 0.01]) me('MOVE', x0 + screen.w * f); await h.pause(200); me('UP', x0 + screen.w * 0.01) } // the finger returns to the edge: abandoned
      else me('UP', x0 + screen.w * 0.5)
      say(`   held half-way (${tag}): page ${JSON.stringify(at)}`)
      return at
    }
    const inConversation = async () => { await tanguDrawer(); await open('E2E Session One'); await h.pause(700); await zero() }
    if (gestures) {
      await inConversation()
      const sys = await held(2, '06-back-held-system-edge')
      if (reportsProgress && !(sys.drag === 'left' && sys.main > sys.w * 0.3)) bad.push(`E1: the page does not follow a back swipe from the edge (${JSON.stringify(sys)})`)
      await note('E1 conversation: edge swipe held, then released', LIST)
      await inConversation()
      await held(2, '06-back-held-then-abandoned', { back: true }); await h.pause(700)
      const rest = await pageAt()
      if (rest.drag || rest.main !== 0) bad.push(`E1: an abandoned back swipe left the page out of place (${JSON.stringify(rest)})`)
      await note('E1 conversation: edge swipe held, finger back to the edge, released', 'tangu/detail "E2E Session One"')
    }
    await inConversation()
    const own = await held(60 * density, '06-back-held-in-page')
    if (!(own.drag === 'left' && own.main > own.w * 0.3)) bad.push(`E2: the page's own drag does not follow the finger (${JSON.stringify(own)})`)
    await note('E2 conversation: swipe from 60dp held, then released', LIST)
    if (gestures) {
      await goHome(); await zero(); await quiet()
      await held(2, '06-back-held-edge-on-home'); await note('E3 Home: edge swipe held, then released (one back)', HOME)
    }

    // F. a conversation opened from Home (search): back → its Space's list → Home → out
    await goHome()
    await find('Two', TWO)
    await note('F0 Home: search → open conversation Two', `tangu/detail "${TWO}"`)
    h.key(4); await note('F1 back key', LIST)
    h.key(4); await note('F2 back key', HOME)
    await quiet(); twice(); await note('F3 back key twice', LEFT)

    // G. the same on a system that does not report the gesture as it happens (Android 13 and below, and any gesture
    //    navigation that skips it): the page hears nothing until the back completes. Stood in for here by dropping the
    //    plugin's gesture events before they reach the page — seen from the page that is what such a system is.
    //    Held: every landing is the same, the exit still asks twice; the only difference is that nothing moves before release.
    await cdp.eval(`(() => { const b = window.androidBridge; if (!b || b.__onmessage) return !!b; b.__onmessage = b.onmessage
      b.onmessage = function (ev) { try { const r = JSON.parse(ev.data); if (r && r.pluginId === 'NativeBack' && r.methodName === 'addListener') return } catch {} return b.__onmessage.call(this, ev) }; return true })()`)
    try {
      say('G  from here on the page is not told about the gesture (as on Android 13 and below)')
      if (gestures) {
        await inConversation()
        const mute = await held(2, '06-back-held-no-progress')
        if (mute.drag || mute.main !== 0) bad.push(`G: the page moved during a back swipe it was not told about (${JSON.stringify(mute)})`)
        await note('G1 conversation: edge swipe held, then released', LIST)
      }
      await inConversation(); h.key(4); await note('G2 conversation: back key', LIST)
      h.key(4); await note('G3 list: back key', HOME)
      await quiet(); h.key(4); await h.pause(250)
      if (!toastUp()) bad.push('G4: one back on Home showed no toast')
      await note('G4 Home: back key once', HOME, 300)
      await quiet(); twice(); await note('G5 Home: back key twice', LEFT)
    } finally {
      await cdp.eval('(() => { const b = window.androidBridge; if (b && b.__onmessage) { b.onmessage = b.__onmessage; delete b.__onmessage } return true })()')
    }

    // H. orders the system can produce and a finger on an emulator cannot time (review, 2026-10-13): a gesture that
    //    never gets its ending, two in one frame, something opening over the page while the finger is down. One real
    //    back is recorded as the bridge says it (the gesture's start and the completed back), then replayed.
    if (reportsProgress) {
      await inConversation()
      await cdp.eval(`(() => { const b = window.androidBridge; if (!b) return false; const real = b.onmessage; const k = window.__rp = { real, g: null, b: null }
        b.onmessage = function (ev) { try { const r = JSON.parse(ev.data); if (r && r.methodName === 'addListener') { if (r.pluginId === 'NativeBack') k.g = r; else if (r.pluginId === 'App' && r.data && 'canGoBack' in r.data) k.b = r } } catch {} return real.call(this, ev) }
        const tell = (tpl, data) => real.call(b, { data: JSON.stringify(Object.assign({}, tpl, { data })) })
        k.gesture = (phase, x) => tell(k.g, phase === 'cancel' ? { phase } : { phase, edge: 'left', x })
        k.back = () => tell(k.b, k.b.data)
        return true })()`)
      try {
        h.key(4); await note('H0 conversation: back key (recorded)', LIST)
        await inConversation()
        if (!(await cdp.eval('!!(window.__rp && __rp.g && __rp.b)'))) bad.push('H: the bridge carried no gesture start / completed back to record')
        else {
          // a swipe whose ending never arrives, one abandoned, and a third — all before the page draws a frame
          await cdp.eval(`(() => { const g = __rp.gesture; g('start', 0.01); g('progress', 0.4); g('start', 0.01); g('cancel'); g('start', 0.01); g('progress', 0.7); return true })()`)
          await h.pause(250)
          await cdp.eval(`(() => { __rp.gesture('progress', 0.7); return true })()`); await h.pause(150)
          const third = await pageAt()
          if (!(third.drag === 'left' && third.main > third.w * 0.6)) bad.push(`H1: after two unfinished swipes the page no longer follows the next one (${JSON.stringify(third)})`)
          await cdp.eval(`(() => { __rp.gesture('cancel'); return true })()`); await h.pause(600)
          const rest = await pageAt()
          if (rest.drag || rest.main !== 0) bad.push(`H1: the page stays out of place after the swipes ended (${JSON.stringify(rest)})`)
          await note('H1 conversation: three swipes inside one frame, the last abandoned', 'tangu/detail "E2E Session One"')
          // the finger is down on a back that would slide to the list; something that takes a back opens; release
          await cdp.eval(`(() => { window.__rpTook = 0; window.__rpTake = (e) => { e.preventDefault(); if (!(e.detail && e.detail.probe)) window.__rpTook++ }
            __rp.gesture('start', 0.01); __rp.gesture('progress', 0.4); window.addEventListener('forsion:mobile-back', window.__rpTake); __rp.back(); return true })()`)
          await h.pause(600)
          const took = await cdp.eval('window.__rpTook')
          const stay = await pageAt()
          await cdp.eval(`(() => { window.removeEventListener('forsion:mobile-back', window.__rpTake); return true })()`)
          if (took !== 1 || stay.drag || stay.main !== 0) bad.push(`H2: a back released after something opened over the page did not go to it (taken ${took}, page ${JSON.stringify(stay)})`)
          await note('H2 conversation: back swipe held, an overlay opens, released', 'tangu/detail "E2E Session One"')
        }
      } finally {
        await cdp.eval('(() => { const b = window.androidBridge; if (b && window.__rp) { b.onmessage = window.__rp.real; delete window.__rp } return true })()')
      }
    }

    fs.writeFileSync(path.join(OUT, 'back-trace.txt'), rows.join('\n') + '\n')
    await goHome()
    if (!TRACE_ONLY) assert.deepEqual(bad, [], 'back does not lead where a person expects')
  })

  await check('phone notes list: category chips instead of a search box, the vault under the title, search on the capsule, one main button above the dock', async () => {
    await toSpace('amadeus')
    const side = await cdp.eval('window.amadeusVaultMode.side')
    if (side !== 'local') { // no vault open (the harness account has none in the cloud): nothing to sort, so no chips and no main button
      assert.equal(await cdp.eval("!!document.querySelector('.mb-drawer--left .pl-chips, .mb-drawer--left .pl-fab')"), false, 'chips / main button without an open vault')
      await switchVault('local')
    }
    try {
    assert.ok(await h.waitPage(cdp, `${nav} === 'list' && !!document.querySelector('.mb-drawer--left .pl-chips')`, 8000), 'the notes list has no chips')
    const list = ui()
    assert.ok(textOf(list, 'nativeChrome.titleSub'), 'the capsule does not name the open vault')
    assert.ok(h.byId(list, 'nativeChrome.search'), 'no search button on the capsule')
    const chips = await cdp.eval(`[...document.querySelectorAll('.mb-drawer--left .pl-chips button')].map((b) => b.dataset.filter)`)
    assert.deepEqual(chips, ['recent', 'tree', 'boards', 'tags'])
    // the list level draws the notes list only: no switcher between the left views above it (tags are a chip, search is on the capsule)
    assert.equal(await cdp.eval("!!document.querySelector('.mb-drawer--left .mb-drawer-bar')"), false, 'the notes list still has the left-view switcher above it')
    assert.equal(await cdp.eval("!!document.querySelector('.mb-drawer--left .amxv-search, .mb-drawer--left input[type=search]')"), false, 'the list still has its own search box')
    const fab = await elRect(`document.querySelector('.mb-drawer--left [data-act="list-fab"]')`)
    const dock = h.byId(list, 'nativeChrome.dock')
    assert.ok(fab && fab.bottom <= dock.rect.top - 1 && fab.right <= screen.w, `the main button is not clear of the dock (${fab && fmt(fab)} vs ${fmt(dock.rect)})`)
    shot('03f-notes-list')
    // its long-press = the other things to make: the list's root menu, on the native sheet
    await holdEl(`document.querySelector('.mb-drawer--left [data-act="list-fab"]')`)
    const menu = await waitSheet(true)
    assert.deepEqual(ids(menu).slice(0, 5), ['new-note', 'new-folder', 'new-database', 'new-drawing', 'new-dashboard'])
    for (const id of ['cut', 'copy', 'paste']) {
      assert.equal(ids(menu).includes(id), false, 'desktop-only clipboard action on phone: ' + id)
    }
    assert.equal(await cdp.eval("!!document.querySelector('.ctx-menu')"), false, 'web menu rendered as well')
    shot('03g-notes-fab-menu')
    h.key(4)
    await waitSheet(false)
    assert.equal(await cdp.eval(nav), 'list', 'the long-press on the main button also made a note')
    // whiteboards chip, on the real vault: a drawing is listed under `files`, never under `pages` (both vault managers
    // keep it out of the pages: parsed as one it would be rewritten) — and the chip shows it all the same. The browser
    // stage once passed this on a fixture that had drawings under `pages`, while the chip was empty on a device.
    const BOARD = 'E2E board.excalidraw.md'
    const chipOf = (id) => `document.querySelector('.mb-drawer--left .pl-chips [data-filter="${id}"]')`
    const on0 = await cdp.eval("document.querySelector('.mb-drawer--left .pl-chips button.on').dataset.filter")
    const saved0 = await cdp.eval("localStorage.getItem('forsion_notes_phone_tab')")
    try {
      await cdp.eval(`window.amadeus.writeDrawing(${JSON.stringify(BOARD)}, '---\\nexcalidraw-plugin: parsed\\n---\\n').then(() => true)`)
      const where = await cdp.eval(`Promise.all([window.amadeus.listPages(), window.amadeus.listFiles()]).then(([p, f]) => JSON.stringify({ page: p.includes(${JSON.stringify(BOARD)}), file: f.includes(${JSON.stringify(BOARD)}) }))`)
      assert.equal(where, '{"page":false,"file":true}', 'where the vault lists a drawing changed: the whiteboards chip reads from there')
      await switchVault('cloud'); await switchVault('local') // reopening the vault reads its lists again
      assert.ok(await h.waitPage(cdp, `!!${chipOf('boards')}`, 8000), 'no chips after reopening the vault')
      await tapEl(chipOf('boards'))
      const titles = "[...document.querySelectorAll('.mb-drawer--left [data-timeline] .t2s-srow-title')].map((el) => el.textContent.trim())"
      assert.ok(await h.waitPage(cdp, `${chipOf('boards')}.classList.contains('on') && (${titles}).includes('E2E board')`, 8000), `the whiteboards chip does not show the vault's drawing: ${JSON.stringify(await cdp.eval(titles))}`)
      shot('03h-notes-boards')
    } finally {
      await cdp.eval(`window.amadeus.deletePage?.(${JSON.stringify(BOARD)}).then(() => true, () => true)`).catch(() => {})
      if (await cdp.eval(`!!${chipOf(on0)}`)) await tapEl(chipOf(on0))
      if (saved0 === null) await cdp.eval("(localStorage.removeItem('forsion_notes_phone_tab'), true)")
    }
    // 2026-11-19: the list ends with "full-text search" before the two rows at its foot. A tap opens the search inside the
    // list with the caret in its field; system Back closes it and stays on the list (a sheet over it takes Back first);
    // only the next Back leaves for Home.
    const LIST = '.mb-drawer--left'
    const PANE = `${LIST} .amx-panel--inlist`
    const look = async () => JSON.parse(await cdp.eval(`JSON.stringify((() => { const pane = document.querySelector(${JSON.stringify(PANE)}), input = pane?.querySelector('input')
      return { pane: !!pane, caret: !!input && document.activeElement === input, nav: document.querySelector('.mb-shell')?.dataset.nav || '', space: document.querySelector('.mb-shell')?.dataset.space } })())`))
    await cdp.eval(`(() => { const s = document.querySelector('${LIST} .t2s-scroll'); if (s) s.scrollTop = s.scrollHeight; return true })()`)
    await h.pause(500)
    const foot = await cdp.eval(`[...document.querySelectorAll('${LIST} .t2s-foot .t2s-special-title')].map((e) => e.textContent.trim())`)
    assert.ok(foot.length === 3 && foot[0] === '全文搜索', `the rows at the list's foot: ${JSON.stringify(foot)}`)
    shot('03f2-notes-list-foot')
    await tapEl(`document.querySelector('${LIST} .t2s-foot .amx-fulltext-entry')`)
    assert.ok(await h.waitPage(cdp, `!!document.querySelector(${JSON.stringify(PANE)})`, 5000), 'the full-text row did not open the search in the list')
    await h.pause(500)
    let st = await look()
    assert.deepEqual(st, { pane: true, caret: true, nav: 'list', space: 'amadeus' }, 'the search in the list: open, caret in its field, still on the list')
    shot('03i-notes-fulltext')
    if (imeShown()) { h.key(4); await h.pause(700) } // that Back is the keyboard's
    assert.ok((await look()).pane, 'putting the keyboard away closed the search')
    // a sheet over it (the vault switcher, from the capsule's title) takes Back first; the search stays
    const titleBtn = (await h.waitNodes((l) => h.byId(l, 'nativeChrome.titleButton'), { timeout: 5000 })).hit
    assert.ok(titleBtn, 'control: the capsule title (the vault) is not a button')
    await tapId('nativeChrome.titleButton')
    // the Unit sheet (an overlay of the page that hides the bar, as from the avatar: see "hidden overlay")
    assert.ok(await h.waitPage(cdp, "!!document.querySelector('[data-units-sheet]')", 5000), 'the capsule title did not open the Unit / vault sheet')
    await h.pause(500)
    shot('03j-notes-fulltext-vault-sheet')
    h.key(4)
    assert.ok(await h.waitPage(cdp, "!document.querySelector('[data-units-sheet]')", 5000), 'system Back did not close the Unit sheet')
    await h.pause(500)
    st = await look()
    assert.ok(!imeShown(), 'closing the vault sheet reopened the search keyboard')
    assert.ok(st.pane && st.nav === 'list', `Back on the vault sheet also closed the search / left the list: ${JSON.stringify(st)}`)
    h.key(4)
    assert.ok(await h.waitPage(cdp, `!document.querySelector(${JSON.stringify(PANE)})`, 4000), 'system Back did not close the search')
    await h.pause(500)
    st = await look()
    assert.deepEqual([st.nav, st.space], ['list', 'amadeus'], `system Back with the search open left the list: ${JSON.stringify(st)}`)
    assert.ok(resumed(), 'Back left the app')
    h.key(4)
    assert.ok(await h.waitPage(cdp, "document.querySelector('.mb-shell')?.dataset.space === 'home'", 5000), 'the Back after that did not lead Home')
    await toSpace('amadeus')
    /** A first-level list has nothing of its own for ⋯ (2026-11-18). If one shows up anyway, record what it holds and the
     *  state around it (sheet title, rows, the main view behind the list, the shell's marks, any reachable stores), then fail. */
    const noMoreOnList = async (where) => {
      await h.pause(700)
      const l = (await h.waitNodes((x) => (h.byId(x, 'nativeChrome.bar') ? x : null), { timeout: 4000 })).nodes
      if (!h.byId(l, 'nativeChrome.more')) { console.log(`  ${where}: no ⋯ on the list level`); return }
      shot(`03n-notes-more-${where}`)
      await tapId('nativeChrome.more', l)
      const sheet = await waitSheet(true)
      const rows = h.byIdPrefix(sheet, 'nativeSheet.item.').map((n) => ({ id: n['resource-id'].slice('nativeSheet.item.'.length), label: rowLabel(sheet, n['resource-id']) }))
      const title = textOf(sheet, 'nativeSheet.title')
      shot(`03o-notes-more-sheet-${where}`)
      h.key(4); await waitSheet(false)
      const scene = await cdp.eval(`JSON.stringify((() => { const sh = document.querySelector('.mb-shell'), v = document.querySelector('.mb-main > .mb-view')
        const stores = {}
        for (const k of Object.getOwnPropertyNames(window)) { let o; try { o = window[k] } catch { continue } if (!o || typeof o.getState !== 'function') continue
          try { const s = o.getState(); if (Array.isArray(s.items)) stores[k + '.items'] = s.items.filter((i) => i.side === 'bottom').map((i) => ({ id: i.id, component: !!i.component, onClick: !!i.onClick }))
            if (Array.isArray(s.commands)) stores[k + '.moreGroups'] = s.commands.filter((c) => c.moreGroup).map((c) => ({ id: c.id, group: c.moreGroup.id }))
            if (Array.isArray(s.mainLeaves)) stores[k + '.main'] = { active: s.activeMainId, leaves: s.mainLeaves.map((r) => r.type), leftVisible: s.leftVisible } } catch {} }
        return { view: v?.dataset.view || null, nav: sh?.dataset.nav ?? null, space: sh?.dataset.space ?? null, wide: sh?.getAttribute('data-wide'), stores } })())`)
      console.log(`  ⋯ on the list level (${where}): sheet "${title}" rows ${JSON.stringify(rows)}; scene ${scene}`)
      assert.fail(`a ⋯ on the notes list level (${where}): sheet "${title}", rows ${JSON.stringify(rows)}; scene ${scene}`)
    }
    // the tags chip: a filter and two sort keys over the tags; a tag lists its notes in the list
    const TAGGED = 'E2E tagged.md'
    const saved1 = await cdp.eval("localStorage.getItem('forsion_notes_phone_tab')")
    const on1 = await cdp.eval("document.querySelector('.mb-drawer--left .pl-chips button.on')?.dataset.filter")
    try {
      await cdp.eval(`window.amadeus.writeTextFile(${JSON.stringify(TAGGED)}, '# E2E tagged\\n\\nA note with a tag #e2etag\\n', { create: true }).then(() => true)`)
      await switchVault('cloud'); await switchVault('local')
      assert.ok(await h.waitPage(cdp, `!!${chipOf('tags')}`, 8000), 'no tags chip after reopening the vault')
      await tapEl(chipOf('tags'))
      const bar = `${LIST} .amx-tags-inlist-bar`
      assert.ok(await h.waitPage(cdp, `${chipOf('tags')}.classList.contains('on') && !!document.querySelector('${bar} input')`, 6000), 'the tags chip has no filter over the tags')
      const sorts = await cdp.eval(`document.querySelectorAll('${bar} .amx-tagtree-sort button').length`)
      assert.equal(sorts, 2, 'two sort keys expected beside the filter')
      assert.equal(await cdp.eval(`!!document.querySelector('${LIST} .mb-drawer-bar')`), false, 'a left-view switcher on the tags chip')
      const tag = `[...document.querySelectorAll('${LIST} .amx-tag')].find((e) => e.textContent.includes('e2etag'))`
      assert.ok(await h.waitPage(cdp, `!!${tag}`, 8000), `the vault's tag is not listed (${await cdp.eval(`JSON.stringify([...document.querySelectorAll('${LIST} .amx-tag')].map((e) => e.textContent.trim()).slice(0, 8))`)})`)
      shot('03k-notes-tags')
      await noMoreOnList('tags')
      await tapEl(tag)
      assert.ok(await h.waitPage(cdp, `!!document.querySelector(${JSON.stringify(PANE)}) && [...document.querySelectorAll('${PANE} .amx-taghit-file, ${PANE} .amx-list-item')].some((e) => e.textContent.includes('E2E tagged'))`, 8000),
        `a tag did not list its note in the list (${await cdp.eval(`document.querySelector(${JSON.stringify(PANE)})?.innerText.slice(0, 120) || 'no pane'`)})`)
      shot('03l-notes-tag-hits')
      if (imeShown()) { h.key(4); await h.pause(600) }
      h.key(4)
      assert.ok(await h.waitPage(cdp, `!document.querySelector(${JSON.stringify(PANE)})`, 4000), 'system Back did not close the tag\'s notes')
      assert.equal(await cdp.eval(nav), 'list', 'system Back with a tag\'s notes open left the list')
      for (const chip of ['recent', 'tree']) {
        await tapEl(chipOf(chip))
        assert.ok(await h.waitPage(cdp, `${chipOf(chip)}.classList.contains('on')`, 5000), `the ${chip} chip did not turn on`)
        await noMoreOnList(chip)
      }
      // control: a page with something of its own still has ⋯. A note opened from the list: if its view has several
      // ways to look at it, its ⋯ carries the "view" section (`cmd:view-mode:*`); otherwise it is told which view it is.
      await tapEl(chipOf('recent'))
      const row = `[...document.querySelectorAll('.mb-drawer--left [data-timeline] .t2s-srow')].find((e) => e.textContent.includes('E2E tagged'))`
      assert.ok(await h.waitPage(cdp, `!!${row}`, 6000), 'control: the tagged note is not under "recent"')
      await tapEl(row)
      assert.ok(await h.waitPage(cdp, `${nav} === 'detail'`, 8000), 'control: the note did not open')
      await h.pause(1200)
      const view = await cdp.eval("document.querySelector('.mb-main > .mb-view')?.dataset.view || ''")
      const page = ui()
      if (h.byId(page, 'nativeChrome.more')) {
        await tapId('nativeChrome.more', page)
        const up = await h.waitNodes((l) => (sheetOpen(l) ? l : null), { timeout: 5000 })
        shot('03p-note-more-sheet')
        const rows = up.hit ? ids(up.hit) : []
        const web = up.hit ? null : await cdp.eval("document.querySelector('.mb-sheet, .ctx-menu, [role=\"menu\"]')?.innerText.replace(/\\s+/g, ' ').slice(0, 160) || null")
        console.log(`  control: the note (view ${view}) has ⋯: ${up.hit ? `native sheet ${JSON.stringify(rows)}` : `no native sheet; page menu: ${web}`}`)
        h.key(4); await h.pause(600)
        if (sheetOpen(ui())) { h.key(4); await waitSheet(false) }
        assert.ok(rows.length > 0 || web, 'control: the note\'s ⋯ opens nothing')
        if (!rows.some((x) => x.startsWith('cmd:view-mode:'))) console.log(`  control: the note's view (${view}) offers no "view" section (it has one way to look at it, or its own menu)`)
      } else console.log(`  control: the note (view ${view}) shows no ⋯`)
      await tapId('nativeChrome.left')
      assert.ok(await h.waitPage(cdp, `${nav} === 'list'`, 6000), 'control: the back arrow did not return to the list')
      await noMoreOnList('back-from-note')
    } finally {
      await cdp.eval(`window.amadeus.deletePage?.(${JSON.stringify(TAGGED)}).then(() => true, () => true)`).catch(() => {})
      if (on1 && await cdp.eval(`!!${chipOf(on1)}`)) await tapEl(chipOf(on1))
      if (saved1 === null) await cdp.eval("(localStorage.removeItem('forsion_notes_phone_tab'), true)")
    }
    // dark: the same list
    await cdp.eval("localStorage.setItem('forsion_theme_pref', 'dark'); localStorage.setItem('forsion_theme', 'dark'); true")
    try {
      await reload()
      await toSpace('amadeus')
      await h.waitPage(cdp, `${nav} === 'list' && !!document.querySelector('.mb-drawer--left .pl-chips')`, 8000)
      await h.pause(600)
      shot('03m-notes-list-dark')
    } finally {
      await cdp.eval("localStorage.setItem('forsion_theme_pref', 'light'); localStorage.setItem('forsion_theme', 'light'); true")
      await reload()
    }
    } finally { if (side !== 'local') await switchVault(side) }
  })

  // The editor's own capsule ⋯ (walk 2026-11-19, e): its press keeps the editor's focus, so with the keyboard up the
  // sheet came up under it, the lower rows behind the keys. ⋯ now puts the keyboard away before the sheet opens.
  // The browser stage (`note-more-keyboard`) can only shrink its viewport; the real keyboard is here.
  await check('note editor ⋯ with the keyboard up: the keyboard goes away and the sheet rows are above the screen bottom', async () => {
    await toSpace('amadeus')
    const side = await cdp.eval('window.amadeusVaultMode.side')
    if (side !== 'local') await switchVault('local')
    const pages = () => cdp.eval('window.amadeus.listPages().then((p) => JSON.stringify(p))').then(JSON.parse)
    const before = new Set(await pages())
    try {
      assert.ok(await h.waitPage(cdp, `${nav} === 'list' && !!document.querySelector('.mb-drawer--left [data-act="list-fab"]')`, 8000), 'no main button on the notes list')
      await tapEl(`document.querySelector('.mb-drawer--left [data-act="list-fab"]')`)
      assert.ok(await h.waitPage(cdp, `${nav} === 'detail' && !!document.querySelector('.mb-main .amx-mbar')`, 8000), 'the main button did not open a new note with its capsule')
      await h.pause(900)
      await tapEl("document.querySelector('.mb-main .ProseMirror')")
      assert.ok(await h.waitPage(cdp, "!!document.activeElement?.closest?.('.mb-main .ProseMirror')", 4000), 'a tap on the body did not put the caret in the note')
      for (let i = 0; i < 20 && !imeShown(); i++) await h.pause(150)
      assert.ok(imeShown(), 'no keyboard with the caret in the note')
      shot('03q-note-keyboard')
      await tapEl("document.querySelector('.mb-main .amx-mbar button[title=\"更多操作\"]')")
      assert.ok(await h.waitPage(cdp, "!!document.querySelector('.mb-sheet')", 4000), 'the capsule ⋯ opened no sheet')
      for (let i = 0; i < 20 && imeShown(); i++) await h.pause(150)
      await h.pause(500) // the sheet's slide-in, the page growing back
      const look = await cdp.eval(`(() => { const s = document.querySelector('.mb-sheet'); const r = s.getBoundingClientRect(); const rows = [...s.querySelectorAll('.mb-sheet-row')]
        return { caret: !!document.activeElement?.closest?.('.ProseMirror'), rows: rows.length, seen: rows.filter((x) => { const q = x.getBoundingClientRect(); return q.top >= r.top - 1 && q.bottom <= Math.min(r.bottom, innerHeight) + 1 }).length } })()`)
      shot('03r-note-more-no-keyboard')
      assert.ok(!imeShown() && !look.caret, `the keyboard stayed up under the sheet (${JSON.stringify({ ime: imeShown(), ...look })})`)
      assert.ok(look.seen >= 8, `few of the sheet's rows are in sight (${JSON.stringify(look)})`)
      h.key(4)
      assert.ok(await h.waitPage(cdp, "!document.querySelector('.mb-sheet')", 4000), 'system Back did not close the sheet')
    } finally {
      if (imeShown()) { h.key(4); await h.pause(500) }
      if (await cdp.eval(`${nav} === 'detail'`)) { await tapId('nativeChrome.left').catch(() => {}); await h.pause(800) }
      // the note the main button made (the list before and after; a new note's title field is empty, its name is the file's)
      for (const p of (await pages().catch(() => [])).filter((x) => !before.has(x))) await cdp.eval(`window.amadeus.deletePage?.(${JSON.stringify(p)}).then(() => true, () => true)`).catch(() => {})
      if (side !== 'local') await switchVault(side)
    }
  })

  // The cloud vault card (walk 2026-11-19, d): it sits in the list's drawer and was zoomed twice there (drawer body ×
  // body), wider than the screen with its close button off it; system Back went past it. Here in the device's WebView
  // (124 — the stage's Chromium is newer, and the fix is zoom arithmetic): a screenshot to look at (a fixed element's
  // rect is not trusted on this WebView), and system Back closes the card and only the card.
  await check('cloud vault card: drawn in the device WebView (screenshot); system Back closes it and leaves the notes list', async () => {
    await toSpace('amadeus')
    const side = await cdp.eval('window.amadeusVaultMode.side')
    if (side !== 'cloud') await switchVault('cloud')
    // the card lists what the collab seam answers; the fixture account has no cloud vault behind it, so the real seam
    // (installed with the cloud side) is set aside for the check and put back after
    await cdp.eval(`(() => { window.__e2eCollab = window.amadeusCollab
      window.amadeusCollab = { listVaults: async () => [{ id: 'v1', name: '我的库' }, { id: 'v2', name: 'A team vault with a rather long English name' }], activeVaultId: async () => 'v1', switchVault: () => {}, sharedWithMe: async () => [], listAllShares: async () => [], publishes: async () => [] }
      return true })()`)
    try {
      assert.ok(await h.waitPage(cdp, `${nav} === 'list'`, 8000), 'not on the notes list')
      const row = "[...document.querySelectorAll('.mb-drawer--left .t2s-foot .t2s-special')].pop()"
      assert.ok(await h.waitPage(cdp, `!!${row}`, 6000), 'no vault row at the end of the notes list')
      await tapEl(row)
      assert.ok(await h.waitPage(cdp, "document.querySelectorAll('.amxc-panel .amxc-row').length === 2", 5000), 'the cloud vault card did not open with its two vaults')
      await h.pause(600)
      shot('03v-cloud-vault-card')
      h.key(4)
      await h.pause(900)
      const after = await cdp.eval("({ card: !!document.querySelector('.amxc-panel'), space: document.querySelector('.mb-shell')?.dataset.space, nav: document.querySelector('.mb-shell')?.dataset.nav })")
      assert.deepEqual(after, { card: false, space: 'amadeus', nav: 'list' }, 'system Back did not close just the card')
    } finally {
      if (await cdp.eval("!!document.querySelector('.amxc-x')")) { await tapEl("document.querySelector('.amxc-x')").catch(() => {}); await h.pause(400) }
      await cdp.eval('(() => { if (window.__e2eCollab) window.amadeusCollab = window.__e2eCollab; else delete window.amadeusCollab; delete window.__e2eCollab; return true })()')
      if (side !== 'cloud') await switchVault(side)
    }
  })

  // The inbox is a host list source, and on the phone a flat list source is drawn as the phone's own list (2026-10-13):
  // category chips, icon buttons behind a left swipe, one main button. Since 2026-10-14 the mail is grouped by sender:
  // a group head (the workspace's first-level row, 52 dp on a 40 dp lead) and under it rows that carry no icon block,
  // only the unread dot. The mail comes in the way it does on
  // a device — it is in the account's cloud inbox and the main button asks for it. The browser stage (`stage:phone`, inbox-*)
  // measures the layout; what it cannot do is done here: a real finger for the swipe, the long-press and the pull, the
  // native sheet behind the long-press, and the keyboard under the search line.
  await check('phone inbox list: the main button pulls the mail; a left swipe shows icon-only actions and "read" runs; a long-press opens the row menu natively; pulling down brings up the search line, above the keyboard; a row opens the message', async () => {
    const L = '.mb-drawer--left .t2sw-plug[data-timeline]'
    const rows = `[...document.querySelectorAll('${L} .t2sw-plug-item .t2s-srow')].filter((e) => e.textContent.includes('E2E mail'))`
    const rowE = (title) => `${rows}.find((e) => e.textContent.includes(${JSON.stringify(title)}))`
    const titles = `${rows}.map((e) => e.querySelector('.t2s-srow-title')?.textContent.trim())`
    const stamp = (minAgo) => new Date(Date.now() - minAgo * 60000).toISOString().slice(0, 19).replace('T', ' ')
    const fabE = `document.querySelector('.mb-drawer--left [data-act="list-fab"]')`
    const field = `document.querySelector('${L} .t2sw-plug-toolbar .t2s-search input')`
    const dp = (r) => ({ w: (r.right - r.left) / density, h: (r.bottom - r.top) / density })
    try {
      // The inbox the device already holds is left in place and only this check's mail is added and taken away again: the
      // unread count then only falls at the end, and a count that falls announces nothing (emptying the inbox first made
      // the restored mail look new to the next poll — a card nobody asked for, on top of the next check).
      await toSpace('inbox')
      assert.ok(await h.waitPage(cdp, `${nav} === 'list' && !!document.querySelector('${L} .pl-chips') && !!${fabE}`, 8000), 'the inbox did not open on a phone list (chips + one main button)')
      let list = ui()
      const [capL, dock] = ['nativeChrome.capLeft', 'nativeChrome.dock'].map((id) => h.byId(list, id))
      assert.ok(capL && dock, 'capsules / dock missing on the inbox list')
      assert.ok(h.byId(list, 'nativeChrome.search'), 'no search button on the capsule')
      const fab = await elRect(fabE)
      assert.ok(fab && fab.bottom <= dock.rect.top - 1 && fab.right <= screen.w, `the main button is not clear of the dock (${fab && fmt(fab)} vs ${fmt(dock.rect)})`)
      // the main button = "pull new mail". The mail is on the server only from here on, and the request has to follow the
      // tap: the app also pulls by itself now and then, and mail it fetched would be listed all the same.
      // The inbox also polls the count every 15 s and reads the list when it moved: put the mail in right after one poll
      // went by, so the next one is still seconds away when the tap is checked.
      const tick = stubLog.length
      assert.ok(await waitLog(tick, (l) => /^GET \S+\/brain\/inbox\/messages\/unread-count$/.test(l), 20000), 'the inbox never polled the account\'s cloud inbox')
      cloudInbox.rows.push(...[['e2e-mail-1', 'E2E mail one', 2], ['e2e-mail-2', 'E2E mail two', 30], ['e2e-mail-3', 'E2E mail three', 90]]
        .map(([id, title, ago]) => cloudMail(id, title, `${title}: the first sentence. And a second one.`, stamp(ago))))
      // a pull always reads the list again; the poll reads it only when the count's revision moved
      const listAsked = (l) => /^GET \S+\/brain\/inbox\/messages$/.test(l)
      const asked = stubLog.length
      await tapEl(fabE)
      assert.ok(await waitLog(asked, listAsked, 6000), `the main button asked the server for nothing (stub: ${stubLog.slice(-6).join(' | ')})`)
      assert.ok(await h.waitPage(cdp, `${titles}.join('|') === 'E2E mail one|E2E mail two|E2E mail three'`, 12000), `the pulled mail is not listed, newest first: ${JSON.stringify(await cdp.eval(titles))} (stub: ${stubLog.slice(-6).join(' | ')})`)
      await h.pause(600)
      await closeCards() // "3 new" and the new-mail card: they are the next check's
      const desk = await cdp.eval(`['.t2sw-plug-filterbar', '.t2sw-plug-row-menu'].filter((c) => document.querySelector('.mb-drawer--left ' + c))`)
      assert.deepEqual(desk, [], 'the desktop list\'s filter menu / row buttons are on the phone list')
      const chips = await cdp.eval(`[...document.querySelectorAll('${L} .pl-chips > button')].map((b) => b.dataset.filter)`)
      assert.ok(chips[0] === '__all' && chips.length >= 3, `category chips: ${chips}`)
      // grouped by sender: the pulled mail is Forsion's, its group is open (it holds unread mail) and says how many
      const headE = `[...document.querySelectorAll('${L} .t2sw-plug-ghead')].find((e) => e.textContent.includes('Forsion'))`
      assert.equal(await cdp.eval(`${headE}?.getAttribute('aria-expanded')`), 'true', 'the sender\'s group is missing or folded although it holds unread mail')
      assert.ok(Number(await cdp.eval(`${headE}.querySelector('.t2s-count')?.textContent`)) >= 3, 'the group head does not carry the unread count')
      const head = dp(await elRect(headE)), headLead = dp(await elRect(`${headE}.querySelector('.t2o-lead')`))
      assert.ok(near(head.h, 52, 1.5) && near(headLead.w, 40, 1.5) && near(headLead.h, 40, 1.5), `a group head is ${head.h.toFixed(1)} dp on a ${headLead.w.toFixed(1)}×${headLead.h.toFixed(1)} dp lead (52 / 40)`)
      const row = dp(await elRect(rowE('E2E mail two')))
      assert.ok(row.h >= 59 && row.h <= 68.5, `a row inside a group is ${row.h.toFixed(1)} dp (60 to 68)`)
      assert.equal(await cdp.eval(`!${rowE('E2E mail two')}.querySelector('.t2s-lead svg, .t2s-lead img') && !!${rowE('E2E mail two')}.querySelector('.t2s-lead > .t2sw-plug-udot')`), true, 'a row inside a group shows an icon block, or lacks the unread dot')
      assert.equal(await cdp.eval(`${rows}.every((e) => e.classList.contains('is-unread'))`), true, 'pulled mail is not marked unread')
      shot('17h-inbox-list')

      // a real finger: the tray behind a left swipe
      const two = rowE('E2E mail two')
      const tray = `${two}.closest('.pl-swipe')`
      // the row rides a track the finger moves (2026-10-14, as in "phone list" above; it was a horizontal scroller until then)
      const offset = `(() => { const m = getComputedStyle(${tray}.firstElementChild).transform; return m === 'none' ? 0 : Math.round(new DOMMatrixReadOnly(m).m41) })()`
      const open = `${tray}?.hasAttribute('data-open') && ${offset} < -40`
      assert.ok(await cdp.eval(`!!${tray}`), 'an inbox row has no swipe tray')
      await swipeEl(two, -150)
      assert.ok(await h.waitPage(cdp, open, 3000), `a left swipe did not show the tray (offset ${await cdp.eval(offset)})`)
      assert.equal(await cdp.eval(nav), 'list', 'the swipe was taken as a tap')
      const looks = JSON.parse(await cdp.eval(`JSON.stringify([...${tray}.querySelectorAll('.pl-swipe-act')].map((b) => ({ id: b.dataset.act, text: b.textContent.trim(), name: b.getAttribute('aria-label') || '', svg: !!b.querySelector('svg'), opacity: getComputedStyle(b).opacity, scale: getComputedStyle(b).scale })))`))
      assert.deepEqual(looks.map((b) => b.id), ['read', 'archive', 'delete'])
      assert.ok(looks.every((b) => !b.text && b.name && b.svg && b.opacity === '1' && (b.scale === 'none' || b.scale === '1')), `tray buttons: ${JSON.stringify(looks)}`)
      const last = await elRect(`${tray}.querySelector('[data-act="delete"]')`)
      assert.ok(last && last.right <= screen.w + 1, `the tray is not fully on screen (${last && fmt(last)})`)
      shot('17i-inbox-swipe-tray')
      const readAt = stubLog.length
      await tapEl(`${tray}.querySelector('[data-act="read"]')`)
      assert.ok(await h.waitPage(cdp, `!${two}.classList.contains('is-unread') || null`, 4000), '"mark read" in the tray did not run')
      const readPatch = (l) => { const m = l.match(/^PATCH \S+\/brain\/inbox\/messages\/e2e-mail-2 (.+)$/); try { return !!m && JSON.parse(m[1]).read === true } catch { return false } }
      assert.ok(await waitLog(readAt, readPatch, 4000),`"mark read" did not reach the account's inbox (stub: ${stubLog.slice(-6).join(' | ')})`)
      assert.ok(cloudInbox.rows.find((m) => m.origin_broadcast_id === 'e2e-mail-2')?.read_at, 'the account\'s inbox did not keep "read"')
      await h.pause(500)
      assert.ok(await cdp.eval(`!(${open})`), 'the tray stayed open after its action')

      // a long-press on a row = its menu, on the native sheet (the rows carry no ⋯ here)
      await holdEl(rowE('E2E mail three'))
      let menu = await waitSheet(true)
      assert.equal(await cdp.eval(nav), 'list', 'the long-press was also taken as a tap (the message opened)')
      assert.deepEqual(ids(menu).map((i) => rowLabel(menu, `nativeSheet.item.${i}`)), ['标为已读', '归档', '删除'], 'the row menu on the native sheet')
      assert.equal(await cdp.eval("!!document.querySelector('.ctx-menu')"), false, 'web menu rendered as well')
      shot('17j-inbox-row-menu')
      h.key(4)
      await waitSheet(false)
      // and on the main button = the source's other actions. The poll after "read" reads the list (the revision moved):
      // let it go by first, or it reads as a pull.
      assert.ok(await waitLog(readAt, listAsked, 20000), 'the inbox never read the list again after "read" changed it')
      const held = stubLog.length
      await holdEl(fabE)
      menu = await waitSheet(true)
      assert.deepEqual(ids(menu).map((i) => rowLabel(menu, `nativeSheet.item.${i}`)), ['全部已读'], 'the main button\'s long-press menu = the source\'s other actions')
      h.key(4)
      await waitSheet(false)
      assert.ok(!stubLog.slice(held).some(listAsked), `the long-press on the main button also pulled (inbox requests since the hold: ${stubLog.slice(held).filter((l) => l.includes('/inbox/')).join(' | ')})`)

      // pulling the list down = its search line, in the list (not the palette), with the keyboard
      await cdp.eval(`(document.querySelector('${L} .t2sw-plug-list').scrollTop = 0, true)`)
      await swipeEl(rowE('E2E mail one'), 0, 190, 500)
      assert.ok(await h.waitPage(cdp, `!!${field}`, 4000), 'pulling the list down did not bring up the search line')
      await h.pause(800)
      const byPull = imeShown()
      console.log(`  (search line: the keyboard ${byPull ? 'came up with the pull' : 'waits for a touch on the field'})`)
      if (!byPull) await tapEl(field)
      for (let i = 0; i < 20 && !imeShown(); i++) await h.pause(300)
      assert.ok(imeShown(), 'the keyboard did not come up for the search line')
      await h.pause(1200)
      list = ui()
      const wv = webViewNode(list), box = await elRect(field), capNow = h.byId(list, 'nativeChrome.capLeft')
      assert.ok(capNow && box.top >= capNow.rect.bottom - 2, `the search line is under a capsule (${fmt(box)} vs ${capNow && fmt(capNow.rect)})`)
      assert.ok(box.bottom <= wv.rect.bottom, `the search line is behind the keyboard (${fmt(box)}, the page ends at ${wv.rect.bottom})`)
      h.adb('shell', 'input', 'text', 'three')
      assert.ok(await h.waitPage(cdp, `${titles}.join('|') === 'E2E mail three'`, 5000), `typing did not filter the list: ${JSON.stringify(await cdp.eval(titles))}`)
      shot('17k-inbox-search-keyboard')
      h.key(4); await h.pause(700) // the keyboard away
      assert.ok(resumed(), 'back with the search line open left the app')
      await tapEl(`document.querySelector('${L} .t2sw-plug-toolbar .t2s-search button')`)
      assert.ok(await h.waitPage(cdp, `!${field} && ${rows}.length === 3`, 4000), 'the cross did not clear the search and take the line away')
      // the capsule's search button brings the same line up
      await tapId('nativeChrome.search')
      assert.ok(await h.waitPage(cdp, `!!${field} && document.activeElement === ${field}`, 4000), 'the capsule\'s search button did not open the search line with the caret in it')
      if (imeShown()) { h.key(4); await h.pause(700) }
      await tapEl(`document.querySelector('${L} .t2sw-plug-toolbar .t2s-search button')`)
      assert.ok(await h.waitPage(cdp, `!${field}`, 4000), 'the search line did not close')

      // a row opens the message one level down; back returns to the list
      await tapEl(rowE('E2E mail one'))
      assert.ok(await h.waitPage(cdp, `${nav} === 'detail' && document.querySelector('.ibx-reader-title')?.textContent.trim() === 'E2E mail one'`, 6000), 'a tap on a row did not open the message')
      await h.pause(700)
      const meta = await elRect("document.querySelector('.ibx-reader-meta')"), cap = h.byId(ui(), 'nativeChrome.capLeft')
      assert.ok(meta && cap && meta.top >= cap.rect.bottom - 2, `the message starts under a capsule (${meta && fmt(meta)} vs ${cap && fmt(cap.rect)})`)
      shot('17l-inbox-message')
      h.key(4)
      assert.ok(await h.waitPage(cdp, `${nav} === 'list'`, 5000), 'back did not return to the inbox list')
    } finally {
      cloudInbox.rows = cloudInbox.rows.filter((m) => !m.origin_broadcast_id.startsWith('e2e-mail-'))
      if (imeShown()) { h.key(4); await h.pause(600) }
      await closeCards().catch(() => {})
    }
  })

  // Notifications on the phone (2026-11-15): a native banner under the status bar, over the capsule row and the detail
  // level's top strip — both native, the page could not draw over them (until then the card hung under the right capsule
  // and covered the page's tabs). The page draws nothing. Measured against the real capsules; the × takes a real touch.
  await check('notification banner: native, 4dp under the status bar over the capsule row (first level, calendar, detail page), 10dp sides, 54dp high; the page draws no card; × closes it', async () => {
    const raise = (text) => cdp.eval(`(window.dispatchEvent(new CustomEvent('amadeus:toast', { detail: { text: ${JSON.stringify(text)}, level: 'error' } })), true)`)
    const closeBanners = async () => {
      for (let i = 0; i < 8; i++) { const x = h.byId(ui(), 'nativeBanner.close'); if (!x) break; h.tapNode(x); await h.pause(600) }
    }
    const look = async (where) => {
      await raise(`E2E card (${where})`)
      let card = null
      for (let i = 0; i < 24 && !card; i++) { await h.pause(250); card = h.byId(ui(), 'nativeBanner.card') }
      assert.ok(card, `${where}: no native banner`)
      assert.equal(await cdp.eval("!!document.querySelector('.ntf-banner, .ntf-wrap .ntf')"), false, `${where}: the page drew a card as well`)
      const list = ui()
      const cap = h.byId(list, 'nativeChrome.capRight') || h.byId(list, 'nativeChrome.capLeft')
      const r = card.rect
      assert.ok(near(r.left, 10 * density, 2) && near(screen.w - r.right, 10 * density, 2), `${where}: sides ${fmt(r)} (10dp each)`)
      assert.ok(near(r.bottom - r.top, 54 * density, 2), `${where}: height ${r.bottom - r.top}px (54dp)`)
      assert.ok(cap, `${where}: capsules missing`)
      // the capsules start 6dp under the status bar, the banner 4dp: it covers their row
      assert.ok(near(r.top, cap.rect.top - 2 * density, 2) && r.bottom >= cap.rect.bottom, `${where}: the banner ${fmt(r)} does not cover the capsule row (${fmt(cap.rect)})`)
      return card
    }
    await closeBanners()
    try {
      await tanguDrawer()
      await look('first level')
      shot('17m-notify-banner')
      const x = h.byId(ui(), 'nativeBanner.close')
      assert.ok(x, 'the banner has no ×')
      h.tapNode(x)
      let gone = false
      for (let i = 0; i < 12 && !gone; i++) { await h.pause(250); gone = !h.byId(ui(), 'nativeBanner.card') }
      assert.ok(gone, 'a touch on the banner\'s × did not close it')
      await toSpace('calendar')
      await look('calendar')
      shot('17n-notify-banner-calendar')
      await closeBanners()
      await openChat('E2E Session One')
      await look('detail page')
      shot('17o-notify-banner-detail')
    } finally { await closeBanners().catch(() => {}) }
  })

  // The phone's input card (2026-10-10): the send key beside the text; below it + / model / microphone. The mode key is
  // gone from the card and the model key has no icon. Sizes are read in the page and turned into dp by a measured
  // factor, the screen's width over the shell's: 1 with src/legacyZoom.ts, 1.15 in an app built without it on this WebView.
  await check('input card: the send key beside the text, + / model / microphone below, no mode key, no icon on the model key', async () => {
    await openChat('E2E Session One')
    const m = await cdp.eval(`(() => {
      const k = innerWidth / document.querySelector('.mb-shell').getBoundingClientRect().width
      const r = (sel) => { const b = document.querySelector(sel)?.getBoundingClientRect(); return b ? { x: b.left * k, y: b.top * k, w: b.width * k, h: b.height * k, right: b.right * k, bottom: b.bottom * k } : null }
      const chip = document.querySelector('.model-pill-btn'); const name = chip.querySelector('.pill-marquee')
      return { k, zoom: getComputedStyle(document.body).zoom, modeKey: !!document.querySelector('.mode-pill-btn'), icon: !!chip.querySelector('svg.lucide-bot'), name: name.textContent, nameCut: name.scrollWidth > name.clientWidth + 1,
        ta: r('.t2c-ta'), send: r('.t2c-field > .t2c-send'), sendInRow: !!document.querySelector('.t2c-row .t2c-send'), row: r('.t2c-row'), add: r('.add-pill-btn'), chip: r('.model-pill-btn'), mic: r('.t2c-mic-control') }
    })()`)
    const d = JSON.stringify(m, (k, v) => (typeof v === 'number' ? Math.round(v * 10) / 10 : v))
    assert.equal(m.zoom, '1.15', `the page is not at the phone's zoom: ${d}`)
    assert.ok(!m.modeKey && !m.icon, `a mode key, or an icon on the model key: ${d}`)
    assert.ok(m.name.includes('E2E Model') && !m.nameCut, `the model's name is not shown in full: ${d}`)
    assert.ok(m.send && !m.sendInRow && m.send.x >= m.ta.right && m.send.bottom <= m.row.y + 0.5 && m.send.w >= 47.5 && m.send.h >= 47.5, `the send key is not beside the text at 48 dp: ${d}`)
    assert.ok(m.add.x < m.chip.x && m.chip.right <= m.mic.x && m.add.w >= 43.5 && m.mic.w >= 43.5 && m.chip.h >= 47.5, `the row below is not + / model / microphone at 44 dp: ${d}`)
    shot('17-input-card-light')
  })

  // B2 (12-18): the first level is model / mode / approval side by side; approval is its own row (two levels at most),
  // the mode page holds the task row (+ nested agent page), the plan / child-session toggles and team mode.
  await check('mode menu: inside the model key\'s menu, approval its own row; approval tier switches through the same setter (model key + session config), nested agent page', async () => {
    await openChat('E2E Session One')
    assert.equal(await cdp.eval(dangerKey), false, 'fixture starts in auto-edit')
    await tapEl("document.querySelector('.model-pill-btn')")
    let list = await waitSheet(true)
    for (const id of ['field:model', 'field:thinking', 'mode', 'approval']) assert.ok(ids(list).includes(id), `missing ${id} in ${ids(list)}`)
    assert.equal(await cdp.eval("!!document.querySelector('.model-pill-btn.is-open') || !!document.querySelector('.cm-advanced-reveal')"), false, 'web model menu opened as well')
    await h.pause(400)
    shot('18-hub-sheet-light')
    await tapId('nativeSheet.item.mode', list)
    const modePage = await h.waitNodes((l) => (h.byId(l, 'nativeSheet.item.plan-mode') ? l : null), { timeout: 5000 })
    assert.ok(modePage.hit, `mode page: ${ids(modePage.nodes)}`)
    await h.pause(400)
    list = ui()
    let got = ids(list)
    for (const id of ['normal-work', 'agent-switch', 'plan-mode']) assert.ok(got.includes(id), `missing ${id} in ${got}`)
    assert.ok(!got.some((id) => id.startsWith('approval')), `approval tiers leaked into the mode page: ${got}`)
    shot('18-mode-sheet-light')
    await tapId('nativeSheet.back', list)
    assert.ok((await h.waitNodes((l) => (h.byId(l, 'nativeSheet.item.approval') ? l : null), { timeout: 3000 })).hit, 'back did not return to the menu')
    await h.pause(400)
    await tapId('nativeSheet.item.approval', ui())
    const approvalPage = await h.waitNodes((l) => (h.byId(l, 'nativeSheet.item.approval:auto-edit') ? l : null), { timeout: 5000 })
    assert.ok(approvalPage.hit, `approval page: ${ids(approvalPage.nodes)}`)
    await h.pause(400)
    list = ui()
    got = ids(list)
    for (const id of ['approval:readonly', 'approval:auto-edit', 'approval:full-auto', 'approval:custom']) assert.ok(got.includes(id), `missing ${id} in ${got}`)
    assert.equal(h.byId(list, 'nativeSheet.item.approval:auto-edit').checked, 'true', 'current tier not checked')
    shot('18-approval-sheet-light')
    const sent = stubLog.length
    await tapId('nativeSheet.item.approval:full-auto', list)
    await waitSheet(false)
    assert.ok(await h.waitPage(cdp, dangerKey, 5000), 'the model key did not turn red for full-auto (.is-danger)')
    const patch = await waitLog(sent, (l) => /^(PATCH|PUT) \S+\/agent\/sessions\/e2e-s1\/config /.test(l))
    assert.ok(patch && JSON.parse(patch.slice(patch.indexOf('{'))).approvalMode === 'full-auto', `config write: ${patch}`)
    assert.equal(configs['e2e-s1'].approvalMode, 'full-auto')
    shot('18b-input-card-full-access')
    list = (await hubPage('approval', sheetItem('approval:full-auto'))).page
    assert.equal(h.byId(list, 'nativeSheet.item.approval:full-auto').checked, 'true', 'sheet does not reflect the new tier')
    await tapId('nativeSheet.back', list)
    assert.ok((await h.waitNodes((l) => (h.byId(l, 'nativeSheet.item.mode') ? l : null), { timeout: 3000 })).hit, 'back did not return to the menu')
    await h.pause(400)
    // nested pages: mode → agents, back to mode, back to the menu, then system back closes it
    await tapId('nativeSheet.item.mode', ui())
    list = (await h.waitNodes((l) => (h.byId(l, 'nativeSheet.item.agent-switch') ? l : null), { timeout: 4000 })).nodes
    await tapId('nativeSheet.item.agent-switch', list)
    const page = await h.waitNodes((l) => (h.byId(l, 'nativeSheet.item.agent:e2e-helper') ? l : null), { timeout: 4000 })
    assert.ok(page.hit, `agent page: ${ids(page.nodes)}`)
    assert.ok(h.byId(page.nodes, 'nativeSheet.item.agent:e2e-agent') && h.byId(page.nodes, 'nativeSheet.back'), 'agent page incomplete')
    shot('19-mode-agents-page')
    await tapId('nativeSheet.back', page.nodes)
    const up = await h.waitNodes((l) => (h.byId(l, 'nativeSheet.item.plan-mode') ? l : null), { timeout: 3000 })
    assert.ok(up.hit, 'back did not return to the mode page')
    await h.pause(400)
    await tapId('nativeSheet.back', ui())
    assert.ok((await h.waitNodes((l) => (h.byId(l, 'nativeSheet.item.field:model') ? l : null), { timeout: 3000 })).hit, 'back did not return to the menu')
    h.key(4)
    await waitSheet(false)
    // restore the fixture tier natively too (exercises the setter once more)
    list = (await hubPage('approval', sheetItem('approval:auto-edit'))).page
    await tapId('nativeSheet.item.approval:auto-edit', list)
    await waitSheet(false)
    assert.ok(await h.waitPage(cdp, `!(${dangerKey})`, 5000), 'tier did not switch back')
  })

  // ── Windows takeover 12-19 (#1451 / #1507): items the B2 check above does not shoot, and the DM topic edits ──
  const hubRoot = async () => { await tapEl("document.querySelector('.model-pill-btn')"); return waitSheet(true) }
  const closeAll = async () => { for (let i = 0; i < 5 && sheetOpen(ui()); i++) { h.key(4); await h.pause(500) } await waitSheet(false) }
  const cfgWrite = async (since, sid) => waitLog(since, (l) => new RegExp(`^(PATCH|PUT) \\S+/agent/sessions/${sid}/config `).test(l))
  const setTheme = async (mode) => { for (const x of sessions) if (configs[x.id]) x.agent_config = { ...configs[x.id] } /* a real list carries the config the PATCH wrote */; await cdp.eval(`localStorage.setItem('forsion_theme_pref', '${mode}'); localStorage.setItem('forsion_theme', '${mode}'); true`); await reload() }

  await check('w1451 approval: custom adds "edit rules"; the picked tier shows on the first level; "Task" leaves the tier alone; full-auto paints the first-level row (light + dark)', async () => {
    await openChat('E2E Session One')
    let list = await hubRoot()
    assert.match(rowLabel(list, 'nativeSheet.item.approval'), /替我批准/, `first level approval: ${rowLabel(list, 'nativeSheet.item.approval')}`)
    shot('w51-1-root-default')
    await tapId('nativeSheet.item.approval', list)
    list = (await h.waitNodes((l) => (sheetItem('approval:custom')(l) ? l : null), { timeout: 5000 })).nodes
    await h.pause(400); list = ui()
    assert.ok(!ids(list).includes('approval-rules'), `"edit rules" before custom: ${ids(list)}`)
    let sent = stubLog.length
    await tapId('nativeSheet.item.approval:custom', list)
    await waitSheet(false)
    assert.ok(await cfgWrite(sent, 'e2e-s1'), 'no config write for custom')
    assert.equal(configs['e2e-s1'].approvalMode, 'custom')
    list = await hubRoot()
    const customLabel = rowLabel(list, 'nativeSheet.item.approval')
    assert.match(customLabel, /自定义/, `first level after custom: ${customLabel}`)
    shot('w51-3-root-custom')
    await tapId('nativeSheet.item.approval', list)
    list = (await h.waitNodes((l) => (sheetItem('approval-rules')(l) ? l : null), { timeout: 5000 })).nodes
    assert.ok(h.byId(list, 'nativeSheet.item.approval-rules'), `no "edit rules" after custom: ${ids(list)}`)
    await h.pause(400); list = ui()
    assert.match(rowLabel(list, 'nativeSheet.item.approval-rules'), /编辑规则/, rowLabel(list, 'nativeSheet.item.approval-rules'))
    assert.equal(h.byId(list, 'nativeSheet.item.approval:custom').checked, 'true', 'custom not checked')
    shot('w51-3-approval-custom-rules')
    await closeAll()
    // "Task" on the mode page does not touch the tier
    list = (await hubPage('mode', sheetItem('normal-work'))).page
    sent = stubLog.length
    await tapId('nativeSheet.item.normal-work', list)
    await h.pause(1500)
    if (sheetOpen(ui())) await closeAll()
    const writes = stubLog.slice(sent).filter((l) => /\/agent\/sessions\/e2e-s1\/config /.test(l))
    assert.ok(!writes.some((l) => /approvalMode/.test(l)), `"Task" wrote the tier: ${writes.join(' | ')}`)
    assert.equal(configs['e2e-s1'].approvalMode, 'custom', 'tier changed after "Task"')
    console.log(`  "Task" config writes: ${writes.length ? writes.join(' | ') : 'none'}`)
    // full-auto: first-level row
    list = (await hubPage('approval', sheetItem('approval:full-auto'))).page
    await tapId('nativeSheet.item.approval:full-auto', list)
    await waitSheet(false)
    assert.ok(await h.waitPage(cdp, dangerKey, 5000), 'model key not red for full-auto')
    shot('w51-4-card-full-auto-light')
    list = await hubRoot()
    assert.match(rowLabel(list, 'nativeSheet.item.approval'), /完全放行/, `first level after full-auto: ${rowLabel(list, 'nativeSheet.item.approval')}`)
    shot('w51-4-root-full-auto-light')
    await closeAll()
    await setTheme('dark')
    try {
      await openChat('E2E Session One')
      assert.ok(await h.waitPage(cdp, dangerKey, 5000), 'model key not red for full-auto (dark)')
      shot('w51-4-card-full-auto-dark')
      list = await hubRoot()
      assert.match(rowLabel(list, 'nativeSheet.item.approval'), /完全放行/)
      shot('w51-4-root-full-auto-dark')
      await closeAll()
    } finally { await setTheme('light') }
    await openChat('E2E Session One')
    list = (await hubPage('approval', sheetItem('approval:auto-edit'))).page
    await tapId('nativeSheet.item.approval:auto-edit', list)
    await waitSheet(false)
    assert.ok(await h.waitPage(cdp, `!(${dangerKey})`, 5000), 'tier did not switch back')
    for (const x of sessions) if (configs[x.id]) x.agent_config = { ...configs[x.id] }
  })

  await check('w1451 plan mode: the input card while planning, and the first level reads "Task · Plan"', async () => {
    await openChat('E2E Session One')
    let list = (await hubPage('mode', sheetItem('plan-mode'))).page
    let sent = stubLog.length
    await tapId('nativeSheet.item.plan-mode', list)
    await h.pause(800)
    if (sheetOpen(ui())) await closeAll()
    assert.ok(await h.waitPage(cdp, "document.querySelector('.model-pill-wrap').classList.contains('is-plan') || !!document.querySelector('.model-pill-btn .t2c-plan-dot, .t2c-plan-dot')", 5000), `no plan marking on the card (writes: ${stubLog.slice(sent).join(' | ')})`)
    shot('w51-5-card-plan')
    list = await hubRoot()
    const modeLabel = rowLabel(list, 'nativeSheet.item.mode')
    console.log(`  first-level mode row while planning: ${modeLabel}`)
    assert.match(modeLabel, /任务\s*·\s*计划/, `mode row: ${modeLabel}`)
    shot('w51-5-root-plan')
    await closeAll()
    list = (await hubPage('mode', sheetItem('plan-mode'))).page
    await tapId('nativeSheet.item.plan-mode', list)
    await h.pause(800)
    if (sheetOpen(ui())) await closeAll()
    assert.ok(await h.waitPage(cdp, "!document.querySelector('.t2c-plan-dot')", 5000), 'plan mode did not switch off')
  })

  await check('w1451 sandbox session: no approval row on the first level', async () => {
    const s2 = sessions.find((x) => x.id === 'e2e-s2')
    s2.agent_config = { ...s2.agent_config, execMode: 'sandbox' }; configs['e2e-s2'] = { ...configs['e2e-s2'], execMode: 'sandbox' }
    try {
      await reload()
      await openChat('E2E Session Two')
      const list = await hubRoot()
      const got = ids(list)
      console.log(`  sandbox first level: ${got}`)
      assert.ok(!got.includes('approval'), `approval row on a sandbox session: ${got}`)
      assert.ok(got.includes('field:model'), `no model row: ${got}`)
      shot('w51-7-root-sandbox')
      await closeAll()
    } finally {
      s2.agent_config = { ...s2.agent_config, execMode: 'host' }; configs['e2e-s2'] = { ...configs['e2e-s2'], execMode: 'host' }
      await reload()
    }
  })

  await check('w1451 fallback: the hub cannot present → the mode key is back, its web menu has the approval row', async () => {
    await openChat('E2E Session One')
    await cdp.eval(`(() => { const cap = window.Capacitor, real = cap.nativePromise
      window.__e2eSheetBack = () => { cap.nativePromise = real; delete window.__e2eSheetBack }
      cap.nativePromise = (plugin, method, options) => (plugin === 'NativeSheet' && method === 'present' ? Promise.reject(new Error('e2e: cannot present')) : real.call(cap, plugin, method, options))
      return true })()`)
    try {
      await tapEl("document.querySelector('.model-pill-btn')")
      assert.ok(await h.waitPage(cdp, "!!document.querySelector('.mode-pill-btn')", 6000), 'the mode key did not come back after the hub failed')
      assert.ok(!sheetOpen(ui()), 'a native sheet opened although the host refused')
      shot('w51-f-card-mode-key-back')
      // whatever web menu the model key opened: close it before the mode key
      await cdp.eval("(document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), true)")
      await h.pause(500)
      const before = await cdp.eval("document.querySelectorAll('[role=menu], [role=dialog], .ctx-menu, .mb-sheet').length")
      await tapEl("document.querySelector('.mode-pill-btn')")
      await h.pause(1200)
      const menu = await cdp.eval(`(() => { const els = [...document.querySelectorAll('.composer-menu--mode, [role=menu], .ctx-menu, .mb-sheet')].filter((e) => e.getBoundingClientRect().height > 0)
        return els.map((e) => ({ cls: String(e.className).slice(0, 80), text: e.innerText.replace(/\\s+/g, ' ').slice(0, 300) })) })()`)
      console.log(`  web menus after the mode key (before: ${before}): ${JSON.stringify(menu)}`)
      assert.ok(menu.length, 'no web menu opened from the mode key')
      assert.ok(menu.some((x) => /审批/.test(x.text)), `no approval row in the web menu: ${JSON.stringify(menu)}`)
      assert.ok(!sheetOpen(ui()), 'native sheet opened')
      shot('w51-f-web-mode-menu')
    } finally {
      await cdp.eval('(window.__e2eSheetBack?.(), true)')
      await reload()
    }
  })

  const topicBtns = "[...document.querySelectorAll('.t2-chat-view[data-dm] .t2-dm-time-topic')]"
  const topicTexts = () => cdp.eval(`${topicBtns}.map((e) => e.textContent)`)
  const topicBtn = (name) => `${topicBtns}.find((e) => e.textContent === ${JSON.stringify(name)})`
  const topicPop = "!!document.querySelector('.t2-dm-topic-edit')"
  const waitTopics = async (want) => {
    const ok = await h.waitPage(cdp, `JSON.stringify(${topicBtns}.map((e) => e.textContent)) === ${JSON.stringify(JSON.stringify(want))}`, 8000)
    assert.ok(ok, `time-row topics ${JSON.stringify(await topicTexts())}, want ${JSON.stringify(want)}`)
  }
  await check('w1507 DM topic: native menu (rename / move / new), rename prompt carries the name, moves rename the rows, cancel does nothing, a double tap opens one sheet', async () => {
    dm.on = true; dmT.on = true; dmTagsReset()
    sessions.push(dmSolo, dmTopic)
    configs[dmSolo.id] = { ...dmSolo.agent_config }; configs[dmTopic.id] = { ...dmTopic.agent_config }
    try {
      await reload()
      await tanguDrawer()
      const agentRow = "[...document.querySelectorAll('.mb-drawer--left .t2s-srow')].find((e) => e.querySelector('.t2s-srow-title')?.textContent === 'E2E Agent')"
      assert.ok(await h.waitPage(cdp, `!!${agentRow}`, 8000), 'no E2E Agent row in the list')
      await tapEl(agentRow)
      assert.ok(await h.waitPage(cdp, "!!document.querySelector('.t2-chat-view[data-dm] #tocmsg-e2e-t6')", 10000), `the direct chat did not open (requests: ${stubLog.slice(-6).join(' | ')})`)
      await waitTopics(['Receipts', 'Trip plan', 'Gift ideas'])
      await cdp.eval(`(${topicBtn('Receipts')}.scrollIntoView({ block: 'center' }), true)`); await h.pause(500)
      shot('w07-0-dm-time-rows')
      // 1) menu
      await tapEl(topicBtn('Trip plan'))
      let list = await waitSheet(true)
      const menuIds = ids(list)
      console.log(`  topic menu: title "${textOf(list, 'nativeSheet.title')}", rows ${menuIds}`)
      assert.deepEqual(menuIds, ['rename', 'move:Receipts', 'move:Gift ideas', 'new'], `menu rows ${menuIds}`)
      assert.equal(await cdp.eval(topicPop), false, 'the web popover rendered as well')
      shot('w07-1-topic-menu')
      // 2) rename: the prompt carries the name; save renames the row
      let sent = stubLog.length
      await tapId('nativeSheet.item.rename', list)
      list = await h.waitNodes((l) => (h.byId(l, 'nativeSheet.prompt.field') ? l : null), { timeout: 8000 })
      assert.ok(list.hit, `no rename prompt: ${ids(list.nodes)}`)
      await h.pause(500)
      assert.equal(textOf(ui(), 'nativeSheet.prompt.field'), 'Trip plan', 'the prompt does not carry the old name')
      shot('w07-2-rename-prompt')
      retype('Kyoto trip')
      await h.pause(300)
      await tapId('nativeSheet.prompt.ok')
      await waitSheet(false)
      const rn = await waitLog(sent, (l) => /^POST \S+\/dm-topics\/rename /.test(l))
      assert.ok(rn && JSON.parse(rn.slice(rn.indexOf('{'))).to === 'Kyoto trip' && JSON.parse(rn.slice(rn.indexOf('{'))).from === 'Trip plan', `rename request: ${rn}`)
      await waitTopics(['Receipts', 'Kyoto trip', 'Gift ideas'])
      shot('w07-2-renamed')
      // 3) cancel in the prompt: nothing sent, nothing changed; back on the menu: same
      sent = stubLog.length
      await tapEl(topicBtn('Kyoto trip'))
      list = await waitSheet(true)
      await tapId('nativeSheet.item.rename', list)
      assert.ok((await h.waitNodes((l) => (h.byId(l, 'nativeSheet.prompt.field') ? l : null), { timeout: 8000 })).hit, 'no prompt (cancel pass)')
      await h.pause(500)
      retype('Should not stick')
      await h.pause(300)
      shot('w07-3-cancel-prompt-typed')
      await tapId('nativeSheet.prompt.cancel')
      await waitSheet(false)
      await h.pause(1200)
      assert.ok(!stubLog.slice(sent).some((l) => /^POST \S+\/dm-topics/.test(l)), `cancel sent: ${stubLog.slice(sent).filter((l) => /dm-topics/.test(l))}`)
      await waitTopics(['Receipts', 'Kyoto trip', 'Gift ideas'])
      await tapEl(topicBtn('Kyoto trip'))
      await waitSheet(true)
      h.key(4)
      await waitSheet(false)
      await h.pause(800)
      assert.ok(!stubLog.slice(sent).some((l) => /^POST \S+\/dm-topics/.test(l)), 'back on the menu sent something')
      assert.equal(await cdp.eval(topicPop), false, 'the web popover opened after cancel')
      // 4) move to another topic
      sent = stubLog.length
      await tapEl(topicBtn('Gift ideas'))
      list = await waitSheet(true)
      await tapId('nativeSheet.item.move:Receipts', list)
      await waitSheet(false)
      const mv = await waitLog(sent, (l) => /^POST \S+\/dm-topics\/move /.test(l))
      const mvb = mv && JSON.parse(mv.slice(mv.indexOf('{')))
      assert.ok(mvb && mvb.to === 'Receipts' && JSON.stringify(mvb.messageIds) === JSON.stringify(['e2e-t5', 'e2e-t6']), `move request: ${mv}`)
      await waitTopics(['Receipts', 'Kyoto trip', 'Receipts'])
      shot('w07-4-moved-to-receipts')
      // 5) move to a new topic
      sent = stubLog.length
      await tapEl(topicBtn('Kyoto trip'))
      list = await waitSheet(true)
      await tapId('nativeSheet.item.new', list)
      list = await h.waitNodes((l) => (h.byId(l, 'nativeSheet.prompt.field') ? l : null), { timeout: 8000 })
      assert.ok(list.hit, 'no new-topic prompt')
      await h.pause(500)
      console.log(`  new-topic prompt field: "${textOf(ui(), 'nativeSheet.prompt.field')}" title "${textOf(ui(), 'nativeSheet.title')}"`)
      shot('w07-5-new-topic-prompt')
      retype('Travel')
      await h.pause(300)
      await tapId('nativeSheet.prompt.ok')
      await waitSheet(false)
      const nw = await waitLog(sent, (l) => /^POST \S+\/dm-topics\/move /.test(l))
      const nwb = nw && JSON.parse(nw.slice(nw.indexOf('{')))
      assert.ok(nwb && nwb.to === 'Travel' && JSON.stringify(nwb.messageIds) === JSON.stringify(['e2e-t3', 'e2e-t4']), `new-topic move: ${nw}`)
      await waitTopics(['Receipts', 'Travel', 'Receipts'])
      shot('w07-5-moved-to-new')
      // 6) double tap: one sheet, and the flow still finishes
      for (let round = 1; round <= 3; round++) {
        sent = stubLog.length
        const p = await elPoint(topicBtn('Travel'))
        h.adb('shell', `input tap ${p.x} ${p.y}; input tap ${p.x} ${p.y}`)
        list = await waitSheet(true)
        await h.pause(800)
        list = ui()
        const sheets = list.filter((n) => n['resource-id'] === 'nativeSheet.sheet').length
        assert.equal(sheets, 1, `round ${round}: ${sheets} sheets`)
        assert.deepEqual(ids(list), ['rename', 'move:Receipts', 'new'], `round ${round}: menu rows ${ids(list)}`)
        if (round === 1) shot('w07-6-double-tap-menu')
        await tapId('nativeSheet.item.rename', list)
        assert.ok((await h.waitNodes((l) => (h.byId(l, 'nativeSheet.prompt.field') ? l : null), { timeout: 8000 })).hit, `round ${round}: no prompt after the double tap`)
        await h.pause(500)
        assert.equal(textOf(ui(), 'nativeSheet.prompt.field'), 'Travel')
        await tapId('nativeSheet.prompt.cancel')
        await waitSheet(false)
        await h.pause(800)
        assert.equal(await cdp.eval(topicPop), false, `round ${round}: the web popover opened behind`)
        assert.ok(!stubLog.slice(sent).some((l) => /^POST \S+\/dm-topics/.test(l)), `round ${round}: something sent`)
      }
      // and after the double taps a rename still goes through
      sent = stubLog.length
      await tapEl(topicBtn('Travel'))
      list = await waitSheet(true)
      await tapId('nativeSheet.item.rename', list)
      assert.ok((await h.waitNodes((l) => (h.byId(l, 'nativeSheet.prompt.field') ? l : null), { timeout: 8000 })).hit)
      await h.pause(500)
      retype('Kyoto')
      await tapId('nativeSheet.prompt.ok')
      await waitSheet(false)
      assert.ok(await waitLog(sent, (l) => /^POST \S+\/dm-topics\/rename /.test(l)), 'rename after the double taps not sent')
      await waitTopics(['Receipts', 'Kyoto', 'Receipts'])
      shot('w07-7-final')
    } finally {
      dm.on = false; dmT.on = false
      for (const id of [dmSolo.id, dmTopic.id]) { const i = sessions.findIndex((x) => x.id === id); if (i >= 0) sessions.splice(i, 1); delete configs[id] }
      await reload()
    }
  })


  // ── Windows #1447: layers block handshake and render in the app's own WebView ──
  await check('w1447 handshake: a send carries client_capabilities ending in intelligent-ui-layers.v1, at most 24', async () => {
    await openChat('E2E Session One')
    const sent = stubLog.length
    await tapEl("document.querySelector('.t2c-ta')")
    await h.pause(800)
    h.adb('shell', 'input', 'text', 'layers%shandshake')
    await h.pause(600)
    await tapEl("document.querySelector('.t2c-send')")
    const run = await waitLog(sent, (l) => /^POST \S+\/agent\/runs /.test(l), 10000)
    if (imeShown()) { h.key(4); await h.pause(600) }
    assert.ok(run, `no POST …/agent/runs (requests: ${stubLog.slice(sent).map((l) => l.slice(0, 80)).join(' | ')})`)
    const body = JSON.parse(run.slice(run.indexOf('{')))
    const caps = body.client_capabilities
    fs.writeFileSync(path.join(OUT, 'w1447-client-capabilities.json'), JSON.stringify({ caps, keys: Object.keys(body) }, null, 2))
    console.log(`  client_capabilities (${caps && caps.length}): ${JSON.stringify(caps)}`)
    assert.ok(Array.isArray(caps), 'no client_capabilities array')
    assert.equal(caps[caps.length - 1], 'intelligent-ui-layers.v1', 'last capability')
    assert.ok(caps.length <= 24, `${caps.length} capabilities`)
    assert.equal(caps.filter((c) => c === 'intelligent-ui-layers.v1').length, 1, 'layers capability listed twice')
  })

  const layersProbe = `(() => {
    const root = document.querySelector('.mb-main .iui-layers'); if (!root) return null
    const cs = (e) => getComputedStyle(e), R = (e) => e.getBoundingClientRect()
    const cols = [...root.querySelectorAll('.iui-ly-col')]
    const grid = root.querySelector('.iui-ly-cols')
    const signal = cs(document.documentElement).getPropertyValue('--signal').trim()
    const probe = document.createElement('span'); probe.style.color = 'var(--signal)'; document.body.appendChild(probe); const signalRgb = cs(probe).color; probe.remove()
    const borders = [...root.querySelectorAll('.iui-ly-col, .iui-ly-box, .iui-ly-item, .iui-layers, .iui-ly-cols')].map((e) => ['Top', 'Right', 'Bottom', 'Left'].map((s) => parseFloat(cs(e)['border' + s + 'Width']) || 0).reduce((a, b) => a + b, 0) + (cs(e).outlineStyle !== 'none' ? parseFloat(cs(e).outlineWidth) || 0 : 0) + (cs(e).boxShadow !== 'none' ? 1 : 0))
    const notes = cols.map((c) => { const n = c.querySelector(':scope > .iui-ly-notes'); if (!n) return null; const cr = R(c), nr = R(n); return { gapToBottom: Math.round((cr.bottom - nr.bottom) * 10) / 10, padBottom: parseFloat(cs(c).paddingBottom), last: c.lastElementChild === n } })
    const badges = [...root.querySelectorAll('.iui-ly-badge')].map((b) => ({ text: b.textContent, color: cs(b).color }))
    const links = []
    for (const l of root.querySelectorAll('.iui-ly-link')) {
      const prev = l.previousElementSibling, next = l.nextElementSibling
      const centers = (el) => el ? [...(el.matches('.iui-ly-row') ? el.querySelectorAll(':scope > .iui-ly-box') : [el.matches('.iui-ly-box') ? el : el.querySelector('.iui-ly-box') || el])].map((b) => { const r = R(b); return r.left + r.width / 2 }) : []
      const pc = centers(prev), nc = centers(next)
      for (const i of l.querySelectorAll(':scope > i')) { const r = R(i), x = r.left + r.width / 2
        const dp = Math.min(...pc.map((c) => Math.abs(c - x))), dn = Math.min(...nc.map((c) => Math.abs(c - x)))
        links.push({ x: Math.round(x * 10) / 10, toPrev: Math.round(dp * 10) / 10, toNext: Math.round(dn * 10) / 10 }) }
    }
    const overflow = [...root.querySelectorAll('.iui-ly-label, .iui-ly-detail, .iui-ly-item, .iui-ly-head, .iui-ly-notes li, .iui-ly-title')].filter((e) => {
      const r = R(e), col = e.closest('.iui-ly-col') || root, cr = R(col)
      return e.scrollWidth > e.clientWidth + 1 || r.right > cr.right + 0.5 || r.left < cr.left - 0.5 }).map((e) => e.className + ':' + e.textContent.slice(0, 30))
    const rootR = R(root), card = root.closest('.intelligent-ui')
    return { mode: document.documentElement.dataset.mode, tracks: cs(grid).gridTemplateColumns, cols: cols.length, colLefts: cols.map((c) => Math.round(R(c).left)), cardWidth: card ? Math.round(R(card).width) : null,
      rootScroll: root.scrollWidth - root.clientWidth, borders: borders.filter((b) => b > 0).length, notes, badges, signal, signalRgb, links, overflow, rootW: Math.round(rootR.width) }
  })()`
  await check('w1447 render: the gallery layers document in the real app chat (single column, notes at the column foot, no strokes, badge --signal, links on box centres, nothing overflows) light + dark', async () => {
    layersChat = true
    try {
      for (const mode of ['light', 'dark']) {
        await cdp.eval(`localStorage.setItem('forsion_theme_pref', '${mode}'); localStorage.setItem('forsion_theme', '${mode}'); true`)
        await reload()
        await openChat('E2E Session Two')
        assert.ok(await h.waitPage(cdp, "!!document.querySelector('.mb-main .iui-layers .iui-ly-col')", 12000), `no layers block rendered (iui: ${await cdp.eval("document.querySelector('.mb-main .t2-asst-col')?.innerText.slice(0, 200) || 'no reply'")})`)
        await h.pause(1200)
        const m = await cdp.eval(layersProbe)
        fs.writeFileSync(path.join(OUT, `w1447-probe-${mode}.json`), JSON.stringify(m, null, 2))
        console.log(`  ${mode}: ${JSON.stringify(m)}`)
        // shots: scroll the block through the viewport
        const n = await cdp.eval("document.querySelectorAll('.mb-main .iui-layers .iui-ly-col').length")
        await cdp.eval("(document.querySelector('.mb-main .iui-layers').scrollIntoView({ block: 'start' }), true)"); await h.pause(700)
        shot(`w1447-${mode}-0`)
        for (let i = 1; i < n; i++) { await cdp.eval(`(document.querySelectorAll('.mb-main .iui-layers .iui-ly-col')[${i}].scrollIntoView({ block: 'start' }), true)`); await h.pause(600); shot(`w1447-${mode}-${i}`) }
        assert.equal(m.mode, mode)
        assert.ok(m.tracks.trim().split(/\s+/).length === 1, `not a single column: ${m.tracks}`)
        assert.ok(new Set(m.colLefts).size === 1, `columns side by side: ${m.colLefts}`)
        assert.equal(m.borders, 0, 'strokes on the block')
        assert.equal(m.rootScroll, 0, 'the block scrolls sideways')
        for (const [i, x] of m.notes.entries()) if (x) assert.ok(x.last && Math.abs(x.gapToBottom - x.padBottom) <= 1.5, `notes of column ${i} not at its foot: ${JSON.stringify(x)}`)
        assert.ok(m.badges.length, 'no badge in the gallery document')
        for (const b of m.badges) assert.equal(b.color, m.signalRgb, `badge "${b.text}" is ${b.color}, --signal is ${m.signalRgb}`)
        for (const l of m.links) assert.ok(Math.min(l.toPrev, l.toNext) <= 1, `link off a box centre: ${JSON.stringify(l)}`)
        assert.deepEqual(m.overflow, [], 'text overflows')
      }
    } finally {
      layersChat = false
      await cdp.eval("localStorage.setItem('forsion_theme_pref', 'light'); localStorage.setItem('forsion_theme', 'light'); true")
      await reload()
    }
  })


  // A user message has no inline buttons under the native host (2026-10-05): a long-press on the bubble opens the same
  // three actions natively. Rewind is therefore two sheets in a row — the message menu, then the rewind choices.
  const bubble = "document.querySelector('.t2-userwrap .t2-user')"
  /** Long-press the fixture user message (a real finger: the WebView turns it into `contextmenu`); the menu's nodes. */
  async function bubbleMenu() {
    const p = await elPoint(bubble)
    await h.holdAt(p.x, p.y, 900)
    return waitSheet(true, 8000)
  }
  async function pickRewind() { await tapId('nativeSheet.item.2', await bubbleMenu()) }
  /** The second sheet opens right behind the first: wait for one of its own rows, not for "a sheet". */
  const rewindSheet = async (timeout = 8000) => (await h.waitNodes((l) => (h.byId(l, 'nativeSheet.item.conversation') ? l : null), { timeout })).hit

  await check('user message: no inline buttons — a long-press opens copy / edit / rewind natively and edit runs; the last reply keeps its row with a taller touch area', async () => {
    await openChat('E2E Session One')
    assert.ok(await h.waitPage(cdp, `!!${bubble}`, 4000), 'fixture user message missing')
    // the row of buttons stays under the last reply only (earlier replies show theirs on a tap), so that is the one probed
    const css = await cdp.eval(`(() => { const u = [...document.querySelectorAll('.t2-userwrap .t2-actions .t2-iconbtn')], a = [...document.querySelectorAll('.t2-asst')].pop().querySelector('.t2-actions .t2-iconbtn')
      const r = a.getBoundingClientRect(); let z = 1; for (let e = a; e; e = e.parentElement) z *= parseFloat(getComputedStyle(e).zoom) || 1
      const k = 'currentCSSZoom' in Element.prototype ? 1 : z
      const hit = (dy) => document.elementFromPoint((r.left + r.width / 2) * k, r.top * k + dy * z) === a
      // out of sight, not out of the tree: a screen reader still reaches them (and each keeps its name)
      const size = (e) => Math.max(e.offsetWidth, e.offsetHeight)
      return { user: u.map(size), named: u.every((e) => e.title && getComputedStyle(e).display !== 'none'), asst: getComputedStyle(a).display, above: hit(-6), far: hit(-14) } })()`)
    assert.ok(css.user.length >= 2 && css.user.every((d) => d <= 1), `inline buttons still visible under the user message: ${css.user}`)
    assert.ok(css.named, 'the hidden buttons left the accessibility tree (display:none) or lost their names')
    assert.notEqual(css.asst, 'none', 'the last reply lost its action row')
    assert.ok(css.above, 'the reply button does not take a touch 6px above its edge')
    assert.ok(!css.far, 'control: 14px above the reply button still hits it (the probe proves nothing)')
    const felt = hapticLog()
    const list = await bubbleMenu()
    // The WebView vibrates by itself when the page takes a long-press. A second one from the page cut it short 1–2 ms in.
    if (felt) assert.deepEqual(hapticsSince(felt), [0], 'one LONG_PRESS per long-press')
    assert.deepEqual(ids(list), ['0', '1', '2'])
    assert.deepEqual(['0', '1', '2'].map((i) => rowLabel(list, `nativeSheet.item.${i}`)), ['复制', '编辑', '回退到这条消息'])
    assert.equal(textOf(list, 'nativeSheet.title'), 'Hello fixture')
    assert.equal(await cdp.eval('String(getSelection())'), '', 'the long-press selected text')
    assert.equal(await cdp.eval("!!document.querySelector('.ctx-menu')"), false, 'a web menu rendered as well')
    shot('20a-message-menu')
    await tapId('nativeSheet.item.1', list)
    await waitSheet(false)
    assert.ok(await h.waitPage(cdp, "document.querySelector('.t2-edit-ta')?.value === 'Hello fixture'", 5000), 'Edit did not open the edit box')
    await cdp.eval("(document.activeElement?.blur(), document.querySelector('.t2-edit .t2-btn.ghost').click(), true)")
    assert.ok(await h.waitPage(cdp, `!document.querySelector('.t2-edit') && !!${bubble}`, 5000), 'cancel did not bring the message back')
    await h.pause(1200) // the keyboard the edit box raised leaves
    // The menu belongs to its message: the session changes underneath (no key press) → the sheet leaves by itself,
    // so Edit / Rewind can never run against a session the user is no longer in.
    await bubbleMenu()
    await cdp.eval(`(${rowExpr('Two')}.click(), true)`)
    await waitSheet(false, 6000)
    assert.ok(await h.waitPage(cdp, `!${bubble}`, 5000), 'did not switch to the other session')
    await h.pause(600)
    assert.ok(resumed(), 'left the app')
  })

  // 2026-11-19 (messageQuiet.ts / messageTap.ts, chat2.css "手机:对话页少写几样"): a one-agent conversation writes no
  // names over its replies and none over the user's; a time only where ≥ 5 minutes passed; the row of buttons stays under
  // the last finished reply only — an earlier one shows its row when its text is tapped, and a second tap folds it back.
  // A folded row is clipped to 1×1 (not display:none: a screen reader still reaches it), so it is judged by what is visible.
  await check('user message: the chat page is quiet — no names in a one-agent chat, a time only after a pause, the button row under the last reply only; a tap on an earlier reply shows its row, a second tap folds it', async () => {
    quietChat = true
    try {
      await reload() // Session Two's messages are read again, now the quiet fixture
      await openChat('Two')
      const replies = "[...document.querySelectorAll('.mb-main .t2-asst')]"
      assert.ok(await h.waitPage(cdp, `${replies}.length === 2`, 8000), `the quiet fixture did not load (${await cdp.eval(`${replies}.length`)} replies)`)
      const first = `${replies}[0]`, last = `${replies}[1]`
      /** What of a reply's button row is visible: its rectangle clipped by every ancestor that clips (device px area). */
      const rowSeen = (msg) => cdp.eval(`(() => { const m = ${msg}, row = m && m.querySelector(':scope > .t2-asst-col > .t2-actions'); if (!row) return null
        let r = row.getBoundingClientRect(), box = { l: r.left, t: r.top, r: r.right, b: r.bottom }
        for (let e = row; e; e = e.parentElement) { const cs = getComputedStyle(e); const b = e.getBoundingClientRect()
          if (cs.clipPath && cs.clipPath !== 'none' && /inset\\(50%/.test(cs.clipPath)) return { area: 0, quiet: m.dataset.quiet, tapped: m.hasAttribute('data-tapped') }
          if (e !== row && /hidden|clip|auto|scroll/.test(cs.overflow)) box = { l: Math.max(box.l, b.left), t: Math.max(box.t, b.top), r: Math.min(box.r, b.right), b: Math.min(box.b, b.bottom) } }
        box = { l: Math.max(box.l, 0), t: Math.max(box.t, 0), r: Math.min(box.r, innerWidth), b: Math.min(box.b, innerHeight) }
        const btn = row.querySelector('.t2-iconbtn'), bb = btn && btn.getBoundingClientRect()
        let z = 1; if (!('currentCSSZoom' in Element.prototype)) for (let e = btn; e; e = e.parentElement) z *= parseFloat(getComputedStyle(e).zoom) || 1
        const hit = bb ? document.elementFromPoint((bb.left + bb.width / 2) * z, (bb.top + bb.height / 2) * z) : null
        return { area: Math.max(0, box.r - box.l) * Math.max(0, box.b - box.t), w: r.width, h: r.height, hit: !!hit && !!btn && btn.contains(hit), quiet: m.dataset.quiet, tapped: m.hasAttribute('data-tapped') } })()`)
      // bring the last reply on screen (the stream ends with it)
      await cdp.eval(`(${last}.scrollIntoView({ block: 'end' }), true)`); await h.pause(500)
      shot('21-chat-quiet-light')
      /** On screen for a person: laid out, not display:none / hidden, and no ancestor (nor itself) clipped to nothing (the 1×1 fold). */
      const seen = "((e) => { const r = e.getBoundingClientRect(); if (r.width <= 1 || r.height <= 1) return false; for (let a = e; a; a = a.parentElement) { const cs = getComputedStyle(a); if (cs.display === 'none' || cs.visibility === 'hidden' || /inset\\(50%/.test(cs.clipPath) || (a !== e && /hidden|clip/.test(cs.overflow) && (a.getBoundingClientRect().width <= 1 || a.getBoundingClientRect().height <= 1))) return false } return true })"
      const names = await cdp.eval(`[...document.querySelectorAll('.mb-main .t2-asst .t2-name, .mb-main .t2-username')].filter(${seen}).map((e) => e.textContent.trim())`)
      assert.deepEqual(names, [], 'names written in a one-agent conversation')
      const times = await cdp.eval(`[...document.querySelectorAll('.mb-main .t2-msgtime')].filter(${seen}).map((e) => (e.closest('.t2-asst, .t2-userwrap')?.dataset.quiet ?? '?') + ':' + e.textContent.trim())`)
      console.log(`  times on screen: ${JSON.stringify(times)}`)
      // a time where a pause came before (the first message) — and on the last reply, whose whole row stays and the time is
      // in that row (2026-11-19 build: chat2.css folds the row of a reply that is not the last; the last one's keeps its time)
      const stray = times.filter((t) => !/^[^:]*\bgap\b/.test(t) && !/^[^:]*\blast\b/.test(t))
      assert.deepEqual(stray, [], `a time on a message with no pause before it: ${JSON.stringify(times)}`)
      assert.ok(times.some((t) => /^[^:]*\bgap\b/.test(t)), `control: the first message shows no time (${JSON.stringify(times)})`)
      let a = await rowSeen(last), b = await rowSeen(first)
      assert.ok(a && a.area > 100 && a.hit, `the last reply's button row is not on screen (${JSON.stringify(a)})`)
      assert.ok(b && b.area === 0 || b && b.area <= 1, `the earlier reply's button row is on screen (${JSON.stringify(b)})`)
      assert.ok(/last/.test(a.quiet) && !/last/.test(b.quiet || ''), `the marks: last ${a.quiet}, earlier ${b.quiet}`)
      await cdp.eval(`(${last}.scrollIntoView({ block: 'end' }), true)`); await h.pause(400)
      // a real tap on the earlier reply's text shows its row; a second tap folds it again
      const text = `${first}.querySelector('.t2-content p, .t2-content')`
      await tapEl(text)
      assert.ok(await h.waitPage(cdp, `${first}.hasAttribute('data-tapped')`, 3000), 'a tap on the earlier reply did not mark it')
      await h.pause(300)
      b = await rowSeen(first)
      assert.ok(b && b.area > 100 && b.hit, `the tapped reply's button row did not show (${JSON.stringify(b)})`)
      shot('21b-chat-quiet-tapped')
      await tapEl(text)
      assert.ok(await h.waitPage(cdp, `!${first}.hasAttribute('data-tapped')`, 3000), 'a second tap did not fold it')
      await h.pause(300)
      b = await rowSeen(first)
      assert.ok(b && b.area <= 1, `the row stayed after the second tap (${JSON.stringify(b)})`)
      a = await rowSeen(last)
      assert.ok(a && a.area > 100, `the last reply lost its row (${JSON.stringify(a)})`)
      // dark: the same page
      await cdp.eval("localStorage.setItem('forsion_theme_pref', 'dark'); localStorage.setItem('forsion_theme', 'dark'); true")
      await reload()
      await openChat('Two')
      assert.ok(await h.waitPage(cdp, `${replies}.length === 2`, 8000), 'the quiet fixture did not load (dark)')
      await cdp.eval(`(${last}.scrollIntoView({ block: 'end' }), true)`); await h.pause(600)
      shot('21c-chat-quiet-dark')
    } finally {
      quietChat = false
      await cdp.eval("localStorage.setItem('forsion_theme_pref', 'light'); localStorage.setItem('forsion_theme', 'light'); true")
      await reload()
    }
  })


  await check('rewind menu: native sheet with the note as footer; cancel changes nothing', async () => {
    const btn = `document.querySelector('[data-act="rewind"]')` // still in the DOM (hidden under the native host): tells the fixture message is up
    if (!(await cdp.eval(`!!${btn}`))) await openChat('E2E Session One')
    assert.ok(await h.waitPage(cdp, `!!${btn}`, 4000), 'the fixture user message offers no rewind')
    const sent = stubLog.length
    await pickRewind()
    const list = await rewindSheet()
    assert.ok(list, 'the rewind sheet did not open after the message menu')
    const got = ids(list)
    assert.ok(got.includes('conversation'), `rewind items: ${got}`)
    assert.ok(h.byId(list, 'nativeSheet.footer')?.text, 'footer note missing')
    shot('20-rewind-sheet')
    h.key(4)
    await waitSheet(false)
    await h.pause(500)
    assert.ok(!stubLog.slice(sent).some((l) => /^(POST|PATCH|DELETE|PUT) /.test(l) && /rewind|truncate|messages/.test(l)), 'cancel wrote something')
  })

  await check('rewind: leaving the session withdraws the request — a pending stat never opens a sheet, an open sheet is dismissed, nothing is written', async () => {
    const btn = `document.querySelector('[data-act="rewind"]')`
    const wrote = (since) => stubLog.slice(since).filter((l) => /^(POST|PATCH|DELETE|PUT) /.test(l) && /rewind|truncate|checkpoints|messages/.test(l))
    await openChat('E2E Session One')
    assert.ok(await h.waitPage(cdp, `!!${btn}`, 4000), 'the fixture user message offers no rewind')
    // (1) the checkpoint stat is still loading when the user switches session
    hold.checkpoints = true
    let sent = stubLog.length
    try {
      await pickRewind()
      assert.ok(await waitLog(sent, (l) => /^GET \S+\/e2e-s1\/checkpoints/.test(l), 6000), 'checkpoint stat was not requested')
      await waitSheet(false) // the message menu is gone, and nothing may follow it while the stat is parked
      await openChat('Two') // drawer → the other session: the message that asked is gone
    } finally {
      hold.checkpoints = false
      for (const go of hold.release.splice(0)) go()
    }
    const late = await h.waitNodes((l) => (sheetOpen(l) ? l : null), { timeout: 3500 })
    assert.ok(!late.hit, 'the rewind sheet opened for a session the user already left')
    assert.equal(await cdp.eval("!!document.querySelector('.rewind-menu')"), false, 'web rewind menu opened instead')
    assert.deepEqual(wrote(sent), [])
    // (2) the sheet is open and the session changes underneath (no key press: only the abort can close it)
    await openChat('E2E Session One')
    assert.ok(await h.waitPage(cdp, `!!${btn}`, 4000), 'the fixture user message offers no rewind after coming back')
    sent = stubLog.length
    await pickRewind()
    const list = await rewindSheet()
    assert.ok(list, 'the rewind sheet did not open after the message menu')
    await cdp.eval(`(${rowExpr('Two')}.click(), true)`)
    await waitSheet(false, 6000)
    assert.ok(await h.waitPage(cdp, `!${btn}`, 5000), 'did not switch to the other session')
    await h.pause(600)
    assert.deepEqual(wrote(sent), [])
    assert.ok(resumed(), 'left the app')
  })

  await check('add menu: nested conversation page with native search; Files opens the system picker', async () => {
    await openChat('E2E Session One')
    await tapEl("document.querySelector('.add-pill-btn')")
    let list = await waitSheet(true)
    const got = ids(list)
    for (const id of ['new-chat', 'camera', 'photos', 'files', 'conversation', 'view']) assert.ok(got.includes(id), `missing ${id} in ${got}`)
    // "Add files or folders" is three rows on the phone, in this order, between the actions and the references
    assert.deepEqual(got.slice(got.indexOf('camera'), got.indexOf('camera') + 4), ['camera', 'photos', 'files', 'conversation'], `source rows out of place: ${got}`)
    assert.deepEqual(['camera', 'photos', 'files'].map((id) => rowLabel(list, `nativeSheet.item.${id}`)), ['拍照', '相册', '文件'])
    assert.equal(await cdp.eval("!!document.querySelector('.add-pill-btn.is-open')"), false, 'web add menu opened as well')
    shot('21-add-sheet-light')
    await tapId('nativeSheet.item.conversation', list)
    let r = await h.waitNodes((l) => (h.byId(l, 'nativeSheet.search') && ids(l).some((x) => x.startsWith('session:')) ? l : null), { timeout: 4000 })
    assert.ok(r.hit, `conversation page: ${ids(r.nodes)}`)
    await tapId('nativeSheet.search', r.nodes)
    await h.pause(300)
    h.adb('shell', 'input', 'text', 'zzqx')
    r = await h.waitNodes((l) => (h.byId(l, 'nativeSheet.empty') ? l : null), { timeout: 3000 })
    assert.ok(r.hit && !ids(r.nodes).some((x) => x.startsWith('session:')), 'no-match state missing')
    retype('Two')
    r = await h.waitNodes((l) => (ids(l).join() === 'session:e2e-s2' ? l : null), { timeout: 3000 })
    assert.ok(r.hit, `search did not narrow to e2e-s2: ${ids(r.nodes)}`)
    shot('22-add-conversation-search')
    h.key(4) // IME first
    await h.pause(400)
    if (sheetOpen(ui()) && h.byId(ui(), 'nativeSheet.search')) h.key(4)
    await h.pause(300)
    if (sheetOpen(ui())) h.key(4)
    await waitSheet(false)
    // Files: chosen inside the Compose dialog (no WebView user activation) → native document picker
    await tapEl("document.querySelector('.add-pill-btn')")
    list = await waitSheet(true)
    await tapId('nativeSheet.item.files', list)
    const deadline = Date.now() + 6000
    let top = ''
    while (Date.now() < deadline) {
      top = h.adb('shell', 'dumpsys', 'activity', 'activities').match(/topResumedActivity=.*/)?.[0] || ''
      if (/documentsui/i.test(top)) break
      await h.pause(300)
    }
    assert.match(top, /documentsui/i, 'system document picker did not open')
    shot('23-files-picker')
    h.key(4) // cancel the picker: resolves with no files
    assert.ok((await h.waitNodes(() => resumed(), { timeout: 6000 })).hit, 'did not return to the app')
  })

  // ── picked content → composer: what the file, photo and camera checks all read ──
  const top = () => h.adb('shell', 'dumpsys', 'activity', 'activities').match(/topResumedActivity=.*/)?.[0] || ''
  /** Composer files (attachments + workspace files), one per attachment tile (tiles replaced the chips), read from the
   *  tile's React props: name, declared size, decoded bytes, sha256. null = a tile whose file could not be read. */
  const composerFiles = `(async () => { const files = [...document.querySelectorAll('.t2c-tilerow .att-tile:not(.is-leaving)')].map((el) => {
      const key = Object.keys(el).find((k) => k.startsWith('__reactFiber$'))
      for (let f = el[key]; f; f = f.return) { const a = f.memoizedProps?.file; if (a && typeof a.name === 'string' && typeof a.data === 'string' && typeof a.size === 'number') return a }
      return null })
    if (files.some((a) => !a)) return null
    return Promise.all(files.map(async (a) => { const bin = Uint8Array.from(atob(a.data), (c) => c.charCodeAt(0))
      const d = new Uint8Array(await crypto.subtle.digest('SHA-256', bin))
      return { name: a.name, size: a.size, bytes: bin.length, sha256: [...d].map((b) => b.toString(16).padStart(2, '0')).join('') } })) })()`
  const want = (f) => ({ name: f.name, size: f.data.length, bytes: f.data.length, sha256: f.sha256 })
  const chipNames = "[...document.querySelectorAll('.t2c-tilerow .att-tile:not(.is-leaving)')].map((e) => e.title)"
  /** What the notice on screen says: on a phone that is the native banner under the status bar (2026-11-15; the page draws
   *  no card). '' = none up. */
  const bannerOf = (l) => { const c = h.byId(l, 'nativeBanner.card'); return c ? [c, ...l.filter((n) => within(c, n))].map((n) => n.text || n['content-desc'] || '').filter(Boolean).join(' | ') : '' }
  const toastsNow = () => bannerOf(ui())
  /** The banner's words once they include `text`; null when they did not within `timeout`. */
  const toastSays = async (text, timeout) => (await h.waitNodes((l) => (bannerOf(l).includes(text) ? bannerOf(l) : null), { timeout })).hit || null

  const backInApp =async () => assert.ok((await h.waitNodes(() => resumed(), { timeout: 15000 })).hit, 'did not return to the app (picker hung?)')
  /** The composer's files once there are `count` of them (or whatever is there when the wait runs out). */
  const settled = async (count) => {
    const end = Date.now() + 20000
    let got = null
    // a tile shows up before its file is read (2026-10-24, composerUploads.ts): wait for the bytes too
    while (Date.now() < end) { got = await cdp.eval(composerFiles); if (got && got.length === count && got.every((f) => f.bytes === f.size)) return got; await h.pause(400) }
    return got
  }
  /** No attachments in the composer and no notification left on screen. */
  const clearComposer = async () => {
    await cdp.eval(`(async () => { for (const sel of ['.t2c-tilerow .att-tile:not(.is-leaving) .att-tile-x', '.ntf-close']) for (let i = 0; i < 8; i++) {
      const b = document.querySelector(sel); if (!b) break; b.click(); await new Promise((r) => setTimeout(r, 150)) } return true })()`)
    return closeCards() // the native banner too
  }

  await check('files: system picker → composer (content URIs streamed through the local server): right name + bytes, > 25 MB named in the toast and not attached, cancel is a no-op', async () => {
    pushPickFixtures()
    const title = (l, text) => l.find((n) => n['resource-id'] === 'android:id/title' && n.text === text)
    const DEVICE_ROOT = h.adb('shell', 'getprop', 'ro.product.model').trim() // the raw-storage root is labelled with the model name
    // every local-server answer for a picked document (a 404 here = "Unable to open content URL" in logcat)
    const served = []
    await cdp.send('Network.enable')
    cdp.on('Network.responseReceived', (ev) => { if (ev.response.url.includes('/_capacitor_content_/')) served.push(ev.response.status) })
    h.adb('logcat', '-c')

    /** Add sheet → Files → the system picker is in front. */
    async function openPicker() {
      await tapEl("document.querySelector('.add-pill-btn')")
      await tapId('nativeSheet.item.files', await waitSheet(true))
      assert.ok((await h.waitNodes(() => /documentsui/i.test(top()), { timeout: 8000 })).hit, 'system document picker did not open')
      await h.pause(700)
    }
    /** Roots drawer → a root by its label (DocumentsUI remembers the last directory per caller: always start from a root). */
    async function toRoot(label) {
      const open = (await h.waitNodes((l) => l.find((n) => n['content-desc'] === 'Show roots'), { timeout: 6000 })).hit
      assert.ok(open, 'picker: "Show roots" not found (the system language must be English)')
      h.tapNode(open)
      // A tap that lands on a root closes the drawer. In one full run on a freshly booted emulator it did not land (the
      // drawer was still up 8 s later, the directory behind it unchanged): read again and tap once more.
      for (let attempt = 0; ; attempt++) {
        const root = (await h.waitNodes((l) => (l.some((n) => n.text === 'Open from') ? title(l, label) : null), { timeout: 6000 })).hit
        assert.ok(root, `picker: root "${label}" not listed`)
        h.tapNode(root)
        await h.pause(1200)
        if (attempt || !ui().some((n) => n.text === 'Open from')) break
        console.log(`  (picker: the tap on "${label}" left the roots drawer open — tapping again)`)
      }
    }
    const entry = async (text) => {
      const n = (await h.waitNodes((l) => (l.some((x) => x.text === 'Open from') ? null : title(l, text)), { timeout: 8000 })).hit
      assert.ok(n, `picker: "${text}" not listed`)
      return n
    }

    await openChat('E2E Session One')
    assert.deepEqual(await cdp.eval(chipNames), [], 'precondition: composer already has attachments')

    // cancel first: nothing is attached, and the pick promise settles (the next pick works)
    await openPicker()
    h.key(4)
    await backInApp()
    await h.pause(800)
    assert.deepEqual(await cdp.eval(chipNames), [])
    assert.equal(toastsNow(), '', 'cancel showed a toast')

    // 1) small text file from Downloads
    await openPicker()
    await toRoot('Downloads')
    h.tapNode(await entry(PICK.small.name))
    await backInApp()
    assert.deepEqual(await settled(1), [want(PICK.small)])

    // 2) 1 MB binary from <device>/Documents
    await openPicker()
    await toRoot(DEVICE_ROOT)
    h.tapNode(await entry('Documents'))
    await h.pause(1000)
    h.tapNode(await entry(PICK.mid.name))
    await backInApp()
    assert.deepEqual(await settled(2), [want(PICK.small), want(PICK.mid)])
    assert.deepEqual(await cdp.eval(chipNames), [PICK.small.name, PICK.mid.name])
    shot('23b-files-attached')

    // 3) the > 25 MB file alone: refused, named in the toast, nothing added
    await openPicker()
    await toRoot('Downloads')
    h.tapNode(await entry(PICK.big.name))
    await backInApp()
    const toast = await toastSays(PICK.big.name, 10000)
    assert.ok(toast, `no toast named the skipped file (toasts: ${toastsNow()})`)
    console.log('  skipped toast:', toast)
    shot('23c-files-skipped-toast')
    assert.deepEqual((await settled(2)).map((f) => f.name), [PICK.small.name, PICK.mid.name], 'the oversized file was attached')

    // 4) multi-select (clipData path): another small file + big in one go → the small one attached, big skipped
    await openPicker()
    await toRoot('Downloads')
    h.longPress(await entry(PICK.small2.name))
    await h.pause(800)
    h.tapNode(await entry(PICK.big.name))
    const select = (await h.waitNodes((l) => h.byId(l, 'com.google.android.documentsui:id/action_menu_select'), { timeout: 5000 })).hit
    assert.ok(select, 'picker: multi-select "Select" action missing')
    h.tapNode(select)
    await backInApp()
    assert.deepEqual(await settled(3), [want(PICK.small), want(PICK.mid), want(PICK.small2)])

    const log = h.adb('logcat', '-d').split('\n').filter((l) => /Unable to open content URL/.test(l))
    assert.deepEqual(log, [], 'local server could not open a picked content URL')
    console.log(`  _capacitor_content_ responses: ${JSON.stringify(served)}`)
    assert.ok(served.length >= 3 && served.every((x) => x === 200), `content fetches: ${JSON.stringify(served)}`)
    await cdp.send('Network.disable')
  })
  // Leave a clean stage whatever the check's outcome: no attachments in the composer, and no error toast left on
  // screen (they stay up for a while and cover the top of the drawer, where the next check taps "new chat").
  try { await clearComposer() } catch { /* page reloading */ }

  // "+" → Photos / Take photo. Both leave the app for a system surface (the photo picker, the camera app) and come back
  // with content the page reads like any other picked document. The camera needs the runtime permission first: the merged
  // manifest declares CAMERA, and Android refuses ACTION_IMAGE_CAPTURE to an app that declares it without holding it.
  await check('photos and camera: Photos → system photo picker → the image is attached (cancel adds nothing); Take photo asks for the camera, a refusal is told, an allowed shot from the camera app is attached and backing out leaves no file behind', async () => {
    pushPickFixtures()
    const indexed = () => h.adb('shell', 'content', 'query', '--uri', 'content://media/external/images/media', '--projection', '_display_name').includes(PICK.photo.name)
    assert.ok((await h.waitNodes(() => indexed(), { timeout: 15000 })).hit, 'control: MediaStore did not index the pushed image')
    const idEnds = (suffix) => (l) => l.find((n) => (n['resource-id'] || '').endsWith(suffix))
    const source = async (id) => {
      await tapEl("document.querySelector('.add-pill-btn')")
      await tapId(`nativeSheet.item.${id}`, await waitSheet(true))
    }
    const openPhotos = async () => {
      await source('photos')
      assert.ok((await h.waitNodes(() => /photopicker/i.test(top()), { timeout: 8000 })).hit, `the system photo picker did not open (${top()})`)
      await h.pause(700)
    }
    await openChat('E2E Session One')
    assert.deepEqual(await cdp.eval(chipNames), [], 'precondition: composer already has attachments')

    // Photos: cancel → nothing, no toast; then one image
    await openPhotos()
    shot('42-photo-picker')
    h.key(4)
    await backInApp()
    await h.pause(800)
    assert.deepEqual([await cdp.eval(chipNames), toastsNow()], [[], ''], 'cancelling the photo picker changed something')
    await openPhotos()
    const thumb = (await h.waitNodes(idEnds(':id/icon_thumbnail'), { timeout: 8000 })).hit
    assert.ok(thumb, 'photo picker: no photo listed')
    h.tapNode(thumb) // the newest = the fixture just pushed (the attached name + hash below prove which one it was)
    const add = (await h.waitNodes(idEnds(':id/button_add'), { timeout: 6000 })).hit
    assert.ok(add, 'photo picker: no "Add" after selecting a photo')
    h.tapNode(add)
    await backInApp()
    // The system photo picker does not reveal a photo's own file name: what it hands over is called by its media id
    // ("1000000071.png"). Which photo it was is told by its bytes.
    const content = (f) => ({ size: f.size, bytes: f.bytes, sha256: f.sha256 })
    const picked = await settled(1)
    assert.deepEqual((picked || []).map(content), [content(want(PICK.photo))], `the picked photo is not in the composer: ${JSON.stringify(picked)} (toasts: ${toastsNow()})`)
    assert.match(picked[0].name, /\.png$/, 'the photo lost its type')
    const photoName = picked[0].name

    // Take photo, refused: told in the user's words, nothing attached, no file left
    await source('camera')
    let asked = (await h.waitNodes(idEnds('permissioncontroller:id/permission_deny_button'), { timeout: 8000 })).hit
    assert.ok(asked, `the system did not ask for the camera (${top()})`)
    shot('43-camera-permission')
    h.tapNode(asked)
    assert.ok(await toastSays('没有相机权限', 8000), `a refused camera was not told (toasts: ${toastsNow()})`)
    assert.deepEqual(await cdp.eval(chipNames), [photoName], 'a refusal attached something')
    assert.ok(!/camera/i.test(top()), 'the camera opened without the permission')
    await closeCards()

    // Take photo, allowed: the camera app takes it into our cache file; the page attaches it
    const shoot = async () => {
      assert.ok((await h.waitNodes(() => /camera/i.test(top()), { timeout: 12000 })).hit, `the camera app did not open (${top()})`)
      const shutter = (await h.waitNodes(idEnds(':id/shutter_button'), { timeout: 12000 })).hit
      assert.ok(shutter, 'camera: no shutter button')
      await h.pause(1500) // preview warm-up
      return shutter
    }
    await source('camera')
    asked = (await h.waitNodes(idEnds('permissioncontroller:id/permission_allow_foreground_only_button'), { timeout: 8000 })).hit
    assert.ok(asked, 'a second request did not ask again')
    h.tapNode(asked)
    // a tap while the dialog is still sliding in can be lost (seen on an x86_64 emulator): tap again if it is still up
    await h.pause(1500)
    const stillAsked = idEnds('permissioncontroller:id/permission_allow_foreground_only_button')(ui())
    if (stillAsked) { console.log('  (camera permission: the first tap on "allow" was lost — tapping again)'); h.tapNode(stillAsked) }
    h.tapNode(await shoot())
    const done = (await h.waitNodes(idEnds(':id/done_button'), { timeout: 20000 })).hit
    assert.ok(done, 'camera: no "Done" after the shot')
    h.tapNode(done)
    await backInApp()
    const files = await settled(2)
    assert.ok(files && files.length === 2, `the shot was not attached: ${JSON.stringify(files)} (toasts: ${toastsNow()})`)
    assert.deepEqual(files[0], picked[0])
    assert.match(files[1].name, /^IMG_\d{8}_\d{6}\.jpg$/, 'the shot is named by when it was taken')
    assert.ok(files[1].bytes > 1000 && files[1].bytes === files[1].size, `the shot has no content: ${JSON.stringify(files[1])}`)
    assert.deepEqual(runAs('ls', 'cache/camera').split(/\s+/).filter(Boolean), [files[1].name], 'the cache holds something else than this shot')
    shot('44-camera-attached')

    // Backing out of the camera: nothing is added, and neither the empty target nor the earlier shot stays behind
    await source('camera') // no question this time: the permission is held
    await shoot()
    h.key(4)
    await backInApp()
    await h.pause(800)
    assert.deepEqual([(await settled(2)).map((f) => f.name), toastsNow()], [[photoName, files[1].name], ''], 'backing out of the camera changed something')
    // the shot read a moment ago is kept for a minute (the next capture or app start removes it); the abandoned target is not
    const left = runAs('ls', 'cache/camera').split(/\s+/).filter(Boolean)
    assert.ok(left.every((f) => f === files[1].name), `files left in cache/camera: ${left}`)
  })
  try { await clearComposer() } catch { /* page reloading */ }

  await check('voice input: the mic is live; the shim posts the recording to the cloud and returns its text; failures are worded for the user; a real tap records', async () => {
    await goHome()
    const mic = "document.querySelector('.t2c-mic-control')"
    assert.equal(await cdp.eval(`${mic}?.disabled`), false, 'the mic button is disabled (window.tangu.transcribeAudio missing?)')
    // the seam the shared hook calls: recording (base64 WAV) → POST …/brain/transcribe → text
    let sent = stubLog.length
    assert.equal(await cdp.eval("window.tangu.transcribeAudio({ audioBase64: 'UklGRg==', mime: 'audio/wav' })"), 'e2e transcript')
    const line = stubLog.slice(sent).find((l) => l.startsWith('POST ') && l.includes('/brain/transcribe '))
    assert.ok(line, `no POST …/brain/transcribe (${stubLog.slice(sent).join(' | ')})`)
    const body = JSON.parse(line.slice(line.indexOf('{')))
    assert.deepEqual({ audio: body.audioBase64, mime: body.mime, app: body.projectSource, model: 'modelId' in body }, { audio: 'UklGRg==', mime: 'audio/wav', app: 'tangu', model: false })
    assert.match(String(body.client), /^mobile\/\d/, 'client tag')
    // a refusal is told in the user's words, not with the server's (Chinese-only) detail
    for (const [status, want] of [[402, '额度不够，这段语音没有转写'], [401, '请先登录，再用语音输入'], [500, '语音转写失败（500）']]) {
      transcribe.status = status
      try {
        assert.equal(await cdp.eval("window.tangu.transcribeAudio({ audioBase64: 'UklGRg==' }).then(() => 'resolved', (e) => e.message)"), want)
      } finally { transcribe.status = 200 }
    }
    // A real tap: the WebView asks for the microphone → Capacitor asks the system once → recording starts. The emulator's
    // microphone is silent unless host audio is on, so the take ends either in the "nothing recorded" hint (the silence
    // check runs after MediaRecorder → decode → 16 kHz WAV, i.e. the whole capture path ran) or in the stub's transcript.
    // on the phone Home's input is one pill: its microphone opens the composer and starts the take in the same tap
    await foldHomeComposer()
    await tapEl("document.querySelector('.hp-root .hp-pill-mic')")
    const asked = await h.waitNodes((l) => l.find((n) => /permission_allow_foreground_only_button$/.test(n['resource-id'] || '')), { timeout: 5000 })
    if (asked.hit) { console.log('  microphone permission asked: allowing while in use'); h.tapNode(asked.hit) }
    assert.ok(await h.waitPage(cdp, "!!document.querySelector('.t2c-voicebar')", 8000), `recording did not start (hint: ${await cdp.eval("document.querySelector('.t2c-hint')?.textContent || ''")})`)
    await h.pause(1500)
    shot('24-voice-recording')
    sent = stubLog.length
    await tapEl("document.querySelector('.t2c-voicebar button')") // stop → transcribe
    const done = "(document.querySelector('.t2c-hint')?.textContent || '') + '|' + (document.querySelector('.t2c-ta')?.value || '')"
    assert.ok(await h.waitPage(cdp, `!document.querySelector('.t2c-voicebar') && (${done}).length > 1`, 15000), 'the take never ended')
    const end = await cdp.eval(done)
    console.log(`  take ended with: ${end}`)
    assert.ok(end.includes('e2e transcript') || end.includes('没录到声音'), `neither a transcript nor the silence hint: ${end}`)
    assert.ok(!imeShown(), 'the microphone on the pill also raised the keyboard')
    await cdp.eval("(() => { const ta = document.querySelector('.t2c-ta'); if (ta && ta.value) { const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(ta, ''); ta.dispatchEvent(new Event('input', { bubbles: true })) } return true })()")
  })

  await check('voice call: the call key opens the call bar under the top capsules with the chat still readable; microphone, playback and typed text go through; the call goes on in the background under its keep-alive, hangs up there without one, and the key redials', async () => {
    const TOKEN = 'e2e-native-shell.fake.token'
    const key = "[...document.querySelectorAll('.t2c-send.t2c-live-control')].find((e) => e.offsetParent)"
    const bar = "document.querySelector('.vc-bar')"
    const phase = `${bar}?.dataset.phase`
    const status = `(${bar}?.querySelector('.vc-status-text')?.textContent || '')`
    const call = (expr) => cdp.eval(`(() => { const c = window.__call; return ${expr} })()`)
    /** The call's keep-alive as the system holds it (CallKeepPlugin): the foreground service — of the microphone type, the
     *  one kind the system lets go on recording in the background — and its ongoing "on a call" notification (id 7301). */
    const keepAlive = () => {
      const svc = h.adb('shell', 'dumpsys', 'activity', 'services', PKG).split('* ServiceRecord{').find((b) => /^\S+ \S+ \S*CallKeepService\b/.test(b)) || ''
      const list = h.adb('shell', 'dumpsys', 'notification', '--noredact').split(/\n {2}(?=\S)/).find((s) => s.startsWith('Notification List:')) || ''
      const note = list.split(/\n(?=\s+NotificationRecord\()/).find((r) => r.includes(` pkg=${PKG} `) && / id=7301 /.test(r))
      const types = svc.match(/types=(?:0x)?([0-9a-f]+)/)?.[1] // 15 prints 0x00000080, 14 prints 00000080
      const flags = note?.match(/flags=(\S+)/)?.[1] || '' // ONGOING_EVENT|… or a number (0x2 = ongoing)
      return {
        service: !svc ? 'none' : /isForeground=true/.test(svc) ? `foreground types=${types ?? '?'}` : 'not foreground',
        mic: !!types && (parseInt(types, 16) & 0x80) !== 0, // FOREGROUND_SERVICE_TYPE_MICROPHONE
        note: note ? { text: note.match(/android\.text=String \((.*)\)/)?.[1] ?? '', ongoing: /ONGOING_EVENT/.test(flags) || (/^0x[0-9a-f]+$/i.test(flags) && (parseInt(flags, 16) & 2) !== 0) } : null,
      }
    }
    const up = (k) => k.service.startsWith('foreground') && k.mic && !!k.note?.ongoing
    const down = (k) => k.service === 'none' && !k.note
    const keepUntil = async (ok, ms) => { const end = Date.now() + ms; for (;;) { const k = keepAlive(); if (ok(k) || Date.now() > end) return k; await h.pause(400) } }
    const away = async () => { h.key(3); for (let i = 0; i < 15 && resumed(); i++) await h.pause(400); assert.ok(!resumed(), 'the app is still in front after HOME') }
    const back = async () => {
      h.adb('shell', 'am', 'start', '-n', ACTIVITY)
      assert.ok((await h.waitNodes((l) => h.byId(l, 'nativeChrome.bar'), { timeout: 8000 })).hit, 'the app did not come back to the front')
      await h.pause(1200) // the return animation shows the app's last frame from before it left
    }
    callModel.on = true
    const { identifier } = await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: FAKE_CALL_SOCKET })
    const modelBefore = await cdp.eval("window.tangu.getConfig().then((c) => c.modelId || '')") // the pick below is remembered as the default model: put back at the end
    try {
      await reload()
      await openChat('E2E Session One')
      assert.ok(await h.waitPage(cdp, `!!${key}`, 8000), `no call key on an empty composer (signed in + the catalog has a call model + the switch was never touched: ${await cdp.eval("window.tangu.getConfig().then((c) => JSON.stringify({ unset: c.realtimeModelUnset, id: c.realtimeModelId ?? null }))")})`)
      await tapEl(key)
      // the WebView asks for the microphone → Capacitor asks the system once (already allowed when the voice input check ran first)
      const asked = await h.waitNodes((l) => l.find((n) => /permission_allow_foreground_only_button$/.test(n['resource-id'] || '')), { timeout: 4000 })
      if (asked.hit) { console.log('  microphone permission asked: allowing while in use'); h.tapNode(asked.hit) }
      assert.ok(await h.waitPage(cdp, `${phase} === 'listening'`, 15000), `the call did not connect (bar: ${await cdp.eval(`${bar} ? ${phase} + ' / ' + ${status} : 'none'`)})`)

      // who it calls and how the login travels
      const sock = (await call('c.sockets'))[0]
      const u = new URL(sock.url)
      assert.ok(u.protocol === 'wss:' && u.pathname.endsWith('/agent/realtime') && !u.search && !sock.url.includes(TOKEN), `call address: ${sock.url}`)
      assert.deepEqual(sock.protocols, ['forsion.bearer', TOKEN], 'the login token travels as a subprotocol')
      const start = (await call('c.frames')).find((f) => f.type === 'start')
      assert.deepEqual({ session: start.session_id, model: start.model, voice: start.voice, app: start.run?.app_id }, { session: 'e2e-s1', model: CALL_MODEL.id, voice: 'Tina', app: 'tangu' })

      // the bar: below the capsules, inside the screen, and the first message is not under it
      await h.pause(600) // the bar's enter animation
      const b = await elRect(bar)
      const page = await chromeOnPage()
      const first = await elRect("[...document.querySelectorAll('.mb-view[data-view=\"chat\"] .t2-stream *')].find((e) => !e.children.length && e.textContent.includes('Hello fixture'))")
      // the capsules' room is what the native layer reported; the room every page keeps at its top (--mb-top) is that plus the bar
      const capsules = Math.round(page.nc.top * density)
      console.log(`  bar ${fmt(b)}; the capsules end at ${capsules}px; the pages keep ${page.clearPx.top}px clear at the top; first message ${first ? fmt(first) : 'missing'}; screen ${screen.w}×${screen.h}`)
      assert.ok(b.top >= capsules && b.top <= capsules + Math.round(16 * density), `bar top ${b.top} vs capsules' room ${capsules}`)
      assert.ok(page.clearPx.top >= b.bottom, `during a call the pages keep ${page.clearPx.top}px clear at the top, but the call bar ends at ${b.bottom}: whatever a page starts with lies under it`)
      assert.ok(b.left >= Math.round(8 * density) && b.right <= screen.w - Math.round(8 * density), `bar ${fmt(b)} leaves no side margin on a ${screen.w}px screen`)
      assert.ok(first && first.top >= b.bottom, `the first message ${first ? fmt(first) : 'missing'} sits under the bar ${fmt(b)}`)
      shot('24b-voice-call')

      // microphone frames flow (silence on an emulator without host audio is still frames)
      assert.ok(await h.waitPage(cdp, 'window.__call.binary > 3', 8000), `no microphone frames (${await call('c.binary')})`)
      // playback: 0.4 s of a 440 Hz tone at 24 kHz → "speaking" → back to "listening" once the buffer has actually played
      await cdp.eval("(() => { const n = 9600, pcm = new Int16Array(n); for (let i = 0; i < n; i++) pcm[i] = Math.round(Math.sin(i / 24000 * 2 * Math.PI * 440) * 3000); window.__call.push(pcm.buffer); return true })()")
      assert.ok(await h.waitPage(cdp, `${phase} === 'speaking'`, 3000), 'the reply did not start playing')
      assert.ok(await h.waitPage(cdp, `${phase} === 'listening'`, 6000), `the reply never finished playing (audio contexts: ${await call("c.audio.map((a) => a.sampleRate + ':' + a.state).join(', ')")})`)
      console.log(`  audio contexts: ${await call("c.audio.map((a) => a.sampleRate + ':' + a.state).join(', ')")}; screen wake lock: ${await call('c.wake')}`)

      // typed text goes into the call (same page: no second window to hand it over), not into a Tangu run
      const sent = stubLog.length
      await cdp.eval("(() => { const ta = [...document.querySelectorAll('.t2c-ta')].find((e) => e.offsetParent); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(ta, 'e2e typed line'); ta.dispatchEvent(new Event('input', { bubbles: true })); return true })()")
      await h.pause(400)
      await tapEl("[...document.querySelectorAll('.t2c-send')].find((e) => e.offsetParent && !e.disabled)")
      assert.ok(await h.waitPage(cdp, "window.__call.frames.some((f) => f.type === 'text' && f.text === 'e2e typed line')", 4000), `typed text did not reach the call (${JSON.stringify(await call('c.frames.map((f) => f.type)'))})`)
      await h.pause(2300) // past the 2 s "the call did not confirm → send to Tangu instead"
      assert.ok(!stubLog.slice(sent).some((l) => l.startsWith('POST ') && /\/agent\/runs( |$)/.test(l)), `a Tangu run was started as well: ${stubLog.slice(sent).join(' | ')}`)

      // a model picked on the pill during the call is what delegated work uses from then on (the bar has no model row of its own)
      const picked = stubLog.length
      // the model key opens its menu; the catalog is the "model" page there, and a pick applies at once
      await hubPage('field:model', (l) => l.find((n) => n.text === 'E2E Model Beta'))
      h.tapNode(ui().find((n) => n.text === 'E2E Model Beta'))
      await waitSheet(false)
      assert.ok(await h.waitPage(cdp, "window.__call.frames.some((f) => f.type === 'run' && f.run && f.run.model_id === 'e2e-model-beta')", 5000),
        `the call was not told about the new model (run frames: ${JSON.stringify(await call("c.frames.filter((f) => f.type === 'run').map((f) => f.run && f.run.model_id)"))}; pill «${await cdp.eval("document.querySelector('.model-pill-btn')?.textContent || ''")}»; bar ${await cdp.eval(phase)}; requests since the pick: ${stubLog.slice(picked).join(' | ') || 'none'})`)
      assert.ok((await h.waitNodes((l) => (!l.some((n) => n.text === 'E2E Model Beta') ? l : null), { timeout: 5000 })).hit, 'the model sheet stayed open')

      // back on the Space's list in the middle of the call (two-level navigation: the list is a full-screen level of its
      // own and the bar belongs to the app, not to the chat): the call goes on, and its session still opens from its row.
      // The list starts below the bar — every page keeps clear of it (voiceCall.css) — so its category chips stay in reach.
      const live = { closed: await call('c.closed'), binary: await call('c.binary') }
      await openDrawer()
      const onList = { nav: await cdp.eval(nav), bar: await elRect(bar), chips: await elRect("[...document.querySelectorAll('.mb-drawer--left .pl-chips')].find((e) => e.offsetParent)"), row: await elRect(rowExpr('E2E Session One')) }
      console.log(`  on the list during the call: bar ${onList.bar ? fmt(onList.bar) : 'gone'}; category chips ${onList.chips ? fmt(onList.chips) : 'none'}; the call's own row ${onList.row ? fmt(onList.row) : 'not listed'}`)
      shot('24d-voice-call-list')
      assert.ok(onList.nav === 'list' && onList.bar, `on the list during a call: level «${onList.nav}», bar ${onList.bar ? 'shown' : 'gone'}`)
      assert.ok(onList.chips && onList.chips.top >= onList.bar.bottom, `on the list during a call the category chips ${onList.chips ? fmt(onList.chips) : '(none)'} lie under the call bar ${fmt(onList.bar)}: they cannot be tapped`)
      assert.ok(await h.waitPage(cdp, `window.__call.binary > ${live.binary + 3} && window.__call.closed === ${live.closed} && ${phase} !== 'error'`, 6000),
        `the call did not go on over the list (closed ${await call('c.closed')} from ${live.closed}, microphone frames ${await call('c.binary')} from ${live.binary}, bar ${await cdp.eval(phase)})`)
      // back into the session by its row: at a point of the row the bar does not cover (a tap on the bar would mute or hang up)
      const rowY = onList.row ? Math.max(Math.round((onList.row.top + onList.row.bottom) / 2), onList.bar.bottom + Math.round(8 * density)) : 0
      assert.ok(onList.row && rowY < onList.row.bottom - 4, `the call's own row ${onList.row ? fmt(onList.row) : '(not listed)'} is wholly under the bar ${fmt(onList.bar)}: it cannot be tapped while the call is on`)
      h.tapAt(Math.round(onList.row.left + (onList.row.right - onList.row.left) / 3), rowY)
      assert.ok(await h.waitPage(cdp, `${nav} === 'detail' && window.__call.opened === 1 && window.__call.closed === ${live.closed} && !!${bar}`, 6000),
        `the row did not lead back into the same call (level «${await cdp.eval(nav)}», opened ${await call('c.opened')}, closed ${await call('c.closed')})`)
      await h.pause(600)

      // leaving the app keeps the call (#420): once it had the microphone the call put up its keep-alive, so the system
      // does not mute the app's microphone in the background (without one it does, and the call would bill for silence)
      const kept = await keepUntil(up, 6000)
      console.log(`  keep-alive during the call: service ${kept.service}; notification ${kept.note ? `«${kept.note.text}»${kept.note.ongoing ? ' ongoing' : ''}` : 'none'}`)
      assert.ok(up(kept), `the call has no keep-alive (service ${kept.service}, microphone type ${kept.mic}, notification ${JSON.stringify(kept.note)})`)
      await away()
      assert.ok(await h.waitPage(cdp, `document.hidden && window.__call.closed === ${live.closed}`, 6000),
        `leaving the app ended the call (page hidden ${await cdp.eval('document.hidden')}, closed ${await call('c.closed')} from ${live.closed}, bar ${await cdp.eval(`${bar} ? ${phase} + ' / ' + ${status} : 'none'`)})`)
      const held = await call('c.binary') // counted from here: frames sent before the page was hidden prove nothing
      assert.ok(await h.waitPage(cdp, `window.__call.binary > ${held + 5} && window.__call.closed === ${live.closed}`, 8000),
        `the call did not go on in the background (closed ${await call('c.closed')} from ${live.closed}, microphone frames ${await call('c.binary')} from ${held})`)
      // (the frames are zeros on an emulator without host audio either way, and API 35 shows no "silenced" flag for an
      // active recording: what is checked is the service the system needs to keep the microphone, still up out here)
      const behind = keepAlive()
      assert.ok(up(behind), `the keep-alive did not stay in the background (service ${behind.service}, notification ${JSON.stringify(behind.note)})`)
      await back()
      assert.ok(await h.waitPage(cdp, `!document.hidden && window.__call.opened === 1 && window.__call.closed === ${live.closed} && !!${bar} && ${phase} !== 'error'`, 6000),
        `the call is not there on the way back (opened ${await call('c.opened')}, closed ${await call('c.closed')}, bar ${await cdp.eval(`${bar} ? ${phase} + ' / ' + ${status} : 'none'`)})`)
      shot('24e-voice-call-back')
      // hanging up ends the call and takes the keep-alive down with it (no "on a call" left behind)
      await tapEl(`${bar}.querySelector('.vc-hangup')`)
      assert.ok(await h.waitPage(cdp, `!${bar} && window.__call.closed === ${live.closed + 1}`, 6000), 'hanging up did not close the call and the bar')
      const gone = await keepUntil(down, 5000)
      assert.ok(down(gone), `the keep-alive outlived the call (service ${gone.service}, notification ${JSON.stringify(gone.note)})`)

      // negative control: a keep-alive that does not come up (CallKeep.start answers ok=false, as the native side does
      // without a microphone grant or when the system refuses the service) → leaving the app hangs up as before
      await cdp.eval("(() => { const C = window.Capacitor; const np = C.nativePromise.bind(C); C.__keepAliveOff = C.nativePromise; C.__keepAliveRefused = 0; C.nativePromise = (p, m, o) => { if (p !== 'CallKeep' || m !== 'start') return np(p, m, o); C.__keepAliveRefused++; return Promise.resolve({ ok: false }) }; return true })()")
      await tapEl(key) // the call key dials again after a hang-up
      assert.ok(await h.waitPage(cdp, `window.__call.opened === 2 && ${phase} === 'listening'`, 15000), `the call key did not redial (opened ${await call('c.opened')}, bar ${await cdp.eval(`${bar} ? ${phase} + ' / ' + ${status} : 'none'`)})`)
      await h.pause(1000)
      const none = keepAlive()
      const refused = await cdp.eval('window.Capacitor.__keepAliveRefused')
      assert.equal(refused, 1, 'the redialled call did not ask for its keep-alive (the refusal below would then prove nothing)')
      assert.ok(down(none), `the keep-alive came up although its start was refused (service ${none.service})`)
      await away()
      assert.ok(await h.waitPage(cdp, `window.__call.closed === ${live.closed + 2}`, 6000), `leaving the app without a keep-alive did not end the call (closed ${await call('c.closed')}, phase ${await cdp.eval(phase)})`)
      await back()
      assert.ok(await h.waitPage(cdp, `/离开 Forsion/.test(${status})`, 4000), `the bar does not say why: ${await cdp.eval(status)}`)
      shot('24c-voice-call-left')
      await cdp.eval('(() => { const C = window.Capacitor; C.nativePromise = C.__keepAliveOff; return true })()')
      // … and the call key dials again from there (the bar with the reason is replaced by a new call), with its keep-alive
      await tapEl(key)
      assert.ok(await h.waitPage(cdp, `window.__call.opened === 3 && ${phase} === 'listening'`, 15000), `the call key did not redial from the ended bar (opened ${await call('c.opened')}, bar ${await cdp.eval(`${bar} ? ${phase} + ' / ' + ${status} : 'none'`)})`)
      const again = await keepUntil(up, 6000)
      assert.ok(up(again), `the redialled call has no keep-alive (service ${again.service}, notification ${JSON.stringify(again.note)})`)
      await tapEl(`${bar}.querySelector('.vc-hangup')`)
      assert.ok(await h.waitPage(cdp, `!${bar} && window.__call.closed === ${live.closed + 3}`, 6000), 'hanging up did not close the call and the bar')
      assert.ok(down(await keepUntil(down, 5000)), 'the keep-alive outlived the redialled call')
    } finally {
      callModel.on = false
      sessions.find((x) => x.id === 'e2e-s1').model_id = null
      await cdp.eval(`window.tangu.setConfig({ modelId: ${JSON.stringify(modelBefore)} }).then(() => true)`).catch(() => {})
      await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier }).catch(() => {})
      await reload()
    }
  })

  await check('share → Forsion: a share asks where it goes; a chat gets it in the message box (after what is typed, unsent), a document is attached, a note is written; a file path and our own provider are refused', async () => {
    const share = (...extra) => h.adb('shell', 'am', 'start', '-n', ACTIVITY, '-a', 'android.intent.action.SEND', ...extra)
    const shareText = (text) => share('-t', 'text/plain', '--es', 'android.intent.extra.TEXT', `'${text}'`)
    const draft = "document.querySelector('.t2c-ta')?.value"
    const setDraft = async (v) => assert.ok(await cdp.eval(`(() => { const ta = document.querySelector('.t2c-ta'); if (!ta) return false
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(ta, ${JSON.stringify(v)}); ta.dispatchEvent(new Event('input', { bubbles: true })); return true })()`), 'no message box on screen')
    const closeToasts = () => cdp.eval(`(async () => { for (let i = 0; i < 8; i++) { const b = document.querySelector('.ntf-close'); if (!b) break; b.click(); await new Promise((r) => setTimeout(r, 150)) } return true })()`)
    const chips = "[...document.querySelectorAll('.t2c-tilerow .att-tile:not(.is-leaving)')].map((e) => e.title)"
    const toasts = "[...document.querySelectorAll('.ntf-text')].map((e) => e.textContent).join(' | ')"
    const inChat = "!!document.querySelector('.t2-userwrap')" // a message on screen = not a new chat
    const unsent = (from) => assert.ok(!stubLog.slice(from).some((l) => /^POST \S+\/agent\/runs/.test(l)), 'the share was sent on its own')
    /** The sheet a share lands on: its rows, then pick one. */
    const destination = async (want, to) => {
      const list = await waitSheet(true)
      assert.equal(textOf(list, 'nativeSheet.title'), '分享到 Forsion')
      assert.deepEqual(ids(list), want)
      assert.ok(resumed(), 'the app is not in front')
      if (to) { await tapId(`nativeSheet.item.${to}`, list); await waitSheet(false) }
      return list
    }
    pushPickFixtures()
    // The system offers the app for a share (the starts below name the activity, which would work without any filter).
    for (const [action, type] of [['android.intent.action.SEND', 'text/plain'], ['android.intent.action.SEND', 'image/png'], ['android.intent.action.SEND_MULTIPLE', 'application/pdf']]) {
      const offered = h.adb('shell', 'cmd', 'package', 'query-activities', '--brief', '-a', action, '-t', type)
      // `--brief` prints `pkg/.Class` when the class lives in the package, the full name under the preview applicationId
      assert.ok((offered.split('\n').find((l) => l.trim().startsWith(`${PKG}/`)) || '').trim().replace(`/${PKG}.`, '/.').replace('/com.forsion.tangu.', '/.') === `${PKG}/.${ACTIVITY_CLASS}`, `not a share target for ${action} ${type}`)
    }
    await openChat('E2E Session One')
    await setDraft('typed first')
    let sent = stubLog.length
    // (1) the sheet: what is shared, the three places, and nothing moves before one is picked. Back = the share is dropped.
    shareText('Shared from the harness')
    const list = await destination(['new-chat', 'session', 'note'])
    assert.equal(rowLabel(list, 'nativeSheet.item.session'), '发到「E2E Session One」')
    assert.ok(list.some((n) => (n.text || '').includes('Shared from the harness')), 'the sheet does not say what is being shared')
    assert.ok(h.byId(list, 'nativeSheet.footer')?.text, 'footer note missing')
    shot('26-share-sheet')
    h.key(4)
    await waitSheet(false)
    await h.pause(600)
    assert.equal(await cdp.eval(draft), 'typed first', 'a cancelled share reached the message box')
    // (2) → the chat on screen: after what was typed, the chat stays, nothing is sent
    shareText('Shared from the harness')
    await destination(['new-chat', 'session', 'note'], 'session')
    assert.ok(await h.waitPage(cdp, `${draft} === 'typed first\\n\\nShared from the harness'`, 8000), `the shared text did not follow the typed draft (draft: ${JSON.stringify(await cdp.eval(draft))})`)
    assert.equal(await cdp.eval(inChat), true, 'the chat was left')
    unsent(sent)
    shot('27-share-to-chat')
    // (3) → a new chat
    await setDraft('')
    shareText('Second share')
    await destination(['new-chat', 'session', 'note'], 'new-chat')
    assert.ok(await h.waitPage(cdp, `${draft} === 'Second share' && !${inChat}`, 10000), `not a new chat holding the text (draft: ${JSON.stringify(await cdp.eval(draft))}, message on screen: ${await cdp.eval(inChat)})`)
    assert.equal(await cdp.eval("document.querySelector('.mb-shell')?.dataset.space"), 'tangu')
    unsent(sent)
    await setDraft('')
    // (4) a document, shared for real: the system Files app → Share → this app in the system share sheet. (A share started
    // from the shell cannot hand over a read grant, and the read grant is the point: the document is another app's.)
    // No note row for it (a note is its text); it is attached, like "Add files".
    h.adb('shell', 'am', 'force-stop', 'com.google.android.documentsui') // no selection left over from an earlier run
    h.adb('shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-t', 'vnd.android.document/root', '-d', 'content://com.android.providers.downloads.documents/root/downloads')
    const inFiles = (await h.waitNodes((l) => l.find((n) => /documentsui/.test(n.package || '') && n.text === PICK.small.name), { timeout: 12000 })).hit
    assert.ok(inFiles, `Files app: ${PICK.small.name} is not listed in Downloads`)
    h.longPress(inFiles)
    const shareAction = (await h.waitNodes((l) => h.byId(l, 'com.google.android.documentsui:id/action_menu_share'), { timeout: 6000 })).hit
    assert.ok(shareAction, 'Files app: no Share action for the selected file')
    h.tapNode(shareAction)
    const offered = await h.waitNodes((l) => l.find((n) => /intentresolver/.test(n.package || '') && /^Forsion/.test(n.text || '')), { timeout: 10000 })
    assert.ok(offered.hit, `the system share sheet does not offer the app (targets: ${offered.nodes.filter((n) => /intentresolver/.test(n.package || '') && n.text).map((n) => n.text).join(', ')})`)
    await h.pause(500)
    shot('28-system-share-sheet')
    h.tapAt(offered.hit.rect.cx, offered.hit.rect.top - 75) // its icon, above the label
    const fileSheet = await destination(['new-chat', 'session'])
    assert.ok(fileSheet.some((n) => (n.text || '').includes('1 个文件')), 'the sheet does not say a file is being shared')
    shot('28b-share-file-sheet')
    await tapId('nativeSheet.item.new-chat', fileSheet)
    await waitSheet(false)
    assert.ok(await h.waitPage(cdp, `(${chips}).includes(${JSON.stringify(PICK.small.name)})`, 12000), `the shared document was not attached (chips: ${await cdp.eval(chips)}; toasts: ${await cdp.eval(toasts)})`)
    unsent(sent)
    shot('29-share-file')
    // (5) what another app must not be able to make us attach: a raw path, anything from our own providers, and an
    // address that only looks like someone else's — the WebView resolves `..` before it asks the local server, which
    // would turn the last two into that server's raw-file route for this app's own private files (the sign-in is there).
    // Each is named in the "not added" toast; there is nothing left to place, so no sheet, and the composer keeps what it had.
    const had = await cdp.eval(chips)
    const prefs = `data/data/${PKG}/shared_prefs/CapacitorStorage.xml`
    for (const [uri, name] of [
      [`file:///sdcard/Download/${PICK.small.name}`, PICK.small.name],
      [`content://${PKG}.fileprovider/root/${prefs}`, 'CapacitorStorage.xml'],
      [`content://x/../../_capacitor_file_/${prefs}`, 'CapacitorStorage.xml'],
      [`content://x/%2e%2e/%2e%2e/_capacitor_file_/${prefs}`, 'CapacitorStorage.xml'],
    ]) {
      await closeToasts() // the same name is refused more than once: each case reads its own toast
      share('-t', 'text/plain', '--eu', 'android.intent.extra.STREAM', uri)
      assert.ok(await h.waitPage(cdp, `[...document.querySelectorAll('.ntf-text')].some((e) => e.textContent.includes('没有添加') && e.textContent.includes(${JSON.stringify(name)}))`, 10000), `no refusal toast for ${uri} (toasts: ${await cdp.eval(toasts)})`)
      assert.equal(sheetOpen(ui()), false, `a sheet opened for ${uri}`)
      assert.deepEqual(await cdp.eval(chips), had, `the composer changed for ${uri}`)
      assert.ok(resumed(), 'the app is not in front')
      await h.pause(600)
    }
    // (6) → a note: the text as it came, in a note named after its first line (on the device's own vault: no server in it)
    const side = await cdp.eval('window.amadeusVaultMode.side')
    const vaultSide = switchVault
    const NOTE = 'E2E shared note'
    await closeToasts() // the refusals above: they sit where the note's first line is
    try {
      if (side !== 'local') await vaultSide('local')
      await cdp.eval(`window.amadeus.deletePage?.(${JSON.stringify(`${NOTE}.md`)}).then(() => true, () => true)`) // an earlier run's
      shareText(NOTE)
      await destination(['new-chat', 'session', 'note'], 'note')
      assert.ok(await h.waitPage(cdp, `window.amadeus.readTextFile(${JSON.stringify(`${NOTE}.md`)}).then((t) => t === ${JSON.stringify(`${NOTE}\n`)}, () => false)`, 10000), `the note was not written (toasts: ${await cdp.eval(toasts)})`)
      assert.ok(await h.waitPage(cdp, `[...document.querySelectorAll('.ntf-text')].some((e) => e.textContent.includes('已存为笔记「${NOTE}」'))`, 6000), `no receipt for the note (toasts: ${await cdp.eval(toasts)})`)
      // … and the user is taken to it: the note is the page on screen, its text in the editor
      assert.ok(await h.waitPage(cdp, `!document.querySelector('.t2c-ta') && [...document.querySelectorAll('[contenteditable="true"]')].some((e) => e.textContent.includes(${JSON.stringify(NOTE)}))`, 10000),
        `the note did not open (editable: ${await cdp.eval(`JSON.stringify([...document.querySelectorAll('[contenteditable]')].map((e) => e.className + ':' + e.textContent.slice(0, 40)))`)})`)
      assert.equal(textOf(ui(), 'nativeChrome.title'), NOTE, 'the top bar does not name the note')
      await closeToasts()
      await h.pause(600)
      shot('30-share-note')
    } finally {
      await cdp.eval(`window.amadeus.deletePage?.(${JSON.stringify(`${NOTE}.md`)}).then(() => true, () => true)`).catch(() => {})
      if (side !== 'local') await vaultSide(side)
    }
    // (7) what the task is started with again when it comes back from Recents is its last intent — not a second share
    // (the plugin says so in the log: the absence of a sheet alone would also be what a share that never arrived looks like)
    const skips = (why) => h.adb('logcat', '-d', '-s', 'ShareInbox:D').split('\n').filter((l) => l.includes('not a new share') && l.includes(why)).length
    await openChat('E2E Session One') // back from the note
    await setDraft('')
    let skipped = skips('from Recents')
    share('-f', '0x10100000', '-t', 'text/plain', '--es', 'android.intent.extra.TEXT', "'Old share'") // NEW_TASK | LAUNCHED_FROM_HISTORY
    await h.pause(3000)
    assert.equal(sheetOpen(ui()), false, 'an intent replayed from Recents was taken as a new share')
    assert.equal(await cdp.eval(draft), '')
    assert.equal(skips('from Recents'), skipped + 1, 'the replayed intent did not reach the plugin (flag stripped?)')
    // (8) cold: the app is not running. The share starts it and is kept until the page gets to listen.
    const boot = async () => {
      cdp = await h.connect(PKG)
      await cdp.send('Page.enable')
      await installStub(cdp)
      assert.ok(await h.waitPage(cdp, dom.shellUp, 30000), 'shell did not mount after the cold start')
    }
    cdp.close()
    h.adb('shell', 'am', 'force-stop', PKG)
    shareText('Cold share')
    await boot()
    const cold = await waitSheet(true, 30000)
    assert.equal(textOf(cold, 'nativeSheet.title'), '分享到 Forsion')
    assert.ok(cold.some((n) => (n.text || '').includes('Cold share')), 'the sheet does not say what is being shared')
    await tapId('nativeSheet.item.new-chat', cold)
    await waitSheet(false)
    assert.ok(await h.waitPage(cdp, `${draft} === 'Cold share'`, 10000), `the cold share did not reach the message box (draft: ${JSON.stringify(await cdp.eval(draft))})`)
    // (9) … and it is acted on once: the system kills the app in the background, the user comes back, the activity is
    // re-created with that same launch intent — no second sheet.
    cdp.close()
    skipped = skips('activity recreated')
    h.key(3) // home: the activity saves its state
    await h.pause(1500)
    const pid = () => h.adb('shell', 'pidof', PKG, '||', 'true').trim()
    h.adb('shell', 'am', 'kill', PKG)
    await h.pause(800)
    if (pid()) { runAs('kill', '-9', pid()); await h.pause(800) } // not cached yet (a service still bound): end it like the low-memory killer would
    assert.equal(pid(), '', 'the backgrounded app was not killed')
    h.adb('shell', 'am', 'start', '-n', ACTIVITY)
    await boot()
    await h.pause(4000)
    assert.equal(sheetOpen(ui()), false, 'the launch share came back after the activity was re-created')
    assert.equal(skips('activity recreated'), skipped + 1, 'the activity was not re-created with the share as its launch intent: this case proved nothing')
    await reload() // a clean stubbed boot (the cold starts' first requests went out before the stub)
  })
  // Leave a clean stage (see the same block before the voice check): no attachments, no toast over the drawer's top.
  try {
    await cdp.eval(`(async () => { for (const sel of ['.t2c-tilerow .att-tile:not(.is-leaving) .att-tile-x', '.ntf-close']) for (let i = 0; i < 8; i++) {
      const b = document.querySelector(sel); if (!b) break; b.click(); await new Promise((r) => setTimeout(r, 150)) } return true })()`)
  } catch { /* page reloading */ }

  await check('project selector (new chat): native list, pick a cloud project, add-cloud opens a prompt', async () => {
    await tanguDrawer()
    await tapEl(`document.querySelector('.mb-drawer--left [data-act="list-fab"]')`)
    assert.ok(await h.waitPage(cdp, `!(${drawerOpen}) && !!document.querySelector('.project-pill')`, 6000), 'new chat composer has no project pill')
    await h.pause(600)
    await tapEl("document.querySelector('.project-pill')")
    let list = await waitSheet(true)
    const got = ids(list)
    const alpha = got.find((x) => x.startsWith('ws:') && x.endsWith('E2E Alpha'))
    assert.ok(alpha && got.some((x) => x.endsWith('E2E Beta')) && got.includes('add-cloud'), `project ids: ${got}`)
    assert.equal(await cdp.eval("!!document.querySelector('.project-pill.is-open')"), false, 'web project menu opened as well')
    shot('24-project-sheet-light')
    await tapId(`nativeSheet.item.${alpha}`, list)
    await waitSheet(false)
    assert.ok(await h.waitPage(cdp, "document.querySelector('.project-pill')?.textContent.includes('E2E Alpha')", 4000), 'pill does not show the picked project')
    await tapEl("document.querySelector('.project-pill')")
    list = await waitSheet(true)
    assert.equal(h.byId(list, `nativeSheet.item.${alpha}`).checked, 'true', 'picked project not checked')
    const sent = stubLog.length
    await tapId('nativeSheet.item.add-cloud', list)
    list = await waitSheet(true)
    assert.ok(h.byId(list, 'nativeSheet.prompt.field'), 'add-cloud prompt missing')
    h.key(4)
    await h.pause(400)
    if (sheetOpen(ui())) h.key(4)
    await waitSheet(false)
    await h.pause(400)
    assert.ok(!stubLog.slice(sent).some((l) => /^POST \S+\/agent\/projects/.test(l)), 'cancel created a project')
  })

  // A conversation page is the one page on a phone whose ⋯ has rows of its own (2026-11-18): the conversation's —
  // pin, rename, archive, then find in it — under its name, and nothing global (no "New tab", no theme, no command
  // panel, no plugin command: those live elsewhere now).
  await check('direct chat: the top bar is the contact (avatar, name, status under it), "Topics 1" on the right opens the topics in the native sheet; the page draws no contact bar of its own', async () => {
    dm.on = true
    sessions.push(dmSolo, dmTopic)
    configs[dmSolo.id] = { ...dmSolo.agent_config }; configs[dmTopic.id] = { ...dmTopic.agent_config }
    try {
      await reload()
      await tanguDrawer()
      const agentRow = "[...document.querySelectorAll('.mb-drawer--left .t2s-srow')].find((e) => e.querySelector('.t2s-srow-title')?.textContent === 'E2E Agent')"
      assert.ok(await h.waitPage(cdp, `!!${agentRow}`, 8000), 'no E2E Agent row in the list')
      await tapEl(agentRow)
      assert.ok(await h.waitPage(cdp, "!!document.querySelector('.t2-chat-view[data-dm] #tocmsg-e2e-d2')", 10000), `the direct chat did not open (requests: ${stubLog.slice(-6).join(' | ')})`)
      const bar = await h.waitNodes((l) => (h.byId(l, 'nativeChrome.titleAvatar') && h.byId(l, 'nativeChrome.chip') ? l : null), { timeout: 8000 })
      assert.ok(bar.hit, `no contact avatar / topics chip on the bar: ${ids(bar.nodes)}`)
      const l = ui()
      assert.equal(textOf(l, 'nativeChrome.title'), 'E2E Agent', 'the bar\'s name is not the contact')
      assert.ok(textOf(l, 'nativeChrome.titleSub'), 'no status under the name')
      const av = h.byId(l, 'nativeChrome.titleAvatar').rect, sub = h.byId(l, 'nativeChrome.titleSub').rect, name = h.byId(l, 'nativeChrome.title').rect
      assert.ok(av.right <= name.left + 2 && sub.top >= name.bottom - 2, `avatar before the name, status under it: ${JSON.stringify({ av, name, sub })}`)
      assert.match(rowLabel(l, 'nativeChrome.chip') || textOf(l, 'nativeChrome.chip') || '', /1/, 'the chip does not count one topic')
      assert.equal(await cdp.eval("!!document.querySelector('.t2-dm-bar')"), false, 'a web contact bar under the native one')
      shot('05b-direct-chat-bar-light')
      await tapId('nativeChrome.chip')
      const sheet = await waitSheet(true)
      assert.ok(h.byId(sheet, 'nativeSheet.item.e2e-dm-t1'), `the topics sheet has no topic row: ${ids(sheet)}`)
      shot('05b-direct-chat-topics-sheet')
      h.adb('shell', 'input', 'keyevent', 'KEYCODE_BACK')
      await waitSheet(false)
    } finally {
      dm.on = false
      for (const id of [dmSolo.id, dmTopic.id]) { const i = sessions.findIndex((x) => x.id === id); if (i >= 0) sessions.splice(i, 1); delete configs[id] }
      await reload()
    }
  })

  await check('chat page ⋯: titled by the conversation; pin / rename / archive, then find in it; pin round-trips; nothing global', async () => {
    await openChat('E2E Session One')
    const title = textOf(ui(), 'nativeChrome.title')
    const open = async () => {
      assert.ok((await h.waitNodes((l) => h.byId(l, 'nativeChrome.more'), { timeout: 6000 })).hit, 'no ⋯ on a conversation page')
      await tapId('nativeChrome.more')
      return waitSheet(true)
    }
    let list = await open()
    const rows = ids(list)
    const pinRow = rows.includes('page:unpin') ? 'page:unpin' : 'page:pin'
    assert.deepEqual(rows.map((x) => x.replace(/^page:un/, 'page:')), ['page:pin', 'page:rename', 'page:archive', 'page:find'], `the conversation's ⋯ rows: ${rows}`)
    assert.ok(!rows.some((x) => x.startsWith('cmd:') || x.startsWith('rb-') || x === 'tab:new'), `global rows in the conversation's ⋯: ${rows}`)
    assert.equal(textOf(list, 'nativeSheet.title'), title, `the sheet is not titled by the conversation ("${textOf(list, 'nativeSheet.title')}" vs "${title}")`)
    const sec = (id) => h.byId(list, `nativeSheet.item.${id}`).rect.top
    assert.ok(sec('page:find') > sec('page:archive'), 'find is not after archive')
    assert.equal(rowLabel(list, 'nativeSheet.item.page:find'), '在这条对话里查找')
    shot('05c-chat-more-sheet-light')
    // pin → the row turns to unpin → back as it was
    await tapId(`nativeSheet.item.${pinRow}`, list)
    await waitSheet(false)
    list = await open()
    const flipped = pinRow === 'page:pin' ? 'page:unpin' : 'page:pin'
    assert.ok(h.byId(list, `nativeSheet.item.${flipped}`), `pin did not flip (${ids(list)})`)
    await tapId(`nativeSheet.item.${flipped}`, list)
    await waitSheet(false)
    // find: the find bar opens on the page (inside the screen, under the capsules)
    list = await open()
    await tapId('nativeSheet.item.page:find', list)
    await waitSheet(false)
    assert.ok(await h.waitPage(cdp, "!!document.querySelector('.amx-findbar')", 5000), 'find did not open the find bar')
    const bar = await elRect("document.querySelector('.amx-findbar')")
    const capL = h.byId(ui(), 'nativeChrome.capLeft')
    shot('05d-chat-find-bar')
    console.log(`  webview: ${JSON.stringify(await cdp.eval("({ ua: (navigator.userAgent.match(/Chrome\\/[\\d.]+/) || [''])[0], currentCSSZoom: 'currentCSSZoom' in document.body, bodyZoom: getComputedStyle(document.body).zoom, innerWidth })"))}`)
    // with a word typed (what a person sees): the bar stays put and the text is on screen
    if (!(await cdp.eval("document.activeElement === document.querySelector('.amx-findbar input')"))) await tapEl("document.querySelector('.amx-findbar input')")
    await h.pause(300)
    h.adb('shell', 'input', 'text', 'E2E')
    await h.pause(900)
    const barTyped = await elRect("document.querySelector('.amx-findbar')")
    const inpTyped = await elRect("document.querySelector('.amx-findbar input')")
    console.log(`  find bar ${fmt(bar)}; typed "E2E": bar ${fmt(barTyped)}, input ${fmt(inpTyped)}, value "${await cdp.eval("document.querySelector('.amx-findbar input')?.value")}", screen ${screen.w}x${screen.h}`)
    shot('05d2-chat-find-typed-light')
    if (imeShown()) { h.key(4); await h.pause(700) } // the keyboard goes first; the Back under test comes next
    assert.ok(bar &&bar.top >= 0 && bar.bottom <= screen.h && (!capL || bar.top >= capL.rect.bottom - 2), `the find bar is off screen or under the capsules (${bar && fmt(bar)}, capsule ${capL && fmt(capL.rect)})`)
    const sideways = bar.left < -1 || bar.right > screen.w + 1 ? `the find bar runs off the screen sideways (${fmt(bar)} on a ${screen.w}px screen)` : null
    if (sideways) console.log(`  ${sideways}`)
    const where = async () => JSON.stringify({ bar: await cdp.eval("!!document.querySelector('.amx-findbar')"), nav: await cdp.eval(nav), space: await cdp.eval("document.querySelector('.mb-shell')?.dataset.space"), ime: imeShown(), focus: await cdp.eval("document.activeElement?.tagName + '.' + String(document.activeElement?.className || '').slice(0, 30)") })
    console.log(`  find bar open: ${await where()}`)
    h.key(4)
    await h.pause(800)
    const back1 = JSON.parse(await where())
    console.log(`  after Back #1: ${JSON.stringify(back1)}`)
    // system Back with the find bar up closes the bar and stays on the conversation (it belongs to this page)
    const backIssue = back1.bar || back1.nav !== 'detail' ? `system Back with the find bar up did not just close it: ${JSON.stringify(back1)}` : null
    if (await cdp.eval("!!document.querySelector('.amx-findbar')")) { h.key(4); await h.pause(800); console.log(`  after Back #2: ${await where()}`) }
    assert.ok(await h.waitPage(cdp, "!document.querySelector('.amx-findbar')", 4000), 'control: the find bar did not close')
    const after = await cdp.eval(nav)
    console.log(`  after closing the find bar: nav ${after}`)
    if (after !== 'detail') await openChat('E2E Session One') // the Backs that closed it went one level further
    // … also with the focus in the message box (keyboard put away, focus left there): the find command steps aside for a
    // code editor that has the focus, and the chat's input is not one of those
    const field = "document.querySelector('.mb-main .t2c-input-wrap textarea, .mb-main .t2c-input-wrap [contenteditable=\\'true\\'], .mb-main .t2c-input-wrap [contenteditable=\\'\\']')"
    await tapEl(field)
    for (let i = 0; i < 20 && !imeShown(); i++) await h.pause(150)
    await h.pause(500)
    // (putting the keyboard away with Back also takes the focus out of the box — measured 2026-11-19: activeElement = BODY —
    //  so ⋯ is opened with the keyboard still up, the one way the focus is in the box when find is asked for)
    const focusOf = () => cdp.eval(`(() => { const a = document.activeElement; const f = ${field}; return { field: !!a && !!f && (a === f || f.contains(a)), tag: a?.tagName || null, cls: String(a?.className || '').slice(0, 60), cm: !!a?.closest?.('.cm-editor') } })()`)
    const focus = await focusOf()
    console.log(`  focus before ⋯: ${JSON.stringify(focus)}, keyboard ${imeShown() ? 'up' : 'down'}`)
    assert.ok(focus.field, `control: a tap on the message box did not put the focus there (${JSON.stringify(focus)})`)
    shot('05e0-chat-input-focused')
    list = await open()
    console.log(`  focus with ⋯ open: ${JSON.stringify(await focusOf())}, keyboard ${imeShown() ? 'up' : 'down'}`)
    await tapId('nativeSheet.item.page:find', list)
    await waitSheet(false)
    assert.ok(await h.waitPage(cdp, "!!document.querySelector('.amx-findbar')", 5000), 'find did not open the find bar with the focus in the message box')
    await h.pause(400)
    const bar2 = await elRect("document.querySelector('.amx-findbar')")
    const capL2 = h.byId(ui(), 'nativeChrome.capLeft')
    assert.ok(bar2 && bar2.top >= 0 && bar2.bottom <= screen.h && (!capL2 || bar2.top >= capL2.rect.bottom - 2), `with the focus in the message box the find bar is off screen or under the capsules (${bar2 && fmt(bar2)}, capsule ${capL2 && fmt(capL2.rect)})`)
    shot('05e-chat-find-bar-from-input')
    assert.ok(bar2.left >= -1 && bar2.right <= screen.w + 1, `with the focus in the message box the find bar runs off the screen sideways (${fmt(bar2)} on a ${screen.w}px screen)`)
    if (imeShown()) { h.key(4); await h.pause(600) }
    h.key(4)
    await h.pause(600)
    if (await cdp.eval("!!document.querySelector('.amx-findbar')")) { h.key(4); await h.pause(600) }
    // … and on the session list (first level) through avatar → command panel → "Find in page": the bar lands in the same
    // place (under the capsule row, inside the screen); opening a conversation from the list closes it
    await tanguDrawer()
    assert.equal(await cdp.eval(nav), 'list', 'control: not on the session list')
    await paletteRun('find', '页内查找')
    assert.ok(await h.waitPage(cdp, "!!document.querySelector('.amx-findbar')", 5000), 'find in page (command panel) did not open the find bar on the list')
    await h.pause(400)
    const bar3 = await elRect("document.querySelector('.amx-findbar')")
    const capL3 = h.byId(ui(), 'nativeChrome.capLeft')
    console.log(`  list level: find bar ${fmt(bar3)} (data-phone ${await cdp.eval("document.querySelector('.amx-findbar')?.hasAttribute('data-phone')")}), capsule bottom ${capL3 && capL3.rect.bottom}; from the conversation ${fmt(bar)}`)
    shot('05f-list-find-bar')
    const listIssue = !(bar3.top >= 0 && bar3.left >= -1 && bar3.right <= screen.w + 1 && (!capL3 || bar3.top >= capL3.rect.bottom - 2)) ? `on the list the find bar is off screen or under the capsules (${fmt(bar3)})` : null
    if (imeShown()) { h.key(4); await h.pause(600) }
    await tapEl(rowExpr('E2E Session One'))
    await h.pause(1200)
    const leftOpen = await cdp.eval("!!document.querySelector('.amx-findbar')")
    console.log(`  after opening a conversation from the list: nav ${await cdp.eval(nav)}, bar ${leftOpen}`)
    const listLeave = leftOpen ? 'opening a conversation from the list did not close the find bar' : null
    assert.deepEqual([sideways, backIssue, listIssue, listLeave].filter(Boolean), [], 'the find bar (opened from ⋯)')
  })

  // 2026-11-18: on a phone ⋯ holds only the page's own things. The two global switches it carried (theme, command panel)
  // went into the avatar menu after settings; the other launchers (store, achievements, feedback…) into the last group of
  // the dock's "all" sheet (`go:<id>`). The check keeps its first words (`ONLY='more sheet runs'`).
  await check('more sheet runs a command (theme mode) — from the Me page now; the Apps page holds the launchers; dark renders', async () => {
    await goHome()
    const mode = await cdp.eval(dom.mode)
    // the Apps page: the Spaces as tiles, then the launchers that left ⋯ (the store first), then "choose frequent"
    await openPhonePage('apps')
    let rows = JSON.parse(await pageRows())
    assert.equal(rows[0], 'rb-market', `the store does not lead the Apps page's rows (${rows})`)
    assert.equal(rows.at(-1), 'choose-frequent', `"choose frequent" is not the last row (${rows})`)
    for (const gone of ['rb-mode', 'rb-cmd', 'rb-settings', 'rb-account', 'rb-achievements', 'rb-feedback']) assert.ok(!rows.includes(gone), `"${gone}" on the Apps page (${rows})`)
    assert.equal(textOf(ui(), 'nativeChrome.title'), '应用')
    /** Scrolled to its end, the page's last row ends above the native dock (the page runs under the dock's glass). */
    const lastRowClear = async (id) => {
      await cdp.eval("(document.querySelector('.mb-phonepage').scrollTop = 1e6, true)"); await h.pause(400)
      const r = await elRect(pageRowExpr(id))
      const dockTop = h.byId(ui(), 'nativeChrome.dock').rect.top
      await cdp.eval("(document.querySelector('.mb-phonepage').scrollTop = 0, true)")
      assert.ok(r.bottom <= dockTop, `the ${id} row ends under the dock (${fmt(r)}, dock top ${dockTop})`)
    }
    await lastRowClear('choose-frequent')
    shot('05-apps-page-light')
    h.key(4)
    assert.ok(await h.waitPage(cdp, homeShown, 5000), 'system back on the Apps page did not go Home')
    // the Me page: theme and the command panel after settings (no ⋯ on Home to hold them); achievements / feedback after those
    assert.ok(!h.byId(ui(), 'nativeChrome.more'), 'a ⋯ on Home')
    await openPhonePage('me')
    assert.ok(await h.waitPage(cdp, `!!${pageRowExpr('logout')}`, 6000), `the Me page's account rows did not arrive (${await pageRows()})`)
    rows = JSON.parse(await pageRows())
    assert.ok(rows.includes('rb-mode'), `theme mode missing from the Me page (${rows})`)
    // same name as on the desktop, minus the keyboard shortcut a phone does not have ("Search" hid it: 2026-10-13)
    assert.equal(await cdp.eval(`${pageRowExpr('rb-cmd')}?.querySelector('.pp-row-title')?.textContent`), '命令面板')
    assert.ok(rows.indexOf('rb-mode') > rows.indexOf('rb-settings') && rows.indexOf('rb-cmd') > rows.indexOf('rb-settings'), `theme / command panel not after settings (${rows})`)
    assert.ok(rows.indexOf('rb-achievements') > rows.indexOf('rb-cmd') && rows.includes('rb-feedback'), `achievements / feedback not after the switches (${rows})`)
    assert.ok(!rows.includes('tab:new'), `"New tab" on the Me page (${rows})`)
    await lastRowClear('logout')
    shot('05-me-page-light')
    // Me → command panel → system Back: the panel closes and the person is still on the page they were on
    await openPalette()
    await h.pause(400)
    if (imeShown()) { h.key(4); await h.pause(700) } // that Back is the keyboard's
    assert.ok(await cdp.eval("!!document.querySelector('.cmd-input')"), 'putting the keyboard away closed the command panel')
    h.key(4)
    assert.ok(await h.waitPage(cdp, "!document.querySelector('.cmd-input')", 4000), 'system Back did not close the command panel')
    await h.pause(500)
    assert.ok(resumed(), 'system Back on the command panel left the app')
    assert.ok(await cdp.eval(phonePageOpen('me')), 'system Back on the command panel also closed the Me page')
    await pageItem('me', 'rb-mode')
    assert.equal(await h.waitPage(cdp, `(${dom.mode}) !== ${JSON.stringify(mode)} && (${dom.mode})`, 5000), 'dark')
    await h.pause(700) // the bar repaints from the MutationObserver
    shot('07-me-page-dark')
    h.key(4)
    assert.ok(await h.waitPage(cdp, homeShown, 5000), 'system back on the Me page did not go Home')
    await h.pause(500)
    shot('06-shell-dark')
    await openPhonePage('apps')
    shot('07-apps-page-dark')
    h.key(4)
    assert.ok(await h.waitPage(cdp, homeShown, 5000), 'system back on the Apps page did not go Home')
    assert.equal(await cdp.eval(dom.mode), 'dark', 'leaving the pages must not run anything')
    const closeTabs = await tabsSheet()
    shot('08-tabs-sheet-dark')
    await closeTabs()
  })

  // The command panel from the avatar menu (walk 2026-11-19, f): the answer comes from a touch on the native sheet, not on
  // the page, and the WebView asks for a keyboard only on a focus that follows a touch on the page — so the panel's field
  // got the caret and no keyboard (focusing it again did nothing either). Once the sheet is gone the page asks for the
  // keyboard natively (NativeSheet.showKeyboard), which waits for the activity window to have its focus back. A phone also
  // has no keys for the shortcut chips. Three times in a row, up to 8 s each (the emulator stalls ~1 s while the sheet's
  // window goes); a miss carries the system's ImeTracker lines, which name the phase a request failed at
  // (PHASE_CLIENT_VIEW_SERVED = asked before the window had its focus back). Measured before the native ask: 1 in 10.
  await check('command panel from the avatar: the keyboard comes up with it; no shortcut chips or key legend', async () => {
    for (let run = 1; run <= 3; run++) {
      await goHome()
      if (imeShown()) { h.key(4); await h.pause(600) }
      h.adb('logcat', '-c')
      await openPalette()
      for (const end = Date.now() + 8000; Date.now() < end && !imeShown();) await h.pause(150)
      const shown = imeShown()
      const look = await cdp.eval("({ focus: document.activeElement?.classList.contains('cmd-input') || false, chips: document.querySelectorAll('.cmd-panel .cmd-hotkey').length, keys: document.querySelectorAll('.cmd-panel .cmd-foot kbd').length, rows: document.querySelectorAll('.cmd-panel .cmd-item').length })")
      if (run === 1) shot('05b-palette-keyboard')
      try {
        const ime = shown ? '' : h.adb('logcat', '-d', '-s', 'ImeTracker').split('\n').filter((l) => /forsion/.test(l)).slice(-4).map((l) => l.replace(/^.*ImeTracker: /, '')).join(' | ')
        assert.ok(shown, `run ${run}: no keyboard with the command panel open (${JSON.stringify(look)}; ImeTracker: ${ime || 'nothing'})`)
        assert.ok(look.focus, `run ${run}: the command panel's field does not have the focus (${JSON.stringify(look)})`)
        assert.ok(look.rows > 5 && look.chips === 0 && look.keys === 0, `shortcut chips / key legend on a phone (${JSON.stringify(look)})`)
      } finally {
        if (imeShown()) { h.key(4); await h.pause(700) }
        if (await cdp.eval("!!document.querySelector('.cmd-input')")) { h.key(4); await h.waitPage(cdp, "!document.querySelector('.cmd-input')", 4000) }
      }
    }
  })

  // A conversation held sideways (walk 2026-11-19, g): "the right capsule covers a user message", and turned back the
  // phone showed the list rather than the conversation. Measured on 2026-11-19: scrolled to its top the stream keeps the
  // capsules' room (nothing under them); as it opens — at its end — the reply pushes the first user message up under the
  // right capsule (sideways the capsule row is a fifth of the height). That is the floating chrome's design (content
  // passes under the glass capsules, as in portrait), so only the room at the top is asserted; the end and the level
  // the phone lands on when turned back (the list, today) are logged — both wait on a decision.
  await check('landscape conversation: scrolled to its top no message under a capsule; turned back it is still the conversation', async () => {
    await openChat('E2E Session One')
    const accel = h.adb('shell', 'settings', 'get', 'system', 'accelerometer_rotation').trim()
    const turn = (r) => { h.adb('shell', 'settings', 'put', 'system', 'accelerometer_rotation', '0'); h.adb('shell', 'settings', 'put', 'system', 'user_rotation', String(r)) }
    const bubbles = async () => {
      const list = ui()
      const wv = webViewNode(list)
      const caps = ['nativeChrome.capLeft', 'nativeChrome.capRight'].map((id) => h.byId(list, id)).filter(Boolean).map((n) => n.rect)
      const page = await cdp.eval(`(() => [...document.querySelectorAll('.mb-main .t2-userwrap')].map((w) => { const el = w.querySelector('.t2-user') || w; const r = el.getBoundingClientRect()
        let z = 1; if (!('currentCSSZoom' in Element.prototype)) for (let e = el; e; e = e.parentElement) z *= parseFloat(getComputedStyle(e).zoom) || 1
        return { l: r.left * z, t: r.top * z, r: r.right * z, b: r.bottom * z, dpr: devicePixelRatio, text: el.textContent.trim().slice(0, 16) } }))()`)
      const px = page.map((u) => ({ left: Math.round(wv.rect.left + u.l * u.dpr), top: Math.round(wv.rect.top + u.t * u.dpr), right: Math.round(wv.rect.left + u.r * u.dpr), bottom: Math.round(wv.rect.top + u.b * u.dpr), text: u.text }))
      const under = px.filter((u) => caps.some((c) => u.left < c.right && u.right > c.left && u.top < c.bottom && u.bottom > c.top))
      return { caps, users: px, under, wv: wv.rect }
    }
    let turned = false
    let back = null
    try {
      turn(1); turned = true
      const wide = await h.waitNodes((l) => { const wv = webViewNode(l); return wv && wv.rect.right - wv.rect.left > wv.rect.bottom - wv.rect.top && h.byId(l, 'nativeChrome.capRight') ? l : null }, { timeout: 10000 })
      assert.ok(wide.hit, 'the app did not turn sideways (or no right capsule)')
      await h.pause(1500)
      const st = await cdp.eval("({ nav: document.querySelector('.mb-shell')?.dataset.nav, wide: document.querySelector('.mb-shell')?.hasAttribute('data-wide') })")
      const rest = await bubbles()
      shot('03s-landscape-chat-rest')
      console.log(`  sideways: ${JSON.stringify(st)} capsules ${rest.caps.map(fmt).join(' ')}; user bubbles ${JSON.stringify(rest.users)}`)
      await cdp.eval("(() => { const s = document.querySelector('.mb-main .t2-stream'); if (s) s.scrollTop = 0; return true })()")
      await h.pause(800)
      const top = await bubbles()
      shot('03t-landscape-chat-top')
      console.log(`  scrolled to the top: user bubbles ${JSON.stringify(top.users)}; under a capsule: ${JSON.stringify(top.under)}`)
      console.log(`  at its end, under a capsule: ${JSON.stringify(rest.under)}`)
      assert.deepEqual(top.under, [], `scrolled to its top, a user message is under a capsule (${JSON.stringify(top.under)} vs ${top.caps.map(fmt).join(' ')})`)
    } finally {
      if (turned) {
        turn(0)
        await h.waitNodes((l) => { const wv = webViewNode(l); return wv && wv.rect.bottom - wv.rect.top > wv.rect.right - wv.rect.left ? l : null }, { timeout: 10000 })
        await h.pause(1500)
        back = await cdp.eval("({ nav: document.querySelector('.mb-shell')?.dataset.nav, view: document.querySelector('.mb-main > .mb-view')?.dataset.view })")
        console.log(`  turned back: ${JSON.stringify(back)}`)
        shot('03u-portrait-again')
        if (back?.nav === 'detail') { h.key(4); await h.pause(900) } // back on the list, where the checks after this one start
        h.adb('shell', 'settings', 'put', 'system', 'accelerometer_rotation', accel || '0')
      }
    }
    // walk 2026-11-19, g: it was opened in portrait, so turning back lands on it again — not on the list the wide layout docked
    assert.deepEqual(back, { nav: 'detail', view: 'chat' }, `turned back, the phone is not on the conversation it was on (${JSON.stringify(back)})`)
  })

  await check('page reload dismisses an open native sheet and the bar comes back', async () => {
    // a first-level page has no ⋯ on a phone and the avatar menu became the Me page: the Apps page's "choose frequent" is the sheet to leave open
    await openPhonePage('apps')
    await tapEl(pageRowExpr('choose-frequent'))
    await waitSheet(true)
    await reload()
    assert.ok(!sheetOpen(ui()), 'sheet survived the reload')
  })

  const FOLDER = `E2E${Date.now() % 1000000}` // unique per run; dissolved again below
  const folderTiles = `[...document.querySelectorAll('.hp-tile')].filter((e) => e.textContent.includes('${FOLDER}')).length`
  await check('prompt (askString): homepage "new folder" returns typed text to the web side', async () => {
    await goHome()
    assert.equal(await cdp.eval(folderTiles), 0, 'fixture name already present')
    const openPrompt = newFolderPrompt
    await openPrompt()
    let list = await waitSheet(true)
    assert.ok(h.byId(list, 'nativeSheet.prompt.field'), 'prompt field missing')
    await h.pause(500)
    shot('09-prompt-keyboard')
    // clear the prefilled name, type ours, confirm with the IME action (Done)
    for (let i = 0; i < 12; i++) h.key(67)
    h.adb('shell', 'input', 'text', FOLDER)
    await h.pause(300)
    h.key(66)
    let closed = await h.waitNodes((l) => (!sheetOpen(l) ? l : null), { timeout: 3000 })
    if (!closed.hit) { await tapId('nativeSheet.prompt.ok'); closed = await h.waitNodes((l) => (!sheetOpen(l) ? l : null), { timeout: 3000 }) }
    assert.ok(closed.hit, 'prompt did not close')
    assert.ok(await h.waitPage(cdp, `(${folderTiles}) > 0`, 5000), 'typed folder name did not reach the web side')
    await h.pause(400)
    shot('10-prompt-result')
    // cancel path: system back = nothing created
    const count = await cdp.eval(folderTiles)
    await openPrompt()
    list = await waitSheet(true)
    h.key(4) // first back may only hide the IME
    await h.pause(400)
    if (sheetOpen(ui())) h.key(4)
    await waitSheet(false)
    assert.ok(resumed(), 'back left the app')
    assert.equal(await cdp.eval(folderTiles), count, 'cancel changed the folders')
  })
  // Also the cleanup: the fixture folder is dissolved through the homepage folder menu (state-driven hook).
  await check('homepage folder menu (useNativeSheetMenu): native sheet titled with the folder, dissolve runs', async () => {
    assert.ok(await cdp.eval(`(${folderTiles}) > 0`), 'fixture folder missing (prompt check failed?)')
    await cdp.eval(`(() => { const el = [...document.querySelectorAll('.hp-tile')].find((e) => e.textContent.includes('${FOLDER}')); const r = el.getBoundingClientRect()
      el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 8, clientY: r.top + 8 })); return true })()`)
    const list = await waitSheet(true)
    assert.equal(textOf(list, 'nativeSheet.title'), FOLDER)
    assert.deepEqual(ids(list), ['rename', 'dissolve'])
    assert.equal(await cdp.eval("!!document.querySelector('.ctx-menu')"), false, 'web menu rendered as well')
    shot('11a-folder-menu-native')
    await tapId('nativeSheet.item.dissolve', list)
    await waitSheet(false)
    assert.ok(await h.waitPage(cdp, `(${folderTiles}) === 0`, 5000), 'folder not dissolved')
  })
  try { await cdp.eval("(document.querySelector('.hp-organizer-stage')?.click(), true)") } catch { /* creating a folder opened the organizer layer */ }
  if (failed) { // a failed run must not leave fixture folders behind: dissolve through the web menu if present
    try {
      await cdp.eval(`(async () => { const el = [...document.querySelectorAll('.hp-tile')].find((e) => e.textContent.includes('${FOLDER}')); if (!el) return true
        el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 })); await new Promise((r) => setTimeout(r, 300))
        document.querySelectorAll('.ctx-menu button')[1]?.click(); return true })()`)
      if (sheetOpen(ui())) await tapId('nativeSheet.item.dissolve')
    } catch { /* best effort */ }
  }

  // SKIP(11-02):这条靠长按输入框上方那排 Agent 胶囊开 ContextMenu;胶囊并进了输入卡工具行的收件人芯片,
  // 安卓上芯片走原生勾选清单,行右键菜单只在桌面浮层里。换一个手机上够得着的 ContextMenu 入口之前不跑(正文留着好改)。
  console.log('SKIP context menu primitive — the agent strip it long-pressed was removed (11-02); needs a new phone-reachable ContextMenu trigger')
  if (false) await check('context menu primitive (AgentSelectStrip long-press) opens natively and runs its action', async () => {
    const pill = await h.waitPage(cdp, "!!document.querySelector('[data-agent-slug=\"e2e-agent\"]')", 12000)
    assert.ok(pill, `agent fixture did not render (stub log: ${stubLog.slice(-12).join(', ')})`)
    // on the phone the strip is part of the composer the Home pill opens (folded away until then)
    await goHome()
    await tapEl(`document.querySelector('.hp-root [data-act="home-pill"]')`)
    for (let i = 0; i < 20 && !imeShown(); i++) await h.pause(300)
    if (imeShown()) { h.key(4); await h.pause(700) } // long-pressed with the keyboard out of the way
    await cdp.eval("(window.__e2eCtx = 0, window.addEventListener('contextmenu', () => window.__e2eCtx++, true), true)")
    const findAgent = (l) => l.find((n) => n.text === 'E2E Agent' || n['content-desc'] === 'E2E Agent')
    let node = (await h.waitNodes(findAgent, { timeout: 4000 })).hit
    // 收键盘后输入区还在重排:位置连续两次读到一样才按,否则按到旧坐标、长按落在主页空白处(弹「主页卡片」或什么都不弹)
    const settleFrom = Date.now(), firstBounds = node?.bounds
    for (let i = 0; node && i < 20; i++) { await h.pause(150); const again = findAgent(h.nodes()); if (again?.bounds === node.bounds) break; node = again }
    console.log('  settle:', Date.now() - settleFrom, 'ms', firstBounds, '→', node?.bounds)
    console.log('  long-press target:', node ? `${node.class} ${node.bounds}` : 'not in a11y tree → synthetic contextmenu')
    if (node) h.longPress(node)
    else await cdp.eval(`(() => { const el = document.querySelector('[data-agent-slug="e2e-agent"]'); const r = el.getBoundingClientRect()
      el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 4, clientY: r.top + 4 })); return true })()`)
    await h.pause(300)
    console.log('  contextmenu events:', await cdp.eval('window.__e2eCtx'), 'web menu:', await cdp.eval("!!document.querySelector('.ctx-menu')"))
    const list = await waitSheet(true)
    assert.ok(h.byId(list, 'nativeSheet.item.0'), 'menu item missing')
    assert.equal(await cdp.eval("!!document.querySelector('.ctx-menu')"), false, 'web menu rendered as well')
    shot('11-context-menu-native')
    const sent = stubLog.length
    await tapId('nativeSheet.item.0', list)
    await waitSheet(false)
    const deadline = Date.now() + 5000
    while (Date.now() < deadline && !stubLog.slice(sent).some((l) => l.includes('/agent/solo/agent/e2e-agent/open'))) await h.pause(200)
    assert.ok(stubLog.slice(sent).some((l) => l.includes('/agent/solo/agent/e2e-agent/open')), `action did not run (requests: ${stubLog.slice(sent).join(', ')})`)
  })

  await check('confirm kind renders and answers through the plugin (ok + cancel)', async () => {
    const theme = await cdp.eval(`(() => { const d = document.documentElement.dataset.mode === 'dark'; return { dark: d, background: d ? '#FF1E2022' : '#FFF8F7F6', surface: d ? '#FF26292B' : '#FFFFFFFF', text: d ? '#FFECEEF0' : '#FF202124', muted: '#FF8A8D93', border: '#1F808080', accent: '#FF4D8794', onAccent: '#FFFFFFFF', danger: '#FFD04040' } })()`)
    const call = (id) => cdp.eval(`(window.__e2eConfirm = Capacitor.Plugins.NativeSheet.present(${JSON.stringify({ requestId: id, kind: 'confirm', title: '删除这个收纳夹?', message: '只解散收纳夹,里面的 Space 不受影响。', confirm: '删除', cancel: '取消', danger: true, theme })}).then((r) => (window.__e2eConfirmResult = r)), true)`)
    await call('e2e-confirm-1')
    let list = await waitSheet(true)
    shot('12-confirm-dark')
    await tapId('nativeSheet.confirm.ok', list)
    assert.deepEqual(await h.waitPage(cdp, 'window.__e2eConfirmResult', 5000), { result: { ok: true } })
    await waitSheet(false)
    await cdp.eval('window.__e2eConfirmResult = null')
    await call('e2e-confirm-2')
    list = await waitSheet(true)
    h.key(4)
    assert.deepEqual(await h.waitPage(cdp, 'window.__e2eConfirmResult', 5000), { cancelled: true })
    await waitSheet(false)
    assert.ok(resumed())
  })

  await check('prompt: input past 100,000 chars is clipped in the field and confirm still returns text (not a silent cancel)', async () => {
    const MAX = 100000
    // 60,000 chars on the clipboard, pasted twice after a 4-char seed. Written while the WebView has focus (no sheet up).
    const wrote = await cdp.send('Runtime.evaluate', { expression: "navigator.clipboard.writeText('x'.repeat(60000)).then(() => 'ok', (e) => String(e))", awaitPromise: true, returnByValue: true, userGesture: true })
    assert.equal(wrote.result?.value, 'ok', 'could not put the long text on the clipboard')
    const theme = await cdp.eval(`(() => { const d = document.documentElement.dataset.mode === 'dark'; return { dark: d, background: d ? '#FF1E2022' : '#FFF8F7F6', surface: d ? '#FF26292B' : '#FFFFFFFF', text: d ? '#FFECEEF0' : '#FF202124', muted: '#FF8A8D93', border: '#1F808080', accent: '#FF4D8794', onAccent: '#FFFFFFFF', danger: '#FFD04040' } })()`)
    await cdp.eval(`(window.__e2ePrompt = null, Capacitor.Plugins.NativeSheet.present(${JSON.stringify({ requestId: 'e2e-prompt-clamp', kind: 'prompt', title: 'E2E clamp', initial: 'seed', confirm: 'OK', cancel: 'Cancel', theme })}).then((r) => (window.__e2ePrompt = { cancelled: !!r.cancelled, length: r.result ? r.result.text.length : -1, head: r.result ? r.result.text.slice(0, 8) : '', tail: r.result ? r.result.text.slice(-4) : '' }), (e) => (window.__e2ePrompt = { error: String(e && e.message || e) })), true)`)
    let list = await waitSheet(true)
    assert.equal(textOf(list, 'nativeSheet.prompt.field'), 'seed')
    await tapId('nativeSheet.prompt.field', list)
    await h.pause(400)
    h.key(123) // MOVE_END
    h.key(279) // PASTE
    await h.pause(1500)
    h.key(279)
    await h.pause(2500)
    list = ui()
    // Only proves the paste arrived: accessibility text is itself cut at 100,000 chars, so it reads the same with or
    // without the clip. The answer below is what tells them apart (unclipped input used to come back as a cancel).
    const held = textOf(list, 'nativeSheet.prompt.field').length
    assert.ok(held >= MAX, `paste did not arrive: the field holds ${held} chars`)
    await tapId('nativeSheet.prompt.ok', list)
    const out = await h.waitPage(cdp, 'window.__e2ePrompt', 8000)
    assert.deepEqual(out, { cancelled: false, length: MAX, head: 'seedxxxx', tail: 'xxxx' })
    await waitSheet(false)
  })

  await check('page mode (back + title) renders and reports back; shell state returns', async () => {
    const theme = await cdp.eval(`({ dark: true, background: '#FF1E2022', surface: '#FF26292B', text: '#FFECEEF0', muted: '#FF8A8D93', border: '#1F808080', accent: '#FF4D8794', onAccent: '#FFFFFFFF', danger: '#FFD04040' })`)
    await cdp.eval(`(window.__e2eActions = [], Capacitor.Plugins.NativeChrome.addListener('action', (e) => window.__e2eActions.push(e.action)), true)`)
    await cdp.eval(`Capacitor.Plugins.NativeChrome.setState(${JSON.stringify({ mode: 'page', title: '设置', back: '返回', theme, icons: {} })}).then(() => true)`)
    const r = await h.waitNodes((l) => h.byId(l, 'nativeChrome.back'), { timeout: 4000 })
    assert.ok(r.hit, 'page back button missing')
    assert.ok(!h.byId(r.nodes, 'nativeChrome.more'), 'shell buttons in page mode')
    assert.equal(descOf(r.nodes, 'nativeChrome.back'), '返回')
    shot('13-page-mode')
    h.tapNode(h.byId(r.nodes, 'nativeChrome.back'))
    assert.deepEqual(await h.waitPage(cdp, "window.__e2eActions.length && window.__e2eActions", 4000), ['back'])
    await reload() // the app's host pushes its own (shell) state again
    await shellBack('shell state did not return')
  })

  // ── Android plugins (merged feat/android-plugins × native shell): market as a native page, native download from the
  // host, plugin commands in the native ⋯ sheet, the plugin running inside the WebView (CSP + new Function), a cold
  // restart, and uninstall removing its files. Plus the model sheet. Dark / English shots further down.
  const pluginFiles = () => runAs('ls', `files/plugins/${PLUGIN_ID}`).split(/\s+/).filter(Boolean)
  // One uiautomator dump of a content-heavy WebView takes 3–5 s on the emulator, so a 6 s window can end after a
  // single dump that started just before the sheet appeared. The plugin checks poll with a longer window.
  const SLOW = 15000
  const marketOpen = "!!document.querySelector('[data-mobile-market] .mk-page')"
  const marketWeb = `(() => { const p = document.querySelector('[data-mobile-market] .mk-page'); if (!p) return null
    const d = (s) => { const e = p.querySelector(s); return e ? getComputedStyle(e).display : 'absent' }
    return { native: p.hasAttribute('data-native-chrome'), top: d('.settings-nav-top'), pills: d('.settings-nav-list'), detailBack: d('.mk-detail-back'),
      brand: p.querySelector('.mk-nav-brand strong')?.textContent.trim() || '' } })()`
  const pluginItem = (id) => `nativeSheet.item.cmd:${id}`
  /** "all" → market (on a phone the store left ⋯ for the dock's "all" sheet, 2026-11-18): page bar titled like the
   *  (hidden) web brand, back only; web back + brand hidden, category pills kept. */
  async function openMarket(lang) {
    await allItem('rb-market')
    assert.ok(await h.waitPage(cdp, marketOpen, 6000), 'market did not open')
    await h.pause(400)
    const web = await cdp.eval(marketWeb)
    const r = await h.waitNodes((l) => (h.byId(l, 'nativeChrome.back') && web.brand && textOf(l, 'nativeChrome.title') === web.brand ? l : null), { timeout: 6000 })
    assert.ok(r.hit, `market: no page bar titled "${web.brand}" (title=${textOf(r.nodes, 'nativeChrome.title')})`)
    assert.ok(!h.byId(r.nodes, 'nativeChrome.more') && !h.byId(r.nodes, 'nativeChrome.close'), 'market list page: back only')
    assert.ok(web.native && web.top === 'none' && web.pills !== 'none' && web.pills !== 'absent', `market web head: ${JSON.stringify(web)}`)
    if (lang === 'en') assert.ok(!hasCjk(r.nodes.filter((n) => (n['resource-id'] || '').startsWith('nativeChrome.'))), 'Chinese in the English market bar')
    assert.ok(await h.waitPage(cdp, `!!document.querySelector('[data-list-id="${PLUGIN_ID}"]')`, 10000),
      `market card missing (stub: ${stubLog.filter((l) => l.includes('/market/')).slice(-4).join(' | ')})`)
    await h.pause(500)
    return r.nodes
  }
  async function closeMarket() {
    await tapId('nativeChrome.back')
    assert.ok(await h.waitPage(cdp, `!(${marketOpen})`, 5000), 'back did not close the market')
    await shellBack('shell bar did not return after the market')
  }
  // saveData counter as last observed: every run must add exactly one (an earlier failed check must not cascade)
  let pluginRuns = 0
  /** Runs the plugin's "open panel" command the way a phone user reaches it from anywhere: avatar → command panel (a
   *  plugin's commands are in ⋯ only on its own page, 2026-11-18). From Home: the view opens in the plugin's own Space. */
  async function runPluginCommand() {
    await goHome()
    await paletteRun('panel', 'open panel')
    const runs = Number(await h.waitPage(cdp, "document.querySelector('[data-e2e-plugin-view]')?.dataset.e2eRuns", 8000))
    const prev = pluginRuns
    if (runs) pluginRuns = runs
    assert.equal(runs, prev + 1, 'plugin view (runs = loadData/saveData across runs)')
    assert.equal(await cdp.eval("document.querySelector('[data-e2e-plugin-view]')?.dataset.e2eEval"), '42', 'new Function inside the plugin under the app CSP')
    await h.pause(500)
  }
  /** Composer model pill → the Compose model sheet lists the stubbed catalog; the web menu stays closed. */
  async function modelSheet(name) {
    await openChat('E2E Session One')
    const { page } = await hubPage('field:model', (l) => l.some((n) => n.text === 'E2E Model Beta'))
    assert.equal(await cdp.eval("!!document.querySelector('.cm-advanced-reveal')"), false, 'web model menu rendered as well')
    shot(name)
    const text = page.map(n => n.text).join(' ')
    assert.ok(text.includes('0.30x') && text.includes('2.00x · new'), 'missing model rates or tags: ' + text)
    assert.ok(!text.includes(MODELS[0].id) && !text.includes(MODELS[1].id), 'model IDs leaked into the sheet')
    await tapId('nativeSheet.search', page)
    h.adb('shell', 'input', 'text', 'pr-aaaa')
    const filtered = await h.waitNodes(l => l.some(n => n.text === MODELS[0].name) && !l.some(n => n.text === MODELS[1].name) ? l : null, { timeout: 4000 })
    assert.ok(filtered.hit, 'search by routing ID did not filter the sheet')
    await tapId('nativeSheet.back', filtered.nodes)
    assert.ok((await h.waitNodes((l) => (h.byId(l, 'nativeSheet.item.field:model') ? l : null), { timeout: 3000 })).hit, 'back did not return to the menu')
    h.key(4)
    await waitSheet(false)
  }

  await check('plugins: "all" → market is a native page; install downloads natively from the host; detail adds ×', async () => {
    // the checks above leave the app dark (theme-mode command): this block's shots are the light pass
    await cdp.eval("localStorage.setItem('forsion_theme_pref', 'light'); localStorage.setItem('forsion_theme', 'light'); true")
    await reload()
    await openMarket('zh')
    shot('p01-market-light')
    assert.ok(stubLog.some((l) => /^GET \S*\/market\/items$/.test(l)), 'market list never requested')
    const hits = pluginHits.length
    await tapEl(`document.querySelector('[data-market-install="${PLUGIN_ID}"]')`)
    // a Store plugin with code: Install on the list card first opens its detail with the install confirmation
    const codeConfirm = `document.querySelector('[data-market-code-confirm="${PLUGIN_ID}"]:not([data-store-source-confirm-install]) [data-store-source-install]')`
    assert.ok(await h.waitPage(cdp, `!!${codeConfirm}`, 20000), 'install confirmation did not open')
    await tapEl(codeConfirm)
    const notice = await h.waitPage(cdp, "document.querySelector('[data-market-notice]')?.dataset.marketNotice", 20000)
    assert.equal(notice, 'ok', `install notice: ${await cdp.eval("document.querySelector('[data-market-notice]')?.innerText")}`)
    const dl = pluginHits.slice(hits).find((x) => x.url === `/${PLUGIN_ID}.zip`)
    assert.ok(dl, `host server never saw the download (hits: ${JSON.stringify(pluginHits.slice(hits))})`)
    assert.ok(!/Mozilla|Chrome/.test(dl.ua), `download did not come from the native downloader (UA: ${dl.ua})`)
    const files = pluginFiles()
    assert.ok(files.includes('manifest.json') && files.includes('main.js'), `files/plugins/${PLUGIN_ID}: ${files.join(' ')}`)
    await h.pause(300)
    shot('p02-market-installed-light')
    // detail page: title = item name, back → list, × → leave the market (the list re-scans after an install)
    // the confirmation left the detail open: back to the list
    await cdp.eval("window.dispatchEvent(new CustomEvent('forsion:mobile-back', { cancelable: true })), true")
    assert.ok(await h.waitPage(cdp, "!!document.querySelector('.mk-list-row .mk-card-title')", 20000), 'market list did not come back after the install')
    await tapEl("document.querySelector('.mk-list-row .mk-card-title')")
    let r = await h.waitNodes((l) => (textOf(l, 'nativeChrome.title') === 'E2E Native Hello' && h.byId(l, 'nativeChrome.close') ? l : null), { timeout: 6000 })
    assert.ok(r.hit, `detail: title + × expected (title=${textOf(r.nodes, 'nativeChrome.title')})`)
    assert.equal((await cdp.eval(marketWeb)).detailBack, 'none', 'web "back to list" still shown under the native bar')
    await h.pause(400)
    shot('p03-market-detail-light')
    await tapId('nativeChrome.back', r.nodes)
    const brand = (await cdp.eval(marketWeb)).brand
    r = await h.waitNodes((l) => (textOf(l, 'nativeChrome.title') === brand && !h.byId(l, 'nativeChrome.close') ? l : null), { timeout: 5000 })
    assert.ok(r.hit && await cdp.eval(marketOpen), 'detail back did not return to the market list')
    await closeMarket()
  })

  // 2026-10-09: the phone host never read the Spaces plugins ship (spaces/<slug>/space.json) — commands and views were
  // there after an install, the Space was not. Most store plugins declare their Space this way.
  await check('plugins: the Space a plugin ships joins the Apps page with the plugin\'s own picture and opens on its main view', async () => {
    assert.match(runAs('ls', `files/plugins/${PLUGIN_ID}/spaces/desk`), /space\.json/, 'the Space recipe was not written with the plugin')
    // the plugin also ships a Space with a 200-character name: the native bars must still be there
    assert.ok((await h.waitNodes((l) => (h.byId(l, 'nativeChrome.bar') && h.byId(l, 'nativeChrome.spaces') ? l : null), { timeout: 8000 })).hit,
      'the native bars went away after the install (a Space label the native side refuses?)')
    // A phone's dock is five fixed cells since 2026-11-19: a Space that came later is a tile on the Apps page, with the
    // plugin's picture (the native dock's picture path is the tablet rail's now).
    await openPhonePage('apps')
    const tile = `document.querySelector('.mb-phonepage .pp-tile[data-space=${JSON.stringify(PLUGIN_SPACE)}]')`
    assert.ok(await h.waitPage(cdp, `!!${tile}`, 6000), `the plugin's Space is not on the Apps page (${await appsTiles()})`)
    const pic = await elPoint(`${tile}.querySelector('.pp-tile-icon img, .pp-tile-icon svg')`)
    let px = pixelAt(pic.x, pic.y)
    for (let i = 0; i < 10 && !PLUGIN_ICON_RGB.every((v, j) => Math.abs(v - [px.r, px.g, px.b][j]) <= 8); i++) { await h.pause(300); px = pixelAt(pic.x, pic.y) }
    assert.ok(PLUGIN_ICON_RGB.every((v, i) => Math.abs(v - [px.r, px.g, px.b][i]) <= 8), `the tile's picture is not the plugin icon: ${JSON.stringify(px)}`)
    shot('p02a-plugin-space-tile')
    await toSpace(PLUGIN_SPACE) // fails with "is neither in the native dock nor on the Apps page" when the Space was not registered
    assert.ok(await h.waitPage(cdp, "!!document.querySelector('.mb-main [data-e2e-plugin-view]')", 8000), 'the Space did not open the plugin view its recipe names')
    // A recipe Space is main-first on the phone even with a left panel (written for the desktop's three columns, the
    // panel may not lead into the main view at all): no list level, the bar stays, the panel is a drawer.
    assert.equal(await cdp.eval(nav), '', 'a recipe Space must open on its main view, not on its left panel')
    const r = await h.waitNodes((l) => (h.byId(l, 'nativeChrome.spaces') ? l : null), { timeout: 10000 })
    assert.ok(r.hit, 'the bottom bar must stay on a main-first Space')
    assert.ok(h.byId(r.hit, 'nativeChrome.left'), 'the recipe\'s left panel must be reachable (drawer button)')
    assert.ok(isOn(h.byId(r.hit, 'nativeChrome.space.@apps')), 'a Space reached through Apps does not light the Apps cell')
    shot('p02b-plugin-space')
    await goHome() // where the install check left the app
  })

  await check('plugins: oversized downloads (declared > 25 MB, endless stream) are refused by the native capped download; cache and files/plugins stay clean', async () => {
    const cacheLeft = () => runAs('ls', '-a', 'cache').split(/\s+/).filter((n) => n.startsWith('forsion-market-'))
    assert.deepEqual(cacheLeft(), [], 'precondition: temp files of an earlier download still in cache')
    for (const id of [BIG_DECLARED, BIG_ENDLESS]) {
      const hits = pluginHits.length
      // the same entry the market UI calls (marketService → window.tangu.marketInstall); not awaited: the endless one runs to the cap
      await cdp.eval(`(window.__e2eBig = null, window.tangu.marketInstall(${JSON.stringify(id)}).then((r) => (window.__e2eBig = { ok: true }), (e) => (window.__e2eBig = { ok: false, error: String(e && e.message || e) })), true)`)
      // while it runs, watch the temp file: the disk must never hold more than the cap
      let out = null
      let peak = 0
      for (const end = Date.now() + 90000; Date.now() < end && !out;) {
        for (const m of runAs('ls', '-l', 'cache').matchAll(/\s(\d+)\s+\d{4}-\d\d-\d\d\s+\d\d:\d\d\s+forsion-market-/g)) peak = Math.max(peak, Number(m[1]))
        out = await cdp.eval('window.__e2eBig')
      }
      const left = cacheLeft() // right away: MarketDownloadPlugin.load() sweeps leftovers on the next launch, which would hide a leak
      const served = bigServed[`/${id}.zip`]
      const mb = (n) => Math.round(n / 1024 / 1024 * 10) / 10
      console.log(`  ${id}: ${JSON.stringify(out)} · temp file peak ${mb(peak)} MB · host wrote ${served ? mb(served.sent) : '?'} MB before the hang-up (tunnel buffers included)`)
      assert.ok(peak <= 25 * 1024 * 1024, `${id}: the temp file grew to ${peak} bytes, past the 25 MB cap`)
      assert.ok(out && out.ok === false && /too large/.test(out.error), `${id}: expected the size error, got ${JSON.stringify(out)}`)
      const dl = pluginHits.slice(hits).find((x) => x.url === `/${id}.zip`)
      assert.ok(dl && !/Mozilla|Chrome/.test(dl.ua), `${id}: not fetched by the native downloader (${JSON.stringify(pluginHits.slice(hits))})`)
      assert.deepEqual(left, [], `${id}: temp file left in the app cache`)
      assert.match(runAs('ls', `files/plugins/${id}`), /No such file/, `${id}: something was written under files/plugins`)
    }
    // the endless stream must have been cut by the client around the cap, not run to the host's hard stop
    await h.pause(500)
    const endless = bigServed[`/${BIG_ENDLESS}.zip`]
    assert.ok(endless.closedEarly && endless.sent < BIG_ENDLESS_STOP, `endless stream was not aborted by the client (sent ${endless.sent})`)
  })

  await check('plugins: reinstall over the installed plugin (update switch on the real filesystem): new version live, no .staging- / .backup- left', async () => {
    const version = () => { try { return JSON.parse(runAs('cat', `files/plugins/${PLUGIN_ID}/manifest.json`)).version } catch { return null } }
    assert.equal(version(), '1.0.0', 'precondition: the fixture plugin is installed')
    const v1 = pluginZip
    pluginZip = pluginZipV2
    try {
      await openMarket('zh')
      const hits = pluginHits.length
      await tapEl(`document.querySelector('[data-list-id="${PLUGIN_ID}"] .mk-card-title')`)
      assert.ok(await h.waitPage(cdp, "!!document.querySelector('.mk-detail-actions')", 10000))
      await tapEl(`document.querySelector('[data-market-install="${PLUGIN_ID}"]')`)
      const end = Date.now() + 30000
      while (Date.now() < end && version() !== '1.0.1') await h.pause(500)
      assert.ok(pluginHits.slice(hits).some((x) => x.url === `/${PLUGIN_ID}.zip`), 'reinstall did not download the package again')
      assert.equal(version(), '1.0.1', 'the installed directory was not switched to the new version')
      const notice = await h.waitPage(cdp, "document.querySelector('[data-market-notice]')?.dataset.marketNotice", 20000)
      assert.equal(notice, 'ok', `reinstall notice: ${await cdp.eval("document.querySelector('[data-market-notice]')?.innerText")}`)
      const names = runAs('ls', '-a', 'files/plugins').split(/\s+/).filter((n) => n && n !== '.' && n !== '..')
      console.log('  files/plugins after the switch:', names.join(' '))
      assert.deepEqual(names.filter((n) => n.startsWith('.staging-') || n.startsWith('.backup-')), [], 'staging / backup directory left behind')
      const files = pluginFiles()
      assert.ok(files.includes('manifest.json') && files.includes('main.js'), `files/plugins/${PLUGIN_ID}: ${files.join(' ')}`)
      assert.equal(await cdp.eval(`(async () => (await window.amadeus.listPlugins()).find((p) => p.id === '${PLUGIN_ID}')?.version ?? null)()`), '1.0.1', 'host does not list the new version')
      await tapId('nativeChrome.back', await h.nodes())
      assert.ok(await h.waitPage(cdp, "!!document.querySelector('.mk-list-row .mk-card-title')", 20000), 'market list did not come back after the reinstall')
      await closeMarket()
    } finally {
      pluginZip = v1
    }
  })

  /** On the plugin's own page (its view on screen): its ⋯ lists the plugin's commands under the plugin's name. */
  async function pluginMore() {
    assert.ok(await h.waitPage(cdp, "!!document.querySelector('.mb-main [data-e2e-plugin-view]')", 8000), 'control: the plugin view is not on screen')
    assert.ok((await h.waitNodes((l) => h.byId(l, 'nativeChrome.more'), { timeout: 6000 })).hit, 'no ⋯ on the plugin\'s own page')
    await tapId('nativeChrome.more')
    return waitSheet(true, SLOW)
  }
  // 2026-11-18: a plugin's commands are in ⋯ only on that plugin's own page (the Space it ships, a view it registers);
  // anywhere else they are reached through avatar → command panel.
  await check('plugins: commands listed in the native ⋯ under the plugin (toggle state shown) on its own page only; one opens the plugin view', async () => {
    await runPluginCommand() // → the plugin's own page
    shot('p05-plugin-view-light')
    let list = await pluginMore()
    for (const id of [PLUGIN_CMD, PLUGIN_TOGGLE]) assert.ok(h.byId(list, pluginItem(id)), `missing ${id}: ${ids(list)}`)
    assert.ok(list.some((n) => n.text === 'E2E Native Hello'), 'plugin section title (= plugin name) missing')
    // Compose `selected` semantics surface in uiautomator as checkable/checked (not `selected`)
    assert.equal(h.byId(list, pluginItem(PLUGIN_TOGGLE)).checked, 'false', 'toggle starts off')
    shot('p04-more-plugin-light')
    await tapId(pluginItem(PLUGIN_TOGGLE), list)
    await waitSheet(false, SLOW)
    list = await pluginMore()
    const on = h.byId(list, pluginItem(PLUGIN_TOGGLE))
    assert.equal(on.checked, 'true', `toggle state not reflected after running it: ${JSON.stringify({ ...on, rect: undefined })}`)
    await tapId(pluginItem(PLUGIN_TOGGLE), list) // back off
    await waitSheet(false, SLOW)
    const csp = await cdp.eval("(/script-src[^;]*/.exec(document.querySelector('meta[http-equiv=\"Content-Security-Policy\"]')?.getAttribute('content') || '') || [''])[0]")
    assert.ok(csp.includes("'unsafe-eval'"), `CSP: ${csp}`)
    // another page's ⋯ (a conversation's) carries none of them
    await openChat('E2E Session One')
    assert.ok((await h.waitNodes((l) => h.byId(l, 'nativeChrome.more'), { timeout: 6000 })).hit, 'control: no ⋯ on a conversation page')
    await tapId('nativeChrome.more')
    list = await waitSheet(true, SLOW)
    assert.ok(!ids(list).some((x) => x.startsWith('cmd:')), `plugin commands in a conversation's ⋯: ${ids(list)}`)
    h.key(4)
    await waitSheet(false, SLOW)
  })

  await check('model pill opens the native model sheet (stubbed catalog)', async () => {
    await modelSheet('p06-model-sheet-light')
  })

  /** Settings → Plugins → Forsion plugins as a native page (the card list that painted scrambled under software GL). */
  async function settingsPluginsPage(name) {
    await accountItem('rb-settings')
    assert.ok(await h.waitPage(cdp, settingsOpen, 5000), 'settings did not open')
    await h.pause(400)
    if (!(await cdp.eval(`!!document.querySelector('[data-settings-sub="pl-forsion"]')`))) await tapEl(`document.querySelector('[data-settings-tab="amadeus-plugins"]')`)
    await tapEl(`document.querySelector('[data-settings-sub="pl-forsion"]')`)
    assert.ok(await h.waitPage(cdp, `!document.querySelector('.settings-page--mobile-menu') && !!document.querySelector('[data-plugin-id="${PLUGIN_ID}"]')`, 8000), 'installed plugin not listed in Settings → Forsion plugins')
    const r = await h.waitNodes((l) => (h.byId(l, 'nativeChrome.close') ? l : null), { timeout: 5000 })
    assert.ok(r.hit, 'plugins page: native bar without ×')
    await h.pause(800)
    shot(name)
    await tapId('nativeChrome.close', r.nodes)
    assert.ok(await h.waitPage(cdp, `!(${settingsOpen})`, 5000), '× did not close settings')
    await closeDrawer()
  }
  await check('Settings → Forsion plugins lists the installed plugin under the native bar (light)', async () => {
    await settingsPluginsPage('p08-settings-plugins-light')
  })

  // ── system notifications: the island's answer buttons, and in-app notifications mirrored while the app is away ──
  /** This app's notifications as the system holds them (dumpsys, its "Notification List" only; raw = the record's dump). */
  const notifications = () => {
    const out = h.adb('shell', 'dumpsys', 'notification', '--noredact').split('\n')
    const list = []
    let cur = null
    for (const l of out.slice(out.findIndex((x) => x.startsWith('  Notification List:')) + 1)) {
      if (/^ {2}\S/.test(l)) break
      const rec = l.match(/NotificationRecord\(\S+ pkg=(\S+) user=\S+ id=(\d+) tag=(\S+) /)
      if (rec) { cur = rec[1] === PKG ? { id: Number(rec[2]), tag: rec[3], raw: '' } : null; if (cur) list.push(cur) }
      if (cur) cur.raw += `${l}\n`
    }
    return list.map((n) => ({
      ...n,
      title: n.raw.match(/android\.title=String \((.*)\)/)?.[1] ?? '',
      text: n.raw.match(/android\.text=String \((.*)\)/)?.[1] ?? '',
      bigText: n.raw.match(/android\.bigText=String \(([\s\S]*?)\)\n/)?.[1] ?? '',
      actions: [...n.raw.matchAll(/^\s*\[\d+\] "(.*)" -> PendingIntent/gm)].map((a) => a[1]),
      ongoing: /flags=\S*ONGOING_EVENT/.test(n.raw),
    }))
  }
  const ISLAND = 7201 // LiveIslandPlugin: ID (the ongoing island), EVENT_ID = 7202 (one tag per kind of event), DONE_ID = 7203
  const island = () => notifications().find((n) => n.id === ISLAND)
  const eventNotes = () => notifications().filter((n) => n.id === 7202)
  const finished = () => notifications().find((n) => n.id === 7203)
  const until = async (fn, timeout = 15000) => {
    const end = Date.now() + timeout
    for (;;) {
      const hit = await fn()
      if (hit || Date.now() > end) return hit
      await h.pause(400)
    }
  }
  const shade = (open) => h.adb('shell', 'cmd', 'statusbar', open ? 'expand-notifications' : 'collapse')
  // The shade cannot be read through uiautomator while the island is up: its chronometer ticks every second and the
  // UI never counts as idle (8 of 8 dumps failed, 11 s each). What the buttons do is read from the system's own
  // records instead, and the island's place in the shade from the system UI's dump.
  /** What a button of the island sends, as the system recorded it: the notification names one pending intent per
   *  button, the activity manager knows what each of them sends. */
  const buttonIntent = (n, label) => {
    const rec = n.raw.match(new RegExp(`"${label}" -> PendingIntent\\{\\w+: PendingIntentRecord\\{(\\w+) `))?.[1]
    assert.ok(rec, `no "${label}" button on the island (${JSON.stringify(n.actions)})`)
    const all = h.adb('shell', 'dumpsys', 'activity', 'intents')
    const at = all.indexOf(`PendingIntentRecord{${rec} `)
    assert.ok(at >= 0, `the activity manager does not know the pending intent of "${label}"`)
    const block = all.slice(at).split('\n').slice(0, 4).join('\n')
    return { type: block.match(/type=(\w+)/)?.[1], send: block.match(/requestIntent=(.*)/)?.[1]?.trim() }
  }
  const answerBroadcast = (approvalId, action) => `act=com.forsion.tangu.island.ANSWER dat=tangu://answer?sessionId=e2e-s2&messageId=${live.assistantId}&approvalId=${approvalId}&action=${action} pkg=${PKG}`
  /** A tap on a button makes the system send its broadcast; a root shell may deliver to the app's non-exported
   *  receiver the same way (emulator images have one). */
  const sendButton = (intent) => {
    const m = intent.send.match(/^act=(\S+) dat=(\S+) pkg=(\S+)$/)
    assert.ok(m, `not a broadcast with data: ${intent.send}`)
    h.adb('shell', `su 0 am broadcast -a ${m[1]} -d '${m[2]}' -p ${m[3]}`)
  }
  const dp = (n) => Math.round(n * Number(h.adb('shell', 'wm', 'density').match(/(\d+)\s*$/)[1]) / 160)
  /** Where the system UI drew the island in the open shade. */
  const islandRow = () => {
    const all = h.adb('shell', 'dumpsys', 'activity', 'service', 'com.android.systemui/.SystemUIService', 'NotificationStackScrollLayout')
    const at = all.indexOf(`|${PKG}|${ISLAND}|`)
    if (at < 0) return null
    const rest = all.slice(at)
    const next = rest.indexOf('\n      Notification: ')
    const block = next > 0 ? rest.slice(0, next) : rest
    const b = block.match(/ExpandableNotificationRow\{\S+ \S+ \S+ (\d+),\d+-(\d+),\d+/)
    const v = block.match(/ViewState \{.*?height: (\d+),.*?mYTranslation: ([\d.]+)/)
    const max = block.match(/maxExpanded=(\d+)/)
    return b && v && max ? { left: Number(b[1]), right: Number(b[2]), top: Math.round(Number(v[2])), height: Number(v[1]), unfolded: Number(max[1]) } : null
  }
  /** Open the shade with the island unfolded (rows of the silent section come folded; the buttons are on the unfolded
   *  row). Geometry of the AOSP shade: the fold chevron sits 28dp inside the row's right edge, at mid height. */
  async function unfoldIsland() {
    shade(true)
    await h.pause(1500)
    let row = islandRow()
    assert.ok(row, 'the island is not in the shade')
    if (row.height < row.unfolded) {
      h.tapAt(row.right - dp(28), row.top + Math.round(row.height / 2))
      row = await until(() => { const r = islandRow(); return r && r.height >= r.unfolded ? r : null }, 6000)
      assert.ok(row, `the island did not unfold: ${JSON.stringify(islandRow())}`)
      await h.pause(600)
    }
    return row
  }
  /** uiautomator over the open shade, for the moments nothing in it ticks. */
  const shadeTitle = (l, title) => l.find((n) => n['resource-id'] === 'android:id/title' && n.text === title)
  const leaveApp = async () => {
    h.key(3) // HOME
    assert.ok(await until(() => !resumed(), 6000), 'the app is still in front after HOME')
    await h.pause(800)
  }
  /** A new message in the account's cloud inbox; the inbox's own poll (15 s) finds it. Since 2026-10-18 new mail only lights
   *  the badge, and only letters waiting for a decision (an approval fence) and the user's automation reminders still
   *  notify (inboxStore `inboxLetterPops`). Cloud rows are always Forsion's, so the fixture carries an approval fence. */
  const inboxArrives = async (id, title) => {
    cloudInbox.rows.push(cloudMail(id, title, 'Harness fixture\n\n```forsion-approval\n{"id":"e2e-approval"}\n```'))
    return true
  }

  await check('island: a run that ends while the app is in the background always leaves "finished" (6 rounds), never the last running state', async () => {
    // The finished state used to replace the ongoing notification under the same id, right after the keep-alive
    // service let go of it; the system re-posts the service's last notification at that moment, and when that landed
    // second the island was back on "thinking…" for good (3 rounds of 6 on API 35). Raw plugin calls: no run needed.
    const show = (o) => cdp.eval(`Capacitor.Plugins.LiveIsland.show(${JSON.stringify({ title: 'E2E island', chip: '', sessionId: 'e2e-s1', channelName: 'Agent 运行状态', more: 0, ...o })}).then(() => true)`)
    const stale = []
    try {
      for (let round = 1; round <= 6; round++) {
        h.adb('shell', 'am', 'start', '-n', ACTIVITY)
        assert.ok(await until(() => resumed(), 6000), 'the app did not come to the front')
        const since = Date.now()
        await cdp.eval('Capacitor.Plugins.LiveIsland.reset().then(() => true)')
        await show({ text: 'running', since })
        assert.ok(await until(() => island()?.text === 'running', 8000), `round ${round}: no island`)
        await leaveApp()
        await show({ text: 'thinking', since })
        await h.pause(1200) // the page sends at most one update a second
        await show({ text: 'finished', since, done: true, quiet: false })
        await h.pause(2500)
        const left = notifications().filter((n) => n.id === ISLAND || n.id === 7203).map((n) => `${n.id}:${n.text}${n.ongoing ? ' (ongoing)' : ''}`)
        if (left.join() !== '7203:finished') stale.push(`round ${round}: ${left.join(' + ') || 'nothing'}`)
      }
      assert.deepEqual(stale, [], 'the finished state lost against a stale island')
    } finally {
      // leave nothing in the shade: a new island takes the last "finished" away, reset takes the island
      h.adb('shell', 'am', 'start', '-n', ACTIVITY)
      await until(() => resumed(), 6000)
      await show({ text: 'running', since: Date.now() }).catch(() => {})
      await h.pause(800)
      await cdp.eval('Capacitor.Plugins.LiveIsland.reset().then(() => true)').catch(() => {})
    }
  })

  await check('notifications: a waiting approval carries Deny, and Allow only when the whole request is on the notification; a tap in the shade answers it with the app in the background; the finished run is reported once, with its time, and a tap returns to its session', async () => {
    const TWO = sessions.find((x) => x.id === 'e2e-s2').title // as listed now: the session-row check renames it
    const LONG = `node scripts/build.mjs --target=android ${'--flag '.repeat(20)}`.trim() // past what a notification shows whole
    // (the engine's wording: a shell command is previewed as `$ <command>`, whole)
    const request = (seq, approvalId, command) => ({ seq, type: 'approval_request', payload: { approvalId, name: 'run_bash', arguments: JSON.stringify({ command }), preview: `$ ${command}`, reason: { kind: 'mode', mode: 'auto-edit' } } })
    const waiting = (actions) => until(() => { const n = island(); return n && n.ongoing && n.text === '等你批准：run_bash' && n.actions.length === actions ? n : null })
    Object.assign(live, { sessionId: 'e2e-s2', events: [request(1, 'apv-e2e-long', LONG)], answers: [] })
    try {
      await reload() // a session's history — and with it a run in flight — is loaded once per page
      await openChat(TWO)
      // 1. a request too long to be shown whole: Deny only, and none of it on the notification
      let n = await waiting(1)
      assert.ok(n, `no island for the waiting approval: ${JSON.stringify(island() || null)} (stub: ${stubLog.slice(-6).join(' | ')})`)
      assert.equal(n.title, TWO)
      assert.deepEqual(n.actions, ['拒绝'], 'a request that cannot be read whole must not offer Allow')
      assert.ok(!n.raw.includes('build.mjs'), 'part of a long request is on the notification')
      // … seen from another session, so the run's end below is also an in-app "finished" notification
      await openChat('E2E Session One')
      await leaveApp()
      const deny = buttonIntent(island(), '拒绝')
      assert.deepEqual(deny, { type: 'broadcastIntent', send: answerBroadcast('apv-e2e-long', 'reject') })
      sendButton(deny)
      assert.ok(await until(() => live.answers.length === 1, 10000), `Deny did not reach the engine with the app in the background (answers: ${JSON.stringify(live.answers)})`)
      assert.deepEqual(live.answers[0], { runId: 'e2e-run', approvalId: 'apv-e2e-long', action: 'reject' })
      assert.ok(!resumed(), 'answering from the shade brought the app to the front')
      // 2. the next request fits: Deny + Allow, and the request itself is what the unfolded notification shows
      live.events.push({ seq: 2, type: 'approval_result', payload: { approvalId: 'apv-e2e-long', action: 'reject' } }, request(3, 'apv-e2e-short', 'npm test'))
      n = await waiting(2)
      assert.ok(n, `no Allow for a short request: ${JSON.stringify(island()?.actions)}`)
      assert.deepEqual(n.actions, ['拒绝', '允许'])
      assert.equal(n.bigText, '等你批准：run_bash\n$ npm test')
      assert.deepEqual(buttonIntent(n, '拒绝'), { type: 'broadcastIntent', send: answerBroadcast('apv-e2e-short', 'reject') })
      const allow = buttonIntent(n, '允许')
      assert.deepEqual(allow, { type: 'broadcastIntent', send: answerBroadcast('apv-e2e-short', 'approve') })
      // … and this one is tapped for real: the buttons sit in a row 29dp above the unfolded row's bottom, the second
      // 121dp from its left (two-glyph labels). Should the shade be laid out otherwise, the tap misses every button,
      // which is said, and the button's broadcast is sent the other way.
      const row = await unfoldIsland()
      shot('46-island-approval-buttons')
      h.tapAt(row.left + dp(121), row.top + row.height - dp(29))
      if (!(await until(() => live.answers.length === 2, 8000))) {
        console.log(`  (the tap on Allow at the assumed place did not answer — row ${JSON.stringify(row)}; sending its broadcast instead)`)
        sendButton(allow)
      }
      assert.ok(await until(() => live.answers.length === 2, 10000), `Allow did not reach the engine with the app in the background (answers: ${JSON.stringify(live.answers)})`)
      try { shade(false) } catch { /* already closed by the tap */ }
      assert.deepEqual(live.answers[1], { runId: 'e2e-run', approvalId: 'apv-e2e-short', action: 'approve' }) // never approve_always
      assert.ok(!resumed(), 'answering from the shade brought the app to the front')
      live.events.push({ seq: 4, type: 'approval_result', payload: { approvalId: 'apv-e2e-short', action: 'approve' } })
      n = await until(() => { const i = island(); return i && i.ongoing && !i.actions.length ? i : null })
      assert.ok(n, `the answered approval kept its buttons: ${JSON.stringify(island()?.actions)}`)
      // 3. the run ends: the ongoing island leaves, "finished · <time>" stays (no buttons); the app's own "finished"
      //    notification for that session (it is not the one on screen) is not a second system notification
      live.events.push({ seq: 5, type: 'done', payload: { content: 'E2E run reply.' } })
      n = await until(() => finished())
      assert.ok(n, `the run's end was not reported: ${JSON.stringify(notifications().map((x) => [x.id, x.text]))}`)
      assert.deepEqual([n.title, n.ongoing, n.actions], [TWO, false, []])
      assert.match(n.text, /^已完成 · (\d+s|\d+m \d+s)$/)
      await h.pause(1500)
      assert.ok(!island(), `the ongoing island outlived its run: ${island()?.text}`)
      assert.deepEqual(eventNotes().map((e) => [e.tag, e.text]), [], 'the finished run was reported twice')
      shade(true)
      await h.pause(1500)
      shot('47-run-finished-in-the-shade')
      // (should the app have a second notification up, the system folds both into a group whose lines carry another
      //  id: unfold it with the count button at its right, then the finished run is a row of its own)
      const listed = await h.waitNodes((l) => l.find((x) => x.text === TWO && /:id\/(title|notification_title)$/.test(x['resource-id'] || '')), { timeout: 20000, out: OUT })
      assert.ok(listed.hit, 'the finished run is not in the shade')
      let done = listed.hit
      if (done['resource-id'] !== 'android:id/title') {
        h.tapNode(listed.nodes.find((x) => x['resource-id'] === 'android:id/expand_button_number') || done)
        done = (await h.waitNodes((l) => shadeTitle(l, TWO), { timeout: 10000, out: OUT })).hit
        assert.ok(done, 'the notification group did not unfold')
        await h.pause(600)
      }
      // 4. a tap on it returns to that session and takes the notification away
      h.tapNode(done)
      assert.ok(await until(() => resumed(), 8000), 'the finished notification did not open the app')
      // (the run's reply exists in Session Two only; the app was left on Session One)
      assert.ok(await h.waitPage(cdp, `!(${drawerOpen}) && !!document.querySelector('.mb-main')?.textContent.includes('E2E run reply.')`, 8000), 'the tap did not open the session whose run finished')
      assert.ok(await until(() => !notifications().length, 8000), `notifications left behind: ${JSON.stringify(notifications().map((x) => [x.id, x.tag, x.text]))}`)
    } finally {
      live.sessionId = ''
      try { shade(false) } catch { /* no shade service */ }
      h.adb('shell', 'am', 'start', '-n', ACTIVITY)
      await reload()
    }
  })

  await check('notifications: what the app notifies in-app is mirrored as a system notification while it is in the background (one per kind, not "run finished": the island reports that), never in front, and gone on return', async () => {
    const bridge =(title, text, event) => cdp.eval(`window.tangu.notify(${JSON.stringify(title)}, ${JSON.stringify(text)}, { event: ${JSON.stringify(event)} }).then(() => true)`)
    const problems = []
    try {
      await goHome()
      // an island keeps the process alive in the background, like a running agent does
      await cdp.eval(`Capacitor.Plugins.LiveIsland.show(${JSON.stringify({ title: 'E2E island', text: 'running', chip: '', since: Date.now(), sessionId: 'e2e-s1', channelName: 'Agent 运行状态', more: 0 })}).then(() => true)`)
      assert.ok(await until(() => island()?.text === 'running', 8000), 'no island')
      await leaveApp()
      // the product path: the inbox's own poll (15 s) finds a new message and notifies; the store sees the page hidden
      await inboxArrives('e2e-inbox-1', 'E2E inbox one')
      let notes = await until(() => { const e = eventNotes(); return e.length ? e : null }, 25000)
      assert.ok(notes, 'no system notification for an inbox message that arrived while the app was away')
      assert.deepEqual(notes.map((e) => [e.tag, e.title, e.text]), [['inbox.message', 'Forsion', 'E2E inbox one']])
      await inboxArrives('e2e-inbox-2', 'E2E inbox two')
      notes = await until(() => { const e = eventNotes(); return e.some((x) => x.text === 'E2E inbox two') ? e : null }, 25000)
      assert.ok(notes, `the second message did not arrive: ${JSON.stringify(eventNotes().map((e) => e.text))}`)
      assert.equal(notes.length, 1, `one notification per kind expected: ${JSON.stringify(notes.map((e) => [e.tag, e.text]))}`)
      // the bridge itself: another kind is a second notification, "run finished" is none
      await bridge('E2E sync', 'E2E sync failed', 'sync.error')
      await bridge('E2E', 'E2E run finished', 'agent.done')
      await h.pause(1500)
      const tags = eventNotes().map((e) => e.tag).sort()
      if (tags.join() !== 'inbox.message,sync.error') problems.push(`in the background: ${tags.join(', ') || 'none'} (expected inbox.message, sync.error)`)
      shade(true)
      await h.pause(1500)
      shot('48-event-notifications-in-the-shade')
      shade(false)
      // back in front: the mirrored notifications leave (the same items are in the app) …
      h.adb('shell', 'am', 'start', '-n', ACTIVITY)
      assert.ok(await until(() => resumed(), 6000), 'the app did not come to the front')
      if (!(await until(() => !eventNotes().length, 6000))) problems.push(`left in the shade after returning: ${eventNotes().map((e) => e.tag).join(', ')}`)
      // … and the app's own notice for the mail that came meanwhile comes up: on a phone the native banner (2026-11-15; the
      // page draws no card), queued while the app was away and shown on return
      const bannerSays = (l, text) => { const c = h.byId(l, 'nativeBanner.card'); return !!c && [c, ...l.filter((n) => within(c, n))].some((n) => (n.text || n['content-desc'] || '').includes(text)) }
      if (!(await h.waitNodes((l) => (bannerSays(l, 'E2E inbox') ? l : null), { timeout: 8000 })).hit) problems.push('no in-app notice (native banner) for the mail that came while the app was away')
      // … and in front nothing is mirrored: neither through the app's own notifications, nor when the bridge is called
      // (the page counts as unfocused under a native sheet too; the plugin goes by the activity). The banner for this one
      // may stay down: on a phone a source whose card just left cools down for 30 s (notificationStore PHONE) — logged only.
      const seen = stubLog.length
      await inboxArrives('e2e-inbox-3', 'E2E inbox three')
      assert.ok(await waitLog(seen, (l) => /^GET \S+\/brain\/inbox\/messages$/.test(l), 25000), 'the inbox did not read the new mail while in front')
      const inFront = (await h.waitNodes((l) => (bannerSays(l, 'E2E inbox three') ? l : null), { timeout: 4000 })).hit
      console.log(`  (in front: ${inFront ? 'a banner for the new mail' : 'no banner for the new mail (its source cooling down)'})`)
      await bridge('E2E', 'E2E in front', 'sync.error')
      await h.pause(1500)
      if (eventNotes().length) problems.push(`posted while the app was in front: ${eventNotes().map((e) => `${e.tag} "${e.text}"`).join(', ')}`)
      assert.deepEqual(problems, [])
    } finally {
      try { shade(false) } catch { /* no shade service */ }
      h.adb('shell', 'am', 'start', '-n', ACTIVITY)
      await cdp.eval('Capacitor.Plugins.LiveIsland.reset().then(() => true)').catch(() => {})
      cloudInbox.rows = cloudInbox.rows.filter((m) => !m.origin_broadcast_id.startsWith('e2e-inbox-'))
      await reload()
    }
  })

  await check('plugins: survive a cold restart (force-stop + relaunch): files, enabled state and data persist', async () => {
    cdp.close()
    h.adb('shell', 'am', 'force-stop', PKG)
    h.adb('shell', 'am', 'start', '-n', ACTIVITY)
    cdp = await h.connect(PKG)
    await cdp.send('Page.enable')
    await installStub(cdp)
    assert.ok(await h.waitPage(cdp, dom.shellUp, 30000), 'shell did not mount after the cold start')
    await reload() // a clean stubbed boot (the cold start's first requests went out before the stub; airplane mode drops them)
    assert.ok(pluginFiles().includes('main.js'), 'plugin files gone after restart')
    assert.ok(pluginRuns >= 1, 'precondition: the plugin ran (and saved data) before the restart')
    await runPluginCommand()
    shot('p07-plugin-view-after-restart')
    // its Space registers only after the plugins have loaded: back on the bar, and it opens
    await toSpace(PLUGIN_SPACE)
    assert.ok(await h.waitPage(cdp, "!!document.querySelector('.mb-main [data-e2e-plugin-view]')", 8000), 'the plugin Space did not open after the restart')
    await toSpace('home') // back where the command above was run from (Home is one page: the plugin view opened in the plugin's own Space)
  })

  /** Mode + add sheets in the chat, then settings as a native page (screenshots for the given pass). */
  async function chatSheetsPass(tag, lang) {
    await openChat('E2E Session One')
    await tapEl("document.querySelector('.model-pill-btn')")
    let list = await waitSheet(true)
    assert.ok(h.byId(list, 'nativeSheet.item.mode'), `the model key's menu: ${ids(list)}`)
    if (lang === 'en') assert.ok(!hasCjk(list), 'Chinese text in the English model-and-mode menu')
    await h.pause(400)
    shot(`${tag}-hub-sheet`)
    await tapId('nativeSheet.item.mode', list)
    assert.ok((await h.waitNodes((l) => (h.byId(l, 'nativeSheet.item.approval:auto-edit') ? l : null), { timeout: 5000 })).hit, 'the mode page did not open')
    await h.pause(400)
    list = ui()
    if (lang === 'en') assert.ok(!hasCjk(list), 'Chinese text in the English mode page')
    shot(`${tag}-mode-sheet`)
    await tapId('nativeSheet.back', list)
    await h.pause(400)
    h.key(4)
    await waitSheet(false)
    await tapEl("document.querySelector('.add-pill-btn')")
    list = await waitSheet(true)
    if (lang === 'en') assert.ok(!hasCjk(list), 'Chinese text in the English add sheet')
    if (lang === 'en') assert.deepEqual(['camera', 'photos', 'files'].map((id) => rowLabel(list, `nativeSheet.item.${id}`)), ['Take photo', 'Photos', 'Files'])
    shot(`${tag}-add-sheet`)
    h.key(4)
    await waitSheet(false)
    await tanguDrawer()
    await holdEl(rowExpr('Two')) // renamed by the session-row check
    list = await waitSheet(true)
    if (lang === 'en') assert.ok(!hasCjk(list), 'Chinese text in the English session menu')
    shot(`${tag}-session-menu`)
    h.key(4)
    await waitSheet(false)
    await closeDrawer()
    await settingsPageMode(lang, tag)
    await tapId('nativeChrome.close')
    assert.ok(await h.waitPage(cdp, `!(${settingsOpen})`, 5000), '× did not close settings')
    await closeDrawer()
  }
  await check('dark: chat sheets and the settings page bar follow the theme', async () => {
    await cdp.eval("localStorage.setItem('forsion_theme_pref', 'dark'); localStorage.setItem('forsion_theme', 'dark'); true")
    await reload()
    assert.equal(await cdp.eval(dom.mode), 'dark')
    await chatSheetsPass('25-dark', 'zh')
  })

  await check('dark: market page, plugin ⋯ section, plugin view and model sheet', async () => {
    await openMarket('zh')
    shot('p11-market-dark')
    await closeMarket()
    await runPluginCommand() // → the plugin's own page, where its ⋯ lists its commands (2026-11-18)
    shot('p13-plugin-view-dark')
    const list = await pluginMore()
    assert.ok(h.byId(list, pluginItem(PLUGIN_CMD)), 'plugin command missing in the dark ⋯')
    shot('p12-more-plugin-dark')
    h.key(4)
    await waitSheet(false, SLOW)
    await modelSheet('p14-model-sheet-dark')
  })

  await check('dark: market detail, project sheet, prompt with keyboard, Settings → Forsion plugins', async () => {
    assert.equal(await cdp.eval(dom.mode), 'dark')
    await openMarket('zh')
    await tapEl("document.querySelector('.mk-list-row .mk-card-title')")
    let r = await h.waitNodes((l) => (textOf(l, 'nativeChrome.title') === 'E2E Native Hello' && h.byId(l, 'nativeChrome.close') ? l : null), { timeout: 6000 })
    assert.ok(r.hit, `detail: title + × expected (title=${textOf(r.nodes, 'nativeChrome.title')})`)
    await h.pause(500)
    shot('p15-market-detail-dark')
    await tapId('nativeChrome.close', r.nodes)
    assert.ok(await h.waitPage(cdp, `!(${marketOpen})`, 5000), '× did not leave the market from the detail page')
    await shellBack('shell bar did not return after the market')
    // project sheet
    await tanguDrawer()
    await tapEl(`document.querySelector('.mb-drawer--left [data-act="list-fab"]')`)
    assert.ok(await h.waitPage(cdp, `!(${drawerOpen}) && !!document.querySelector('.project-pill')`, 6000), 'new chat composer has no project pill')
    await h.pause(600)
    await tapEl("document.querySelector('.project-pill')")
    await waitSheet(true)
    shot('p16-project-sheet-dark')
    h.key(4)
    await waitSheet(false)
    // prompt with the keyboard up (cancelled: nothing is created)
    await goHome()
    await newFolderPrompt()
    const list = await waitSheet(true)
    assert.ok(h.byId(list, 'nativeSheet.prompt.field'), 'prompt field missing')
    await h.pause(600)
    shot('p17-prompt-keyboard-dark')
    h.key(4) // first back may only hide the IME
    await h.pause(400)
    if (sheetOpen(ui())) h.key(4)
    await waitSheet(false)
    try { await cdp.eval("(document.querySelector('.hp-organizer-stage')?.click(), true)") } catch { /* no organizer layer */ }
    await settingsPluginsPage('p18-settings-plugins-dark')
  })

  await check('English labels arrive from shared i18n (bar + sheets)', async () => {
    await seed('en')
    await cdp.eval("localStorage.setItem('forsion_theme_pref', 'dark'); localStorage.setItem('forsion_theme', 'dark'); true")
    await reload()
    // a conversation: its left button goes back to the list; its ⋯ is the conversation's own (2026-11-18)
    await openChat('E2E Session One')
    let list = ui()
    assert.equal(descOf(list, 'nativeChrome.left'), 'Back')
    shot('14-shell-dark-en')
    assert.ok((await h.waitNodes((l) => h.byId(l, 'nativeChrome.more'), { timeout: 6000 })).hit, 'no ⋯ on a conversation page')
    await tapId('nativeChrome.more')
    list = await waitSheet(true)
    assert.ok(!list.some((n) => /[一-鿿]/.test(n.text || '')), 'Chinese text in the English sheet')
    assert.equal(rowLabel(list, 'nativeSheet.item.page:find'), 'Find in this chat')
    assert.ok(/^[A-Z][a-z]+$/.test(rowLabel(list, 'nativeSheet.item.page:rename')), `rename row: "${rowLabel(list, 'nativeSheet.item.page:rename')}"`)
    shot('15-more-sheet-dark-en')
    h.key(4)
    await waitSheet(false)
    // the dock's five cells, the Me page (with the command panel) and the Apps page, in English
    await openDrawer()
    list = await waitDock()
    assert.deepEqual(dockCells(list).map((n) => cellName(list, n)), ['Home', 'Chats', 'Notes', 'Apps', 'Me'])
    const pageCjk = () => cdp.eval("[...document.querySelectorAll('.mb-phonepage .pp-section-title, .mb-phonepage .pp-row-title, .mb-phonepage .pp-row small, .mb-phonepage .pp-tile-name')].map((e) => e.textContent).filter((t) => /[\u4e00-\u9fff]/.test(t)).join(' | ')")
    await openPhonePage('me')
    assert.ok(await h.waitPage(cdp, `!!${pageRowExpr('logout')}`, 6000), `the Me page's account rows did not arrive (${await pageRows()})`)
    assert.equal(textOf(ui(), 'nativeChrome.title'), 'Me')
    assert.equal(await pageCjk(), '', 'Chinese text on the English Me page')
    assert.equal(await cdp.eval(`${pageRowExpr('rb-cmd')}?.querySelector('.pp-row-title')?.textContent`), 'Command palette')
    shot('15b-me-page-dark-en')
    await openPhonePage('apps')
    assert.equal(textOf(ui(), 'nativeChrome.title'), 'Apps')
    assert.equal(await pageCjk(), '', 'Chinese text on the English Apps page')
    shot('15c-apps-page-dark-en')
    h.key(4)
    assert.ok(await h.waitPage(cdp, `!(${anyPhonePage})`, 5000), 'system back left the Apps page open')
    await cdp.eval("localStorage.setItem('forsion_theme_pref', 'light'); localStorage.setItem('forsion_theme', 'light'); true")
    await reload()
    const closeTabs = await tabsSheet()
    shot('16-tabs-sheet-light-en')
    await closeTabs((sheet) => assert.equal(textOf(sheet, 'nativeSheet.title'), 'Tabs'))
  })

  await check('English: chat sheets and the settings page bar (light)', async () => {
    assert.match(await cdp.eval('document.documentElement.lang'), /^en/)
    await chatSheetsPass('26-en', 'en')
  })

  await check('English: market page, plugin ⋯ section (no CJK in native copy), plugin view and model sheet', async () => {
    await openMarket('en')
    shot('p21-market-en')
    await closeMarket()
    await runPluginCommand() // → the plugin's own page (its ⋯ lists its commands there only, 2026-11-18)
    shot('p23-plugin-view-en')
    const list = await pluginMore()
    assert.ok(h.byId(list, pluginItem(PLUGIN_CMD)), 'plugin command missing in the English ⋯')
    assert.ok(!hasCjk(list), 'Chinese text in the English ⋯ sheet')
    shot('p22-more-plugin-en')
    h.key(4)
    await waitSheet(false, SLOW)
    await modelSheet('p24-model-sheet-en')
  })

  await check('plugins: uninstall from Settings → Plugins removes its files; the command panel no longer lists its commands', async () => {
    await accountItem('rb-settings')
    assert.ok(await h.waitPage(cdp, settingsOpen, 5000), 'settings did not open')
    const row = `document.querySelector('[data-plugin-id="${PLUGIN_ID}"]')`
    if (!(await cdp.eval(`!!${row}`))) {
      if (!(await cdp.eval(`!!document.querySelector('[data-settings-sub="pl-forsion"]')`))) await tapEl(`document.querySelector('[data-settings-tab="amadeus-plugins"]')`)
      await tapEl(`document.querySelector('[data-settings-sub="pl-forsion"]')`)
    }
    assert.ok(await h.waitPage(cdp, `!!${row}`, 8000), 'plugin row not listed in Settings → Plugins')
    await h.pause(600)
    shot('p31-settings-plugins-en')
    await h.pause(3000) // a second shot later: tells a transient raster glitch from a layout defect
    shot('p31b-settings-plugins-en-3s')
    await tapEl(`${row}.querySelector('b')`) // the name (not the on/off checkbox)
    const detailOpen = "!!document.querySelector('[data-plugin-uninstall]')"
    const onList = `!document.querySelector('[data-plugin-detail]') && !!${row} && ${settingsOpen} && !document.querySelector('.settings-page--mobile-menu')`
    assert.ok(await h.waitPage(cdp, detailOpen, 6000), 'plugin detail (uninstall button) did not open')
    // the native bar owns "back" here: the web "Back to list" row is hidden, native back and system back return to the list
    assert.equal(await cdp.eval("getComputedStyle(document.querySelector('[data-plugin-back-row]')).display"), 'none', 'web "Back to list" still shown under the native bar')
    await tapId('nativeChrome.back')
    assert.ok(await h.waitPage(cdp, onList, 5000), 'native back from the plugin detail did not return to the plugin list')
    await tapEl(`${row}.querySelector('b')`)
    assert.ok(await h.waitPage(cdp, detailOpen, 6000), 'plugin detail did not reopen')
    h.key(4)
    assert.ok(await h.waitPage(cdp, onList, 5000), 'system back from the plugin detail did not return to the plugin list')
    await tapEl(`${row}.querySelector('b')`)
    assert.ok(await h.waitPage(cdp, detailOpen, 6000), 'plugin detail did not reopen')
    await h.pause(400)
    shot('p32-plugin-detail-en')
    await tapEl("document.querySelector('[data-plugin-uninstall]')")
    // the confirmation is the app's own uninstall sheet (UninstallDialog: what goes where; a bottom sheet on the phone).
    // Older builds asked through window.confirm → the WebView's system AlertDialog: that one is still taken.
    const confirmBtn = "document.querySelector('[data-uninstall-dialog] .dialog-btn[data-danger]:not(:disabled)')"
    const asked = await h.waitPage(cdp, `!!${confirmBtn} && 'sheet'`, 8000)
    if (asked === 'sheet') {
      await h.pause(400)
      shot('p33-uninstall-sheet-en')
      await tapEl(confirmBtn)
    } else {
      const ok = await h.waitNodes((l) => h.byId(l, 'android:id/button1'), { timeout: 4000 })
      assert.ok(ok.hit, 'uninstall confirmation (sheet or dialog) missing')
      h.tapNode(ok.hit)
    }
    assert.ok(await h.waitPage(cdp, `(async () => !(await window.amadeus.listPlugins()).some((p) => p.id === '${PLUGIN_ID}'))()`, 8000), 'still listed after uninstall')
    const left = runAs('ls', `files/plugins/${PLUGIN_ID}`)
    assert.match(left, /No such file/, `files/plugins/${PLUGIN_ID} still there: ${left}`)
    h.key(4) // close settings (system back)
    assert.ok(await h.waitPage(cdp, `!(${settingsOpen})`, 6000) || (h.key(4), await h.waitPage(cdp, `!(${settingsOpen})`, 6000)), 'settings stayed open')
    // its page is gone with it, so ⋯ has nowhere to list it: what is left to check is the command panel (avatar menu)
    await openPalette()
    await focusPaletteInput()
    h.adb('shell', 'input', 'text', 'E2E')
    await h.pause(800)
    const stillListed = await cdp.eval("[...document.querySelectorAll('.cmd-item')].map((r) => r.textContent.trim()).filter((t) => /E2E plugin/.test(t))")
    assert.deepEqual(stillListed, [], 'the uninstalled plugin\'s commands are still in the command panel')
    if (imeShown()) { h.key(4); await h.pause(600) }
    h.key(4) // system Back closes the command panel (MobileRoot planBack)
    assert.ok(await h.waitPage(cdp, "!document.querySelector('.cmd-input')", 4000), 'system Back did not close the command panel')
  })

  // ── restore the device state we touched ──
  try {
    await cdp.eval(`(async () => {
      const s = ${JSON.stringify(saved)}
      if (s.token) await Capacitor.Plugins.Preferences.set({ key: 'forsion_token', value: s.token }); else await Capacitor.Plugins.Preferences.remove({ key: 'forsion_token' })
      const put = (k, v) => v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v)
      put('tangu_locale', s.locale); put('forsion_theme_pref', s.pref); put('forsion_theme', s.legacy); put('forsion_tangu_onboarding_done', s.onboarding)
      return true
    })()`)
    await cdp.send('Fetch.disable')
    await cdp.send('Page.reload')
  } catch (e) { console.log('restore failed:', e.message) }
  cleanPluginFiles()
  removePickFixtures()
  if (!process.env.PLUGIN_HOST) try { h.adb('reverse', '--remove', `tcp:${PLUGIN_PORT}`) } catch { /* already gone */ }
  pluginServer.close()
  cdp.close()
  fs.writeFileSync(path.join(OUT, 'acceptance.json'), JSON.stringify({ package: PKG, checks, screenshots: shots.map((s) => path.basename(s)), stubRequests: stubLog.length, completedAt: new Date().toISOString() }, null, 2))
  console.log(`\n${checks.length - failed}/${checks.length} passed · artifacts: ${OUT}`)
  console.log(`time: ${Math.round((Date.now() - STARTED) / 1000)}s in all — ${h.timing()}`)
  process.exitCode = failed ? 1 : 0
})().catch((e) => { console.error(e); pluginServer.close(); process.exit(1) }) // exit: the DevTools socket would keep a failed run alive for good
