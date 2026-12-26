/**
 * The macOS clipboard watcher against a private pasteboard: nothing touches the user's clipboard, no window opens.
 *   node scripts/clipboard-watch.check.cjs [rounds]      (default 10, about 30 s)
 * Apps clear the pasteboard first and write a moment later, so every copy here does the same with a gap in between.
 * Passes when each text and image arrives once and no concealed text ever leaves the watcher process. Then one copy marked
 * as made on another device, and one made while no watcher was running: the first belongs to no app here, the second to an
 * app nobody saw.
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
const copyOnce = (text, type) => execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', `ObjC.import('AppKit')
  const pb = $.NSPasteboard.pasteboardWithName($('${BOARD}')); pb.clearContents; pb.setStringForType($('${text}'), $('public.utf8-plain-text'))
  if ('${type || ''}') pb.setStringForType($(''), $('${type || ''}')); ''`])
const got = { text: [], image: 0, bad: 0, concealed: 0, leaked: 0, broken: '' }
const command = (since) => macWatchCommand({ since, maxImageBytes: 20 * 1024 * 1024, maxTextChars: 1e6, intervalMs: 400, pasteboard: BOARD })
const [cmd, args] = command(-1)
const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'inherit'] })
let ready, count = 0, extra = null
const started = new Promise((r) => { ready = r })
child.stdout.on('data', createFrameReader(20 * 1024 * 1024, (f, data) => {
  if (f.t === 'ready') ready()
  if (typeof f.count === 'number') count = f.count
  if (f.t === 'text' && /^from /.test(f.text)) extra = f
  else if (f.t === 'text') { if (/SECRET/.test(f.text)) got.leaked++; else got.text.push(f.text) }
  if (f.t === 'image') { got.image++; if (!data || Buffer.from(data.subarray(1, 4)).toString() !== 'PNG') got.bad++ }
  if (f.t === 'skip' && f.reason === 'concealed') got.concealed++
}, (why) => { got.broken = why }))
;(async () => {
  try {
    await started
    await new Promise((ok, no) => spawn('/usr/bin/osascript', ['-l', 'JavaScript', '-e', COPY, BOARD, String(rounds), '60'], { stdio: 'inherit' }).on('exit', (c) => (c ? no(new Error(`copy script exited ${c}`)) : ok())))
    await new Promise((r) => setTimeout(r, 1200))
    const rss = Number(execFileSync('ps', ['-o', 'rss=', '-p', String(child.pid)], { encoding: 'utf8' })) / 1024
    copyOnce('from a phone', 'com.apple.is-remote-clipboard')
    await new Promise((r) => setTimeout(r, 1200))
    const remote = extra?.remote === true && extra.from === undefined
    child.kill()
    copyOnce('from a gap')
    const later = spawn(...command(count), { stdio: ['ignore', 'pipe', 'inherit'] })
    let gap = null
    later.stdout.on('data', createFrameReader(1e6, (f) => { if (f.t === 'text') gap = f }, (why) => { got.broken = why }))
    for (let i = 0; i < 100 && !gap; i++) await new Promise((r) => setTimeout(r, 100))
    later.kill()
    const unseen = gap?.text === 'from a gap' && Array.isArray(gap.from) && gap.from[0] === null
    const ok = remote && unseen && got.text.length === rounds && new Set(got.text).size === rounds && got.image === rounds && !got.bad && got.concealed === rounds && !got.leaked && !got.broken
    console.log(`${ok ? 'PASS' : 'FAIL'}  text ${got.text.length}/${rounds}  images ${got.image}/${rounds} (${got.bad} not PNG)  concealed skipped ${got.concealed}/${rounds}  leaked ${got.leaked}  other device ${remote ? 'ok' : JSON.stringify(extra)}  while not running ${unseen ? 'ok' : JSON.stringify(gap)}  ${got.broken}  memory ${rss.toFixed(0)} MB`)
    process.exitCode = ok ? 0 : 1
  } finally { child.kill(); fs.rmSync(dir, { recursive: true, force: true }) }
})()
