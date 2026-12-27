import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'
import * as metrics from './lib/structure.mjs'
import { createBaseline, globRegExp, measureReport, summary, validBaseline } from './structure-report.mjs'

const { isInput, kindOf, linesOf, measure, netLines } = metrics
const files = entries => new Map(Object.entries(entries))
const frontend = 'desktop/frontend/src/'
const engine = 'tangu-agent/src/'
const aliases = '{"compilerOptions":{"paths":{"@/*":["frontend/src/*"]}}}'

test('counts physical and code lines separately across comments, templates and regular expressions', () => {
  const source = [
    '/* header', ' */', 'const x = /[/*]/', 'const y = `a ${{ x }.x} b`',
    '// comment', '', 'export { x, y } // end',
  ].join('\r\n')
  assert.deepEqual(linesOf('note.ts', source), { lines: 7, code: 3 })
  assert.deepEqual(linesOf('note.css', '/*\n */\n.note { color: red }\n'), { lines: 3, code: 1 })
  assert.deepEqual(linesOf('note.kt', '// note\n\nval n = 1'), { lines: 3, code: 1 })
  assert.deepEqual(linesOf('empty.js', ''), { lines: 0, code: 0 })
  assert.deepEqual(linesOf('note.ts', 'const text = `a\n\nb`\n// note'), { lines: 4, code: 3 })
})

test('classifies scripts before tests and leaves declarations, archives and generated output out of totals', () => {
  for (const file of ['a.spec.ts', 'a.check.js', 'a.probe.cjs', 'a.bench.mjs', 'a.e2e.ts', 'testing/a.kt', 'test/a.swift', '__tests__/a.tsx']) {
    assert.equal(kindOf(file, ''), 'test', file)
  }
  assert.equal(kindOf('app/scripts/a.test.ts', ''), 'scripts')
  assert.equal(kindOf('app/build/a.js', ''), 'src')
  assert.equal(kindOf('app/a.js', 'a'.repeat(5000)), 'src')
  assert.equal(kindOf('app/a.js', 'a'.repeat(5001)), 'generated')
  const ignored = ['a.md', 'a.d.ts', 'a.min.js', 'a.min.css', 'archived/a.ts', 'a.generated.ts', 'generated/a.ts',
    'node_modules/a.ts', 'out/a.ts', 'dist/a.ts', 'app/vendor/a.js', '__snapshots__/a.js', 'coverage/a.ts']
  assert.deepEqual(netLines(new Map(), new Map(ignored.map(file => [file, 'x']))), netLines(new Map(), new Map()))
})

test('net lines handle category moves, additions, deletions and comment-only edits', () => {
  const before = files({ 'note.ts': 'a\nb\n', 'scripts/run.js': 'run()', 'work.ts': '// note\nok()' })
  const after = files({ 'tests/note.ts': 'a\nb\n', 'work.ts': 'ok()', 'scripts/run.test.ts': 'a\nb\nc', 'new.ts': 'other()' })
  assert.deepEqual(netLines(before, after), {
    src: { code: -1, lines: -2 }, test: { code: 2, lines: 2 }, scripts: { code: 2, lines: 2 },
  })
})

test('startup follows static runtime imports once, including CSS, eager globs, aliases and re-exports', () => {
  const result = measure(files({
    'desktop/tsconfig.json': aliases,
    'desktop/frontend/index.html': '<script src="/src/start.ts"></script>',
    [frontend + 'start.ts']: [
      "import { work as run } from '@/work'", 'run()', "import './work/index.js'",
      "import './style.css'", "import.meta.glob('./themes/*.css', { eager: true })",
      "import { Note } from './type'", 'let note: Note', "import type { X } from './type'",
      "export { type X } from './type'", "import('./later')", "import './later?raw'",
      "import.meta.glob('./later.*')", "// import './later'",
    ].join('\n'),
    [frontend + 'work/index.ts']: "export { work } from '../action.js'",
    [frontend + 'action.ts']: 'export function work() {}',
    [frontend + 'type.ts']: 'export type Note = string',
    [frontend + 'later.ts']: 'run()',
    [frontend + 'style.css']: '@import "base.css";',
    [frontend + 'base.css']: '.a {}',
    [frontend + 'themes/one.css']: '.b {}',
    'desktop/electron/main.ts': "require('./side.cjs')",
    'desktop/electron/side.cjs': 'start()',
    [engine + 'standalone/main.ts']: "import '../run.js'",
    [engine + 'run.ts']: 'run()',
    'desktop/frontend/dictation.html': '<script type="module">import "./src/small.ts"; import("./src/later")</script>',
    [frontend + 'small.ts']: 'start()',
  }))
  assert.deepEqual(result.startup, {
    renderer: { files: 6, code: 17 }, main: { files: 2, code: 2 }, engine: { files: 2, code: 2 },
    capsule: { files: 1, code: 1 }, mobile: null,
  })
})

test('HTML attribute spacing does not change the entry or its stylesheet', () => {
  const result = measure(files({
    'desktop/frontend/index.html': '<link href = "/src/style.css"><script src = "/src/start.ts"></script>',
    [frontend + 'start.ts']: 'start()',
    [frontend + 'style.css']: '.note {}',
  }))
  assert.deepEqual(result.startup.renderer, { files: 2, code: 2 })
})

test('glob exclusions apply to all positive patterns in the same call only', () => {
  const result = measure(files({
    'desktop/electron/main.ts': [
      "import.meta.glob(['!./parts/b.ts', './parts/*.ts', './parts/b.*', '!./parts/c.ts'], { eager: true })",
      "import.meta.glob('./parts/c.ts', { eager: true })",
    ].join('\n'),
    'desktop/electron/parts/a.ts': 'a()',
    'desktop/electron/parts/b.ts': 'b()\nb()',
    'desktop/electron/parts/c.ts': 'c()',
  }))
  assert.deepEqual(result.startup.main, { files: 3, code: 4 })
})

test('Vite aliases extend and override TypeScript paths without executing the config', () => {
  const result = measure(files({
    'desktop/tsconfig.json': '{"compilerOptions":{"paths":{"@/*":["wrong/*"],"@shared/*":["shared/*"]}}}',
    'desktop/frontend/vite.config.ts': `export default { resolve: { alias: [
      { find: '@notes', replacement: fileURLToPath(new URL('./src/notes', import.meta.url)) }
    ] } }`,
    'desktop/electron.vite.config.ts': `const src = resolve(__dirname, 'frontend/src')
      throw Error()
      export default { renderer: { resolve: { alias: { '@': src, '@work': resolve(src, 'work') } } } }`,
    'desktop/frontend/index.html': '<script src="/src/start.ts"></script>',
    [frontend + 'start.ts']: "import '@/a'\nimport '@work/b'\nimport '@notes/c'\nimport '@shared/d'",
    [frontend + 'a.ts']: 'a()',
    [frontend + 'work/b.ts']: 'b()',
    [frontend + 'notes/c.ts']: 'c()',
    'desktop/shared/d.ts': 'd()',
  }))
  assert.deepEqual(result.startup.renderer, { files: 5, code: 8 })
})

test('mobile combines login and bootstrap dependencies and swaps out desktop hosts', () => {
  const result = measure(files({
    'mobile/index.html': '<script src="/src/boot.ts"></script>',
    'mobile/src/boot.ts': "import('./main')",
    'mobile/src/main.ts': "import './common'\nimport('./mobileEntry')",
    'mobile/src/mobileEntry.tsx': "import './common'\nimport '../../lcl/engine/Shell'\nimport '../../lcl/engine/workspaceStore'",
    'mobile/src/common.ts': 'run()',
    'lcl/engine/Shell.tsx': "import './unused'",
    'lcl/engine/unused.ts': 'run()',
    'lcl/engine/workspaceStore.ts': 'run()\nrun()',
    'mobile/src/engine/emptyHost.tsx': 'export {}',
    'lcl/engine/singleColumnStore.ts': 'export {}',
  }))
  assert.deepEqual(result.startup.mobile, { files: 6, code: 9 })
})

test('maximal components exclude lazy, type-only and test edges', () => {
  const result = measure(files({
    [frontend + 'a.ts']: "export * from './b'\nimport './c'\nimport('./later')\nimport './a.test'",
    [frontend + 'b.ts']: "import './a'\nimport { T } from './type'\nlet x: T",
    [frontend + 'c.ts']: "import './b'",
    [frontend + 'type.ts']: "import './a'",
    [frontend + 'later.ts']: "import './a'",
    [frontend + 'a.test.ts']: "import './a'",
    [engine + 'a.ts']: "import './b.js'",
    [engine + 'b.ts']: "import './a.js'",
  }))
  assert.deepEqual(result.cycles, { renderer: 3, engine: 2 })
})

test('components span directories and belong to the package with the most members', () => {
  const result = measure(files({
    [frontend + 'a.ts']: "import '../../shared/bridge'",
    'desktop/shared/bridge.ts': "import '../frontend/src/b'",
    [frontend + 'b.ts']: "import './a'",
    [engine + 'a.ts']: "import '../../lcl/bridge'",
    'lcl/bridge.ts': "import '../tangu-agent/src/b'",
    [engine + 'b.ts']: "import './a'",
    [frontend + 'c.ts']: "import '../../../lcl/one'",
    'lcl/one.ts': "import './two'",
    'lcl/two.ts': "import './three'",
    'lcl/three.ts': "import '../desktop/frontend/src/c'",
  }))
  assert.deepEqual(result.cycles, { renderer: 3, engine: 3 })
  const mainOnly = measure(files({
    'desktop/electron/main.ts': "import './bridge'",
    'desktop/electron/bridge.ts': "import './main'",
  }))
  assert.equal(mainOnly.cycles.renderer, 0)
})

test('declarations resolve as type targets without adding runtime dependencies or lines', () => {
  const input = files({
    'desktop/frontend/index.html': '<script src="/src/amadeus/a.ts"></script>',
    [frontend + 'amadeus/a.ts']: "import type { T } from '../model'\nimport type { U } from '../types.js'\nimport '../model'",
    [frontend + 'model.d.ts']: "import './later'\nexport type T = string",
    [frontend + 'types.d.ts']: 'export type U = number',
    [frontend + 'later.ts']: 'start()',
  })
  const result = measure(input)
  assert.deepEqual(result.amadeus, { runtime: 0, typeOnly: 2 })
  assert.deepEqual(result.startup.renderer, { files: 1, code: 3 })
  assert.equal(netLines(new Map(), input).src.code, 4)
})

test('amadeus counts distinct file pairs, with runtime uses taking precedence over types', () => {
  const result = measure(files({
    'desktop/tsconfig.json': aliases,
    [frontend + 'amadeus/a.ts']: "import type { T } from '../a'\nimport '@/a'\nimport '../a'\nimport './b'\nimport('../later')",
    [frontend + 'amadeus/b.ts']: "import '../a'\nimport { T } from '../types'\nlet x: T\nimport '../../../shared/a'",
    [frontend + 'amadeus/b.test.ts']: "import '../types'",
    [frontend + 'a.ts']: "import './amadeus/a'",
    [frontend + 'later.ts']: 'run()',
    [frontend + 'types.ts']: 'export type T = string',
    'desktop/shared/a.ts': 'export {}',
  }))
  assert.deepEqual(result.amadeus, { runtime: 3, typeOnly: 1 })
})

test('large product files include exactly 3000 physical lines and exclude test and generated files', () => {
  const text = '// note\n'.repeat(3000)
  const result = measure(files({
    'large.ts': text, 'small.ts': text.slice(0, -8), 'scripts/helper.ts': text, 'large.test.ts': text,
    'note.generated.ts': text, 'large.js': text + 'a'.repeat(5001), 'other.java': text + 'class Work {}',
  }))
  assert.deepEqual(result.largeFiles, { 'large.ts': 3000, 'other.java': 3001 })
})

test('kernel manifest patterns match product files with disjoint ownership', () => {
  const repo = fileURLToPath(new URL('../../', import.meta.url))
  const manifest = JSON.parse(readFileSync(new URL('./kernel-manifest.json', import.meta.url)))
  const product = execFileSync('git', ['ls-files', '-z'], { cwd: repo, encoding: 'utf8', maxBuffer: 16 << 20 })
    .split('\0').filter(file => isInput(file) && kindOf(file, readFileSync(join(repo, file), 'utf8')) === 'src')
  function owners(groups) {
    const result = new Map()
    for (const [id, group] of Object.entries(groups)) {
      assert.ok(group.patterns.length, id)
      for (const pattern of group.patterns) {
        const matcher = globRegExp(pattern)
        const matches = product.filter(file => matcher.test(file))
        assert.ok(matches.length, pattern)
        for (const file of matches) {
          assert.ok(!result.has(file) || result.get(file) === id, file)
          result.set(file, id)
        }
      }
    }
    return result
  }
  const kernel = owners(manifest.kernel), modules = owners(manifest.modules)
  assert.deepEqual(Object.keys(manifest.kernel), [
    'engine', 'main-process', 'lcl-workbench', 'renderer-state-services', 'plugin-host', 'desktop-shared', 'unit',
  ])
  assert.deepEqual([...kernel.keys()].filter(file => modules.has(file)), [])
  for (const file of ['index.ts', 'tools/registry.ts', 'routes/approvals.ts', 'routes/sessions.ts', 'services/pendingApprovals.ts']) {
    assert.equal(kernel.get(engine + file), 'engine', file)
  }
  assert.equal(kernel.get('desktop/electron/desktopPermissions.ts'), 'main-process')
  assert.equal(kernel.get(frontend + 'amadeus/plugins/toolResultCards.ts'), 'plugin-host')
  assert.equal(kernel.has('desktop/electron/remotesync/testkit/fakeS3.ts'), false)
  assert.equal(modules.has(frontend + 'changelog.ts'), false)
  for (const [id, paths] of Object.entries({
    'remote-sync': ['desktop/electron/remotesync/backends.ts'],
    studios: ['desktop/electron/codeStudioProjects.ts', frontend + 'stores/codeStudioStore.ts', frontend + 'views/CodeStudioView.tsx'],
    'message-channels': [frontend + 'stores/channelsStore.ts'],
    market: [frontend + 'services/marketContent.ts'],
    'tangu-ui': [frontend + 'views/chat2/Composer2.tsx', frontend + 'views/ChatView.tsx', frontend + 'components/ImageStack.tsx'],
    homepage: [frontend + 'views/homeWidgets.ts'],
    activity: [frontend + 'views/ActivityLogView.tsx'],
    dashboard: [frontend + 'views/DashboardView.tsx', frontend + 'views/DashboardCompactViews.tsx'],
    release: [frontend + 'views/PublicView.tsx', engine + 'tools/builtin/webPublish.ts'],
    automation: [engine + 'services/automation.ts'],
    muse: [engine + 'services/muse.ts'],
    'image-video-tools': [engine + 'tools/builtin/imageTools.ts', engine + 'tools/builtin/videoTools.ts', engine + 'tools/builtin/viewVideo.ts'],
  })) {
    for (const file of paths) assert.equal(modules.get(file), id, file)
  }
})

const core = { label: 'Core', patterns: [frontend + 'core/**'] }
const feature = { label: 'Feature', patterns: [frontend + 'work/**'] }
const manifest = { kernel: { core }, modules: { feature } }

function sample(t, config = manifest) {
  const dir = mkdtempSync(join(process.cwd(), '.structure-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'manifest.json')
  if (config !== null) writeFileSync(path, typeof config === 'string' ? config : JSON.stringify(config))
  return (source = '', extra = {}) => measureReport(files({
    'desktop/tsconfig.json': aliases,
    'desktop/electron/main.ts': 'run()',
    [frontend + 'core/entry.ts']: source,
    [frontend + 'work/value.ts']: 'export class Value {}',
    ...extra,
  }), metrics, path)
}

test('kernel references count distinct file pairs across aliases with runtime taking precedence', t => {
  const now = sample(t)([
    "import type { Value } from '../work/value'",
    "import '@/work/value'",
    "import '../work/value.js'",
    "import { Note } from '../work/types'",
    'let note: Note',
  ].join('\n'), {
    [frontend + 'core/other.ts']: "import '@/work/value'",
    [frontend + 'work/types.ts']: 'export type Note = string',
  })
  assert.deepEqual(now.kernel.references['core\0feature'], { kernel: 'core', module: 'feature', runtime: 2, typeOnly: 1 })
  assert.deepEqual(now.kernel.parts.core, { label: 'Core', files: 2, code: 6 })
  assert.equal(now.kernel.unclassified, 1)
  assert.equal(Object.hasOwn(now.kernel, 'topPairs'), false)
})

test('kernel imports use configured aliases, re-exports, inheritance, globs and URL references', t => {
  const run = sample(t)
  for (const source of [
    "import '@work/value'",
    "import { Value } from '../work/value'; export { Value }",
    "import { Value } from '../work/value'; class Work extends Value {}",
    "import.meta.glob('../work/*.ts')",
    "new URL('../work/value.ts', import.meta.url)",
  ]) {
    const now = run(source, { 'desktop/tsconfig.json': '{"compilerOptions":{"paths":{"@work/*":["frontend/src/work/*"]}}}' })
    assert.equal(now.kernel.references['core\0feature']?.runtime, 1, source)
  }
})

test('directory URLs keep resolved kernel references while missing source URLs leave counts unknown', t => {
  const run = sample(t)
  const result = run("new URL('../..', import.meta.url)\nimport '../work/value'")
  assert.equal(result.kernel.references?.['core\0feature'].runtime, 1)
  assert.equal(run("new URL('../work/missing.ts', import.meta.url)").kernel.references, null)
  assert.equal(run("import('../..')").kernel.references, null)
})

test('unresolved kernel imports leave reference counts unknown without hiding section size', t => {
  const run = sample(t)
  const baseline = run("import '../work/value'")
  for (const source of ["import { ;", "import '../work/missing'", "import type { T } from '@/work/missing'"]) {
    const now = run(source)
    assert.equal(now.kernel.references, null)
    const body = summary(now, baseline)
    assert.match(body, /Core \| 1 \| 0 \| 1 \| 0/)
    assert.match(body, /Top 20 rank.*\n.*\n.*Total \| — \| 未知 \/ Unknown .* 未知 \/ Unknown \|/)
    assert.doesNotMatch(body, /Feature \| 0 \| -1/)
  }
})

test('missing or invalid manifests leave both tables unknown and keep the main process count', t => {
  for (const input of [
    null, '{', { kernel: {}, modules: {} }, { ...manifest, kernel: {} }, { ...manifest, modules: {} },
    { ...manifest, kernel: { core: { patterns: [] } } },
    { ...manifest, modules: { feature: { patterns: [''] } } },
    { ...manifest, modules: { core } },
    { ...manifest, modules: { feature: { patterns: ['missing.ts'] } } },
  ]) {
    const body = summary(sample(t, input)(), null)
    assert.equal(body.match(/^### /gm)?.length, 7)
    assert.match(body, /Main process \| 1 \| 未知 \/ Unknown \| 1 /)
    assert.match(body, /Kernel sections\n\n.*\n.*\n.*Kernel manifest \| (未知 \/ Unknown \| ?){4}/)
    assert.match(body, /Unclassified files: 未知 \/ Unknown/)
    assert.match(body, /Kernel to feature-module references\n\n.*\n.*\n.*Total \| — \| (未知 \/ Unknown \| ?){4}/)
  }
})

test('manifest labels and fallback IDs cannot split a table row or introduce a runner command', t => {
  const now = sample(t, {
    kernel: { core: { ...core, label: 'Core##[note]|\n' } },
    modules: { 'Work|\n##[info]': { patterns: feature.patterns } },
  })("import '../work/value'")
  const body = summary(now, null)
  assert.doesNotMatch(body, /##\[/)
  assert.equal(body.match(/Core%23%23%5Bnote\]%7C%0A/g)?.length, 2)
  assert.match(body, /Work%7C%0A%23%23%5Binfo\] \| 1 /)
})

test('only known sections and modules start at zero in a sparse reference baseline', t => {
  const run = sample(t)
  const empty = run(), active = run("import '../work/value'")
  assert.match(summary(active, empty), /1 \| Core \| Feature \| 1 \| \+1 \| 0 \| 0 /)
  assert.match(summary(empty, active), /— \| Core \| Feature \| 0 \| -1 \| 0 \| 0 /)
  assert.match(summary(empty, empty), /Total \| — \| 0 \| 0 \| 0 \| 0 /)
  for (const kernel of [null, { ...empty.kernel, references: null }, { ...empty.kernel, parts: {} }, { ...empty.kernel, moduleLabels: {} }]) {
    assert.match(summary(active, { ...empty, kernel }), /Feature \| 1 \| 未知 \/ Unknown \| 0 \| 未知 \/ Unknown/)
  }
})

test('current references rank by total file pairs and only the first twenty receive a rank', t => {
  const now = sample(t)()
  for (let i = 1; i <= 21; i++) {
    now.kernel.references['core\0work' + i] = { kernel: 'core', module: 'work' + i, runtime: 1, typeOnly: i }
  }
  const body = summary(now, null)
  assert.match(body, /1 \| Core \| work21 \| 1 /)
  assert.match(body, /20 \| Core \| work2 \| 1 /)
  assert.match(body, /— \| Core \| work1 \| 1 /)
  assert.equal(body.match(/^\| \d+ \| Core /gm)?.length, 20)
})

test('summary reports signed changes, threshold crossings and unknown values without assuming zero', () => {
  const now = measure(files({ 'desktop/electron/main.ts': 'run()' }))
  now.largeFiles = { 'new|note.ts': 3000, 'work.js': 3100, 'note##[warning]work.ts': 3000 }
  const base = { ...now, startup: { main: { files: 2, code: 0 } }, largeFiles: { 'gone.js': 3000, 'work.js': 3000 } }
  const body = summary(now, base, netLines(files({ 'a.ts': 'a' }), new Map()))
  assert.match(body, /Main process \| 1 \| -1 \| 1 \| \+1/)
  assert.match(body, /new%7Cnote.ts.*New/)
  assert.doesNotMatch(body, /##\[/)
  assert.match(body, /note.*warning.*work\.ts.*3000/)
  assert.match(body, /gone.js.*Off list/)
  assert.match(body, /work.js.*\+100/)
  assert.match(body, /Product \| -1 \| -1/)
  assert.match(summary(now, null), /Baseline unavailable/)
  assert.match(summary(now, null), /Product .*Unknown/)
  assert.equal(validBaseline(now), false)
  const saved = JSON.parse(readFileSync(new URL('./structure-baseline.json', import.meta.url)))
  assert.equal(validBaseline(saved), true)
  assert.equal(validBaseline({ ...saved, cycles: {} }), false)
})

test('unresolved local and aliased imports identify affected metrics without inventing zeroes', () => {
  const now = measure(files({
    'desktop/tsconfig.json': aliases,
    'desktop/frontend/index.html': '<script src="/src/start.ts"></script>',
    [frontend + 'start.ts']: "import '@/missing'",
    [frontend + 'amadeus/a.ts']: "import type { Note } from '../unknown'",
    'desktop/electron/main.ts': "import 'external'\nimport './data.json'",
  }))
  assert.equal(now.startup.renderer, null)
  assert.deepEqual(now.startup.main, { files: 1, code: 2 })
  const body = summary(now, null)
  assert.match(body, /Renderer \| 未知 \/ Unknown \|/)
  assert.match(body, /Total \| 未知 \/ Unknown \|/)
  assert.match(body, /start\.ts.*Main window/)
  assert.match(body, /amadeus\/a\.ts.*amadeus/)
})

test('bad syntax and invalid path maps preserve independent measurements and identify the failed file', () => {
  for (const [file, text] of [
    ['desktop/electron/main.ts', 'const ='], ['desktop/tsconfig.json', '{'],
    ['desktop/scripts/fixtures/setup.generated.js', 'const ='],
  ]) {
    const input = files({ 'note.ts': 'note()\n'.repeat(3000), 'desktop/electron/main.ts': 'run()', [file]: text })
    const now = measure(input)
    const body = summary(now, null, netLines(new Map(), input))
    assert.ok(body.includes(file))
    assert.match(body, /note\.ts.*3000/)
    assert.match(body, /Product \| \+3001 \| \+3001/)
    if (file.includes('/scripts/')) assert.deepEqual(now.startup.main, { files: 1, code: 1 })
    else {
      assert.match(body, /Main process \| 未知 \/ Unknown \|/)
      assert.match(body, /Renderer \| 未知 \/ Unknown \|/)
      assert.equal(validBaseline(now), false)
    }
  }
})

test('baseline creation publishes complete files only and never replaces an existing file', () => {
  const dir = mkdtempSync(join(process.cwd(), '.structure-test-'))
  const file = join(dir, 'baseline.json')
  const data = JSON.parse(readFileSync(new URL('./structure-baseline.json', import.meta.url)))
  try {
    assert.throws(() => createBaseline(file, { ...data, toJSON() {
      assert.equal(readdirSync(dir).includes('baseline.json'), false)
      throw Error('Interrupted')
    } }), /Interrupted/)
    assert.deepEqual(readdirSync(dir), [])
    createBaseline(file, data)
    assert.throws(() => createBaseline(file, { ...data, largeFiles: {} }), { code: 'EEXIST' })
    assert.deepEqual(JSON.parse(readFileSync(file)), data)
    assert.deepEqual(readdirSync(dir), ['baseline.json'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the command appends seven sections and compares divergent commits at their merge base', () => {
  const script = fileURLToPath(new URL('./structure-report.mjs', import.meta.url))
  const dir = mkdtempSync(join(process.cwd(), '.structure-test-'))
  const output = join(dir, 'summary.md')
  try {
    writeFileSync(output, 'Notes\n')
    // The base branch alone added 53 script lines. A direct comparison would report -53.
    const result = spawnSync(process.execPath, [script, '--base', 'f4dc504ac6c33963d502f77f4bb6561bbf59a009',
      '--head', '03bb71566a219e02c9c6b792f69b688b20e448fc'], {
      encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: output },
    })
    assert.equal(result.status, 0, result.stderr)
    const body = readFileSync(output, 'utf8')
    assert.match(body, /^Notes\n## .*Structure report/)
    assert.equal(body.match(/^### /gm)?.length, 7)
    assert.match(body, /Main window \| 1681 /)
    assert.match(body, /Renderer \| 89 /)
    assert.match(body, /Product files .*\(17\)/)
    assert.match(body, /Total \| 450 /)
    assert.match(body, /Product \| \+114 \| \+168/)
    assert.match(body, /Tests \| \+142 \| \+151/)
    assert.match(body, /Scripts \| 0 \| 0/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the command exits successfully on an unreadable commit or an unwritable job summary', () => {
  const script = fileURLToPath(new URL('./structure-report.mjs', import.meta.url))
  const dir = mkdtempSync(join(process.cwd(), '.structure-test-'))
  const output = join(dir, 'summary.md')
  try {
    for (const target of [output, dir]) {
      const result = spawnSync(process.execPath, [script, '--head', 'missing..ref'], {
        encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: target },
      })
      assert.equal(result.status, 0)
      assert.match(result.stdout, /Measurement unavailable/)
      if (target === output) assert.match(readFileSync(output, 'utf8'), /Measurement unavailable/)
      else assert.match(result.stderr, /Summary unavailable/)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('workflow runs only on pull requests and compares the checked out head with the event base', () => {
  const workflow = parse(readFileSync(new URL('../../.github/workflows/structure-report.yml', import.meta.url), 'utf8'))
  assert.deepEqual(Object.keys(workflow.on), ['pull_request'])
  assert.deepEqual(workflow.permissions, { contents: 'read' })
  const job = workflow.jobs.report
  assert.equal(job['continue-on-error'], true)
  const checkout = job.steps.find(step => step.uses?.startsWith('actions/checkout@'))
  assert.equal(checkout.with['fetch-depth'], 0)
  assert.equal(checkout.with['persist-credentials'], false)
  assert.match(checkout.with.ref, /pull_request\.head\.sha/)
  const report = job.steps.find(step => step.run?.includes('structure-report.mjs'))
  assert.match(report.env.PR_BASE, /pull_request\.base\.sha/)
  assert.match(report.run, /--base "\$PR_BASE"/)
  assert.doesNotMatch(report.run, /--write-baseline/)
})
