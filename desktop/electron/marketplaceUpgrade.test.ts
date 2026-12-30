import { describe, it, expect } from 'vitest'
import JSZip from 'jszip'
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { assertAddonInstallTarget, assertStagedAddon, checkMarketPackage, gateInstalledPlugin, writeStorePlugin } from './marketInstall'
import { effectivePluginId } from '../shared/products'
import { assertMarketplaceRequirements, compareAppVersions } from '../shared/marketplace'

describe('marketplace package requirements and identity', () => {
  const archive = (manifest: object) => new JSZip().file('repo/manifest.json', JSON.stringify(manifest)).file('repo/main.js', 'export default {}').generateAsync({ type: 'nodebuffer' })
  it('refuses the app identity and UI add-ons in a Store archive before installation', async () => {
    for (const manifest of [{ id: 'forsion' }, { id: 'badge', apiVersion: 2, minAppVersion: '2.15.19', extends: { id: 'forsion' } }]) {
      await expect(checkMarketPackage(await archive(manifest), 'amadeus-plugin', '2.15.19', 'macos')).rejects.toThrow('install:')
    }
  })
  it.each(['points', 'replace'])('checks uses.%s before unpacking the zip', async (key) => {
    const manifest = { id: 'sample-addon', apiVersion: 2, extends: { id: 'sample-base', uses: { [key]: ['export'] } } }
    await expect(checkMarketPackage(await archive(manifest), 'amadeus-plugin', '2.15.3', 'macos')).rejects.toThrow('minAppVersion')
    await expect(checkMarketPackage(await archive({ ...manifest, minAppVersion: '2.15.3' }), 'amadeus-plugin', '2.15.3', 'macos')).resolves.toBeUndefined()
  })
  it('checks package requirements before any filesystem mutation, including exclusive maximum and protected IDs', async () => {
    const bytes = await archive({ id: 'same-id', version: '1.0.0', minAppVersion: '2.13.0', maxAppVersion: '3.0.0', platforms: ['desktop'] })
    await expect(checkMarketPackage(bytes, 'amadeus-plugin', '2.13.4', 'macos')).resolves.toBeUndefined()
    for (const [version, platform] of [['2.12.9', 'macos'], ['3.0.0', 'macos'], ['2.13.4', 'android']]) await expect(checkMarketPackage(bytes, 'amadeus-plugin', version, platform)).rejects.toThrow('install:')
    await expect(checkMarketPackage(bytes, 'amadeus-plugin', '2.13.4', 'macos', new Set(['same-id']))).rejects.toThrow('builtin')
    await expect(checkMarketPackage(await archive({ minAppVersion: 'broken' }), 'amadeus-plugin', '2.13.4', 'macos')).rejects.toThrow('invalid')
    expect(() => assertMarketplaceRequirements({ platforms: 'desktop' as any }, '2.13.4', 'macos')).toThrow('invalid')
  })
  it('refuses a plugin add-on that carries engine content before anything is unpacked (old engines ignore extends)', async () => {
    const zip = (manifest: object, extra: Record<string, string> = {}) => {
      const z = new JSZip().file('repo/manifest.json', JSON.stringify(manifest)).file('repo/main.js', 'x')
      for (const [name, text] of Object.entries(extra)) z.file(`repo/${name}`, text)
      return z.generateAsync({ type: 'nodebuffer' })
    }
    const addon = { id: 'anki', version: '0.1.0', apiVersion: 2, extends: { id: 'flashcards' } }
    await expect(checkMarketPackage(await zip(addon), 'amadeus-plugin', '2.15.0', 'macos')).resolves.toBeUndefined()
    await expect(checkMarketPackage(await zip(addon, { 'spaces/s/space.json': '{}' }), 'amadeus-plugin', '2.15.0', 'macos')).resolves.toBeUndefined()
    for (const extra of [{ 'tangu-plugins/k/tangu-plugin.json': '{}' }, { 'skills/s/SKILL.md': '---' }, { 'agents/a/config.toml': '' }, { 'Skills/s/skill.md': '---' }, { 'skills/.s/SKILL.md': '---' }] as Array<Record<string, string>>) {
      await expect(checkMarketPackage(await zip(addon, extra), 'amadeus-plugin', '2.15.0', 'macos')).rejects.toThrow('install: add-ons cannot carry engine content')
    }
    // 普通插件带引擎那一半照旧能装
    await expect(checkMarketPackage(await zip({ id: 'plain', version: '1.0.0' }, { 'skills/s/SKILL.md': '---' }), 'amadeus-plugin', '2.15.0', 'macos')).resolves.toBeUndefined()
  })
  it('refuses to turn an installed ordinary plugin into an add-on in place (stale main.js / engine content would survive the unpack)', async () => {
    const zip = (manifest: object) => new JSZip().file('repo/manifest.json', JSON.stringify(manifest)).file('repo/main.js', 'x').generateAsync({ type: 'nodebuffer' })
    const addon = await zip({ id: 'anki', version: '0.2.0', apiVersion: 2, extends: { id: 'flashcards' } })
    const plain = await zip({ id: 'anki', version: '0.2.0', apiVersion: 1 })
    const root = await mkdtemp(join(tmpdir(), 'addon-target-'))
    try {
      await expect(assertAddonInstallTarget(addon, join(root, 'fresh'))).resolves.toBeUndefined() // 新装
      const was = join(root, 'was-plain')
      await mkdir(was)
      await writeFile(join(was, 'manifest.json'), JSON.stringify({ id: 'anki', version: '0.1.0', apiVersion: 1 }))
      await writeFile(join(was, 'main.js'), 'old')
      await expect(assertAddonInstallTarget(addon, was)).rejects.toThrow('install: an installed plugin cannot be turned into an add-on in place')
      await expect(assertAddonInstallTarget(plain, was)).resolves.toBeUndefined() // 普通插件照常更新
      expect((await readdir(was)).sort()).toEqual(['main.js', 'manifest.json']) // 只看不动
      const wasAddon = join(root, 'was-addon')
      await mkdir(wasAddon)
      await writeFile(join(wasAddon, 'manifest.json'), JSON.stringify({ id: 'anki', version: '0.1.0', apiVersion: 2, extends: { id: 'flashcards' } }))
      await expect(assertAddonInstallTarget(addon, wasAddon)).resolves.toBeUndefined() // 拓展更新拓展
      await mkdir(join(wasAddon, 'Skills'))
      await expect(assertAddonInstallTarget(addon, wasAddon)).rejects.toThrow('install: add-ons cannot carry engine content')
      const broken = join(root, 'broken')
      await mkdir(broken)
      await writeFile(join(broken, 'manifest.json'), '{ nope')
      await expect(assertAddonInstallTarget(addon, broken)).rejects.toThrow('install: the installed copy could not be read')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
  it('replaces an installed add-on that carries tools or skills as a whole folder, gated, and keeps the installed version first', async () => {
    const zip = (manifest: object, extra: Record<string, string> = {}) => {
      const z = new JSZip().file('repo/manifest.json', JSON.stringify(manifest)).file('repo/main.js', 'x')
      for (const [name, text] of Object.entries(extra)) z.file(`repo/${name}`, text)
      return z.generateAsync({ type: 'nodebuffer' })
    }
    const v1 = { id: 'kit', version: '1.0.0', apiVersion: 2, extends: { id: 'base' }, minAppVersion: '2.15.3' }
    const root = await mkdtemp(join(tmpdir(), 'addon-engine-swap-'))
    try {
      const dest = join(root, 'plugins', 'market-kit')
      await mkdir(join(dest, 'tangu-plugins', 'a'), { recursive: true })
      await mkdir(join(dest, 'tangu-plugins', 'b'), { recursive: true })
      await writeFile(join(dest, 'manifest.json'), JSON.stringify(v1))
      await writeFile(join(dest, 'tangu-plugins', 'a', 'index.mjs'), 'v1')
      await writeFile(join(dest, 'tangu-plugins', 'b', 'index.mjs'), 'v1')
      const kept: Array<[boolean, string | undefined]> = []
      const checked: string[] = []
      const engineSwap = async (staging: string) => {
        checked.push(staging)
        await assertStagedAddon(staging, { appVersion: '2.15.3', selfId: 'kit', addons: true })
      }
      const base = { dest, slug: 'market-kit', isBuiltin: () => false, keepBefore: async (r: boolean, v?: string) => { kept.push([r, v]); return { kept: true as const } }, engineSwap }
      // v2 drops tool b and changes a: the folder is replaced, b is gone (an in-place unpack would have left it)
      await writeStorePlugin({ ...base, buf: await zip({ ...v1, version: '2.0.0' }, { 'tangu-plugins/a/index.mjs': 'v2', 'tangu-plugins/a/tangu-plugin.json': '{}' }) })
      expect(await readFile(join(dest, 'tangu-plugins', 'a', 'index.mjs'), 'utf8')).toBe('v2')
      expect(await readdir(join(dest, 'tangu-plugins'))).toEqual(['a'])
      expect(kept).toEqual([[false, undefined]])
      expect(checked).toHaveLength(1)
      expect((await readdir(join(root, 'plugins'))).sort()).toEqual(['market-kit']) // no staging or backup left
      // a staged package that fails the loader's gate (agents/) is never swapped in: the installed copy stays as it was
      await expect(writeStorePlugin({ ...base, buf: await zip({ ...v1, version: '3.0.0' }, { 'tangu-plugins/a/index.mjs': 'v3', 'agents/x/config.toml': '' }) }))
        .rejects.toThrow('add-ons cannot carry agents/')
      expect(await readFile(join(dest, 'tangu-plugins', 'a', 'index.mjs'), 'utf8')).toBe('v2')
      expect(JSON.parse(await readFile(join(dest, 'manifest.json'), 'utf8')).version).toBe('2.0.0')
      // minAppVersion below the gate: refused, untouched
      await expect(writeStorePlugin({ ...base, buf: await zip({ ...v1, version: '3.0.0', minAppVersion: '2.15.2' }, { 'skills/s/SKILL.md': '---' }) })).rejects.toThrow()
      expect(JSON.parse(await readFile(join(dest, 'manifest.json'), 'utf8')).version).toBe('2.0.0')
      // keeping the installed version failed (read error): nothing is replaced
      await expect(writeStorePlugin({ ...base, keepBefore: async () => ({ kept: false as const, why: 'unreadable' as const }), buf: await zip({ ...v1, version: '4.0.0' }, { 'skills/s/SKILL.md': '---' }) }))
        .rejects.toThrow('the installed version could not be kept')
      expect(JSON.parse(await readFile(join(dest, 'manifest.json'), 'utf8')).version).toBe('2.0.0')
      // without engineSwap (switch off) the unpack stays in place, as before
      const plainDest = join(root, 'plugins', 'market-plain')
      await mkdir(plainDest, { recursive: true })
      await writeFile(join(plainDest, 'old.txt'), 'left')
      await writeStorePlugin({ ...base, dest: plainDest, slug: 'market-plain', engineSwap: null, buf: await zip({ ...v1, version: '2.0.0' }) })
      expect(await readFile(join(plainDest, 'old.txt'), 'utf8')).toBe('left')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
  it('whole-folder replacement: only for an installed add-on, puts back a copy left mid-swap, never deletes a leftover, refuses what the loader would', async () => {
    const zip = (manifest: object, extra: Record<string, string> = {}) => {
      const z = new JSZip().file('repo/manifest.json', JSON.stringify(manifest))
      if (!('noMain' in extra)) z.file('repo/main.js', 'x')
      for (const [name, text] of Object.entries(extra)) if (name !== 'noMain') z.file(`repo/${name}`, text)
      return z.generateAsync({ type: 'nodebuffer' })
    }
    const v1 = { id: 'kit', version: '1.0.0', apiVersion: 2, extends: { id: 'base' }, minAppVersion: '2.15.3' }
    const root = await mkdtemp(join(tmpdir(), 'addon-engine-swap2-'))
    try {
      const plugins = join(root, 'plugins')
      const checked: string[] = []
      const engineSwap = async (staging: string) => { checked.push(staging); await assertStagedAddon(staging, { appVersion: '2.15.3', selfId: 'kit', addons: true }) }
      const base = { slug: 'market-kit', isBuiltin: () => false, keepBefore: async () => ({ kept: true as const }), engineSwap }
      // an ordinary plugin that bundles its own tools: unpacked in place as before, the add-on check is not asked
      const plain = join(plugins, 'plain')
      await mkdir(join(plain, 'tangu-plugins', 't'), { recursive: true })
      await writeFile(join(plain, 'manifest.json'), JSON.stringify({ id: 'plain', version: '1.0.0', apiVersion: 1 }))
      await writeStorePlugin({ ...base, dest: plain, slug: 'plain', buf: await zip({ id: 'plain', version: '1.1.0', apiVersion: 1 }) })
      expect(checked).toEqual([])
      expect(await readdir(join(plain, 'tangu-plugins'))).toEqual(['t'])
      // skills/ but no manifest: don't know what it is → nothing replaced
      const odd = join(plugins, 'market-odd')
      await mkdir(join(odd, 'skills'), { recursive: true })
      await writeFile(join(odd, 'notes.txt'), 'mine')
      await expect(writeStorePlugin({ ...base, dest: odd, slug: 'market-odd', buf: await zip(v1, { 'skills/s/SKILL.md': '---' }) })).rejects.toThrow('the installed copy could not be read')
      expect(await readFile(join(odd, 'notes.txt'), 'utf8')).toBe('mine')
      // the folder is missing and .<slug>.previous is there (quit between the two renames): put back first, then replaced
      const dest = join(plugins, 'market-kit')
      await mkdir(join(plugins, '.market-kit.previous', 'tangu-plugins', 'a'), { recursive: true })
      await writeFile(join(plugins, '.market-kit.previous', 'manifest.json'), JSON.stringify(v1))
      await writeStorePlugin({ ...base, dest, buf: await zip({ ...v1, version: '1.1.0' }, { 'tangu-plugins/a/index.mjs': 'v2' }) })
      expect(await readFile(join(dest, 'tangu-plugins', 'a', 'index.mjs'), 'utf8')).toBe('v2')
      expect(checked).toHaveLength(1)
      // a leftover .previous next to a live folder is moved aside, not deleted
      await mkdir(join(plugins, '.market-kit.previous'), { recursive: true })
      await writeFile(join(plugins, '.market-kit.previous', 'only-copy.txt'), 'keep me')
      await writeStorePlugin({ ...base, dest, buf: await zip({ ...v1, version: '1.2.0' }, { 'tangu-plugins/a/index.mjs': 'v3' }) })
      const aside = (await readdir(plugins)).filter((n) => n.startsWith('.market-kit.previous-'))
      expect(aside).toHaveLength(1)
      expect(await readFile(join(plugins, aside[0], 'only-copy.txt'), 'utf8')).toBe('keep me')
      // a release whose declared main is missing is refused before it replaces anything (the loader would refuse it)
      await expect(writeStorePlugin({ ...base, dest, buf: await zip({ ...v1, version: '1.3.0', main: 'dist/main.js' }, { 'tangu-plugins/a/index.mjs': 'v4' }) })).rejects.toThrow('plugin entry missing')
      expect(await readFile(join(dest, 'tangu-plugins', 'a', 'index.mjs'), 'utf8')).toBe('v3')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
  it('with the add-on engine switch on: lets tangu-plugins/ and skills/ through, still refuses agents/, and requires minAppVersion', async () => {
    const zip = (manifest: object, extra: Record<string, string> = {}) => {
      const z = new JSZip().file('repo/manifest.json', JSON.stringify(manifest)).file('repo/main.js', 'x')
      for (const [name, text] of Object.entries(extra)) z.file(`repo/${name}`, text)
      return z.generateAsync({ type: 'nodebuffer' })
    }
    const on = { addonEngine: true }
    const addon = { id: 'anki', version: '0.1.0', apiVersion: 2, extends: { id: 'flashcards' }, minAppVersion: '2.15.3' }
    const tool = { 'tangu-plugins/k/tangu-plugin.json': '{}' }, skill = { 'skills/s/SKILL.md': '---' }
    await expect(checkMarketPackage(await zip(addon, { ...tool, ...skill }), 'amadeus-plugin', '2.15.3', 'macos', new Set(), on)).resolves.toBeUndefined()
    await expect(checkMarketPackage(await zip(addon, { 'Skills/s/skill.md': '---' }), 'amadeus-plugin', '2.15.3', 'macos', new Set(), on)).resolves.toBeUndefined()
    await expect(checkMarketPackage(await zip(addon, { ...skill, 'agents/a/config.toml': '' }), 'amadeus-plugin', '2.15.3', 'macos', new Set(), on)).rejects.toThrow('install: add-ons cannot carry agents/')
    for (const minAppVersion of [undefined, '2.15.2']) {
      await expect(checkMarketPackage(await zip({ ...addon, minAppVersion }, tool), 'amadeus-plugin', '2.15.3', 'macos', new Set(), on)).rejects.toThrow('must declare "minAppVersion" of at least 2.15.3')
    }
    await expect(checkMarketPackage(await zip({ ...addon, minAppVersion: undefined }), 'amadeus-plugin', '2.15.3', 'macos', new Set(), on)).resolves.toBeUndefined() // 内容拓展不受影响
    // 开关关着(缺省):和以前逐字相同
    await expect(checkMarketPackage(await zip(addon, skill), 'amadeus-plugin', '2.15.3', 'macos')).rejects.toThrow('install: add-ons cannot carry engine content (tangu-plugins/, skills/, agents/) yet')
    const root = await mkdtemp(join(tmpdir(), 'addon-engine-target-'))
    try {
      const wasAddon = join(root, 'was-addon')
      await mkdir(wasAddon)
      await writeFile(join(wasAddon, 'manifest.json'), JSON.stringify(addon))
      const bytes = await zip(addon, skill)
      await expect(assertAddonInstallTarget(bytes, wasAddon, on)).resolves.toBeUndefined() // 装着的是内容拓展:照常更新
      await mkdir(join(wasAddon, 'skills'))
      // 装着的已经带技能、来的也是拓展:放行,由 writeStorePlugin 整目录替换(见下一条)
      await expect(assertAddonInstallTarget(bytes, wasAddon, on)).resolves.toBeUndefined()
      await expect(assertAddonInstallTarget(bytes, wasAddon)).rejects.toThrow('install: add-ons cannot carry engine content')
      // 新版不再是拓展(去掉了 extends):装着的那份带技能,原地解包会把旧的 skills/ 留给引擎当普通捆绑包装上 —— 同样先卸再装,开关开关都一样
      const plainNext = await zip({ id: 'anki', version: '0.2.0', apiVersion: 1 })
      await expect(assertAddonInstallTarget(plainNext, wasAddon, on)).rejects.toThrow('cannot be updated in place by a release that is no longer an add-on; uninstall it first')
      await expect(assertAddonInstallTarget(plainNext, wasAddon)).rejects.toThrow('cannot be updated in place by a release that is no longer an add-on; uninstall it first')
      // 装着的是普通插件、带自己的引擎那一半:普通插件更新照旧
      const plainHere = join(root, 'plain-bundle')
      await mkdir(join(plainHere, 'tangu-plugins'), { recursive: true })
      await writeFile(join(plainHere, 'manifest.json'), JSON.stringify({ id: 'anki', version: '0.1.0', apiVersion: 1 }))
      await expect(assertAddonInstallTarget(plainNext, plainHere, on)).resolves.toBeUndefined()
      await mkdir(join(wasAddon, 'agents'))
      await expect(assertAddonInstallTarget(bytes, wasAddon, on)).rejects.toThrow('install: add-ons cannot carry agents/')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
  it('gateInstalledPlugin on disk: the add-on engine switch lets skills/ through, off stays as before, unreadable folders are refused', async () => {
    const root = await mkdtemp(join(tmpdir(), 'addon-engine-gate-'))
    try {
      const dir = join(root, 'kit')
      await mkdir(join(dir, 'skills'), { recursive: true })
      const m = { id: 'kit', apiVersion: 2, extends: { id: 'base' }, minAppVersion: '2.15.3' }
      expect((await gateInstalledPlugin(dir, m, '2.15.3', { addons: true, addonEngine: true })).blocked).toBeFalsy()
      expect((await gateInstalledPlugin(dir, m, '2.15.3', { addons: true })).blocked).toBeTruthy()
      expect((await gateInstalledPlugin(dir, { ...m, minAppVersion: undefined }, '2.15.3', { addons: true, addonEngine: true })).blocked).toBeTruthy()
      expect((await gateInstalledPlugin(join(root, 'gone'), m, '2.15.3', { addons: true, addonEngine: true })).blocked).toBeTruthy()
      await mkdir(join(dir, 'agents'))
      expect((await gateInstalledPlugin(dir, m, '2.15.3', { addons: true, addonEngine: true })).reason).toBe('add-ons cannot carry agents/')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
  it('isolates identical manifest IDs for new entries and preserves legacy plugin IDs', () => {
    const one = 'market-11111111-1111-4111-8111-111111111111', two = 'market-22222222-2222-4222-8222-222222222222'
    expect(effectivePluginId(one, 'same-id')).toBe(one)
    expect(effectivePluginId(two, 'same-id')).toBe(two)
    expect(effectivePluginId('legacy-dir', 'same-id')).toBe('same-id')
  })
  it('compares semantic prereleases correctly and rejects malformed version bounds', () => {
    expect(compareAppVersions('2.13.0-beta.2', '2.13.0-beta.11')).toBe(-1)
    expect(compareAppVersions('2.13.0-beta.11', '2.13.0')).toBe(-1)
    for (const invalid of ['2.13', '2.13.0-alpha..x', '2.13.0-01', '2.13.0+build..1']) expect(compareAppVersions(invalid, '2.13.0')).toBeNull()
  })
})
