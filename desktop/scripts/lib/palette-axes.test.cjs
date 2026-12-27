const { test } = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const path = require('node:path')
const { paletteAxes } = require('./palette-axes.cjs')
const src = path.resolve(__dirname, '../../frontend/src')
const read = file => readFileSync(path.join(src, file), 'utf8')
const css = read('theme/skins.css')
const ids = ['cream', 'coral', 'teal', 'lavender', 'zhi', 'sage', 'ink', 'genesis2']

test('each bundled palette defines both independent axes for light and dark', () => {
  const { missing, overlap } = paletteAxes(css, ids)
  assert.deepEqual(missing, [])
  assert.deepEqual(overlap, [])
})
test('a preview alone cannot replace the host, and a shared key is detected', () => {
  const sample = ".preview, :root[data-skin='a2'] { --accent: red } .preview[data-bg='a2'] { --bg: white }"
  assert.deepEqual(paletteAxes(sample, ['a2']).missing, ['a2/skin/dark', 'a2/bg/light', 'a2/bg/dark'])
  assert.deepEqual(paletteAxes(sample + ':root.dark[data-bg="a2"] { --accent: pink }', ['a2']).overlap, ['--accent'])
})
test('conditional overrides are checked even when the base palette is complete', () => {
  const override = ":root[data-bg='sage'][data-mode='dark'] { --accent: red }"
  assert.deepEqual(paletteAxes(css + override, ids).overlap, ['--accent'])
})
test('data graphics and plugin indicators never fall back to uncorrected colors', () => {
  assert.equal(/(?:stroke|accent-color|border-color|background):\s*var\(--accent\)/.test(read('components/IntelligentUi.css')), false, 'IntelligentUi raw accent')
  assert.equal(/\bcolor:\s*var\(--accent\)/.test(read('../../../extensions/forsion-luoshu/main.js')), false, 'Luoshu raw accent')
  for (const file of ['pluginManagement.css', 'PluginsTab.tsx', 'AmadeusPluginsTab.tsx', 'HooksTab.tsx', 'PluginOnboardingModal.tsx', 'MarketUpgrade.css', 'VoiceSamplePicker.tsx', '../views/automation/automation.css', '../views/automation/AutomationDetailView.tsx']) {
    assert.doesNotMatch(read('components/' + file), /var\(--(?:warn|ok)[,)]/, file)
  }
})
