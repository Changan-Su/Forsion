/**
 * Voice input on macOS: if the user moves to another app after dictating, the text must not be pasted there. The driver
 * is one osascript process that waits for the keyboard to go quiet and reads the clipboard before it pastes; this checks
 * that it notices an app switch made during either of those.
 *   node scripts/dictation-target.check.cjs [rounds] [--ref <git rev>]      (default 3; --ref checks that rev's driver)
 * Two small windows take turns coming to the front, so leave the keyboard alone while it runs. It works on a private
 * pasteboard, where the driver never presses a key: "pasted" below means it would have pressed ⌘V right then.
 * Exit code: 0 pass, 1 fail, 2 a round never gave an answer (someone typed, a password field was focused, …).
 */
const path = require('path'), os = require('os'), fs = require('fs')
const { spawn, execFileSync } = require('child_process')
if (process.platform !== 'darwin') { console.log('macOS only'); process.exit(0) }
const args = process.argv.slice(2), at = args.indexOf('--ref'), ref = at < 0 ? '' : args.splice(at, 2)[1]
if (at >= 0 && !ref) throw new Error('--ref needs a git revision')
const ROOT = path.join(__dirname, '..'), rounds = Math.max(1, Math.floor(Number(args[0]) || 3)), SWITCH_WINDOW = 3
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dictation-target-')), out = path.join(dir, 'd.cjs'), children = new Set()
process.on('exit', () => { for (const c of children) c.kill(); fs.rmSync(dir, { recursive: true, force: true }) })
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => process.exit(130))
const source = ref
  ? execFileSync('git', ['show', `${ref}:./electron/dictation/macDriver.ts`], { cwd: ROOT, encoding: 'utf8' })
  : fs.readFileSync(path.join(ROOT, 'electron/dictation/macDriver.ts'), 'utf8')
require('esbuild').buildSync({ stdin: { contents: source, loader: 'ts', resolveDir: path.join(ROOT, 'electron/dictation') }, bundle: true, platform: 'node', format: 'cjs', outfile: out })
const { createMacDriver, runOsascript } = require(out)
const driver = createMacDriver()
// A clipboard that is slow to read: the same wait, put right before the read.
const SNAP = 'var snap = snapshot(pb)'
const slowClipboard = createMacDriver((script, input, ms) => {
  if (script.split(SNAP).length !== 2) throw new Error(`the script changed, expected once: ${SNAP}`)
  return runOsascript(script.replace(SNAP, `delay(${SWITCH_WINDOW}); ${SNAP}`), input, ms)
})

const jxa = (body) => execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', `ObjC.import('AppKit'); ObjC.import('CoreGraphics'); ${body}`], { encoding: 'utf8' }).trim()
const board = `com.forsion.dictation.check.${process.pid}`, PB = `var pb = $.NSPasteboard.pasteboardWithName($('${board}'));`
const SEED = 'what the user had copied'
const seed = () => jxa(`${PB} pb.clearContents; pb.setStringForType($('${SEED}'), $.NSPasteboardTypeString); ''`)
const kept = () => jxa(`${PB} ObjC.unwrap(pb.stringForType($.NSPasteboardTypeString)) || ''`) === SEED
const keyboardIdle = () => Number(jxa('String(Math.min($.CGEventSourceSecondsSinceLastEventType(0, 10), $.CGEventSourceSecondsSinceLastEventType(0, 12)))'))

const osa = (script, stdout) => {
  const c = spawn('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script], { stdio: ['ignore', stdout, 'ignore'] })
  children.add(c)
  return c
}
const stop = (c) => { if (c) { c.kill(); children.delete(c) } }

// An ordinary app with one ordinary window. A new one each time: macOS lets a program come forward when it opens, not again later.
const app = (x) => osa(`ObjC.import('AppKit')
function run() {
  const app = $.NSApplication.sharedApplication; app.setActivationPolicy(0)
  const w = $.NSWindow.alloc.initWithContentRectStyleMaskBackingDefer($.NSMakeRect(${x}, 240, 300, 160), 1, 2, false)
  w.makeKeyAndOrderFront(null); app.activateIgnoringOtherApps(true); app.run
}`, 'ignore')
// Who owns the topmost ordinary window, straight from the window server: not the call under test.
const top = { pid: 0, since: 0 }
osa(`ObjC.import('AppKit'); ObjC.import('CoreGraphics')
function run() {
  const out = $.NSFileHandle.fileHandleWithStandardOutput
  for (let last = -1, n = 0; n < 12000; n++) {
    const w = (ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(1 | 16, 0))) || []).find((w) => Number(w.kCGWindowLayer) === 0)
    const pid = w ? Number(w.kCGWindowOwnerPID) : 0
    if (pid !== last) { last = pid; out.writeData($(pid + '\\n').dataUsingEncoding($.NSUTF8StringEncoding)) }
    delay(0.03)
  }
}`, 'pipe').stdout.on('data', (d) => { top.pid = Number(String(d).trim().split('\n').pop()); top.since = Date.now() })

const rest = (ms) => new Promise((r) => setTimeout(r, ms))
const NO_ANSWER = ['still-typing', 'secure-field']
async function inFront(c) {
  for (let n = 0; n < 60; n++) { if (top.pid === c.pid) { const f = await driver.front(); if (f?.pid === c.pid) return f } await rest(50) }
  return null
}
/** One dictation into window A. `switchDuring`: '' = stay in A, 'typing' = open B while the driver waits for the keyboard, 'clipboard' = while it reads the clipboard. */
async function trial(switchDuring) {
  let a, b
  const reading = switchDuring === 'clipboard'
  try {
    a = app(200)
    const target = await inFront(a)
    if (!target) return { note: 'window A did not come forward' }
    seed()
    // The driver waits until the keyboard has been quiet for `quiet` seconds: the time it has been quiet so far plus `wait` keeps it there for `wait`.
    const t = Date.now(), wait = reading ? 0 : switchDuring ? SWITCH_WINDOW : 0.5
    const quiet = reading ? 0 : keyboardIdle() + wait
    const run = (reading ? slowClipboard : driver).insert({ text: 'dictated', target: { pid: target.pid, window: target.window }, pasteboard: board, quiet, maxWait: wait + 4, settle: 0.05 })
    if (switchDuring) { await rest(900); b = app(560) }
    const r = await run, end = Date.now(), ms = end - t
    const front = await driver.front(), said = `${r.outcome}${r.detail ? ` (${r.detail})` : ''}  ${ms} ms  clipboard ${kept() ? 'kept' : 'LOST'}`
    if (NO_ANSWER.includes(r.outcome)) return { note: said }
    if (!switchDuring) return front?.pid !== a.pid ? { note: `${said}, but A lost the front` } : { ok: r.outcome === 'pasted' && r.restored === true && kept(), said }
    if (front?.pid !== b.pid || top.pid !== b.pid || end - top.since < 200) return { note: `${said}, but B was not in front in time` }
    return { ok: r.outcome === 'target-changed' && kept(), said }
  } finally { stop(b); stop(a); await rest(300) }
}

;(async () => {
  let bad = 0, unanswered = 0
  const plan = [['', 'stays in the app'], ['typing', 'switches while the driver waits for the keyboard'], ['clipboard', 'switches while the clipboard is read']]
  for (let i = 1; i <= rounds; i++) {
    for (const [kind, label] of plan) {
      let r
      for (let n = 0; n < 3; n++) { r = await trial(kind); if (!r.note) break; console.log(`  ..  ${i} ${label}: no answer, ${r.note}`) }
      if (r.note) unanswered++; else if (!r.ok) bad++
      console.log(`${r.note ? 'NONE' : r.ok ? 'PASS' : 'FAIL'}  ${i} ${label}: ${r.said || r.note}`)
    }
  }
  try { jxa(`${PB} pb.releaseGlobally; ''`) } catch { /* a leftover private pasteboard goes away at logout */ }
  console.log(`${ref || 'working tree'}: ${rounds * plan.length - bad - unanswered} pass, ${bad} fail, ${unanswered} without an answer`)
  process.exit(bad ? 1 : unanswered ? 2 : 0)
})().catch((e) => { console.error(e); process.exit(1) })
