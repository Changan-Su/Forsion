/**
 * Which app does the macOS clipboard watcher say a copy came from? Plugins show it, and the user's list of excluded apps
 * is matched against it (in `electron/clipboard/service.ts`, not covered here). The watcher lives for hours, so it has to
 * follow every app switch.
 *   node scripts/clipboard-source.check.cjs [rounds] [--ref <git rev>]      (default 3; --ref checks that rev's watcher)
 * Each round copies in window A, in window B, and in A again after B quits; then it copies in A and brings B to the front
 * before the watcher has looked. The windows are small and come to the front.
 * It works on a private pasteboard; the user's clipboard is not touched.
 * Exit code: 0 pass, 1 fail, 2 a round never gave an answer (something else took the front, or no copy was reported).
 */
const path = require('path'), os = require('os'), fs = require('fs')
const { spawn, execFileSync } = require('child_process')
if (process.platform !== 'darwin') { console.log('macOS only'); process.exit(0) }
const args = process.argv.slice(2), at = args.indexOf('--ref'), ref = at < 0 ? '' : args.splice(at, 2)[1]
if (at >= 0 && !ref) throw new Error('--ref needs a git revision')
const ROOT = path.join(__dirname, '..'), rounds = Math.min(100, Math.max(1, Math.floor(Number(args[0]) || 3))), BOARD = `net.forsion.check.source.${process.pid}`
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clip-source-')), children = new Set()
process.on('exit', () => { for (const c of children) c.kill(); fs.rmSync(dir, { recursive: true, force: true }) })
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => process.exit(130))
const load = (name, contents) => {
  const outfile = path.join(dir, `${name}.cjs`)
  require('esbuild').buildSync({ stdin: { contents, loader: 'ts', resolveDir: ROOT }, bundle: true, platform: 'node', format: 'cjs', outfile })
  return require(outfile)
}
const { macWatchCommand } = load('watch', ref
  ? execFileSync('git', ['show', `${ref}:./electron/clipboard/macWatch.ts`], { cwd: ROOT, encoding: 'utf8' })
  : fs.readFileSync(path.join(ROOT, 'electron/clipboard/macWatch.ts'), 'utf8'))
const { createFrameReader, createMacDriver } = load('rest', "export * from './electron/clipboard/frames'; export * from './electron/dictation/macDriver'")
// A new process each time, so it names the app in front right now. 0 = no answer: on a busy machine the call can time out.
const front = async () => { try { return (await createMacDriver().front())?.pid || 0 } catch { return 0 } }

const run = (cmd, argv, stdout) => { const c = spawn(cmd, argv, { stdio: ['ignore', stdout, 'inherit'] }); children.add(c); return c }
const stop = (c) => { c.kill(); children.delete(c) }
const open = (x) => run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', `ObjC.import('AppKit')
function run() {
  const app = $.NSApplication.sharedApplication; app.setActivationPolicy(0)
  const w = $.NSWindow.alloc.initWithContentRectStyleMaskBackingDefer($.NSMakeRect(${x}, 240, 300, 160), 1, 2, false)
  w.makeKeyAndOrderFront(null); app.activateIgnoringOtherApps(true); app.run
}`], 'ignore')
const copy = (text) => execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', `ObjC.import('AppKit')
  const pb = $.NSPasteboard.pasteboardWithName($('${BOARD}')); pb.clearContents; pb.setStringForType($('${text}'), $.NSPasteboardTypeString); ''`], { timeout: 15000 })
const rest = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(ms, f) { for (const end = Date.now() + ms; ;) { const v = await f(); if (v || Date.now() > end) return v; await rest(50) } }

const copyAndLeave = (text, pid) => execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', `ObjC.import('AppKit')
  const pb = $.NSPasteboard.pasteboardWithName($('${BOARD}')); pb.clearContents; pb.setStringForType($('${text}'), $.NSPasteboardTypeString)
  $.NSRunningApplication.runningApplicationWithProcessIdentifier(${pid}).activateWithOptions(2); ''`], { timeout: 15000 })
const toFront = (pid) => execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', `ObjC.import('AppKit'); $.NSRunningApplication.runningApplicationWithProcessIdentifier(${pid}).activateWithOptions(2); ''`], { timeout: 15000 })
// Older revisions name one app per copy (`app`), newer ones every app it may have come from (`from`), likeliest first.
const listen = async (intervalMs) => {
  const seen = new Map()
  let ready = false
  const watcher = run(...macWatchCommand({ since: -1, maxImageBytes: 1e6, maxTextChars: 1e4, intervalMs, pasteboard: BOARD }), 'pipe')
  watcher.stdout.on('data', createFrameReader(1e6, (f) => { if (f.t === 'ready') ready = true; if (f.t === 'text') seen.set(f.text, f.from ?? [f.app]) }, (why) => { throw new Error(why) }))
  if (!(await until(15000, () => ready))) throw new Error('the watcher did not start')
  return { seen, watcher }
}
let copies = 0
;(async () => {
  let bad = 0, unanswered = 0
  const { seen, watcher } = await listen(400)
  const SLOW = 2000, slow = await listen(SLOW) // looks rarely, so that there is time to switch in between
  const check = async (label, app) => {
    const inFront = async () => (await front()) === app.pid
    for (let n = 0; n < 3; n++) {
      if (!(await until(8000, inFront))) continue
      await rest(600) // a copy made sooner than one poll after the switch may name the app before it
      const text = `copy ${++copies}`
      copy(text)
      const from = (await until(8000, () => seen.get(text)))?.[0]
      if (!from || !(await until(3000, inFront))) continue // missed, or something else came to the front meanwhile
      const ok = from.pid === app.pid
      if (!ok) bad++
      console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}: copied in ${app.pid}, reported ${from.pid}`)
      return
    }
    unanswered++
    console.log(`NONE  ${label}: the window did not stay in front, or the copy was not reported`)
  }
  const checkLeaving = async (label, a, b) => {
    for (let n = 0; n < 5; n++) {
      toFront(a.pid)
      if (!(await until(8000, async () => (await front()) === a.pid))) continue
      await rest(SLOW + 200)
      if ((await front()) !== a.pid) continue
      const text = `copy ${++copies}`
      copyAndLeave(text, b.pid)
      const left = await until(1500, async () => (await front()) === b.pid)
      if (!left || slow.seen.has(text)) continue // the watcher looked before the switch was over
      const from = await until(8000, () => slow.seen.get(text))
      if (!from) continue
      const ok = from[0]?.pid === a.pid
      if (!ok) bad++
      console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}: copied in ${a.pid}, then ${b.pid} came to the front, reported ${from.map((x) => x?.pid ?? 'unknown').join(', ')}`)
      return
    }
    unanswered++
    console.log(`NONE  ${label}: the windows did not switch in time, or the copy was not reported`)
  }
  for (let i = 1; i <= rounds; i++) {
    const a = open(200)
    await check(`${i} in A`, a)
    const b = open(560)
    await check(`${i} in B`, b)
    stop(b)
    await check(`${i} back in A`, a)
    const c = open(560)
    await until(8000, async () => (await front()) === c.pid)
    await checkLeaving(`${i} in A, leaving at once`, a, c)
    stop(c); stop(a)
    await rest(300)
  }
  const cpu = execFileSync('ps', ['-o', 'time=,rss=', '-p', String(watcher.pid)], { encoding: 'utf8' }).trim().split(/\s+/)
  console.log(`${ref || 'working tree'}: ${rounds * 4 - bad - unanswered} pass, ${bad} fail, ${unanswered} without an answer; watcher used ${cpu[0]} of CPU, ${(Number(cpu[1]) / 1024).toFixed(0)} MB`)
  process.exit(bad ? 1 : unanswered ? 2 : 0)
})().catch((e) => { console.error(e); process.exit(1) })
