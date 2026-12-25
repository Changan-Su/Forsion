/**
 * The macOS clipboard watcher against a private pasteboard: nothing touches the user's clipboard, no window opens.
 *   node scripts/clipboard-watch.check.cjs [rounds]      (default 10, about 30 s)
 * Apps clear the pasteboard first and write a moment later, so every copy here does the same with a gap in between.
 * Passes when each text and image arrives once and no concealed text ever leaves the watcher process.
 */
const path = require('path'), os = require('os'), fs = require('fs')
const { spawn, execFileSync } = require('child_process')
if (process.platform !== 'darwin') { console.log('macOS only'); process.exit(0) }
const ROOT = path.join(__dirname, '..'), rounds = Number(process.argv[2]) || 10
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clip-watch-')), out = path.join(dir, 'w.cjs'), BOARD = `net.forsion.check.${process.pid}`
require('esbuild').buildSync({ stdin: { contents: "export * from './electron/clipboard/macWatch'; export * from './electron/clipboard/frames'", resolveDir: ROOT, loader: 'ts' }, bundle: true, platform: 'node', format: 'cjs', outfile: out })
const { macWatchCommand, createFrameReader } = require(out)
// One process does all the copying: starting osascript per copy would take longer than the copies.
const COPY = `ObjC.import('AppKit')
function run(a) {
  const pb = $.NSPasteboard.pasteboardWithName($(a[0])), n = Number(a[1]), gap = Number(a[2]) / 1000, T = 'public.utf8-plain-text'
  const rest = (s) => $.NSThread.sleepForTimeInterval(s)
  const image = (i) => { const im = $.NSImage.alloc.initWithSize($.NSMakeSize(400 + i, 300)); im.lockFocus; $.NSColor.redColor.set; $.NSRectFill($.NSMakeRect(0, 0, 200, 150)); im.unlockFocus; return im.TIFFRepresentation }
  for (let i = 0; i < n; i++) {
    pb.clearContents; rest(gap); pb.setStringForType($('text ' + i), $(T)); rest(0.9)
    pb.clearContents; rest(gap); pb.setDataForType(image(i), $('public.tiff')); rest(0.9)
    pb.clearContents; pb.setStringForType($('SECRET ' + i), $(T)); rest(gap); pb.setStringForType($(''), $('org.nspasteboard.ConcealedType')); rest(0.9)
  }
}`
const got = { text: [], image: 0, bad: 0, concealed: 0, leaked: 0, broken: '' }
const [cmd, args] = macWatchCommand({ since: -1, maxImageBytes: 20 * 1024 * 1024, maxTextChars: 1e6, intervalMs: 400, pasteboard: BOARD })
const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'inherit'] })
let ready
const started = new Promise((r) => { ready = r })
child.stdout.on('data', createFrameReader(20 * 1024 * 1024, (f, data) => {
  if (f.t === 'ready') ready()
  if (f.t === 'text') { if (/SECRET/.test(f.text)) got.leaked++; else got.text.push(f.text) }
  if (f.t === 'image') { got.image++; if (!data || Buffer.from(data.subarray(1, 4)).toString() !== 'PNG') got.bad++ }
  if (f.t === 'skip' && f.reason === 'concealed') got.concealed++
}, (why) => { got.broken = why }))
;(async () => {
  try {
    await started
    await new Promise((ok, no) => spawn('/usr/bin/osascript', ['-l', 'JavaScript', '-e', COPY, BOARD, String(rounds), '60'], { stdio: 'inherit' }).on('exit', (c) => (c ? no(new Error(`copy script exited ${c}`)) : ok())))
    await new Promise((r) => setTimeout(r, 1200))
    const rss = Number(execFileSync('ps', ['-o', 'rss=', '-p', String(child.pid)], { encoding: 'utf8' })) / 1024
    const ok = got.text.length === rounds && new Set(got.text).size === rounds && got.image === rounds && !got.bad && got.concealed === rounds && !got.leaked && !got.broken
    console.log(`${ok ? 'PASS' : 'FAIL'}  text ${got.text.length}/${rounds}  images ${got.image}/${rounds} (${got.bad} not PNG)  concealed skipped ${got.concealed}/${rounds}  leaked ${got.leaked}  ${got.broken}  memory ${rss.toFixed(0)} MB`)
    process.exitCode = ok ? 0 : 1
  } finally { child.kill(); fs.rmSync(dir, { recursive: true, force: true }) }
})()
