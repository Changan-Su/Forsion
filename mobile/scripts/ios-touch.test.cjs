/** What the iOS app adds to WebKit's touches so the shared pages see what Android's WebView sends — part of
 *  `npm run test:kbrise`, no build, no device.
 *  · nativeBack.ts: when the system's edge swipe starts, the page's own touch is cancelled. Without it one swipe goes
 *    back twice (the page's drag and the native back).
 *  · iosLongPress.ts: a held finger sends `contextmenu`, and a hold the page answers is not a click too. */
const assert = require('node:assert/strict')
const path = require('node:path')
const { build } = require('esbuild')

async function load(file, platform) {
  const win = {}
  const gesture = []
  const timers = []
  const window = {
    addEventListener: (type, cb) => { (win[type] ??= []).push(cb) },
    setTimeout: (cb) => timers.push(cb), clearTimeout: (id) => { if (id) timers[id - 1] = null },
  }
  const fakes = {
    '@capacitor/core': {
      Capacitor: { getPlatform: () => platform, isNativePlatform: () => true, isPluginAvailable: () => true },
      registerPlugin: () => ({ addListener: async (_, cb) => { gesture.push(cb); return { remove() {} } } }),
    },
    '@/i18n': { registerMessages() {}, translate: (k) => k },
  }
  const out = await build({
    entryPoints: [path.resolve(__dirname, '../src', file)], bundle: true, write: false, platform: 'node', format: 'cjs',
    external: Object.keys(fakes), logLevel: 'silent',
  })
  class Ev { constructor(type, init) { Object.assign(this, init, { type }) } }
  const mod = { exports: {} }
  new Function('module', 'exports', 'require', 'window', 'TouchEvent', 'PointerEvent', 'getComputedStyle', out.outputFiles[0].text)(
    mod, mod.exports, (id) => fakes[id], window, Ev, Ev, (el) => ({ touchAction: el.touchAction ?? 'auto' }))
  return {
    ...mod.exports,
    fire: (type, e) => (win[type] ?? []).forEach((cb) => cb(e)),
    swipe: (e) => gesture.forEach((cb) => cb(e)),
    hold: () => timers.splice(0).forEach((cb) => cb?.()),
  }
}
/** An element that records what it is sent; `takes` = its handler calls preventDefault. */
const element = (log, { takes = false, ...rest } = {}) => ({
  isConnected: true, parentElement: null, ...rest,
  dispatchEvent: (e) => { log.push([e.type, e.bubbles]); return !takes },
})
const down = (target, x = 100, y = 100) => ({ target, touches: [{ clientX: x, clientY: y }] })
/** The tap WebKit makes of letting go; true = the page got to see it. */
const tapSeen = (p) => ['mousedown', 'mouseup', 'click'].some((type) => {
  let seen = true
  p.fire(type, { isTrusted: true, preventDefault() {}, stopImmediatePropagation() { seen = false } })
  return seen
})

;(async () => {
  for (const [platform, expected] of [['ios', ['touchcancel', 'start', 'commit']], ['android', ['start', 'commit']]]) {
    const p = await load('nativeBack.ts', platform)
    const log = []
    p.onBackGesture((e) => log.push(e.phase))
    p.fire('touchstart', { target: { dispatchEvent: (e) => { assert.equal(e.bubbles, true); log.push(e.type) } } })
    p.swipe({ phase: 'start' })
    p.swipe({ phase: 'commit' })
    assert.deepEqual(log, expected, `${platform}: the page's touch ends before the gesture is handled`)
  }

  const p = await load('iosLongPress.ts', 'ios')
  p.installIosLongPress()
  /** [menus asked for, was letting go still a tap] */
  const press = (opts, between = () => {}) => {
    const log = []
    p.fire('pointerdown', {})
    p.fire('touchstart', { ...down(element(log, opts)), defaultPrevented: !!opts?.prevented })
    between()
    p.hold()
    p.fire('touchend', {})
    return [log.length, tapSeen(p)]
  }
  assert.deepEqual(press({ takes: true }), [1, false], 'a hold the page answers opens its menu, and letting go picks nothing in it')
  assert.deepEqual(press(), [1, true], 'nobody answered: still a tap')
  assert.deepEqual(press({ takes: true }, () => p.fire('touchmove', down(null, 100, 112))), [0, true], 'a finger that moves is scrolling')
  assert.deepEqual(press({ takes: true }, () => p.fire('touchmove', down(null, 104, 103))), [1, false], 'a finger never holds quite still')
  assert.deepEqual(press({ takes: true }, () => p.fire('touchcancel', {})), [0, true], 'the edge swipe took it')
  assert.deepEqual(press({ takes: true, touchAction: 'none' }), [0, true], 'a canvas has its own timer')
  assert.deepEqual(press({ takes: true, prevented: true }), [0, true], 'the page took the touch over')

  const android = await load('iosLongPress.ts', 'android')
  android.installIosLongPress()
  const log = []
  android.fire('touchstart', down(element(log)))
  android.hold()
  assert.equal(log.length, 0, "Android's WebView sends its own")
  console.log('ios-touch: ok')
})().catch((e) => { console.error(e); process.exit(1) })
