import { describe, expect, it } from 'vitest'
import { readUIDraft, UI_DOCUMENT_LIMIT } from './intelligentUi.js'
import { createUIDraftParser, createUITitleReader, readUIDraftTitle } from './intelligentUiDraft.js'

const block = (id: string, markdown: string) => ({ kind: 'text', id, markdown })
const lead = block('lead', 'Café 🍜 "blocks": [ {} ] \\ \\"\n中文')
const body = block('body', 'More } ] [ { text with \t and \\u1234')
const actions = { id: 'go', kind: 'actions', items: [{ kind: 'compose', id: 'write', label: 'Draft', prompt: 'Write this' }] }
const doc = (...blocks: unknown[]) => JSON.stringify({ version: 1, id: 'card', title: 'Test', inputs: [], resources: [], blocks })
  .replace('é', '\\u00e9').replace('中', '\\u4e2D')
const valid = doc(lead, body, actions)
const budget = (control: string) => JSON.stringify({
  version: 2, id: 'budget', title: 'Monthly budget',
  inputs: [{ id: 'income', kind: 'number', label: 'Income', initial: 8000, min: 0, max: 50000, step: 100, control, unit: 'CNY' }],
  derived: [{ id: 'rows', expr: "[{label:'Left', value:income - 5000}]" }], resources: [],
  blocks: [
    { id: 'in', kind: 'controls', inputIds: ['income'] },
    ...(control === 'slider' ? [{ id: 'bar', kind: 'chart', chart: 'bar', data: 'rows', unit: 'CNY', basis: 'computed' }] : []),
    actions,
  ],
})
const timeline = doc(lead, { id: 'tl', kind: 'timeline', items: [{ id: 'start', label: 'Start', at: 'Week 1' }] })
const middle = valid.indexOf(JSON.stringify(body))

// Seeded cuts give reproducible failures. Compare the entire result at every cut, including undefined.
function compareCuts(text: string, seed: number, width: number) {
  const parse = createUIDraftParser()
  let n = seed
  for (let end = 0; end < text.length;) {
    n = (Math.imul(n, 1664525) + 1013904223) >>> 0
    end = Math.min(text.length, end + 1 + n % width)
    const prefix = text.slice(0, end)
    expect(parse(prefix), `seed ${seed} cut ${end}`).toStrictEqual(readUIDraft(prefix))
  }
}

describe('incremental Intelligent UI draft matches readUIDraft', () => {
  for (const [name, text] of [
    ['chart, slider and actions', budget('slider')],
    ['timeline after text', timeline],
    ['slider start off the step grid', budget('slider').replace('"initial":8000', '"initial":8030')],
    ['controls block naming its list "controls"', budget('slider').replace('"inputIds"', '"controls"')],
    ['short form after text', doc(lead, { id: 'trip', kind: 'form', fields: [{ id: 'day', kind: 'date', label: 'Day' }] })],
    ['legacy option property with timeline', JSON.stringify({ ...JSON.parse(timeline), inputs: [{ id: 'pick', kind: 'choice', label: 'Pick', multiple: 'old', initial: 'a', options: [{ id: 'a', label: 'A' }] }] })],
    ['legacy control rejected by the data reader', budget('stepper')],
    ['escapes, Unicode, nested actions', valid],
    ['stray JSON between blocks', valid.slice(0, middle) + 'oops,' + valid.slice(middle)],
    ['invalid Unicode escape', valid.replace('More', '\\u12Q4')],
    ['unterminated field', valid.slice(0, middle) + '{"kind":"text","markdown":"bad } ]'],
    ['duplicate block followed by a valid block', doc(lead, lead, body)],
    ['trailing noise after closing array', valid + ']}{"blocks":[{}]}'],
    ['version inferred from a later block', doc(lead, { kind: 'stats', id: 'total', items: [{ label: 'Total', value: '1' }] })],
  ]) {
    it(name, () => {
      compareCuts(text, 0, 1)
      for (let seed = 1; seed <= 20; seed++) compareCuts(text, seed, 43)
    })
  }
  it('exercises both native data and the pre-data fallback on replacements', () => {
    const parse = createUIDraftParser()
    expect(parse(budget('slider'))?.blocks.map(b => b.kind)).toEqual(['controls', 'chart', 'actions'])
    expect(parse(budget('stepper'))?.inputs[0]).not.toHaveProperty('control')
    expect(parse(budget('stepper'))?.blocks.map(b => b.kind)).toEqual(['controls', 'actions'])
    expect(parse(timeline)?.blocks.at(-1)?.kind).toBe('timeline')
  })
  it('rejects oversized fields and documents, including a split surrogate on the byte limit', () => {
    const long = doc(lead, block('long', 'x'.repeat(10001)), body)
    for (let seed = 1; seed <= 6; seed++) compareCuts(long, seed, 351)
    const parse = createUIDraftParser()
    const padding = valid + ' '.repeat(UI_DOCUMENT_LIMIT - Buffer.byteLength(valid) - 4)
    for (const tail of ['', '\uD83C', '🍜', '🍜 ', '🍜', '\uD83Caa']) {
      const prefix = padding + tail
      expect(parse(prefix)).toStrictEqual(readUIDraft(prefix))
    }
    compareCuts(doc(lead, block('long', '中'.repeat(24000))), 32, 521)
  })
  it('handles duplicates, rewinds, same-length replacements and corrected tails', () => {
    const parse = createUIDraftParser()
    const before = valid.slice(0, middle)
    for (const text of [valid, valid, before, before + '{', before + 'bad', valid, valid.replace('More', 'Less'), '', valid]) {
      expect(parse(text)).toStrictEqual(readUIDraft(text))
    }
  })
})

describe('the title of a document whose blocks have not started', () => {
  const card = (title: unknown, extra = {}) => JSON.stringify({ version: 1, ...extra, id: 'card', title, inputs: [{ id: 'n', title: 'Input title' }], resources: [], blocks: [lead] })
  it('appears at its closing quote, never partly, and equals the final title', () => {
    const title = 'Café "title": \\ 🍜 中文', text = card(title).replace('é', '\\u00e9')
    const end = text.indexOf('","inputs"') + 1, read = createUITitleReader()
    for (let cut = 0; cut <= text.length; cut++) {
      expect(readUIDraftTitle(text.slice(0, cut)), `cut ${cut}`).toBe(cut < end ? undefined : title)
      expect(read(text.slice(0, cut)), `cut ${cut}`).toBe(cut < end ? undefined : title)
    }
  })
  it('ignores a nested title, a value that says title, and a title the reader would reject', () => {
    expect(readUIDraftTitle('{"resources":[{"title":"Nested"}],"state":{"title":"Nested"},"id":"title","version":1,')).toBeUndefined()
    expect(readUIDraftTitle(card('Root', { resources: [{ title: 'Nested' }], note: 'title' }))).toBe('Root')
    for (const title of [' ', 7, null, 'x'.repeat(201)]) expect(readUIDraftTitle(card(title))).toBeUndefined()
    expect(readUIDraftTitle('{"version":1,"blocks":[{"id":"a"}],"title":"Late"')).toBeUndefined()
  })
  it('survives a shorter replay and drops out when the text is replaced', () => {
    const read = createUITitleReader(), text = card('First')
    expect(read(text)).toBe('First')
    expect(read('')).toBe('First')
    expect(read(text.slice(0, 12))).toBe('First')
    expect(read('{"version":2,')).toBeUndefined()
    expect(read('{"version":2,"title":"Second"')).toBe('Second')
  })
})
