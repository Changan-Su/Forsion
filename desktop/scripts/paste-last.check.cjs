/**
 * ctx.clipboard.pasteToLastApp on macOS, everything but the key press: does it find the app the user was in, bring it
 * back and notice that it is in front? And when that app has no window left, does it leave the one behind it alone? The
 * accessibility test and ⌘V are cut out of the script, so no permission is needed and nothing is pasted.
 *   node scripts/paste-last.check.cjs [rounds]      (default 3; small windows open and come to the front)
 */
const path = require('path'), os = require('os'), fs = require('fs')
const { spawn, execFileSync } = require('child_process')
if (process.platform !== 'darwin') { console.log('macOS only'); process.exit(0) }
const ROOT = path.join(__dirname, '..'), rounds = Number(process.argv[2]) || 3
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paste-last-')), out = path.join(dir, 'd.cjs')
require('esbuild').buildSync({ stdin: { contents: "export * from './electron/dictation/macDriver'; export * from './electron/clipboard/macWatch'; export * from './electron/clipboard/frames'", resolveDir: ROOT, loader: 'ts' }, bundle: true, platform: 'node', format: 'cjs', outfile: out })
const { createMacDriver, runOsascript, macWatchCommand, createFrameReader } = require(out)
const cut = (s, from, to) => { if (s.split(from).length !== 2) throw new Error(`the script changed, expected once: ${from}`); return s.replace(from, () => to) }
const driver = createMacDriver((script, input, ms) => runOsascript(cut(cut(script,
  "if (target.self) return { outcome: 'self', window: target.self }\n  if (!$.AXIsProcessTrusted())", "if (target.self) return { outcome: 'self', window: target.self }\n  if (false)"),
  "postPaste()\n  return { outcome: 'pasted', app: target.name }", "return { outcome: 'pasted', app: target.name }"), input, ms))
// The apps the user was in: real app bundles, because macOS refuses to bring a bare osascript process forward again.
const APP = (x) => `ObjC.import('AppKit')
var w
function run() {
  w = $.NSWindow.alloc.initWithContentRectStyleMaskBackingDefer($.NSMakeRect(${x}, 200, 320, 200), 1, 2, false)
  w.makeKeyAndOrderFront(null); $.NSApplication.sharedApplication.activateIgnoringOtherApps(true)
}`
const bundle = (name, x) => { const at = path.join(dir, `${name}.app`); execFileSync('/usr/bin/osacompile', ['-l', 'JavaScript', '-s', '-o', at, '-e', APP(x)]); return at }
const pidOf = (at) => { try { return Number(execFileSync('/usr/bin/pgrep', ['-f', at], { encoding: 'utf8' }).trim().split('\n')[0]) || 0 } catch { return 0 } }
// One floating window stands in for a Forsion Mini, in its own process.
const open = (x, level) => spawn('/usr/bin/osascript', ['-l', 'JavaScript', '-e', `ObjC.import('AppKit')
function run() {
  const app = $.NSApplication.sharedApplication; app.setActivationPolicy(0)
  const w = $.NSWindow.alloc.initWithContentRectStyleMaskBackingDefer($.NSMakeRect(${x}, 200, 320, 200), 1, 2, false)
  w.setLevel(${level}); w.makeKeyAndOrderFront(null); app.activateIgnoringOtherApps(true); app.run
}`], { stdio: 'ignore' })
// Off the screen, still running: what minimizing its only window leaves of an app.
const hide = (pid) => execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', `ObjC.import('AppKit'); $.NSRunningApplication.runningApplicationWithProcessIdentifier(${pid}).hide; ''`])
const rest = (ms) => new Promise((r) => setTimeout(r, ms))
const kids = new Set(), apps = new Set()
const quit = () => { for (const pid of apps) try { process.kill(pid) } catch { /* gone */ } apps.clear() }
process.on('exit', () => { for (const c of kids) c.kill(); quit() })
;(async () => {
  let bad = 0
  const say = (ok, label, r) => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}: ${JSON.stringify(r)}`) }
  const front = async () => (await driver.front())?.pid
  const launch = async (at) => {
    execFileSync('/usr/bin/open', ['-n', at])
    for (let n = 0; !pidOf(at) || (await front()) !== pidOf(at); n++) { if (n === 40) throw new Error('an app did not come forward'); await rest(200) }
    await rest(600) // one poll of the watcher
    const pid = pidOf(at)
    apps.add(pid)
    return pid
  }
  const start = async (x, level) => {
    // A new one each time: macOS lets a program come forward when it opens, not again later.
    const c = open(x, level)
    kids.add(c)
    for (let n = 0; (await front()) !== c.pid; n++) { if (n === 20) throw new Error('a window did not come forward'); await rest(200) }
    await rest(600) // one poll of the watcher
    return c.pid
  }
  const stop = () => { for (const c of kids) if (c !== watcher) { c.kill(); kids.delete(c) } quit() }
  const fronts = [], BEHIND = bundle('Behind', 560), LAST = bundle('Last', 120)
  const watcher = spawn(...macWatchCommand({ since: -1, maxImageBytes: 1e6, maxTextChars: 1e4, intervalMs: 400, pasteboard: `net.forsion.check.paste.${process.pid}` }), { stdio: ['ignore', 'pipe', 'inherit'] })
  kids.add(watcher)
  watcher.stdout.on('data', createFrameReader(1e6, (f) => { if (f.t === 'front') fronts.push(f.pid) }, (why) => { throw new Error(why) }))
  try {
    for (let i = 1; i <= rounds; i++) {
      const behind = await launch(BEHIND), app = await launch(LAST), mini = await start(300, 3)
      const last = (self) => fronts.filter((pid) => pid !== self).at(-1)
      say(last(mini) === app, `${i} the watcher names the app the user was in`, { app, named: last(mini) })
      const there = await driver.pasteLast(mini, 0, last(mini))
      say(there.outcome === 'pasted' && (await front()) === app, `${i} it still has its window`, there)
      await rest(600)
      const again = await start(300, 3)
      hide(app)
      await rest(300)
      const gone = await driver.pasteLast(again, 0, app)
      say(gone.outcome === 'target-changed' && (await front()) === again, `${i} its window is gone, another app is behind`, gone)
      const unknown = await driver.pasteLast(again, 0)
      say(unknown.outcome === 'pasted' && (await front()) === behind, `${i} the same, with nobody knowing which app it was`, unknown)
      stop()
      await rest(500)
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  process.exit(bad ? 1 : 0)
})().catch((e) => { console.error(e); process.exit(1) })
