import { afterAll, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { extensionCheck } from '../skills/forsion-plugin/samples/forsion-sample-bundle/extension-check.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const skill = join(root, 'skills/forsion-plugin')
const sample = join(skill, 'samples/forsion-sample-bundle')
const checker = join(skill, 'tools/check-plugin.mjs')
const generator = join(skill, 'tools/extension-points.mjs')
const tmp = mkdtempSync(join(tmpdir(), 'addon-author-'))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))
const read = (dir, file = 'manifest.json') => readFileSync(join(dir, file), 'utf8')
const write = (dir, value) => writeFileSync(join(dir, 'manifest.json'), JSON.stringify(value))
const run = (...args) => {
  const r = spawnSync(process.execPath, args, { input: 'fixture\n', encoding: 'utf8', timeout: 10000 })
  return { code: r.status, output: r.stdout + r.stderr }
}
function project(src, fields = {}) {
  const dir = mkdtempSync(join(tmp, 'project-'))
  write(dir, { id: 'demo', apiVersion: 1, ...fields })
  writeFileSync(join(dir, 'main.js'), src)
  return dir
}
const addon = { apiVersion: 2, id: 'pause', minAppVersion: '2.15.3', extends: { id: 'study-board' } }
const mount = { name: 'toolbar', kind: 'mount' }

const requires = ['internals', 'internals-raw']
const deepManifest = { capabilities: requires, deep: {
  requires, target: { id: 'study-board', version: '1.0.0', main: 'main.js', sha256: 'a'.repeat(64),
    selector: { kind: 'topLevelFunction', name: 'roundDays', parameter: 'n', bodySha256: 'b'.repeat(64) } },
  replace: ['floor', 'originalDays'], samples: [{ input: 1.5, before: 1.5, after: 1 }],
} }

describe('Desktop bundle and checkers', { timeout: 30_000 }, () => {
  it('mounts both views inside their roots and releases the toolbar, including on old hosts', () => {
    const src = read(sample, 'main.js')
    const manifest = JSON.parse(read(sample))
    expect(manifest.extensionPoints).toEqual([mount])
    expect(extensionCheck(manifest, src)).toEqual({ errors: [], notes: [] })
    expect(src).toContain("'btn primary sm'")
    const views = []
    const node = () => ({ style: {}, append() {}, setAttribute(k, v) { this[k] = v },
      appendChild(el) { el.parent = this; return el }, remove() { this.parent = null } })
    const document = { createElement: node }
    const ctx = { registerCommand() {}, registerSetting() {}, registerView: v => views.push(v),
      loadData: async () => null, ui: { setViewHead: () => ({ actions: node(), dispose() {} }),
        mountControl: () => ({ dispose() {} }), icon() {}, mountEmptyState: () => ({ dispose() {} }) } }
    new Function('ctx', 'document', src)(ctx, document)
    expect(views).toHaveLength(2)
    for (const v of views) v.mount(node())()
    for (const v of views) {
      const el = node()
      let active = 0
      ctx.ext = { mount(name, bar) {
        expect(name).toBe('toolbar')
        expect(bar.parent).toBe(el)
        expect(bar['data-ext']).toBe('toolbar')
        expect(bar.className).toBe('sample-bundle-toolbar')
        active++
        return () => { active-- }
      } }
      const off = v.mount(el)
      expect(active).toBe(1)
      off()
      expect(active).toBe(0)
    }
  })
  it.each([null, {}, [null], [{ ...mount, name: 'A' }], [{ ...mount, name: 'x'.repeat(65) }],
    [mount, mount], [{ ...mount, kind: 'other' }], [{ ...mount, kind: 'data', version: 0 }],
    [{ ...mount, kind: 'data', version: 1.5 }]].map(value => ({ value })))('rejects malformed extensionPoints $value', ({ value }) => {
    expect(extensionCheck({ extensionPoints: value }).errors.join(' ')).toContain('extensionPoints')
  })
  it.each([{ extends: { id: 'a', uses: { points: ['x'] } } }, { extends: [{ id: 'a' }, { id: 'b', uses: { replace: ['export'] } }] }, deepManifest])('requires a desktop version for %j', fields => {
    for (const minAppVersion of [undefined, '1.2', 3]) expect(extensionCheck({ ...addon, ...fields, minAppVersion }).errors.join()).toContain('minAppVersion')
    expect(extensionCheck({ ...addon, ...fields, minAppVersion: '2.15.3' }).errors).toEqual([])
    expect(extensionCheck({ ...addon, minAppVersion: undefined, extends: { id: 'a', uses: { tools: ['export'], points: [] } } }).errors).toEqual([])
  })
  it('checks a declarative add-on without a main file', () => {
    const dir = mkdtempSync(join(tmp, 'manifest-'))
    write(dir, { ...addon, deep: {}, minAppVersion: undefined })
    expect(run(checker, dir).output).toContain('minAppVersion')
    for (const deep of [{}, null, { ...deepManifest.deep, replace: ['other', 1] }, { ...deepManifest.deep, samples: [] }]) {
      write(dir, { ...addon, ...deepManifest, deep })
      const r = run(checker, dir)
      expect(r.code).toBe(1)
      expect(r.output).toContain('Invalid deep')
    }
    write(dir, { ...addon, ...deepManifest })
    expect(run(checker, dir).code).toBe(0)
    write(dir, { ...addon, extends: { id: 'study-board', uses: { points: ['toolbar'] } } })
    expect(run(checker, dir).code).toBe(0)
  })
  it('reports unused versions without rejecting non-data positions', () => {
    for (const kind of ['mount', 'collection', 'menu']) {
      const result = extensionCheck({ extensionPoints: [{ name: 'spot', kind, version: 1 }] })
      expect(result.errors).toEqual([])
      expect(result.notes.join()).toContain('version')
    }
    expect(extensionCheck({ extensionPoints: [{ name: 'spot', kind: 'data', version: 1 }] }).notes).toEqual([])
  })
  it('rejects invalid bases, API versions and missing explicit entry files even for code-free add-ons', () => {
    const dir = mkdtempSync(join(tmp, 'invalid-'))
    for (const patch of [{ extends: {} }, { extends: [] }, { extends: 'board' }, { extends: { id: 'pause' } },
      { extends: [{ id: 'x' }, { id: 'x' }] }, { extends: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] },
      { apiVersion: 1 }, { apiVersion: undefined }, { extends: undefined }, { main: 'main.js' }]) {
      write(dir, { ...addon, ...patch })
      expect(run(checker, dir).code, JSON.stringify(patch)).toBe(1)
    }
    writeFileSync(join(dir, 'main.js'), '')
    write(dir, { ...addon, apiVersion: 1 })
    expect(run(checker, dir).output).toContain('apiVersion')
  })
  it.each(['points', 'replace'])('checks the type, grammar and distinct-name cap for uses.%s', key => {
    const check = names => extensionCheck({ ...addon, extends: { id: 'board', uses: { [key]: names } } }).errors
    const names = Array.from({ length: 32 }, (_, i) => 'item-' + i)
    expect(check([...names, 'item-0'])).toEqual([])
    for (const bad of [null, 'item', {}, [42], ['bad name'], ['.bad'], ['x'.repeat(129)], [...names, 'extra']]) {
      expect(check(bad).join()).toContain('uses.' + key)
    }
    expect(check(['Export:PDF']).length).toBe(key === 'replace' ? 0 : 1)
    expect(check(['a'.repeat(65)]).length).toBe(key === 'replace' ? 0 : 1)
  })
  it('warns when just one element is prefixed or another class has a build hash', () => {
    const src = read(sample, 'main.js')
    for (const name of ['counter', 'sample-bundle-abc123ff', 'sample-bundle-counter__a1B9d']) {
      const { errors, notes } = extensionCheck({ id: 'sample-bundle' }, src.replace('sample-bundle-counter', name))
      expect(errors).toEqual([])
      expect(notes.join()).toContain('sample-bundle- classes')
    }
    const missing = src.replace('body.className =', 'other.className =')
    expect(extensionCheck({ id: 'sample-bundle' }, missing).notes.join()).toContain('classes')
  })
  it('checks fixed markers and class names together on literal markup', () => {
    const src = 'ctx.registerView({}); el.innerHTML = \'<div class="demo-toolbar" data-ext="toolbar"></div><div class="demo-list" data-ext="list"></div>\''
    const check = html => extensionCheck({ id: 'demo' }, html).notes
    expect(check(src)).toEqual([])
    expect(check(src.replace('demo-list', 'btn'))).not.toEqual([])
    expect(check(src.replace('data-ext="list"', ''))).not.toEqual([])
  })
  it('both CLIs warn for missing markers and prefixes without failing, and reject manifest errors', () => {
    const dir = mkdtempSync(join(tmp, 'sample-'))
    cpSync(sample, dir, { recursive: true })
    writeFileSync(join(dir, 'main.js'), read(dir, 'main.js')
      .replaceAll('sample-bundle-toolbar', 'toolbar').replaceAll('sample-bundle-counter', 'counter').replaceAll('data-ext', 'data-other'))
    const manifest = JSON.parse(read(dir))
    for (const args of [[join(dir, 'check.mjs')], [checker, dir]]) {
      write(dir, manifest)
      const r = run(...args)
      expect(r.code, r.output).toBe(0)
      expect(r.output).toContain('data-ext')
      expect(r.output).toContain('sample-bundle- classes')
      for (const [field, bad] of [['extensionPoints', { extensionPoints: [mount, mount] }], ['minAppVersion', { deep: {} }]]) {
        write(dir, { ...manifest, ...bad })
        const result = run(...args)
        expect(result.code).toBe(1)
        expect(result.output).toContain(field)
      }
    }
  })
})

describe('Author packaging', { timeout: 30_000 }, () => {
  const source = [
    "// ctx.ext.mount('comment', el)",
    'const text = "ctx.ext.collection(\'text\')"',
    'throw Error("never execute plugin code")',
    "ctx.ext?.mount('toolbar', el); ctx.ext.mount('toolbar', other)",
    "ctx.ext.collection(`formats`); ctx.ext?.data('rows', read)",
    "ctx.ui.contextMenu(at, items, { point: 'row.menu', subject: { point: 'irrelevant' } })",
    "ctx.ui.contextMenu?.(x, y, items, { 'point': 'more' })",
  ].join('\n')
  it('checks without writing, then generates four kinds once, preserving manual data versions', () => {
    const rows = { kind: 'data', name: 'rows', version: 5 }
    const dir = project(source, { extensionPoints: [rows], custom: true })
    const before = read(dir)
    expect(run(generator, dir).code).toBe(1)
    expect(read(dir)).toBe(before)
    const result = run(generator, dir, '--write')
    expect(result.code, result.output).toBe(0)
    const after = read(dir)
    expect(JSON.parse(after)).toMatchObject({ custom: true, extensionPoints: [rows, mount,
      { kind: 'collection', name: 'formats' }, { kind: 'menu', name: 'row.menu' }, { kind: 'menu', name: 'more' }] })
    expect(run(generator, dir, '--check').code).toBe(0)
    expect(run(generator, dir, '--write').code).toBe(0)
    expect(read(dir)).toBe(after)
  })
  it.each([{}, { extensionPoints: [] }])('handles missing or empty lists %j', fields => {
    const dir = project("ctx.ext.mount('toolbar', el)", fields)
    const r = run(generator, dir, '--write')
    expect(r.code, r.output).toBe(0)
    expect(JSON.parse(read(dir)).extensionPoints).toEqual([mount])
  })
  it('keeps a competing manifest save before and after taking the original aside', () => {
    for (const when of ['before', 'after']) {
      const dir = project(source)
      const preload = join(dir, 'race.cjs')
      writeFileSync(preload, `
        const fs = require('node:fs')
        const rename = fs.renameSync
        fs.renameSync = (from, to) => {
          if ('${when}' === 'after') rename(from, to)
          fs.writeFileSync(from, '{"edited":true}')
          if ('${when}' === 'before') rename(from, to)
        }
        require('node:module').syncBuiltinESMExports()
      `)
      const result = run('--require', preload, generator, dir, '--write')
      expect(result.code).toBe(1)
      expect(read(dir)).toBe('{"edited":true}')
    }
  })
  it('flags spread menu arguments in check and write mode', () => {
    const dir = project("ctx.ext.mount('toolbar', el); ctx.ui.contextMenu(...args)")
    const before = read(dir)
    for (const mode of ['--check', '--write']) {
      const result = run(generator, dir, mode)
      expect(result.code).toBe(1)
      expect(result.output).toContain('main.js:1')
      expect(read(dir)).toBe(before)
    }
  })
  it('lists all unresolved names and leaves the manifest untouched', () => {
    const dir = project([source, 'ctx.ext.mount(name, el)', 'ctx.ui.contextMenu(at, items, { point })',
      "ctx.ui.contextMenu(at, items, { point: 'old', ...opts })", 'let api = ctx.ext'].join('\n'))
    const before = read(dir)
    const r = run(generator, dir, '--write')
    expect(r.code).toBe(1)
    for (const line of [8, 9, 10, 11]) expect(r.output).toContain('main.js:' + line)
    expect(read(dir)).toBe(before)
  })
  it.each(["function other(ctx) { ctx.ext.mount('wrong', node) }", "const { ext } = ctx; ext.mount('unknown', node)", "ctx.ext.data('bad',"])('never writes for uncertain source %s', src => {
    const dir = project(src)
    const before = read(dir)
    expect(run(generator, dir, '--write').code).toBe(1)
    expect(read(dir)).toBe(before)
  })
  it('resolves const aliases by lexical scope and ignores unrelated ctx parameters', () => {
    const dir = project([
      'const api = ctx; const ext = api.ext; const menu = api.ui.contextMenu',
      "function render(ctx) { return ctx.title }",
      "const { registerView } = ctx",
      "function paint(api) { api.ext.mount('unrelated', el) }",
      "function mount() { api.ext?.mount('toolbar', el); ext.collection('formats') }",
      "menu(at, items, { point: 'row' })",
    ].join('\n'))
    const result = run(generator, dir, '--write')
    expect(result.code, result.output).toBe(0)
    expect(JSON.parse(read(dir)).extensionPoints).toEqual([mount, { kind: 'collection', name: 'formats' }, { kind: 'menu', name: 'row' }])
  })
  it('locates unresolved aliases instead of silently writing an incomplete list', () => {
    const dir = project("const api = ctx; api.ext.mount('toolbar', el)\nlet changing = api.ext\napi.ext[key]('a', el)\npass(api)\nlet alias = (ctx)\nconst unknown = api ?? fallback")
    const before = read(dir)
    const result = run(generator, dir, '--write')
    expect(result.code).toBe(1)
    for (const n of [2, 3, 4, 5, 6]) expect(result.output).toContain('main.js:' + n)
    expect(read(dir)).toBe(before)
  })
  it('uses project TypeScript from a standalone skill and lists lines without either compiler', () => {
    const isolated = mkdtempSync(join(tmp, 'standalone-'))
    const tool = join(isolated, 'tools', 'extension-points.mjs')
    cpSync(generator, tool)
    const helper = 'samples/forsion-sample-bundle/extension-check.mjs'
    cpSync(join(skill, helper), join(isolated, helper))
    const dir = project("const api = ctx\napi.ext.mount('toolbar', el)\napi.ui.contextMenu(at, [], { point: 'menu' })")
    const before = read(dir)
    const missing = run('--no-global-search-paths', tool, dir, '--write')
    expect(missing.code).toBe(1)
    expect(missing.output).toContain('TypeScript')
    for (const n of [2, 3]) expect(missing.output).toContain('main.js:' + n)
    expect(read(dir)).toBe(before)
    const modules = join(dir, 'node_modules')
    mkdirSync(modules)
    const compiler = createRequire(import.meta.url).resolve('typescript')
    writeFileSync(join(modules, 'typescript.js'), 'module.exports = require(' + JSON.stringify(compiler) + ')')
    const result = run('--no-global-search-paths', tool, dir, '--write')
    expect(result.code, result.output).toBe(0)
    expect(JSON.parse(read(dir)).extensionPoints).toEqual([mount, { name: 'menu', kind: 'menu' }])
  })
  it('refuses conflicting, malformed or unreadable inputs without repairing by overwrite', () => {
    const dir = project(source)
    for (const before of ['{', '{"extensionPoints":[],"extensionPoints":[]}', '{"extensionPoints":null}', '{"extensionPoints":[{"name":"toolbar","kind":"menu"}]}']) {
      writeFileSync(join(dir, 'manifest.json'), before)
      expect(run(generator, dir, '--write').code).toBe(1)
      expect(read(dir)).toBe(before)
    }
  })
})
