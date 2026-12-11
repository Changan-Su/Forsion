import { describe, it, expect } from 'vitest'
import { intelligentUiProvider, intelligentUiSection, INTELLIGENT_UI_SECTION } from './builtin/intelligentUi.js'
import { INTELLIGENT_UI_ACTIONS_CAPABILITY, INTELLIGENT_UI_ACTIONS_SECTION, uiActionsAnnounced } from './builtin/intelligentUiActions.js'
import { parseUIDraft, validateUIDocument, validUIDate } from '../contracts/intelligentUi.js'

// #1086 03b:compose(填草稿)与 todo.add(存成待办)两种动作只给报了 intelligent-ui-actions.v1 的客户端。
const plan = (actions: unknown[], blocks: unknown[] = [{ id: 'tasks', kind: 'checklist', items: [{ id: 'd1', label: 'Read chapter 1' }, { id: 'd2', label: 'Practice set' }] }]) => ({
  version: 1, id: 'plan', title: 'Study plan', inputs: [], resources: [],
  blocks: [...blocks, { id: 'next', kind: 'actions', items: actions }],
})
const save = { id: 'save', label: 'Add the remaining tasks to my to-dos', kind: 'command', command: 'todo.add', checklist: 'tasks' }
const compose = { id: 'ask', label: 'Ask about another day', kind: 'compose', prompt: 'Move the remaining tasks to' }

describe('card action kinds (contract)', () => {
  it('reads compose and command only when asked to, so released clients and old engines keep rejecting them', () => {
    for (const a of [save, compose]) {
      expect(() => validateUIDocument(plan([a]))).toThrow(/unknown action kind/)
      expect(() => validateUIDocument(plan([a]), { actions: true })).not.toThrow()
    }
    const doc = validateUIDocument(plan([save, compose]), { actions: true })
    const items = doc.blocks.find(b => b.kind === 'actions')!.kind === 'actions' ? (doc.blocks[1] as Extract<typeof doc.blocks[number], { kind: 'actions' }>).items : []
    expect(items[0]).toEqual({ ...save, items: 'remaining' }) // items defaults to the unticked ones
    expect(items[1]).toEqual(compose)
  })
  it('names only registered commands and only checklists of the same document', () => {
    expect(() => validateUIDocument(plan([{ ...save, command: 'calendar.delete' }]), { actions: true })).toThrow(/expected one of todo.add/)
    expect(() => validateUIDocument(plan([{ ...save, command: undefined }]), { actions: true })).toThrow(/command: missing; write command:"todo.add"/)
    expect(() => validateUIDocument(plan([{ ...save, command: 'manage_schedule' }]), { actions: true })).toThrow(/command/)
    expect(() => validateUIDocument(plan([{ ...save, checklist: 'missing' }]), { actions: true })).toThrow(/checklist block/)
    expect(() => validateUIDocument(plan([{ ...save, checklist: 'next' }]), { actions: true })).toThrow(/checklist block/) // an actions block is not a checklist
    expect(() => validateUIDocument(plan([{ ...save, items: 'some' }]), { actions: true })).toThrow(/remaining/)
    expect(() => validateUIDocument(plan([{ ...save, date: '2026-02-30' }]), { actions: true })).toThrow(/YYYY-MM-DD/)
    expect(() => validateUIDocument(plan([{ ...save, date: '2026-12-12T09:00' }]), { actions: true })).toThrow(/YYYY-MM-DD/)
    expect(validateUIDocument(plan([{ ...save, items: 'all', date: '2026-12-12' }]), { actions: true }).blocks[1]).toMatchObject({ items: [{ items: 'all', date: '2026-12-12' }] })
  })
  it('keeps a streamed prefix whose command points at a checklist that has not arrived yet', () => {
    const text = JSON.stringify(plan([save], [{ id: 'intro', kind: 'text', markdown: 'Three days.' }]))
    expect(parseUIDraft(text, { actions: true })?.blocks.map(b => b.id)).toEqual(['intro', 'next'])
    expect(parseUIDraft(text)?.blocks.map(b => b.id)).toEqual(['intro']) // without actions the block is not read at all
  })
  it('checks calendar days', () => {
    for (const ok of ['2026-12-11', '2028-02-29']) expect(validUIDate(ok)).toBe(true)
    for (const bad of ['2026-13-01', '2027-02-29', '26-12-11', '2026-12-11/2026-12-12', 20261211]) expect(validUIDate(bad)).toBe(false)
  })
})

describe('card action kinds (engine)', () => {
  const desktop = { client: 'desktop/2.14.9', clientCapabilities: ['intelligent-ui.v1', 'intelligent-ui.v2'] }
  const withActions = { ...desktop, clientCapabilities: [...desktop.clientCapabilities, INTELLIGENT_UI_ACTIONS_CAPABILITY] }
  it('accepts them from clients that announce them and says how to fix it otherwise', async () => {
    const [render] = intelligentUiProvider.tools()
    expect(uiActionsAnnounced(desktop)).toBe(false)
    // runs.ts 的握手只收「一个点」的能力名,别的静默丢掉(第 1 版叫 intelligent-ui.actions.v1,提示段就从没送到过)
    expect(INTELLIGENT_UI_ACTIONS_CAPABILITY).toMatch(/^[a-z][a-z0-9-]{0,23}\.[a-z0-9-]{1,16}$/)
    expect(uiActionsAnnounced(withActions)).toBe(true)
    const doc = { document: JSON.stringify(plan([save, compose])) }
    expect(await render.execute(doc, desktop as any)).toMatch(/^Error: invalid Intelligent UI document\..*unknown action kind/)
    expect(await render.execute(doc, withActions as any)).toMatch(/^Intelligent UI rendered: Study plan/)
  })
  it('leaves the native section untouched and teaches the new kinds only in their own section', () => {
    expect(intelligentUiSection({ html: true, appCards: true })).toBe(INTELLIGENT_UI_SECTION)
    expect(INTELLIGENT_UI_SECTION).not.toContain('todo.add')
    for (const part of ['kind:"compose"', 'command:"todo.add"', 'checklist:checklistBlockId', 'never say the tasks are saved']) expect(INTELLIGENT_UI_ACTIONS_SECTION).toContain(part)
    expect(INTELLIGENT_UI_ACTIONS_SECTION).not.toMatch(/[一-鿿]/) // model-facing text stays English
  })
})
