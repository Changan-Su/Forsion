import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'
import { parseUIDraft, validateUIDocument } from '../../../../tangu-agent/src/contracts/intelligentUi'
import { streamingArgString } from '../views/streamingWrite'
import { emptyUIState, noteUITouches, noTouches, overlayUIState, touchedAny, type UIUserState } from './intelligentUiState'

// #1090 07a: whatever chunk boundary the stream stops at, the card shows a growing prefix of the final blocks.
const fixtures = JSON.parse(readFileSync(new URL('../../../scripts/fixtures/intelligent-ui.json', import.meta.url), 'utf8'))
const tricky = {
  version: 1, id: 'tricky', title: 'Café 中文 "quoted" \\ title', inputs: [], resources: [], blocks: [
    { id: 'a', kind: 'text', markdown: 'Literal "blocks": [ { "id": "x" } ] inside text, a brace } and ] here.' },
    { id: 'b', kind: 'text', markdown: 'Escapes: \\n \\" \\\\ tab\there, emoji 🍜, math $\\frac{a}{b}$' },
    { id: 'c', kind: 'disclosure', title: 'More 中', markdown: 'Line one\nLine two with ` backtick and {{ not a slot }}' },
    { id: 'd', kind: 'text', markdown: 'Café ends here.' },
  ],
}
/** The arguments the model streams: the document is a JSON string inside JSON. Some characters arrive as \u escapes at
 *  either level, as models emit them. */
function argsOf(doc: unknown): string {
  const inner = JSON.stringify(doc).replace(/Café/g, 'Caf\\u00e9')
  return JSON.stringify({ document: inner }).replace(/中/g, '\\u4e2d')
}

describe('streamed Intelligent UI never loses or rewrites what it already shows', () => {
  for (const [name, doc] of [['dinner', fixtures.dinner], ['research', fixtures.research], ['tricky', tricky]] as const) {
    it(`every cut of ${name} parses to a non-shrinking prefix of the final blocks`, () => {
      const args = argsOf(doc)
      const final = validateUIDocument(JSON.parse(JSON.parse(args).document)).blocks.map(b => JSON.stringify(b))
      let shown = 0
      for (let cut = 1; cut <= args.length; cut++) {
        const text = streamingArgString(args.slice(0, cut), 'document')
        const draft = text ? parseUIDraft(text) : undefined
        const blocks = draft?.blocks.map(b => JSON.stringify(b)) ?? []
        expect(blocks.length, `cut ${cut}`).toBeGreaterThanOrEqual(shown)
        expect(blocks, `cut ${cut}`).toEqual(final.slice(0, blocks.length))
        shown = blocks.length
      }
      expect(shown).toBe(final.length)
    })
  }
})

describe('a card moving to another storage key carries only what the user changed', () => {
  const user = (s: Partial<UIUserState>): UIUserState => ({ ...emptyUIState(), ...s })
  it('records changed entries, including cleared ones, and nothing else', () => {
    const touched = noTouches()
    const a = user({ values: { people: 4 }, purchased: { x: true }, expanded: { f: true } })
    noteUITouches(touched, a, a)
    expect(touchedAny(touched)).toBe(false)
    noteUITouches(touched, a, { ...a, values: { people: 6 }, purchased: {} })
    expect([...touched.values]).toEqual(['people'])
    expect([...touched.purchased]).toEqual(['x'])
    expect(touched.expanded.size + touched.vars.size).toBe(0)
  })
  it('lays the touched entries over the stored state and keeps the rest', () => {
    const touched = noTouches()
    const before = user({ purchased: { x: true } })
    const local = user({ values: { people: 6 }, expanded: { f: true } })
    noteUITouches(touched, before, local)
    const stored = user({ values: { people: 2, dish: 'tofu' }, purchased: { x: true, y: 3 }, vars: { total: 9 } })
    expect(overlayUIState(stored, local, touched)).toEqual({
      values: { people: 6, dish: 'tofu' }, purchased: { y: 3 }, expanded: { f: true }, vars: { total: 9 },
    })
    // Nothing touched: the stored state as it is.
    expect(overlayUIState(stored, local, noTouches())).toEqual(stored)
  })
})
