import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DeepReason as R, parseAddonDeep, type DeepExpression, type DeepSample } from '../shared/addonDeep'
import { prepareDeepTrial } from '../shared/addonDeepSource'
import { installedPluginFields, pluginExtensionFields } from '../shared/amadeus/pluginSource'
import { sandboxDeepTrial, pluginDigest } from './pluginSandbox'

vi.mock('node:vm', { spy: true })

const sha = (text: string | Uint8Array) => createHash('sha256').update(text).digest('hex')
const base = { id: 'reading', version: '1.2.0', main: 'main.js' }
const body = 'Math.min(36500, Math.max(1, Math.round(amount)))'
const arrow = 'const interval = (amount) => ' + body
const named = 'function interval(amount) { return ' + body + ' }'
// A reading reminder has four priority levels. Short reminders and minimum delays live outside the selected calculation.
const source = [
  '// Reading reminders 📚', arrow,
  'function reminder(stage, priority, amount) {',
  '  const minutes = priority < 3 && stage !== 2 ? [1, 10][priority - 1] : stage === 2 && priority === 1 ? 10 : 0',
  '  const days = stage === 0 && priority === 3 ? 1 : Math.max(priority === 4 && stage !== 2 ? 4 : 0, interval(amount))',
  '  return { stage, priority, due: new Date(Date.UTC(2026, 0, 1) + (minutes || days * 1440) * 60000).toISOString() }',
  '}', 'return reminder', '',
].join('\r\n')
const sample = (input: number, before: number, after: number) => ({ input, before, after })
const defaultSamples = [sample(14, 14, 11), sample(35, 35, 28), sample(0.01, 1, 1)]
const scale = (factor: number): DeepExpression => ['round', ['mul', 'originalDays', factor]]
function declaration(text = source, signature = body) {
  return {
    id: 'adjust-reminders', version: '1.0.0', apiVersion: 2, extends: [{ id: base.id }],
    capabilities: ['internals', 'internals-raw'],
    deep: {
      requires: ['internals', 'internals-raw'],
      target: { ...base, sha256: sha(text), selector: {
        kind: text.includes(named) ? 'topLevelFunction' : 'topLevelConstArrow',
        name: 'interval', parameter: 'amount', bodySha256: sha(signature),
      } },
      replace: scale(0.8), samples: defaultSamples,
    },
  }
}
const snapshot = (text = source) => ({ manifest: base, runtimeId: base.id, signed: false, entry: Buffer.from(text) })
const check = (text: string, signature = body) => prepareDeepTrial(declaration(text, signature), snapshot(text))
const refused = (reason: R) => ({ ok: false, reason })
const withRule = (changes: Record<string, unknown>) => ({ ...declaration(), deep: { ...declaration().deep, ...changes } })

describe('deep declaration and entry pins', () => {
  it('keeps only valid trial metadata, even with the feature off', () => {
    const addon = declaration()
    expect(pluginExtensionFields(installedPluginFields(addon, addon.id))).toEqual({ deep: addon.deep })
    expect(pluginExtensionFields(installedPluginFields(withRule({ replace: 'run()' }), addon.id))).toEqual({ deepProblem: R.Expression })
    expect(pluginExtensionFields(installedPluginFields({ ...addon, apiVersion: 1 }, addon.id))).toEqual({})
    expect(pluginExtensionFields(installedPluginFields(base, base.id))).toEqual({})
  })

  it('requires both sensitive capabilities in the host manifest and the rule', () => {
    for (const requires of [undefined, [], ['internals'], ['internals-raw']]) {
      expect(parseAddonDeep(withRule({ requires }))).toEqual(refused(R.Requires))
      expect(parseAddonDeep({ ...declaration(), capabilities: requires })).toEqual(refused(R.Requires))
    }
    expect(parseAddonDeep(withRule({ script: 'ignored' }))).toEqual(refused(R.Declaration))
    expect(parseAddonDeep({ ...declaration(), extends: [{ id: base.id }, { id: 'other' }] })).toEqual(refused(R.SingleBase))
    expect(parseAddonDeep({ ...declaration(), extends: { id: 'other' } })).toEqual(refused(R.Identity))
    expect(parseAddonDeep({ ...declaration(), id: base.id })).toEqual(refused(R.Identity))
    expect(parseAddonDeep({ ...declaration(), deep: [declaration().deep] })).toEqual(refused(R.Declaration))
  })

  it('rejects scripts, variable references, wrong arity and unbounded expressions', () => {
    let deep: DeepExpression = 'originalDays'
    for (let i = 0; i < 13; i++) deep = ['round', deep]
    for (const replace of ['0.8', 'originalDays()', 'amount', {}, ['call'], ['add', 1], ['round', 1, 2],
      ['if', 1, 2, 3], ['lookup', 1], ['mul', 'originalDays', Infinity], ['div', NaN, 1], ['max', 0, 'ctx'], deep]) {
      expect(parseAddonDeep(withRule({ replace }))).toEqual(refused(R.Expression))
    }
  })

  it('requires finite numeric inputs and expectations in at least one sample', () => {
    for (const samples of [[], undefined, null, [sample(1, NaN, 0)], [sample(Infinity, 0, 0)], [{ input: '1', before: 1, after: 2 }],
      [{ input: 1, before: 1 }], Array(65).fill(sample(1, 1, 2))]) expect(parseAddonDeep(withRule({ samples }))).toEqual(refused(R.Samples))
  })

  it('pins the base identity, version, entry and declaration digest', async () => {
    for (const [change, reason] of [[{ id: 'other' }, R.Identity], [{ version: '1.2.1' }, R.Version], [{ main: 'other.js' }, R.Entry]] as const) {
      expect(await prepareDeepTrial(declaration(), { ...snapshot(), manifest: { ...base, ...change } })).toEqual(refused(reason))
    }
    const { target } = declaration().deep
    expect(await prepareDeepTrial(withRule({ target: { ...target, sha256: '0'.repeat(64) } }), snapshot())).toEqual(refused(R.EntryHash))
    expect(parseAddonDeep(withRule({ target: { ...target, main: '../main.js' } }))).toEqual(refused(R.Entry))
    expect(parseAddonDeep(withRule({ target: { ...target, selector: { ...target.selector, kind: 'functionBody' } } }))).toEqual(refused(R.Selector))
  })

  it('rejects different bytes outside the target at the same version', async () => {
    expect(await prepareDeepTrial(declaration(), snapshot(source + ' '))).toEqual(refused(R.EntryHash))
  })

  it('rejects invalid UTF-8 instead of normalizing the hashed bytes', async () => {
    const entry = Buffer.concat([Buffer.from(source + '//'), Buffer.from([255])])
    const addon = declaration()
    addon.deep.target.sha256 = sha(entry)
    expect(await prepareDeepTrial(addon, { ...snapshot(), entry })).toEqual(refused(R.Unreadable))
  })

  it('refuses prohibited, sealed, signed and unknown packages', async () => {
    for (const extensible of [false, { deep: false }]) {
      expect(await prepareDeepTrial(declaration(), { ...snapshot(), manifest: { ...base, extensible } })).toEqual(refused(R.Author))
    }
    const id = 'server-admin'
    const sealed = { ...withRule({ target: { ...declaration().deep.target, id } }), extends: { id } }
    expect(await prepareDeepTrial(sealed, { ...snapshot(), manifest: { ...base, id }, runtimeId: 'market-copy' })).toEqual(refused(R.Sealed))
    expect(await prepareDeepTrial(declaration(), { ...snapshot(), signed: true })).toEqual(refused(R.Signed))
    expect(await prepareDeepTrial(declaration(), { ...snapshot(), signed: null })).toEqual(refused(R.Unreadable))
    expect(await prepareDeepTrial(declaration(), { ...snapshot(), manifest: { ...base, extensible: { deep: 'false' } } })).toEqual(refused(R.Unreadable))
  })
})

describe('only the selected expression can change', () => {
  it('keeps the full prefix, suffix, UTF-8 bytes, BOM and line endings', async () => {
    const text = '\uFEFF' + source + '// ' + body
    const original = snapshot(text)
    const result = await prepareDeepTrial(declaration(text), original)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.patched).toBe(text.replace(body, 'Math.round(((' + body + ') * 0.8))'))
    expect(sha(original.entry)).toBe(sha(text))
    expect(result.originalFunction).toBe('(amount) => ' + body)
  })

  it('zero targets, even with a matching comment', async () => {
    expect(await check(source.replace(arrow, '// ' + arrow))).toEqual(refused(R.Missing))
  })

  it('rejects a nested namesake with an identical expression', async () => {
    expect(await check(source + 'function local() { ' + arrow + ' }')).toEqual(refused(R.Ambiguous))
  })

  it('rejects duplicate top-level functions', async () => {
    expect(await check(source.replace(arrow, named + '\n' + named))).toEqual(refused(R.Ambiguous))
  })

  it('rejects wrong signatures, nested-only targets and a different body even with a fresh entry pin', async () => {
    for (const text of [source.replace('(amount)', '(amount, rest)'), source.replace('(amount)', '(other)'),
      source.replace(arrow, 'function local() { ' + arrow + ' }'), source.replace('=> ', '=> async () => ')]) {
      expect((await check(text)).ok).toBe(false)
    }
    expect(await check(source.replace('36500', '36501'))).toEqual(refused(R.BodyHash))
    expect(await check('const bad = ( ')).toEqual(refused(R.Syntax))
  })

  it('rejects packed and minified entries even with matching digests', async () => {
    expect(await check('const interval=amount=>' + body + ';interval(1)')).toEqual(refused(R.Unsupported))
    expect(await check('var __webpack_require__ = {};\n' + source)).toEqual(refused(R.Unsupported))
    expect(await check(source.replace(body, '/*' + 'a\n'.repeat(2048) + '*/' + body))).toEqual(refused(R.Unsupported))
  })

  it('refuses a rewrite that merges the replacement into the return keyword', async () => {
    const text = 'function interval(amount) { return(amount) }'
    const addon = declaration(text, '(amount)')
    addon.deep.target.selector.kind = 'topLevelFunction'
    expect(await prepareDeepTrial(addon, snapshot(text))).toEqual(refused(R.Scope))
  })

  it('cannot invoke stateful or context-dependent calculations in isolation', async () => {
    for (const expr of ['ctx.read(amount)', 'helper(amount)', 'amount + extra', 'Date.now()', 'Math.random()', 'amount++',
      'amount ? 1 : 2', 'this.current', 'Math["round"](amount)', 'globalThis.changed = 1']) {
      expect(await check(source.replace(body, expr), expr)).toEqual(refused(R.Unrunnable))
    }
    expect(await check('const Math = custom\n' + source)).toEqual(refused(R.Unrunnable))
  })

  // Exercise a neutral caller as well as the isolated function. Only this fixed test fixture runs as a complete entry.
  async function reminders() {
    const result = await check(source)
    if (!result.ok) throw new Error(result.reason)
    const evaluate = (text: string) => runInNewContext('(function(){\n' + text + '\n})()', {}, { timeout: 500 })
    return [evaluate(source), evaluate(result.patched)] as ((stage: number, priority: number, amount: number) => { due: string })[]
  }

  it('computes the declared dates without changing other fields', async () => {
    const [original, patched] = await reminders()
    for (const { input, before, after } of defaultSamples) {
      for (const [fn, days] of [[original, before], [patched, after]] as const) {
        expect(fn(2, 3, input)).toEqual({ stage: 2, priority: 3, due: new Date(Date.UTC(2026, 0, 1 + days)).toISOString() })
      }
    }
  })

  it('scales after rounding and preserves both day bounds and the caller minimum', async () => {
    const both = await reminders()
    for (const [input, priority, a, b] of [[10.6, 3, 11, 9], [0.01, 3, 1, 1], [1e9, 3, 36500, 29200], [4, 4, 4, 4]]) {
      expect(both.map(fn => fn(1, priority, input).due)).toEqual([a, b].map(d => new Date(Date.UTC(2026, 0, 1 + d)).toISOString()))
    }
  })

  it('covers four priorities in all four stages, including unchanged short delays', async () => {
    const both = await reminders()
    const amounts = [14, 10, 35, 10]
    const expected = [
      [[1, 1], [10, 10], [1440, 1440], [20160, 15840]],
      [[1, 1], [10, 10], [14400, 11520], [14400, 11520]],
      [[10, 10], [50400, 40320], [50400, 40320], [50400, 40320]],
      [[1, 1], [10, 10], [14400, 11520], [14400, 11520]],
    ]
    expected.forEach((row, stage) => row.forEach((minutes, i) => {
      expect(both.map(fn => fn(stage, i + 1, amounts[stage]).due))
        .toEqual(minutes.map(n => new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString()))
    }))
  })
})

const roots: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function instance(text = source, replace: DeepExpression = scale(0.8), samples: DeepSample[] = defaultSamples) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'deep-trial-')))
  roots.push(root)
  const dir = join(root, 'pkg', 'adjust-reminders')
  const copy = join(root, 'home', 'plugins', base.id)
  for (const folder of [dir, copy]) mkdirSync(folder, { recursive: true })
  const addon = declaration(text)
  writeFileSync(join(root, 'addon-base.json'), JSON.stringify({ folder: base.id }))
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ ...addon, deep: { ...addon.deep, replace, samples } }))
  writeFileSync(join(copy, 'manifest.json'), JSON.stringify(base))
  writeFileSync(join(copy, 'main.js'), text)
  const self = { root, dir, pluginId: addon.id, samples: { baseData: false } }
  const binding = { runtimeId: base.id, version: base.version }
  return { copy, dir, self, binding, run: () => sandboxDeepTrial(self, binding) }
}

describe('sandbox calculations', () => {
  it('runs both versions in fresh contexts and leaves both directories and the host untouched', async () => {
    const { run, dir, copy } = instance('throw new Error("setup must not run")\n' + source)
    const digest = () => Promise.all([pluginDigest(dir), pluginDigest(copy)])
    const before = await digest()
    expect(before.every(m => m?.size)).toBe(true)
    const hash = () => sha(readFileSync(join(copy, 'main.js')))
    const original = hash()
    const vm = vi.mocked(runInNewContext)
    vm.mockClear()
    expect(await run()).toEqual({ ok: true, rows: defaultSamples })
    expect(vm).toHaveBeenCalledTimes(2)
    expect(vm.mock.calls[0][0]).not.toBe(vm.mock.calls[1][0])
    expect(vm.mock.calls[0][1]).not.toBe(vm.mock.calls[1][1])
    expect(await run()).toEqual({ ok: true, rows: defaultSamples })
    expect(new Set(vm.mock.calls.map(call => call[1])).size).toBe(4)
    expect(globalThis).not.toHaveProperty('calculate')
    expect(hash()).toBe(original)
    expect(await digest()).toEqual(before)
  })

  it('uses the declared multiplier on a single-return function declaration', async () => {
    const samples = [sample(14, 14, 7)]
    expect(await instance(source.replace(arrow, named), scale(0.5), samples).run()).toEqual({ ok: true, rows: samples })
  })

  it('supports only finite arithmetic, rounding and limits', async () => {
    const expr: DeepExpression = ['max', -1, ['min', 8, ['ceil', ['div', ['floor', ['sub', ['add', 'originalDays', 2], 1]], 2]]]]
    const samples = [sample(10, 10, 6), sample(30, 30, 8)]
    expect(await instance(source, expr, samples).run()).toEqual({ ok: true, rows: samples })
    expect(await instance(source, ['div', 'originalDays', 0]).run()).toEqual(refused(R.Unrunnable))
  })

  it('rejects unchanged samples and errors on either side', async () => {
    expect(await instance(source, scale(0.8), [sample(1, 1, 1)]).run()).toEqual(refused(R.Unchanged))
    expect(await instance(source, scale(0.8), [sample(14, 13, 11)]).run()).toEqual({ ...refused(R.Before), sample: 0 })
    expect(await instance(source, scale(0.8), [sample(14, 14, 12)]).run()).toEqual({ ...refused(R.After), sample: 0 })
  })

  it('requires a sample sandbox and the same callable external base in its renderer', async () => {
    const { self, binding } = instance()
    expect(await sandboxDeepTrial({ ...self, samples: undefined }, binding)).toEqual(refused(R.Unrunnable))
    for (const stale of [null, {}, { ...binding, version: '2' }, { ...binding, runtimeId: 'other' }]) {
      expect(await sandboxDeepTrial(self, stale)).toEqual(refused(R.Unrunnable))
    }
  })

  it('refuses a SIGNATURE marker, an unreadable manifest, or a linked entry', async () => {
    const signed = instance()
    writeFileSync(join(signed.copy, 'SIGNATURE'), '')
    expect(await signed.run()).toEqual(refused(R.Signed))
    const broken = instance()
    writeFileSync(join(broken.copy, 'manifest.json'), '{')
    expect(await broken.run()).toEqual(refused(R.Unreadable))
    const linked = instance()
    const entry = join(linked.copy, 'main.js')
    rmSync(entry)
    symlinkSync(join(signed.copy, 'main.js'), entry)
    expect(await linked.run()).toEqual(refused(R.Unreadable))
  })
})
