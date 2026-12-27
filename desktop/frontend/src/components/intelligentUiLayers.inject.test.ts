// 守卫:分层结构图的校验只有一份(tangu-agent/src/contracts/intelligentUiLayers.ts 的 layersFigureIssue),HTML 卡 iframe 里
// 靠 toString 注入。函数体只要引用了函数外的任何东西(模块常量、import、打包器垫片),注进去就会在卡片里抛错 ——
// 这里两条各在一个没有任何其它全局的新 vm 上下文里跑整份语料:① esbuild minify 成 cjs 后取出的函数源码;② sketchWrapper 真正拼进卡片的那段。
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createContext, runInContext, runInNewContext } from 'node:vm'
import { transform } from 'esbuild'
import { describe, expect, it } from 'vitest'
import { layersFigureIssue } from '../../../../tangu-agent/src/contracts/intelligentUiLayers'
import { FS_LAYERS_ISSUE_SCRIPT } from './sketchWrapper'

const SOURCE = fileURLToPath(new URL('../../../../tangu-agent/src/contracts/intelligentUiLayers.ts', import.meta.url))
const n = <T>(k: number, f: (i: number) => T) => Array.from({ length: k }, (_, i) => f(i))
const col = (layers: unknown[] = [{ label: 'L' }], extra: Record<string, unknown> = {}) => ({ label: 'C', layers, ...extra })
const one = (c: unknown) => ({ columns: [c] })
const big = (size: number) => {
  const c = col([{ label: 'L', detail: '' }])
  const d = one(c)
  ;(c.layers[0] as { detail: string }).detail = '层'.repeat(size - JSON.stringify(d).length)
  return d
}
/* eslint-disable no-sparse-arrays */
const CORPUS: unknown[] = [
  { title: 'T', caption: 'C', columns: [col([{ row: [{ label: 'a' }, { label: 'b' }] }, { label: 'core', tone: 'strong' }], { badge: 'Pick', notes: ['x'] })] },
  { columns: n(6, () => col()) }, { columns: n(7, () => col()) }, { columns: [] },
  one(col(n(6, (i) => ({ label: `L${i}` })))), one(col(n(7, (i) => ({ label: `L${i}` })))), one(col([])),
  one(col([{ row: [{ label: 'a' }] }])), one(col([{ row: n(5, (i) => ({ label: `b${i}` })) }])), one(col([{ row: n(6, (i) => ({ label: `b${i}` })) }])),
  one(col([{ label: 'L', items: n(6, (i) => (i % 2 ? `s${i}` : { label: `o${i}`, tone: 'warn' })) }], { notes: n(4, String) })),
  one(col([{ label: 'L', items: n(7, String) }])), one(col(undefined, { notes: n(5, String) })),
  one(col([{ label: 'L', tone: 'focus' }], { badge: '一个很长很长的标记', notes: [''] })),
  big(4096), big(4097),
  one(col([{ row: [{ label: 'a' }, { label: 'b' }], label: 'core' }])), one(col([{ row: [{ label: 'a' }, { label: 'b' }], detail: 'x' }])),
  one({ label: '  ', layers: [{ label: 'L' }] }), one(col([{ label: '\n\t' }])), one(col([{ row: [{ label: 'a' }, { label: '' }] }])),
  one(col([{ label: 'L', items: [' '] }])), one(col([{ label: 'L', items: [{ label: '' }] }])),
  one(col([{ row: [{ label: 'a' }, , { label: 'b' }] }])), one(col([{ label: 'a' }, , { label: 'b' }])), one(col([{ label: 'L', items: ['a', , 'b'] }])), { columns: [col(), , col()] },
  one({ label: 1, layers: [{ label: 'L' }] }), one(col([{ label: 2 }])), one(col([{ row: [{ label: 'a' }, { label: null }] }])), one(col([{ detail: 'no label' }])),
  one(col([{ label: 'L', items: [3] }])), one(col(undefined, { notes: [1] })), one(col(undefined, { badge: 1 })),
  { title: 1, columns: [col()] }, { caption: [], columns: [col()] }, null, undefined, 'x', [], {}, { columns: 'x' }, { columns: [null] },
]
/* eslint-enable no-sparse-arrays */
const expected = CORPUS.map((d) => layersFigureIssue(d))

/** 一个只有 ECMAScript 内建对象的上下文:没有 window / document / require,也没有测试环境的任何全局。 */
const bare = () => createContext(Object.create(null))

describe('layersFigureIssue toString injection', () => {
  it('the corpus covers both verdicts', () => {
    expect(expected.filter((x) => x === null).length).toBeGreaterThanOrEqual(5)
    expect(expected.filter((x) => x !== null).length).toBeGreaterThanOrEqual(20)
  })

  it('esbuild-minified source, re-evaluated alone in an empty context, gives the same verdict and message for every sample', async () => {
    const { code } = await transform(readFileSync(SOURCE, 'utf8'), { loader: 'ts', format: 'cjs', minify: true, target: 'es2020' })
    const mod = { exports: {} as Record<string, unknown> }
    runInNewContext(code, { module: mod, exports: mod.exports })
    const minified = mod.exports.layersFigureIssue as (d: unknown) => string | null
    expect(minified).toBeTypeOf('function')
    const alone = runInContext(`(${minified.toString()})`, bare()) as typeof layersFigureIssue
    expect(CORPUS.map((d) => alone(d))).toEqual(expected)
  })

  it('the script sketchWrapper puts before sketchFigures runs alone in an empty context and agrees', () => {
    const ctx = bare()
    const fn = runInContext(`${FS_LAYERS_ISSUE_SCRIPT}\nfsLayersIssue`, ctx) as typeof layersFigureIssue
    expect(fn).toBeTypeOf('function')
    expect(CORPUS.map((d) => fn(d))).toEqual(expected)
  })
})
