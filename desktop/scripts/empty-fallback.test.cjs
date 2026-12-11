// check:emptyfallback 自己的测试:种违规必须红,台账内 / 显式豁免必须绿,正常的入参默认值不许误报。
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { scan, compare, collect, main } = require('./empty-fallback.check.cjs')

const F = 'desktop/frontend/src/services/demo.ts'
const sitesOf = (src) => ({ [F]: scan(src, F) })
const sites = (src) => scan(src, F).map((s) => s.site)

test('a remote list defaulted to [] outside the ledger fails', () => {
  const srcs = [
    "export const listThings = (t) => request(t, '/things').then((r) => r.items || [])",
    "export const listThings = (t) => request(t, '/things').then((r) => r?.items ?? [])",
    "export async function listThings() { const res = await fetch('/x'); const j = await res.json(); return Array.isArray(j.items) ? j.items : [] }",
    "export async function listThings() { const j = await getJson('/x'); return j.items ?? [] }",
    "export async function listThings() { return ((await fetchIt()) as { items?: string[] }).items || [] }",
    "export async function listThings() { const j = await getJson('/x'); return !Array.isArray(j) ? [] : j }",
    // 解构 / 多包一层括号的写法也要抓到
    "export const listThings = (t) => request(t, '/things').then(({ items }) => items ?? [])",
    "export const listThings = (t) => request(t, '/things').then(((r) => r.items ?? []))",
    "export async function listThings() { const { items } = await getJson('/x'); return items ?? [] }",
  ]
  for (const src of srcs) {
    const { fails } = compare(sitesOf(src), {})
    assert.equal(fails.length, 1, `expected a failure for: ${src}`)
    assert.match(fails[0], /台账外/)
  }
})

test('sites already in the ledger with a reason pass, including 待修', () => {
  const src = "export const listThings = (t) => request(t, '/things').then((r) => r.items || [])"
  const [site] = sites(src)
  assert.equal(site, 'listThings | r.items || []')
  assert.deepEqual(compare(sitesOf(src), { [F]: [{ site, why: '待修:应抛错' }] }).fails, [])
  assert.deepEqual(compare(sitesOf(src), { [F]: [{ site, why: '可选字段,缺省就是没有' }] }).fails, [])
})

test('a ledger entry without a real reason fails', () => {
  const src = "export const listThings = (t) => request(t, '/things').then((r) => r.items || [])"
  const [site] = sites(src)
  for (const why of ['', '  ', 'TODO: 写明为什么']) assert.equal(compare(sitesOf(src), { [F]: [{ site, why }] }).fails.length, 1)
})

test('a second identical site in the same file is a new one', () => {
  const src = [
    "export const a = (t) => request(t, '/a').then((r) => r.items || [])",
    "export const b = (t) => request(t, '/b').then((r) => r.items || [])",
  ].join('\n')
  const ledger = { [F]: [{ site: 'a | r.items || []', why: '待修' }] }
  const { fails } = compare(sitesOf(src), ledger)
  assert.equal(fails.length, 1)
  assert.match(fails[0], /b \| r\.items/)
})

test('an explicit exemption comment with a reason passes; without a reason it does not', () => {
  assert.deepEqual(sites("export const f = (t) => request(t, '/x').then((r) => r.tags ?? []) // empty-fallback-ok: older servers omit tags"), [])
  assert.deepEqual(sites([
    'export const f = (t) => request(t, "/x").then((r) =>',
    '  // empty-fallback-ok: optional field, absent means none',
    '  r.tags ?? [])',
  ].join('\n')), [])
  assert.deepEqual(sites([
    '// empty-fallback-ok: optional field, absent means none',
    "export const f = (t) => request(t, '/x').then((r) => r.tags ?? [])",
  ].join('\n')), [])
  assert.equal(sites("export const f = (t) => request(t, '/x').then((r) => r.tags ?? []) // empty-fallback-ok:").length, 1)
  // 上一行的行尾豁免只管它自己那一处
  assert.deepEqual(sites([
    "export const f = (t) => request(t, '/x').then((r) => r.tags ?? []) // empty-fallback-ok: optional",
    "export const g = (t) => request(t, '/y').then((r) => r.items ?? [])",
  ].join('\n')), ['g | r.items ?? []'])
  // 字符串里的同样字样不是注释
  assert.equal(sites("export const f = (t) => request(t, '/x').then((r) => r.tags ?? []); const note = '// empty-fallback-ok: nope'").length, 1)
  // 跨行表达式中间那行给里面写的豁免,不顶外层那一处
  assert.deepEqual(sites([
    "export const f = (t) => request(t, '/x').then((r) => Array.isArray(r.items)",
    '  ? r.items.map((x) => x.tags ?? []) // empty-fallback-ok: per-item optional',
    '  : [])',
  ].join('\n')).length, 1)
})

test('ordinary defaults on inputs and local values are not flagged', () => {
  const src = `
    export function send(params: { attachments?: string[] }) { return post({ attachments: params.attachments || [] }) }
    export function group(map: Map<string, number[]>, k: string) { return [...(map.get(k) || []), 1] }
    export function prereqs(card: { prereqs?: string[] }) { return card.prereqs ?? [] }
    export function walk(n: { children?: unknown[] }) { for (const c of n.children || []) walk(c as never) }
    export async function load() { const r = await getJson('/x'); return [1].map((r) => r.toString() || []) }
    export function tags(tags?: string[]) { return (tags || []).filter(Boolean) }
  `
  assert.deepEqual(sites(src), [])
})

test('sites carry no line numbers, so unrelated edits do not churn the ledger', () => {
  const body = "export const listThings = (t) => request(t, '/things').then((r) => r.items || [])"
  assert.deepEqual(sites(body), sites('\n\n// a comment\nimport x from "y"\n' + body))
  // 只改空格也不算新的一处
  assert.deepEqual(sites(body), sites(body.replace('r.items || []', 'r.items||[]')))
})

test('methods are keyed with their class, so moving a site between same-named methods is a new site', () => {
  const src = (cls) => `export class ${cls} { async load() { const r = await getJson('/x'); return r.items ?? [] } }`
  assert.deepEqual(sites(src('A')), ['A.load | r.items ?? []'])
  assert.equal(compare(sitesOf(src('B')), { [F]: [{ site: 'A.load | r.items ?? []', why: '待修' }] }).fails.length, 1)
})

test('a non-string reason fails', () => {
  const src = "export const listThings = (t) => request(t, '/things').then((r) => r.items || [])"
  assert.equal(compare(sitesOf(src), { [F]: [{ site: 'listThings | r.items || []', why: {} }] }).fails.length, 1)
})

test('the real services/ tree matches the committed ledger', () => {
  assert.ok(Object.keys(collect()).length > 0, 'the scan should find the ledgered sites')
  assert.equal(main([]), 0)
})
