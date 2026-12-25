/** Real Android acceptance: isolated preview APK, Compose accessibility tree + Web state.
 * Build/install instructions: README.md. Requires one connected emulator/device and Node 22+.
 * OUT=/absolute/output node scripts/native-picker-emu.cjs
 * ONLY=retired runs just the retired / unnamed hosted-route section; STEP_MS raises the per-command timeout on a slow host.
 */
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const assert = require('node:assert/strict')
const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || path.join(os.homedir(), 'Library/Android/sdk')
const pkg = 'com.forsion.tangu.nativepreview'
const stepMs = Number(process.env.STEP_MS) || 20000
const out = path.resolve(process.env.OUT || 'artifacts/native-picker')
fs.mkdirSync(out, { recursive: true })
const adb = (...args) => execFileSync(path.join(sdk, 'platform-tools/adb'), args, { encoding: 'utf8', timeout: stepMs, maxBuffer: 16 * 1024 * 1024 })
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
function evaluate(expression) {
  const value = execFileSync(process.execPath, [path.join(__dirname, 'live-island-emu.cjs'), 'eval', expression], {
    env: { ...process.env, PKG: pkg }, encoding: 'utf8', timeout: stepMs,
  }).trim()
  return value === 'undefined' ? undefined : JSON.parse(value)
}
const decode = s => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#10;/g, '\n').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
function nodes() {
  adb('shell', 'uiautomator', 'dump', '/sdcard/forsion-native-picker.xml')
  const xml = adb('shell', 'cat', '/sdcard/forsion-native-picker.xml')
  fs.writeFileSync(path.join(out, 'last-ui.xml'), xml)
  return [...xml.matchAll(/<node\s+([^>]+)>/g)].map(m => Object.fromEntries([...m[1].matchAll(/([\w-]+)="([^"]*)"/g)].map(a => [a[1], decode(a[2])])))
}
function tap(match) {
  const node = nodes().find(n => typeof match === 'string' ? n.text === match || n['content-desc'] === match : match(n))
  assert.ok(node, `Native node missing: ${match}`)
  const b = node.bounds.match(/\d+/g).map(Number)
  adb('shell', 'input', 'tap', String(Math.round((b[0] + b[2]) / 2)), String(Math.round((b[1] + b[3]) / 2)))
}
function screenshot(name) {
  fs.writeFileSync(path.join(out, name + '.png'), execFileSync(path.join(sdk, 'platform-tools/adb'), ['exec-out', 'screencap', '-p']))
}
const checks = []
function check(name, test) { test(); checks.push(name); console.log('PASS', name) }
async function openPicker() {
  evaluate('document.querySelector(".model-pill-btn").click()')
  await pause(650)
  check('Compose sheet owns the picker (no Web menu)', () => assert.equal(evaluate('!!document.querySelector(".cm-advanced-reveal")'), false))
}
async function reload(query = '') {
  // The page navigates 30ms after this eval; on a slow host its reply can be lost. The poll below decides.
  try { evaluate(`setTimeout(() => { location.href = '/native-preview.html${query}' }, 30); true`) } catch {}
  for (let i = 0; i < 60; i++) {
    await pause(300)
    try { if (evaluate('!!window.__nativePreview && !!document.querySelector(".model-pill-btn")')) return } catch {}
  }
  throw new Error('Preview did not mount')
}
// Retired / unnamed hosted routes (`?retired`): the sheet never shows a `pr-` hash, the advanced row reads the retired label.
const PR_HASH = /pr-[a-f0-9]{32,}/i
const shownText = () => nodes().flatMap(n => [n.text, n['content-desc']]).filter(Boolean)
async function waitText(test, tries = 20) {
  for (let i = 0; i < tries; i++) { const text = shownText(); if (test(text)) return text; await pause(500) }
  return shownText()
}
async function retiredSection() {
  await reload('?retired')
  await openPicker()
  const sheet = await waitText(text => text.includes('完成'))
  screenshot('07-retired-sheet')
  // The half sheet is a lazy list: rows below the fold are not in the tree, so scroll it and keep what was seen.
  const listNode = nodes().filter(n => n.scrollable === 'true').pop()
  // Compose may not mark the list scrollable; fall back to the area below the 高级 row.
  const adv = nodes().find(n => (n.text || '').startsWith('高级'))
  const lb = listNode ? listNode.bounds.match(/\d+/g).map(Number)
    : adv ? [0, adv.bounds.match(/\d+/g).map(Number)[3] + 60, 1080, Number(adb('shell', 'wm', 'size').match(/(\d+)\s*$/)[1])] : null
  for (let i = 0; lb && i < 16 && !sheet.some(s => s.startsWith('未命名模型')); i++) {
    const x = String(Math.round((lb[0] + lb[2]) / 2))
    // Stay clear of the system gesture bar at the bottom edge: a swipe from there sends the app home.
    const bottom = lb[3] - 300, top = Math.max(lb[1] + 40, bottom - 450)
    adb('shell', 'input', 'swipe', x, String(bottom), x, String(top), '500')
    await pause(500)
    sheet.push(...shownText())
  }
  if (sheet.some(s => s.startsWith('未命名模型'))) screenshot('07-retired-sheet-unnamed')
  check('Retired: model sheet shows no hosted route id', () => {
    const text = sheet
    assert.ok(text.some(s => s.startsWith('未命名模型')), 'unnamed hosted model is listed by name')
    assert.equal(text.filter(s => PR_HASH.test(s)).length, 0, text.join(' | '))
  })
  tap(n => (n.text || '').startsWith('高级'))
  const advanced = await waitText(text => text.includes('默认辅助模型'))
  check('Retired: advanced row reads the retired label for the background slot', () => {
    const text = advanced
    assert.ok(text.some(s => s.startsWith('已下架的模型')), text.join(' | '))
    assert.equal(text.filter(s => PR_HASH.test(s)).length, 0, text.join(' | '))
  })
  screenshot('07-retired-advanced')
  adb('shell', 'input', 'keyevent', '4')
  await pause(500)
}
;(async () => {
  assert.ok(adb('shell', 'pidof', pkg).trim(), 'Launch the preview APK first')
  if (process.env.ONLY === 'retired') {
    await retiredSection()
    fs.writeFileSync(path.join(out, 'acceptance.json'), JSON.stringify({ package: pkg, checks, completedAt: new Date().toISOString() }, null, 2))
    return
  }
  await reload()
  screenshot('01-chat-light')
  await openPicker()
  screenshot('02-model-sheet-light')
  tap(n => (n.text || '').startsWith('思考档位'))
  check('Only common effort levels initially', () => {
    const visible = nodes().map(n => n.text)
    assert.ok(visible.includes('Light') && !visible.includes('Low') && !visible.includes('Off') && !visible.includes('Minimal'))
  })
  screenshot('effort-common')
  tap('显示更多档位')
  check('Extra levels are available on demand', () => {
    const visible = nodes().map(n => n.text)
    assert.ok(visible.includes('Off') && visible.includes('Minimal'))
  })
  screenshot('effort-more')
  tap('Off')
  tap('Claude Opus')
  tap(n => (n.text || '').startsWith('思考档位'))
  check('Switching models updates the effort choices', () => assert.ok(!nodes().some(n => ['Off', 'Minimal', '显示更多档位'].includes(n.text))))
  tap('High')
  tap('完成')
  await pause(400)
  check('Model and effort commit together', () => assert.deepEqual(evaluate('__nativePreview.evidence.chat'), { modelId: 'sample-deep', thinkingLevel: 'high' }))
  await openPicker()
  tap('Claude Sonnet')
  adb('shell', 'input', 'keyevent', '4')
  await pause(500)
  check('System back cancels without changing draft selection', () => assert.deepEqual(evaluate('__nativePreview.evidence.chat'), { modelId: 'sample-deep', thinkingLevel: 'high' }))
  evaluate('__nativePreview.setTab("plugins")')
  await pause(400)
  check('Plugin view mounted through actual registry', () => assert.ok(evaluate('!!document.querySelector(".np-plugin .model-pill-btn")')))
  const draft = evaluate('document.querySelector(".np-plugin textarea").value')
  await openPicker()
  tap('Claude Opus')
  tap('完成')
  await pause(400)
  check('Plugin selection returns to its own draft', () => {
    assert.equal(evaluate('__nativePreview.evidence.plugin.modelId'), 'sample-deep')
    assert.equal(evaluate('__nativePreview.evidence.plugin.thinkingLevel'), 'medium')
    assert.equal(evaluate('document.querySelector(".np-plugin textarea").value'), draft)
    assert.equal(evaluate('__nativePreview.evidence.chat.thinkingLevel'), 'high')
  })
  screenshot('03-plugin-light')
  await openPicker()
  evaluate('__nativePreview.disablePlugin()')
  await pause(600)
  check('Disabling plugin dismisses its native sheet', () => assert.equal(nodes().some(n => n.text === '完成'), false))
  evaluate('__nativePreview.enablePlugin(); __nativePreview.setMode("dark")')
  await pause(500)
  await openPicker()
  screenshot('04-plugin-sheet-dark')
  tap(n => n.class === 'android.widget.EditText')
  adb('shell', 'input', 'text', 'Opus')
  await pause(600)
  check('Native search filters models', () => {
    const ui = nodes()
    assert.ok(ui.some(n => n.text === 'Claude Opus'))
    assert.equal(ui.some(n => n.text === 'Claude Sonnet'), false)
  })
  screenshot('05-native-search-keyboard')
  await reload('?locale=en')
  check('Page navigation dismisses native sheet', () => assert.equal(nodes().some(n => n.text === '完成'), false))
  await openPicker()
  check('English labels arrive from shared localization', () => assert.ok(nodes().some(n => n.text === 'Done')))
  screenshot('06-model-sheet-english')
  adb('shell', 'input', 'keyevent', '4')
  await retiredSection()
  await reload()
  fs.writeFileSync(path.join(out, 'acceptance.json'), JSON.stringify({ package: pkg, checks, completedAt: new Date().toISOString() }, null, 2))
  console.log('Artifacts:', out)
})().catch(error => { console.error(error); process.exitCode = 1 })
