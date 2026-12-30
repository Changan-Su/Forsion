/** What the iOS keyboard tells the page (mobile/src/iosKeyboard.ts) — part of `npm run test:kbrise`, no build, no device.
 *  How far the bars travel is what matters: the keyboard's height includes the home indicator's strip they already
 *  stand above, and a second height (emoji) must only move the difference. */
const assert = require('node:assert/strict')
const path = require('node:path')
const { build } = require('esbuild')

async function load(platform) {
  const heard = {}
  const rises = []
  const fakes = {
    '@capacitor/core': {
      Capacitor: { getPlatform: () => platform, isPluginAvailable: () => true },
      registerPlugin: () => ({ addListener: async (event, cb) => { heard[event] = cb } }),
    },
    './keyboardRise': { installKeyboardRise: () => {}, keyboardRise: (e) => rises.push(e.rise) },
  }
  const out = await build({
    entryPoints: [path.resolve(__dirname, '../src/iosKeyboard.ts')], bundle: true, write: false, platform: 'node', format: 'cjs',
    external: Object.keys(fakes), logLevel: 'silent',
  })
  const toggles = []
  const document = {
    createElement: () => ({ style: {}, getBoundingClientRect: () => ({ height: 34 }), remove() {} }),
    documentElement: { appendChild() {}, toggleAttribute(name, force) { toggles.push([name, force]); return force } },
  }
  const mod = { exports: {} }
  new Function('module', 'exports', 'require', 'document', out.outputFiles[0].text)(mod, mod.exports, (id) => fakes[id], document)
  mod.exports.installIosKeyboard()
  return { ...mod.exports, heard, rises, toggles }
}

;(async () => {
  const p = await load('ios')
  let told = 0
  p.subscribeIosKeyboard(() => { told++ })
  p.heard.keyboardWillShow({ keyboardHeight: 334 })
  assert.deepEqual([p.rises, p.iosKeyboardShown()], [[300], true], 'less the strip under the home indicator')
  assert.deepEqual(p.toggles, [['data-ios-keyboard', true]])
  p.heard.keyboardWillShow({ keyboardHeight: 354 })
  assert.deepEqual([p.rises, told], [[300, 20], 1], 'a taller keyboard moves only the difference')
  p.heard.keyboardWillHide()
  assert.deepEqual(p.toggles, [['data-ios-keyboard', true], ['data-ios-keyboard', false]])
  assert.deepEqual([p.rises, p.iosKeyboardShown(), told], [[300, 20, 0], false, 2])
  p.heard.keyboardWillShow({ keyboardHeight: 334 })
  assert.equal(p.rises.at(-1), 300, 'the next one starts from the bottom again')

  const android = await load('android')
  assert.deepEqual([Object.keys(android.heard), android.iosKeyboardShown()], [[], false], "Android's shell reports its own keyboard")
  assert.deepEqual(android.toggles, [])
  console.log('ios-keyboard: ok')
})().catch((e) => { console.error(e); process.exit(1) })
