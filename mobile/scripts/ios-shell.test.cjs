/** Page side of the iOS app icon — part of `npm run test:kbrise`, no build, no device.
 *  · spaceShortcuts.ts: a Space picked from the icon's menu wins over the launch Space, also when its plugin registers it
 *    late; iOS gets no "pin to home screen".
 *  · launcherIcon.ts: iOS shows an alert per change, so nothing is sent at launch or for other appearance settings. */
const assert = require('node:assert/strict')
const path = require('node:path')
const { build } = require('esbuild')

const store = (state) => {
  const subs = new Set()
  return { getState: () => state, subscribe: (fn) => { subs.add(fn); return () => subs.delete(fn) },
    set(patch) { const prev = state; state = { ...state, ...patch }; [...subs].forEach((fn) => fn(state, prev)) } }
}

async function load(file, platform) {
  const calls = []
  const listeners = {}
  const timers = new Map()
  let nextTimer = 1
  const window = { setTimeout: (cb) => { timers.set(nextTimer, cb); return nextTimer++ }, clearTimeout: (id) => timers.delete(id) }
  const spaces = store({ spaces: [{ id: 'home', name: 'Home' }, { id: 'notes', name: 'Notes' }], activeSpaceId: 'home' })
  const app = store({ settingsOpen: true, marketOpen: false, closeSettings: () => calls.push('closeSettings'), closeMarket: () => calls.push('closeMarket') })
  const appearance = store({ value: { nativeIcon: true, icon: { id: 'builtin:arioso' }, showSplash: true } })
  const fakes = {
    '@capacitor/core': {
      Capacitor: { getPlatform: () => platform, isNativePlatform: () => true, isPluginAvailable: () => true },
      registerPlugin: () => ({
        setSpaces: async (o) => calls.push(['setSpaces', o.spaces.map((s) => s.id)]),
        set: async (o) => calls.push(['set', o.id]), addListener: async (event, cb) => { listeners[event] = cb },
      }),
    },
    '@lcl/engine': {
      useSpaceStore: spaces, WINDOW_SPACE_ID: null, label: (x) => x, closePhonePage: () => calls.push('closePhonePage'),
      setSpacePinHandler: () => calls.push('pinHandler'), setActiveSpace: (id) => { calls.push(['go', id]); spaces.set({ activeSpaceId: id }) },
    },
    '@/stores/appStore': { useApp: app }, '@/userSpaces': { dropStartupLanding: () => calls.push('dropLanding') },
    './liveIsland': { whenShellReady: (fn) => fn() }, '@/appearance/store': { useAppearance: appearance },
  }
  const out = await build({
    entryPoints: [path.resolve(__dirname, '../src', file)], bundle: true, write: false, platform: 'node', format: 'cjs',
    external: Object.keys(fakes), logLevel: 'silent',
  })
  const disk = new Map()
  const mod = { exports: {} }
  new Function('module', 'exports', 'require', 'window', 'localStorage', out.outputFiles[0].text)(mod, mod.exports, (id) => fakes[id], window,
    { getItem: (k) => disk.get(k) ?? null, setItem: (k, v) => disk.set(k, v) })
  return { ...mod.exports, calls, listeners, spaces, appearance, flush: () => { const due = [...timers.values()]; timers.clear(); due.forEach((cb) => cb()) }, take: () => calls.splice(0) }
}
const went = (calls) => calls.filter((c) => c[0] === 'go').map((c) => c[1])

;(async () => {
  const droid = await load('spaceShortcuts.ts', 'android')
  droid.installSpaceShortcuts()
  assert.ok(droid.calls.includes('pinHandler'))
  assert.equal(droid.listeners.open, undefined)

  let p = await load('spaceShortcuts.ts', 'ios')
  p.installSpaceShortcuts()
  assert.ok(!p.calls.includes('pinHandler'), 'iOS cannot pin a Space')
  p.take()
  p.listeners.open({ id: 'notes' })
  assert.deepEqual(p.take(), ['dropLanding', 'closeSettings', 'closePhonePage', ['go', 'notes']], 'pages over the shell close first')
  p.flush()
  assert.deepEqual(p.take(), [['setSpaces', ['notes', 'home']]], 'most recently used first')

  const late = { spaces: [{ id: 'home', name: 'Home' }, { id: 'notes', name: 'Notes' }, { id: 'plug', name: 'Plug' }] }
  p.spaces.set({ activeSpaceId: 'home' })
  p.listeners.open({ id: 'plug' })
  assert.deepEqual(went(p.take()), [], 'not there yet')
  p.spaces.set(late)
  assert.deepEqual(went(p.take()), ['plug'], 'opens when its plugin registers it')

  p = await load('spaceShortcuts.ts', 'ios')
  p.installSpaceShortcuts()
  p.listeners.open({ id: 'plug' })
  p.spaces.set({ activeSpaceId: 'notes' })
  p.spaces.set(late)
  assert.deepEqual(went(p.take()), [], 'the user went elsewhere meanwhile')

  p = await load('spaceShortcuts.ts', 'ios')
  p.installSpaceShortcuts()
  p.listeners.open({ id: 'plug' })
  p.flush() // gives up
  p.spaces.set(late)
  assert.deepEqual(went(p.take()), [], 'a deleted Space does not pull the user away later')

  for (const [platform, atLaunch, afterSplash] of [['ios', [], []], ['android', [['set', 'builtin:arioso']], [['set', 'builtin:arioso']]]]) {
    const icon = await load('launcherIcon.ts', platform)
    const change = (patch) => { icon.appearance.set({ value: { ...icon.appearance.getState().value, ...patch } }); return icon.take() }
    icon.installLauncherIcon()
    assert.deepEqual(icon.take(), atLaunch, `${platform}: at launch`)
    assert.deepEqual(change({ showSplash: false }), afterSplash, `${platform}: another appearance setting`)
    assert.deepEqual(change({ icon: null }), [['set', null]])
    assert.deepEqual(change({ icon: { id: 'builtin:arioso' } }), [['set', 'builtin:arioso']])
    assert.deepEqual(change({ nativeIcon: false }), [['set', null]])
  }
  console.log('PASS  iOS app icon: Space shortcuts and icon choice')
})().catch((e) => { console.error(e); process.exit(1) })
