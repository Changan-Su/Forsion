import { describe, expect, it, vi } from 'vitest'
import { readUIDocument, readUIDraft, validateUIDocument } from '../contracts/intelligentUi.js'
import { UI_INPUTS_CAPABILITY } from '../contracts/intelligentUiCatalog.js'
import { createUIDraftParser } from '../contracts/intelligentUiDraft.js'
import { documentEnv } from '../contracts/intelligentUiExpr.js'
import { sourcesFromMetadata, uiWebSource } from '../contracts/citeSources.js'
import { webSourcesOf } from './webSources.js'
import { intelligentUiProvider } from './builtin/intelligentUi.js'
import * as widgets from './builtin/manageWidget.js'
import { INTELLIGENT_UI_INPUTS_SECTION, uiInputsAnnounced } from './builtin/intelligentUiInputs.js'
import type { ToolContext } from './toolTypes.js'

const base = { version: 1, id: 'card', title: 'Plan', inputs: [], resources: [] }
const caps = ['intelligent-ui.v1', 'intelligent-ui.v2', 'intelligent-ui-data.v1', 'intelligent-ui-form.v1']
const options = [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }, { id: 'c', label: 'C' }]
const selection = (extra = {}) => ({ ...base, inputs: [{ id: 'pick', kind: 'choice', multiple: true, min: 1, max: 2, label: 'Pick', options, initial: ['a'], ...extra }], blocks: [{ id: 'in', kind: 'controls', inputIds: ['pick'] }] })
const field = { id: 'place', kind: 'text', label: 'Private field label', required: true, maxLength: 100 }
const form = (...fields: unknown[]) => ({ ...base, blocks: [{ id: 'trip', kind: 'form', fields }] })
const url = 'https://example.org/a'
const sources = { ...base, resources: [{ id: 's', kind: 'source', title: 'Page', url, sourceRef: 'search' }], blocks: [{ id: 'refs', kind: 'sources', resourceIds: ['s'] }] }
const enabled = { inputs: true }
const call = (doc: unknown, clientCapabilities: string[]) => intelligentUiProvider.tools()[0].execute({ document: JSON.stringify(doc) }, { client: 'mobile/1', clientCapabilities } as ToolContext)

describe('native input gate', () => {
  it('rejects a short form in a widget before attempting storage', async () => {
    const doc = form(field)
    const ctx = { client: 'desktop/1', execMode: 'host', clientCapabilities: [...caps, UI_INPUTS_CAPABILITY, 'widget.v1'] } as ToolContext
    const execute = (widget?: unknown) => intelligentUiProvider.tools()[0].execute({ document: JSON.stringify(doc), widget }, ctx)
    expect(await execute()).toMatch(/^Intelligent UI rendered/)
    const save = vi.spyOn(widgets, 'saveCardWidget').mockResolvedValue('Saved widget')
    try {
      for (const widget of [{ name: 'trip' }, { id: 'trip', expectedRev: 1 }]) {
        expect(await execute(widget)).toMatch(/^Error: .*short forms cannot be saved as widgets.*without widget/)
      }
      expect(save).not.toHaveBeenCalled()
    } finally { save.mockRestore() }
    expect(() => validateUIDocument(doc, { inputs: true, widget: true })).toThrow(/short forms cannot be saved as widgets/)
    expect(validateUIDocument(selection(), { inputs: true, widget: true }).inputs).toHaveLength(1)
  })
  it('only advertises and accepts the new kinds with the input capability', async () => {
    expect(UI_INPUTS_CAPABILITY).toMatch(/^[a-z][a-z0-9-]{0,23}\.[a-z0-9-]{1,16}$/)
    expect(uiInputsAnnounced({ clientCapabilities: caps })).toBe(false)
    expect(INTELLIGENT_UI_INPUTS_SECTION).toContain('multiple:true')
    for (const doc of [form(field), selection()]) {
      expect(() => validateUIDocument(doc, { data: true })).toThrow()
      expect(await call(doc, caps)).toMatch(/^Error/)
      expect(await call(doc, [...caps, UI_INPUTS_CAPABILITY])).toMatch(/^Intelligent UI rendered/)
    }
    expect(validateUIDocument(sources).resources[0]).not.toHaveProperty('sourceRef')
    expect(validateUIDocument(sources, enabled).resources[0]).toHaveProperty('sourceRef', 'search')
    const onlyUrl = { ...sources, resources: [{ kind: 'source', url, id: 's' }] }
    expect(validateUIDocument(onlyUrl, enabled).resources[0]).toMatchObject({ title: url })
    expect(() => validateUIDocument(onlyUrl)).toThrow()
  })
  it('returns only structure for the new controls', async () => {
    const out = await call(form({ ...field, initial: 'Private value' }, { ...field, id: 'day', kind: 'date', required: false }), [...caps, UI_INPUTS_CAPABILITY])
    expect(out).toContain('Form: 2 fields (text, date), 1 required')
    expect(out).not.toContain('Private')
    expect(await call(selection(), [...caps, UI_INPUTS_CAPABILITY])).toContain('Multi-select: 3 options, choose 1-2')
  })
  it('keeps older single choices and all three reader paths on complete and cumulative documents', () => {
    const old = selection({ multiple: 'legacy', initial: 'a' })
    const data = { ...old, blocks: [...old.blocks, { id: 'time', kind: 'timeline', items: [{ id: 't', at: 'AM', label: 'Start' }] }] }
    const legacy = { ...base, inputs: [{ kind: 'number', id: 'pick', label: 'N', control: 'old', initial: 0, min: 0, max: 2, step: 1 }], blocks: old.blocks }
    const inputsOnly = { ...legacy, blocks: [...legacy.blocks, ...form(field).blocks] }
    expect(readUIDocument(inputsOnly)).toEqual(validateUIDocument(inputsOnly, enabled))
    const parse = createUIDraftParser()
    for (const d of [form(field), selection(), data, legacy, inputsOnly, sources]) {
      const doc = readUIDocument(d)
      expect(readUIDraft(JSON.stringify(d))).toEqual(doc)
      expect(parse(JSON.stringify(d))).toEqual(doc)
    }
    expect(readUIDocument(data)).toEqual(validateUIDocument(data, { data: true }))
    expect(readUIDocument(legacy)).toEqual(validateUIDocument(legacy))
    expect(readUIDocument(selection()).inputs[0]).toHaveProperty('multiple', true)
  })
  it('can start unanswered and exposes a list in the existing evaluator', () => {
    const doc = validateUIDocument(selection({ initial: undefined }), enabled)
    expect(doc.inputs[0].initial).toEqual([])
    expect(readUIDocument(doc)).toEqual(doc)
    expect(documentEnv(doc, { pick: ['a', 'b'] }, new Map(), 'en').cell('pick')).toMatchObject({ ok: true, value: ['a', 'b'] })
  })
  it.each([{ min: -1 }, { max: 0 }, { max: 4 }, { max: 1.5 }, { min: 3 }, { min: 2, initial: ['a'] }, { initial: ['a', 'a'] }, { initial: ['x'] }, { initial: ['a', 'b', 'c'] }, { initial: 'a' }])('rejects invalid counts or picks %j', extra => {
    expect(() => validateUIDocument(selection(extra), enabled)).toThrow()
  })
  it('allows at most six unique typed fields and one local confirmation', () => {
    const six = Array.from({ length: 6 }, (_, i) => ({ ...field, id: 't' + i }))
    expect(validateUIDocument(form(...six), enabled).blocks[0]).toMatchObject({ fields: six })
    for (const invalid of [form(), form(...six, field), form(field, field), form({ ...field, maxLength: 0 }), form({ ...field, maxLength: 501 }), form({ ...field, required: 1 }), form({ ...field, kind: 'html' }), form({ ...field, kind: 'choice', options: [] }), form({ ...field, kind: 'number', min: 2, max: 1 }), form({ ...field, kind: 'number', step: 0 }),
      { ...base, blocks: [...form(field).blocks, { ...form(field).blocks[0], id: 'second' }] }]) {
      expect(() => validateUIDocument(invalid, enabled)).toThrow()
    }
  })
})

describe('card source metadata', () => {
  const hits = webSourcesOf([{ url, title: 'Actual', date: '2025-02-01', retrievedAt: 1 }])
  const search = { id: 'search', name: 'web_search', done: true, sources: sourcesFromMetadata('web_search', { sources: hits }) }
  it('uses the engine retrieval time, independently of the publication date', () => {
    expect(hits[0].retrievedAt).toBeGreaterThan(1)
    expect(uiWebSource({ url, sourceRef: 'search' }, [search])).toEqual(hits[0])
    expect(uiWebSource({ url }, [{ ...search, name: 'web_fetch' }])).toMatchObject({ title: 'Actual', site: 'example.org' })
  })
  it('requires the exact page and explicit call if provided, and never scans old tool text or other tools', () => {
    expect(uiWebSource({ url, sourceRef: 'unknown' }, [search])).toBeUndefined()
    expect(uiWebSource({ url: url + '?other' }, [search])).toBeUndefined()
    const bare = sourcesFromMetadata('web_search', { sources: webSourcesOf([{ url }]) })
    expect(bare?.[0].retrievedAt).toBeGreaterThan(0)
    expect(uiWebSource({ url }, [{ ...search, sources: bare }])).toBeUndefined()
    for (const ev of [{ ...search, isError: true }, { ...search, done: false }, { ...search, name: 'other' }, { ...search, sources: undefined, result: url }, { ...search, sources: [{ url }] }]) {
      expect(uiWebSource({ url }, [ev])).toBeUndefined()
    }
  })
})
