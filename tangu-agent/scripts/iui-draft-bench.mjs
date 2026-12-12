// Node >= 22.18. Run against the checkout, including unbuilt changes, without starting a renderer.
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { performance } from 'node:perf_hooks'
import assert from 'node:assert/strict'

registerHooks({
  resolve(specifier, context, next) {
    return next(specifier.startsWith('./') && specifier.endsWith('.js') ? specifier.slice(0, -3) + '.ts' : specifier, context)
  },
})
const { parseUIDraft, validateUIDocument } = await import('../src/contracts/intelligentUi.ts')
const { createUIDraftParser } = await import('../src/contracts/intelligentUiDraft.ts')
const fixture = new URL('../../desktop/scripts/fixtures/iui-plan.json', import.meta.url)
const { doc } = JSON.parse(readFileSync(fixture, 'utf8')).turns[0]
// Keep the plan's real first block and lists. Insert prose before the final actions, within the document and field limits.
const notes = Array.from({ length: 16 }, (_, i) => ({
  id: 'notes' + i, kind: 'text', markdown: 'Read the example, then solve the exercise.\n'.repeat(64),
}))
doc.blocks.splice(-1, 0, ...notes)
const text = JSON.stringify(doc)
const options = { actions: true }
const final = validateUIDocument(doc, options)
console.log(`Node ${process.version}, ${Buffer.byteLength(text)} bytes, ${text.length} UTF-16 units, ${final.blocks.length} blocks`)

function measure(size, parse) {
  let first = 0, calls = 0, max = 0, draft
  const start = process.cpuUsage()
  for (let i = 0; i < text.length; i += size) {
    const prefix = text.slice(0, i + size)
    const before = performance.now()
    draft = parse(prefix)
    max = Math.max(max, performance.now() - before)
    calls++
    if (!first && draft?.blocks.length) first = calls
  }
  const { user, system } = process.cpuUsage(start)
  assert.deepEqual(draft, final)
  return { cpu: (user + system) / 1000, max, first, calls }
}

const baseline = prefix => parseUIDraft(prefix, options)
measure(256, baseline) // warm-up
measure(256, createUIDraftParser(options))
for (const size of [8, 32, 256]) {
  const a = measure(size, baseline)
  const b = measure(size, createUIDraftParser(options))
  assert.equal(b.first, a.first)
  const stats = r => `cpu=${r.cpu.toFixed(2)}ms max=${r.max.toFixed(3)}ms first=${r.first}`
  console.log(`chunk=${size} calls=${a.calls} baseline ${stats(a)} incremental ${stats(b)} saved=${(100 * (1 - b.cpu / a.cpu)).toFixed(1)}%`)
}
