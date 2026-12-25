/**
 * ctx.clipboard.pasteToLastApp on macOS, everything but the key press: does it find the app the user was in, bring it
 * back and notice that it is in front? The accessibility test and ⌘V are cut out of the script, so no permission is
 * needed and nothing is pasted.
 *   node scripts/paste-last.check.cjs [rounds]      (default 3; a small window opens and the app behind it comes forward)
 */
const path = require('path'), os = require('os'), fs = require('fs')
if (process.platform !== 'darwin') { console.log('macOS only'); process.exit(0) }
const ROOT = path.join(__dirname, '..'), rounds = Number(process.argv[2]) || 3
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paste-last-')), out = path.join(dir, 'd.cjs')
require('esbuild').buildSync({ entryPoints: [path.join(ROOT, 'electron/dictation/macDriver.ts')], bundle: true, platform: 'node', format: 'cjs', outfile: out })
const { createMacDriver, runOsascript } = require(out)
const cut = (s, from, to) => { if (s.split(from).length !== 2) throw new Error(`the script changed, expected once: ${from}`); return s.replace(from, () => to) }
const driver = createMacDriver((script, input, ms) => runOsascript(cut(cut(script,
  "if (target.self) return { outcome: 'self', window: target.self }\n  if (!$.AXIsProcessTrusted())", "if (target.self) return { outcome: 'self', window: target.self }\n  if (false)"),
  "postPaste()\n  return { outcome: 'pasted', app: target.name }", "return { outcome: 'pasted', app: target.name }"), input, ms))
// Stands in for Forsion with a Mini in front: one floating window, its own process.
const STAND_IN = `ObjC.import('AppKit')
function run() {
  const app = $.NSApplication.sharedApplication; app.setActivationPolicy(0)
  const w = $.NSWindow.alloc.initWithContentRectStyleMaskBackingDefer($.NSMakeRect(200, 200, 320, 200), 1, 2, false)
  w.setLevel(3); w.makeKeyAndOrderFront(null); app.activateIgnoringOtherApps(true); app.run
}`
const rest = (ms) => new Promise((r) => setTimeout(r, ms))
;(async () => {
  let bad = 0
  try {
    for (let i = 0; i < rounds; i++) {
      // A new one each round: macOS lets a program come forward when it opens, not again later.
      const standIn = require('child_process').spawn('/usr/bin/osascript', ['-l', 'JavaScript', '-e', STAND_IN], { stdio: 'ignore' })
      try {
        for (let n = 0; (await driver.front())?.pid !== standIn.pid; n++) {
          if (n === 20) throw new Error('the stand-in window did not come forward')
          await rest(200)
        }
        const t = Date.now(), r = await driver.pasteLast(standIn.pid, 0), ms = Date.now() - t, front = await driver.front()
        const ok = r.outcome === 'pasted' && front?.pid !== standIn.pid && front?.name === r.app
        if (!ok) bad++
        console.log(`${ok ? 'PASS' : 'FAIL'}  ${r.outcome}  in front: ${front?.name}  ${ms} ms`)
      } finally { standIn.kill() }
      await rest(500)
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  process.exitCode = bad ? 1 : 0
})()
