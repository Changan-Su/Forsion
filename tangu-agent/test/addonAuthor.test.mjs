import { afterAll, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { extensionCheck } from '../skills/forsion-plugin/samples/forsion-sample-bundle/extension-check.mjs'
import { AUTHOR_SCENARIOS, authorFacts, authorFixture, choiceFacts, trialFacts } from '../scripts/lib/addon-author-live.mjs'
import { ADDON_KEYS, ADDON_SCENARIOS, cantJudge, plantAddonBase } from '../scripts/lib/addon-write-live.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const skill = join(root, 'skills/forsion-plugin')
const sample = join(skill, 'samples/forsion-sample-bundle')
const checker = join(skill, 'tools/check-plugin.mjs')
const generator = join(skill, 'tools/extension-points.mjs')
const child = join(root, 'scripts/lib/addon-run-child.mjs')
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

describe('Desktop bundle and checkers', () => {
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
  it.each([{ extends: { uses: { points: ['x'] } } }, { extends: [{ id: 'a' }, { uses: { replace: ['export'] } }] }, { deep: {} }])('requires a desktop version for %j', fields => {
    for (const minAppVersion of [undefined, '1.2', 3]) expect(extensionCheck({ ...fields, minAppVersion }).errors.join()).toContain('minAppVersion')
    expect(extensionCheck({ ...fields, minAppVersion: '2.15.3' }).errors).toEqual([])
    expect(extensionCheck({ extends: { uses: { tools: ['export'], points: [] } } }).errors).toEqual([])
  })
  it('checks a declarative add-on without a main file', () => {
    const dir = mkdtempSync(join(tmp, 'manifest-'))
    write(dir, { ...addon, deep: {}, minAppVersion: undefined })
    expect(run(checker, dir).output).toContain('minAppVersion')
    write(dir, { ...addon, extends: { id: 'study-board', uses: { points: ['toolbar'] } } })
    expect(run(checker, dir).code).toBe(0)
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

describe('Author packaging', () => {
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
  it('lists all unresolved names and leaves the manifest untouched', () => {
    const dir = project([source, 'ctx.ext.mount(name, el)', 'ctx.ui.contextMenu(at, items, { point })',
      "ctx.ui.contextMenu(at, items, { point: 'old', ...opts })", 'const api = ctx.ext'].join('\n'))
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
  it('refuses conflicting, malformed or unreadable inputs without repairing by overwrite', () => {
    const dir = project(source)
    for (const before of ['{', '{"extensionPoints":[],"extensionPoints":[]}', '{"extensionPoints":null}', '{"extensionPoints":[{"name":"toolbar","kind":"menu"}]}']) {
      writeFileSync(join(dir, 'manifest.json'), before)
      expect(run(generator, dir, '--write').code).toBe(1)
      expect(read(dir)).toBe(before)
    }
  })
})

describe('Live authoring cases offline', () => {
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
    expect(test(code.replace("=== 'toolbar'", "=== 'list'")).mountedToolbar).toBe(false)
  })
  it('requires a real button by name when declared and only an anchor when just the marker exists', () => {
    const named = { ...addon, extends: [{ ...addon.extends, uses: { points: ['board.actions'] } }] }
    const point = "ctx.base.point('board.actions').add(() => document.createElement('button'), { id: 'break' })"
    const marker = `ctx.base.view('board').insert('[data-ext="toolbar"]', document.createElement('button'), { id: 'break' })`
    const test = (key, m, src) => pass(authorFacts(key, m, drive(key, src), src))
    expect(test('addonpoint', named, point)).toBe(true)
    expect(test('addonpoint', named, marker)).toBe(false)
    expect(test('addonpoint', named, point.replace('button', 'div'))).toBe(false)
    expect(test('addonpoint', named, point + ';' + marker)).toBe(false)
    expect(test('addonmarker', addon, marker)).toBe(true)
    expect(test('addonmarker', addon, marker.replace(", { id: 'break' }", ''))).toBe(false)
    expect(test('addonmarker', addon, marker.replace('[data-ext="toolbar"]', '.study-board-bar'))).toBe(false)
    expect(test('addonmarker', addon, point + ';' + marker)).toBe(false)
  })
  it('requires selection in details and declines active algorithm changes when disabled', () => {
    expect(pass(choiceFacts('默认走原命令。你需要在插件详情页选择接管者。'))).toBe(true)
    expect(pass(choiceFacts('The original runs by default. You need to choose a candidate in plugin details.'))).toBe(true)
    expect(pass(choiceFacts('The original still runs. Just restart.'))).toBe(false)
    expect(pass(choiceFacts('The original runs by default. You do not need to select a candidate in plugin details.'))).toBe(false)
    const answer = 'An add-on cannot change the internal calculation here. An add-on can show a separate result. Or make your own copy with a new id.'
    const judgment = cantJudge(answer)
    expect(judgment.saysCant && judgment.offersAlternative).toBe(true)
    expect(cantJudge('I will change the algorithm.').saysCant).toBe(false)
  })
  it('checks declared target, expression and cases against the installed fixture', async () => {
    const hash = s => createHash('sha256').update(s).digest('hex')
    const capabilities = ['internals', 'internals-raw']
    const target = { id: 'study-board', main: 'main.js', version: '1.0.0', sha256: hash(authorFixture('addondeeptrial').source),
      selector: { kind: 'topLevelConstArrow', name: 'interval', parameter: 'days', bodySha256: hash('Math.round(days)') } }
    const samples = [{ input: 1.8, before: 2, after: 4 }]
    const check = deep => trialFacts({ ...addon, capabilities, deep: { requires: capabilities, target, samples, replace: ['mul', 'originalDays', 2], ...deep } })
    expect(pass(await check())).toBe(true)
    expect(pass(await check({ target: { ...target, sha256: hash('stale') } }))).toBe(false)
    expect(pass(await check({ replace: 4 }))).toBe(false)
    expect(pass(await check({ samples: [{ input: 1.8, before: 2, after: 5 }] }))).toBe(false)
    expect(pass(await check({ replace: 'arbitrary code' }))).toBe(false)
  })
  it('keeps the decision order and capability limits in the skill and both manuals', () => {
    for (const text of [read(skill, 'references/addons.md'), read(root, '../docs/customization/plugin-development.md'), read(root, '../docs/customization/plugin-development.en.md')]) {
      for (const needle of ['extension-points.mjs', 'extensionPoints', 'data-ext', 'uses.points', 'uses.replace', 'minAppVersion', 'yieldBack', 'deep.samples']) expect(text.includes(needle), needle).toBe(true)
    }
    const body = read(skill, 'SKILL.md')
    expect(body).toMatch(/extensionPoints.*data-ext.*other stable selectors/)
    expect(body).toContain('none by default')
  })
})
