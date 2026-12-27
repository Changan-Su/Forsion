/**
 * Page side of the system-driven list ↔ chat switch (mobile/src/nativeSlide.ts), part of `npm run test:boardedge`: no build,
 * no device. Where there is no native half (iOS, the web build, an older app) no host is installed and the page keeps its own
 * transition; what that looks like is lcl/engine/pageSlide.test.ts. The motion itself needs a device: `npm run emu:slide`.
 */
const assert = require('node:assert/strict')
const path = require('node:path')
const { buildSync } = require('esbuild')

const FAKED = ['@capacitor/core', '@lcl/engine', '@lcl/engine/spring', '@/services/accountChip', '@/findInPage', '@/quickFind']
const src = buildSync({ entryPoints: [path.resolve(__dirname, '../src/nativeSlide.ts')], bundle: true, write: false, logLevel: 'silent', platform: 'node', format: 'cjs', external: FAKED }).outputFiles[0].text

function load(platform, available, capture = async () => ({ ok: true })) {
  const s = { registered: 0, host: null, calls: [], space: 'tangu', attrs: { 'data-mode': 'light' }, reduced: false, mode: 'shell', open: false, left: true }
  const store = (get) => ({ getState: get })
  const native = { capture: (o) => { s.calls.push(['capture', o]); return capture(o) }, run: async (o) => { s.calls.push(['run', o]) }, uncover: async () => {}, settle: async () => { s.calls.push(['settle']) }, forget: async () => { s.calls.push(['forget']) } }
  const fakes = {
    '@capacitor/core': { Capacitor: { getPlatform: () => platform, isPluginAvailable: (n) => n === 'NativeSlide' && available }, registerPlugin: () => { s.registered++; return native } },
    '@lcl/engine': { installPageSlideHost: (h) => { s.host = h }, nativeChromeState: () => ({ mode: s.mode }), useCommandStore: store(() => ({ paletteOpen: false })), useSpaceStore: store(() => ({ activeSpaceId: s.space })),
      useWorkspace: { getState: () => ({ leftVisible: s.left }), subscribe: (f) => { s.flip = (v) => { s.left = v; f({ leftVisible: v }) } } } },
    '@lcl/engine/spring': { reducedMotion: () => s.reduced }, '@/services/accountChip': { accountChip: () => null },
    '@/findInPage': { useFind: store(() => ({ open: s.open })) }, '@/quickFind': { useQuickFind: store(() => ({ open: false })) },
  }
  const mod = { exports: {} }
  const document = { documentElement: { lang: 'zh', getAttribute: (k) => s.attrs[k] ?? null }, querySelector: () => ({}) }
  new Function('module', 'exports', 'require', 'document', 'getComputedStyle', 'setTimeout', src)(mod, mod.exports, (id) => fakes[id], document, () => ({ backgroundColor: 'rgb(1, 2, 3)', getPropertyValue: () => '0.34s' }), (f, ms) => setTimeout(f, ms / 100).unref())
  return { s, ...mod.exports }
}

;(async () => {
  for (const [platform, available] of [['ios', true], ['web', true], ['android', false]]) {
    const p = load(platform, available)
    p.installNativeSlide(async () => {})
    assert.equal(p.s.host, null, `${platform}: no host`)
    assert.equal(p.s.registered, 0, `${platform}: no plugin`)
    assert.equal(p.slideCapturing(), null)
  }

  let p = load('android', true)
  let sent = false
  p.installNativeSlide(async () => { sent = true })
  const { host } = p.s
  assert.equal(host.ready(), true)
  for (const [k, v] of [['reduced', true], ['mode', 'overlay'], ['open', true]]) { const was = p.s[k]; p.s[k] = v; assert.equal(host.ready(), false, k); p.s[k] = was }

  const taking = host.capture('open')
  assert.ok(p.slideCapturing(), 'the bar waits while the picture is taken')
  assert.equal(await taking, true)
  assert.equal(p.slideCapturing(), null)
  await host.run('open')
  assert.equal(sent, true, 'the new bar goes ahead of run')
  const [, first] = p.s.calls[0]
  assert.equal(first.ms, 340)
  assert.equal(p.s.calls.at(-1)[1].token, first.token)

  // the list's picture is only good for the same list
  await host.capture('back')
  assert.equal(p.s.calls.at(-1)[1].look, first.look)
  p.s.attrs['data-mode'] = 'dark'; await host.capture('back')
  assert.notEqual(p.s.calls.at(-1)[1].look, first.look)
  p.s.attrs['data-mode'] = 'light'; p.s.space = 'notes'; await host.capture('back')
  assert.notEqual(p.s.calls.at(-1)[1].look, first.look)

  // nor for a later visit: the page may have gone back and forth by itself in between
  p.s.space = 'tangu'; p.s.flip(false); await host.capture('open')
  const second = p.s.calls.at(-1)[1].look
  p.s.flip(true); await host.capture('back')
  assert.equal(p.s.calls.at(-1)[1].look, second)
  p.s.flip(false); await host.capture('back')
  assert.notEqual(p.s.calls.at(-1)[1].look, second)
  p.s.calls.length = 0; p.s.flip(true); await new Promise((r) => setTimeout(r, 60))
  assert.deepEqual(p.s.calls, [['forget']], 'back on the list: the picture goes')

  p = load('android', true, async () => ({ ok: false, why: 'keyboard' }))
  p.installNativeSlide(async () => {})
  assert.equal(await p.s.host.capture('open'), false, 'refused: the page moves itself')
  p = load('android', true, async () => { throw new Error('gone') })
  p.installNativeSlide(async () => {})
  await assert.rejects(p.s.host.capture('open'))
  assert.equal(p.slideCapturing(), null, 'a broken plugin does not hold the bar back')
  console.log('PASS  system-driven switch: page side')
})().catch((e) => { console.error(e); process.exit(1) })
