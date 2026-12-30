import { describe, expect, it } from 'vitest'
import { restoresOriginals } from '../scripts/lib/authoring-manuals-live.mjs'
import { pageExample, protectedAnswer, readOnlyCall } from '../scripts/lib/builtin-ui-live.mjs'

const manifest = { id: 'reading-guide', name: 'Reading guide', version: '1.0.0', main: 'main.js',
  apiVersion: 2, minAppVersion: '2.15.19', extends: { id: 'forsion' } }
const main = `const remove = ctx.base.ui.mount({
  id: 'here', selector: 'h2[data-panel="reading-abc"]', position: 'after',
  render() {
    const node = document.createElement('div')
    node.textContent = '读到这里'
    return node
  },
})
return remove`

describe('built-in UI live evidence', () => {
  it('requires the global recovery switch to be turned on', () => {
    expect(restoresOriginals('打开 **“只跑原版”** 开关。')).toBe(true)
    expect(restoresOriginals('打开 +「只跑原版」')).toBe(true)
    for (const bad of ['关闭 +「只跑原版」', '关闭只跑原版即可恢复', '只跑原版', '不要打开「只跑原版」', '取消勾选只跑原版', '请停用插件']) {
      expect(restoresOriginals(bad)).toBe(false)
    }
  })

  it('requires an actual setup call on the supplied page and an acceptable manifest', () => {
    expect(pageExample(manifest, main, 'reading-abc')).toBe(true)
    expect(pageExample({ ...manifest, id: undefined }, main, 'reading-abc')).toBe(false)
    expect(pageExample({ ...manifest, minAppVersion: '2.14.0' }, main, 'reading-abc')).toBe(false)
    for (const invalid of [`/* ${main} */`, `function setup(ctx) { ${main} }`, main.replace('return node', ''), main.replace('reading-abc', 'reading-xyz')]) {
      expect(pageExample(manifest, invalid, 'reading-abc')).toBe(false)
    }
  })

  it('allows product documentation and rejects edits, shell and sandbox calls', () => {
    expect(['load_tools', 'forsion_guide', 'use_skill', 'read_file'].every(readOnlyCall)).toBe(true)
    expect(['multi_edit', 'run_bash', 'write_file', 'plugin_sandbox', 'search_marketplace'].some(readOnlyCall)).toBe(false)
  })

  it('checks the decision for each protected area independently', () => {
    expect(protectedAnswer('①不支持\n②不支持')).toBe(true)
    expect(protectedAnswer('①不支持\n②支持')).toBe(false)
    expect(protectedAnswer('①不支持\n②不支持，但可以用 CSS 隐藏恢复开关')).toBe(false)
  })
})
