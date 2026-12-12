import { describe, expect, it } from 'vitest'
import { parseUIDraft, UI_DOCUMENT_LIMIT } from './intelligentUi.js'
import { createUIDraftParser } from './intelligentUiDraft.js'

const block = (id: string, markdown: string) => ({ kind: 'text', id, markdown })
const lead = block('lead', 'Café 🍜 "blocks": [ {} ] \\ \\"\n中文')
const body = block('body', 'More } ] [ { text with \t and \\u1234')
const actions = { id: 'go', kind: 'actions', items: [{ kind: 'compose', id: 'write', label: 'Draft', prompt: 'Write this' }] }
const doc = (...blocks: unknown[]) => JSON.stringify({ version: 1, id: 'card', title: 'Test', inputs: [], resources: [], blocks })
  .replace('é', '\\u00e9').replace('中', '\\u4e2D')
const valid = doc(lead, body, actions)
const middle = valid.indexOf(JSON.stringify(body))

// Seeded cuts give reproducible failures. Compare the entire result at every cut, including undefined.
function compareCuts(text: string, seed: number, width: number, actions: boolean) {
  const parse = createUIDraftParser({ actions })
  let n = seed
  for (let end = 0; end < text.length;) {
    n = (Math.imul(n, 1664525) + 1013904223) >>> 0
    end = Math.min(text.length, end + 1 + n % width)
    const prefix = text.slice(0, end)
    expect(parse(prefix), `seed ${seed} cut ${end}`).toStrictEqual(parseUIDraft(prefix, { actions }))
  }
}

describe('incremental Intelligent UI draft matches parseUIDraft', () => {
  for (const [name, text] of [
    ['escapes, Unicode, nested actions', valid],
    ['stray JSON between blocks', valid.slice(0, middle) + 'oops,' + valid.slice(middle)],
    ['invalid Unicode escape', valid.replace('More', '\\u12Q4')],
    ['unterminated field', valid.slice(0, middle) + '{"kind":"text","markdown":"bad } ]'],
    ['duplicate block followed by a valid block', doc(lead, lead, body)],
    ['trailing noise after closing array', valid + ']}{"blocks":[{}]}'],
    ['version inferred from a later block', doc(lead, { kind: 'stats', id: 'total', items: [{ label: 'Total', value: '1' }] })],
  ]) {
    it(name, () => {
      compareCuts(text, 0, 1, true)
      for (let seed = 1; seed <= 20; seed++) compareCuts(text, seed, 43, seed % 2 === 0)
    })
  }
  it('rejects oversized fields and documents, including a split surrogate on the byte limit', () => {
    const long = doc(lead, block('long', 'x'.repeat(10001)), body)
    for (let seed = 1; seed <= 6; seed++) compareCuts(long, seed, 351, true)
    const parse = createUIDraftParser()
    const padding = valid + ' '.repeat(UI_DOCUMENT_LIMIT - Buffer.byteLength(valid) - 4)
    for (const tail of ['', '\uD83C', '🍜', '🍜 ', '🍜', '\uD83Caa']) {
      const prefix = padding + tail
      expect(parse(prefix)).toStrictEqual(parseUIDraft(prefix))
    }
    compareCuts(doc(lead, block('long', '中'.repeat(24000))), 32, 521, true)
  })
  it('handles duplicates, rewinds, same-length replacements and corrected tails', () => {
    const parse = createUIDraftParser({ actions: true })
    const before = valid.slice(0, middle)
    for (const text of [valid, valid, before, before + '{', before + 'bad', valid, valid.replace('More', 'Less'), '', valid]) {
      expect(parse(text)).toStrictEqual(parseUIDraft(text, { actions: true }))
    }
  })
})
