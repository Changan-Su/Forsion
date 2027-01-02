/**
 * The stylus button bridge (mobile/src/penButton.ts): the shell listens only while a board asks, and each press reaches
 * the page as one event. `npm run test:penbutton`, no build, no device. Which presses a pen reports is PenButtonsTest.kt.
 */
const assert = require('node:assert/strict')
const path = require('node:path')
const { buildSync } = require('esbuild')

const src = buildSync({ entryPoints: [path.resolve(__dirname, '../src/penButton.ts')], bundle: true, write: false, logLevel: 'silent', platform: 'node', format: 'cjs', external: ['@capacitor/core'] }).outputFiles[0].text

function page({ platform = 'android', available = true } = {}) {
  const sent = []
  const asked = []
  let press = null
  const window = new EventTarget()
  window.addEventListener('forsion:penbutton', (e) => sent.push(e.detail))
  const plugin = { listen: async ({ on }) => { asked.push(on) }, addListener: async (_name, cb) => { press = cb; return { remove() {} } } }
  const core = { Capacitor: { getPlatform: () => platform, isPluginAvailable: () => available }, registerPlugin: () => plugin }
  const mod = { exports: {} }
  new Function('module', 'exports', 'require', 'window', src)(mod, mod.exports, () => core, window)
  mod.exports.installPenButton()
  return { sent, asked, press: (e) => press?.(e), want: (detail) => window.dispatchEvent(new CustomEvent('forsion:penbutton-want', { detail })) }
}

const p = page()
assert.deepEqual(p.asked, [false], 'a reloaded page starts from off')
p.want({ on: true })
p.want({ on: false })
p.want(null)
assert.deepEqual(p.asked, [false, true, false, false])
p.press({ id: 'primary', down: true })
p.press({ id: 'primary', down: false })
assert.deepEqual(p.sent, [{ id: 'primary', down: true }, { id: 'primary', down: false }])

for (const other of [page({ platform: 'web' }), page({ platform: 'ios' }), page({ available: false })]) {
  other.want({ on: true })
  assert.deepEqual(other.asked, [], 'nothing to ask without the plugin')
}
console.log('pen-button: ok')
