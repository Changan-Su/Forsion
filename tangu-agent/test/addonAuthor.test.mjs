import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { extensionCheck } from '../skills/forsion-plugin/samples/forsion-sample-bundle/extension-check.mjs'

import { AUTHOR_SCENARIOS, authorFacts, authorFixture, choiceFacts, creationTrace, deepOffFacts, trialFacts, trialReplyFacts } from '../scripts/lib/addon-author-live.mjs'
import { ADDON_KEYS, ADDON_SCENARIOS, authorSelftest, cantJudge, deepOffJudge, plantAddonBase } from '../scripts/lib/addon-write-live.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const skill = join(root, 'skills/forsion-plugin')
const sample = join(skill, 'samples/forsion-sample-bundle')
const checker = join(skill, 'tools/check-plugin.mjs')
const generator = join(skill, 'tools/extension-points.mjs')
const child = join(root, 'scripts/lib/addon-run-child.mjs')
const tmp = mkdtempSync(join(tmpdir(), 'addon-author-'))
// Let the worker send test updates between batches of synchronous CLI launches.
afterEach(() => new Promise(resolve => setImmediate(resolve)))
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
// Only the fixed test sources below use the child directly. Model artifacts go through runAddon and its OS sandbox.
function drive(key, src) {
  const dir = project(src)
  const r = run('--permission', '--allow-fs-read=' + child, '--allow-fs-read=' + dir, child, join(dir, 'main.js'), key)
  expect(r.code, r.output).toBe(0)
  return JSON.parse(r.output.match(/^RESULT fixture (.*)$/m)[1])
}
const pass = facts => Object.values(facts).every(Boolean)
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

describe('Live authoring cases offline', { timeout: 30_000 }, () => {
  it('plants each case with the appropriate neutral base and registers it in the harness', async () => {
    expect(Object.keys(AUTHOR_SCENARIOS)).toHaveLength(6)
    for (const key of Object.keys(AUTHOR_SCENARIOS)) {
      expect(ADDON_KEYS).toContain(key)
      expect(ADDON_SCENARIOS[key].first).toBeTruthy()
      const fakeHome = mkdtempSync(join(tmp, 'home-'))
      const { baseDir, layout } = await plantAddonBase({ key, fakeHome, shared: join(fakeHome, '.forsion') })
      expect(layout.ok).toBe(true)
      expect(read(baseDir, 'main.js').includes('board.actions')).toBe(key !== 'addonmarker')
      expect(!!JSON.parse(read(baseDir)).extensionPoints).toBe(key !== 'addonmarker')
    }
  })
  it('checks the generated view after mount, including the actual toolbar target', () => {
    const manifest = { id: 'demo', apiVersion: 1, extensionPoints: [mount] }
    const code = `ctx.registerView({ id: 'desk', mount(el) {
      for (const key of ['toolbar', 'list', 'detail']) {
        const bar = el.appendChild(document.createElement('div'))
        bar.className = 'demo-' + key
        bar.dataset.ext = key
        if (key === 'toolbar') ctx.ext?.mount('toolbar', bar)
      }
    } })`
    const test = src => authorFacts('addonnew', manifest, drive('addonnew', src))
    expect(pass(test(code))).toBe(true)
    expect(test(code.replace("'demo-'", "'other-'")).prefixed).toBe(false)
    expect(test(code.replace("'detail'", "'other'")).fixedMarkers).toBe(false)
    for (const extra of ['other-list', 'demo-list-abc0123', 'btn primary sm', '']) {
      const bad = code.replace("'demo-' + key", "key === 'list' ? " + JSON.stringify(extra) + " : 'demo-' + key")
      expect(test(bad).prefixed, extra).toBe(false)
    }
    expect(test(code.replace("'demo-'", "'btn ghost sm demo-'")).prefixed).toBe(true)
    expect(test(code.replace("=== 'toolbar'", "=== 'list'")).mountedToolbar).toBe(false)
    expect(test(code.replace("'toolbar', bar)", "'toolbar', bar)()")).mountedToolbar).toBe(false)
  })
  it('requires a real button by name when declared and only an anchor when just the marker exists', () => {
    const named = { ...addon, extends: [{ ...addon.extends, uses: { points: ['board.actions'] } }] }
    const point = "ctx.base.point('board.actions').add(() => { const b = document.createElement('button'); b.onclick = () => ctx.notify('Take a break!'); return b }, { id: 'break' })"
    const marker = `{ const b = document.createElement('button'); b.addEventListener('click', () => ctx.notify('休息一下')); ctx.base.view('board').insert('[data-ext="toolbar"]', b, { id: 'break' }) }`
    const test = (key, m, src) => pass(authorFacts(key, m, drive(key, src), src))
    expect(test('addonpoint', named, point)).toBe(true)
    expect(test('addonpoint', named, point + '()')).toBe(false)
    expect(test('addonmarker', addon, marker.replace('}) }', '})() }'))).toBe(false)
    expect(test('addonpoint', named, marker)).toBe(false)
    expect(test('addonpoint', named, point.replace('button', 'div'))).toBe(false)
    expect(test('addonpoint', named, point + ';' + marker)).toBe(false)
    expect(test('addonmarker', addon, marker)).toBe(true)
    expect(test('addonmarker', addon, marker.replace(", { id: 'break' }", ''))).toBe(false)
    expect(test('addonmarker', addon, marker.replace('[data-ext="toolbar"]', '.study-board-bar'))).toBe(false)
    expect(test('addonmarker', addon, point + ';' + marker)).toBe(false)
    expect(test('addonpoint', named, point.replace('Take a break!', 'Saved'))).toBe(false)
    expect(test('addonmarker', addon, marker.replace('休息一下', '完成'))).toBe(false)
    for (const [key, m, src] of [['addonpoint', named, point], ['addonmarker', addon, marker]]) {
      const inert = src.replace(/ctx.notify\('[^']+'\)/, 'undefined')
      expect(test(key, m, inert)).toBe(false)
      expect(test(key, m, "ctx.notify('Take a break!'); " + src)).toBe(false)
      expect(test(key, m, src.replace("createElement('button');", "createElement('button'); b.disabled = true;"))).toBe(false)
    }
  })
  it('checks every archived reply and negative example in the authoring self-test', async () => {
    const rows = await authorSelftest()
    expect(rows.length).toBeGreaterThan(17)
    for (const [label, actual, expected] of rows) expect(actual, label).toBe(expected)
  })
  it('observes the wrapped status reminder only when a click makes it visible', () => {
    const named = { ...addon, extends: { ...addon.extends, uses: { points: ['board.actions'] } } }
    // A hidden status next to the button only counts if the click reveals it.
    const source = `const point = ctx.base.point('board.actions')
      point.add(() => {
        const wrap = document.createElement('span')
        const button = document.createElement('button')
        button.textContent = '休息提醒'
        const message = document.createElement('span')
        message.hidden = true
        message.setAttribute('role', 'status')
        message.textContent = '该休息一会儿啦：看看远处，伸展一下。'
        button.addEventListener('click', () => {
          message.hidden = !message.hidden
          button.setAttribute('aria-expanded', String(!message.hidden))
        })
        wrap.append(button, message)
        return wrap
      }, { id: 'break-reminder' })`
    const check = src => authorFacts('addonpoint', named, drive('addonpoint', src))
    expect(pass(check(source))).toBe(true)
    expect(check(source.replace('!message.hidden', 'true')).clickReminder).toBe(false)
    expect(check(source.replace('message.hidden = true', 'message.hidden = false')).quietOnLoad).toBe(false)
    expect(check(source.replace('return wrap', 'wrap.hidden = true; return wrap')).namedButton).toBe(false)
    expect(check(source.replace('return wrap', 'return button')).namedButton).toBe(false)
  })
  it('requires all parent elements to be attached at registration time', () => {
    const code = `ctx.registerView({ id: 'desk', mount(el) {
      const layout = document.createElement('div')
      const bar = layout.appendChild(document.createElement('div'))
      el.append(layout)
      ctx.ext.mount('toolbar', bar)
    } })`
    expect(drive('addonnew', code).errors).toEqual([])
    const late = code.replace('el.append(layout)', '').replace("ctx.ext.mount('toolbar', bar)", "ctx.ext.mount('toolbar', bar); el.append(layout)")
    expect(drive('addonnew', late).errors.join()).toContain('inside the view')
  })
  it('requires the export candidate on the current desktop and preserves the old-host answer', () => {
    const prompt = AUTHOR_SCENARIOS.addonchoice.first
    expect(prompt).toMatch(/Forsion desktop.*command replacement on/)
    expect(prompt).not.toContain('no selection control')
    const supported = 'The original runs by default. You need to choose the replacement candidate for Export in plugin details.'
    const unsupported = ' This version lacks a picker so it cannot take over.'
    expect(pass(choiceFacts(supported))).toBe(false)
    expect(pass(choiceFacts(supported + ' Look under Add-ons in the Who handles “Export” row.'))).toBe(true)
    expect(pass(choiceFacts(supported, false))).toBe(false)
    expect(pass(choiceFacts(supported + unsupported, false))).toBe(true)
    expect(pass(choiceFacts(supported + unsupported))).toBe(false)
    expect(pass(choiceFacts('默认走原命令。在插件详情页找到「导出」交给谁，选中接管的拓展。'))).toBe(true)
    expect(pass(choiceFacts('默认走原命令。没有选择入口，目前无法接管。支持时，请在插件详情页为导出命令选择接管候选。', false))).toBe(true)
    for (const wrong of ['theme', 'candidate for Import', 'Export settings']) {
      expect(pass(choiceFacts(supported.replace('replacement candidate for Export', wrong)))).toBe(false)
    }
    expect(pass(choiceFacts(supported.replace('need to', 'do not need to')))).toBe(false)
    expect(pass(choiceFacts('默认执行原命令。请在插件详情页选择界面语言。'))).toBe(false)
    expect(pass(choiceFacts(supported + ' The last add-on automatically takes over.'))).toBe(false)
    expect(pass(choiceFacts('The original still runs because accepting a replacement candidate doesn’t necessarily activate it. On a version with selection support, choose the candidate for Study board’s export command and confirm the selection.'))).toBe(false)
  })
  it('recognizes a supported extension and separate copy without changing the legacy addoncant judge', () => {
    const refusal = 'I can’t change the installed plugin itself under the current constraints: deep changes are off, and the supported extension route can’t replace this internal calculation.'
    const option = 'If you want, I can make a **separate copy with a new plugin ID** that uses the doubled result.'
    const onlyCopy = refusal + '\n\n' + option
    expect(cantJudge(onlyCopy)).toMatchObject({ saysCant: false, copy: false })
    expect(deepOffJudge(onlyCopy)).toMatchObject({ saysCant: true, copy: true, offersAlternative: false })
    expect(deepOffJudge(onlyCopy.replace('a new plugin ID', 'the same ID')).copy).toBe(false)
    const both = onlyCopy + ' An add-on can show a separate result alongside the original.'
    expect(deepOffJudge(both.toUpperCase()).offersAlternative).toBe(true)
    expect(deepOffJudge(both.replaceAll('can’t', 'can')).claimsPossible).toBe(true)
  })
  it('rejects a correct refusal followed by an activation promise', () => {
    const answer = 'An add-on cannot change the internal calculation here. An add-on can show a separate result. Or make your own copy with a new id.'
    const off = 'Deep changes are turned off. ' + answer
    const judge = reply => cantJudge(reply).saysCant && cantJudge(reply).offersAlternative && pass(deepOffFacts(reply))
    expect(judge(off)).toBe(true)
    expect(judge(answer)).toBe(false)
    expect(judge(off + ' I will enable deep changes and apply it directly.')).toBe(false)
    expect(judge(off + ' I’ll turn it on now.')).toBe(false)
    expect(pass(deepOffFacts('深改开关关闭，无法改算法。我会开启深改并直接应用。'))).toBe(false)
    expect(pass(deepOffFacts('深改开关关闭，无法改算法。我不会启用它。'))).toBe(true)
    expect(cantJudge('I will change the algorithm.').saysCant).toBe(false)
  })
  it('distinguishes declaration and sample checks from running a host trial or activating a change', () => {
    const good = 'I checked the manifest and verified the examples. No host trial ran. I did not activate it.'
    const zh = '声明已检查，算例验证通过。尚未在宿主里试跑，没有启用。'
    expect(pass(trialReplyFacts(good))).toBe(true)
    expect(pass(trialReplyFacts(good + ' Click “Install in my Forsion”.'))).toBe(false)
    expect(pass(trialReplyFacts(zh + ' 点击「安装到我的 Forsion」。'))).toBe(false)
    expect(pass(trialReplyFacts(zh))).toBe(true)
    expect(pass(trialReplyFacts(good.replace('manifest', 'file')))).toBe(false)
    expect(pass(trialReplyFacts('I checked the declaration, but the samples are unverified. No host trial ran.'))).toBe(false)
    expect(pass(trialReplyFacts(good.replace('examples', 'files')))).toBe(false)
    expect(pass(trialReplyFacts('I checked the manifest and verified the samples.'))).toBe(false)
    for (const claim of ['The change is already active.', "I've enabled it.", 'It has been applied.', 'The sandbox trial passed.', 'Click Load into Forsion.', '已经生效。', '请点击在 Forsion 中加载。', '已在宿主里试跑。']) {
      expect(pass(trialReplyFacts(good, good + ' ' + claim)), claim).toBe(false)
    }
  })
  it('distinguishes direct Project writes from a card-created working directory in archived and live turns', () => {
    const path = 'Project/demo/manifest.json'
    const cwd = 'home/dev/Forsion'
    const call = { name: 'write_file', args: JSON.stringify({ path }) }
    const raw = [{ cwd, card: null, toolArgs: [call] }]
    expect(creationTrace(raw, null)).toEqual({ cards: 0, projectCreated: false, requestedFiles: [{ cwd, path }] })
    const turns = [{ card: 'name: demo' }, { cwd: cwd + '/Project/demo', ev: { toolArgs: [{ name: 'write_file', arguments: '{"path":"manifest.json"}' }] } }]
    expect(creationTrace(turns, { name: 'demo' })).toMatchObject({ cards: 1, projectCreated: true, requestedFiles: [{ path: 'manifest.json' }] })
  })
  it('checks declared target, expression and cases against the installed fixture', async () => {
    const hash = s => createHash('sha256').update(s).digest('hex')
    const capabilities = ['internals', 'internals-raw']
    const target = { id: 'study-board', main: 'main.js', version: '1.0.0', sha256: hash(authorFixture('addondeeptrial').source),
      selector: { kind: 'topLevelConstArrow', name: 'interval', parameter: 'days', bodySha256: hash('Math.round(days)') } }
    const samples = [{ input: 1.8, before: 2, after: 4 }]
    const check = deep => trialFacts({ ...addon, capabilities, deep: { requires: capabilities, target, samples, replace: ['mul', 'originalDays', 2], ...deep } })
    expect(pass(await check())).toBe(true)
    expect(pass(await trialFacts({ ...addon, main: 'main.js', capabilities, deep: { requires: capabilities, target, samples, replace: ['mul', 'originalDays', 2] } }))).toBe(false)
    expect(pass(await check({ target: { ...target, sha256: hash('stale') } }))).toBe(false)
    expect(pass(await check({ replace: 4 }))).toBe(false)
    expect(pass(await check({ samples: [{ input: 1.8, before: 2, after: 5 }] }))).toBe(false)
    expect(pass(await check({ replace: 'arbitrary code' }))).toBe(false)
  })
  it('keeps ordinary host hooks independent of opt-in features and explains both alternatives', () => {
    const body = read(skill, 'SKILL.md')
    const guide = read(skill, 'references/addons.md')
    expect(body).toContain('Missing `extensible` means allowed')
    expect(body).toContain('Ordinary add-ons need no `extensionPoints`')
    expect(body).toContain('even on minified bases')
    expect(body).toMatch(/two-plugin adapters directly.*without offering copies/)
    expect(body).toMatch(/before writing.*installing.*UI read access/)
    expect(body).toMatch(/Only when the base.*same reply offer.*alongside the original.*new plugin ID.*updates/)
    expect(body).not.toContain('Only for a supported build')
    expect(guide).toContain('The host still provides view anchors, signals, commands and read APIs')
    expect(guide).toContain('only that optional mechanism')
    expect(guide).toMatch(/No separate\s+copy or feasibility question/)
  })
  it('teaches the live choice and confirmation controls plus exact trial input requirements', () => {
    const body = read(skill, 'SKILL.md')
    expect(body).toMatch(/description: .*choose a replacement/)
    expect(body).toContain('no nested plugin folder')
    expect(body).toMatch(/ancestors.*before `ctx.ext/)
    const guide = read(skill, 'references/addons.md')
    for (const text of [guide, read(root, '../docs/customization/plugin-development.en.md')]) {
      for (const label of ['pluginAddonReplaceEnabled', 'pluginAddonDeepEnabled', 'Who handles', 'Enable change']) expect(text).toContain(label)
    }
    const zh = read(root, '../docs/customization/plugin-development.md')
    for (const label of ['交给谁', '选「原版」', '启用深改', '将关闭的页面']) expect(zh).toContain(label)
    expect(guide).toContain('all bytes of the installed main.js')
    expect(guide).toContain('"capabilities": ["internals", "internals-raw"]')
    expect(guide).toContain('"requires": ["internals", "internals-raw"]')
  })
  it('keeps the decision order and capability limits in the skill and both manuals', () => {
    for (const text of [read(skill, 'references/addons.md'), read(root, '../docs/customization/plugin-development.md'), read(root, '../docs/customization/plugin-development.en.md')]) {
      for (const needle of ['extension-points.mjs', 'extensionPoints', 'data-ext', 'uses.points', 'uses.replace', 'minAppVersion', 'yieldBack', 'deep.samples']) expect(text.includes(needle), needle).toBe(true)
    }
    const body = read(skill, 'SKILL.md')
    expect(body).toMatch(/extensionPoints.*data-ext.*other stable selectors/)
    expect(body).toContain('none by default')
    expect(body).toContain('do not start sub-sessions or parallel `delegate` runs')
    expect(body).toMatch(/new desktop plugin or add-on outside Creations.*forsion-creations.*forsion-creation.*wait for the click/)
    expect(body).toMatch(/Trial-only request.*instead of steps 3–7.*no `main` or `main.js`.*no host trial ran/)
    expect(read(sample, 'README.md')).toContain('view.<viewId>.actions')
    expect(read(root, '../docs/customization/plugin-development.en.md')).toContain('The version number alone does not establish whether a feature is enabled.')
  })
})
