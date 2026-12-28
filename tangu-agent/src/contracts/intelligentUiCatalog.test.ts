import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { INTELLIGENT_UI_INPUTS_SECTION } from '../tools/builtin/intelligentUiInputs.js'
import { intelligentUiDataSection } from '../tools/builtin/intelligentUiData.js'
import { intelligentUiLayersSection } from '../tools/builtin/intelligentUiLayers.js'
import { UI_CATALOG, UI_DATA_CAPABILITY, UI_INPUTS_CAPABILITY, UI_LAYERS_CAPABILITY, UI_V2_BLOCKS, uiCatalogFor, uiCatalogKinds, type UICatalogEntry } from './intelligentUiCatalog.js'
import { validateUIDocument } from './intelligentUi.js'
import { intelligentUiSection, intelligentUiV2Section } from '../tools/builtin/intelligentUi.js'
import { INTELLIGENT_UI_ACTIONS_CAPABILITY, INTELLIGENT_UI_ACTIONS_SECTION } from '../tools/builtin/intelligentUiActions.js'

// 组件目录(#1087)与运行时验证、提示段、技能示例不漂移:目录是唯一来源,这里把三处都对一遍。
const docOf = (e: UICatalogEntry, version: 1 | 2) => ({ version, id: 'doc', title: 'Doc', inputs: [], resources: [], ...e.example })

describe('Intelligent UI catalog', () => {
  it('has one entry per slot and kind, each with a contract, a use and what the host owns', () => {
    const keys = UI_CATALOG.map(e => `${e.slot}:${e.kind}`)
    expect(new Set(keys).size).toBe(keys.length)
    for (const e of UI_CATALOG) for (const f of [e.contract, e.use, e.host]) expect(f.trim(), `${e.slot} ${e.kind}`).not.toBe('')
  })
  it('every example validates at its gate and is refused below it', () => {
    for (const e of UI_CATALOG) {
      const actions = e.gate.capability === INTELLIGENT_UI_ACTIONS_CAPABILITY
      const data = e.gate.capability === UI_DATA_CAPABILITY
      const inputs = e.gate.capability === UI_INPUTS_CAPABILITY
      const layers = e.gate.capability === UI_LAYERS_CAPABILITY
      const doc = validateUIDocument(docOf(e, e.gate.version), { maxVersion: e.gate.version, actions, data, inputs, layers })
      // 能力门:没报能力的客户端(引擎不传 actions / data)照旧拒
      if (actions || inputs) expect(() => validateUIDocument(docOf(e, e.gate.version), { maxVersion: e.gate.version }), `${e.slot} ${e.kind}`).toThrow()
      if (data) expect(() => validateUIDocument(docOf(e, e.gate.version), { maxVersion: e.gate.version }), `${e.slot} ${e.kind}`).toThrow(new RegExp(`unknown ${e.slot} kind`))
      // 分层结构图:报了别的能力、没报它的客户端也照旧拒
      if (layers) expect(() => validateUIDocument(docOf(e, e.gate.version), { maxVersion: 2, actions: true, data: true, inputs: true }), `${e.slot} ${e.kind}`).toThrow(new RegExp(`unknown ${e.slot} kind`))
      const kinds = e.slot === 'block' ? doc.blocks.map(b => b.kind) : e.slot === 'action' ? doc.blocks.flatMap(b => b.kind === 'actions' ? b.items.map(a => a.kind) : [])
        : e.slot === 'input' ? doc.inputs.map(i => i.kind) : doc.resources.map(r => r.kind)
      expect(kinds, `${e.slot} ${e.kind}`).toContain(e.kind)
      if (e.gate.version === 2) expect(() => validateUIDocument(docOf(e, 1), { maxVersion: 1, data }), `${e.slot} ${e.kind}`).toThrow(new RegExp(`unknown ${e.slot} kind`))
    }
  })
  // 报错里列的种类文字由金样钉住(intelligentUiGolden.test.ts);这里只钉「v1 不列 v2 的块」。
  it('the validator names v2 blocks only to v2 documents', () => {
    const err = (version: 1 | 2) => { try { validateUIDocument({ version, id: 'a', title: 'A', inputs: [], resources: [], blocks: [{ id: 'b', kind: 'prose' }] }, { maxVersion: version }) } catch (e) { return String(e) } return '' }
    expect(err(1)).not.toMatch(/stats|table/)
    for (const kind of uiCatalogKinds('block', 2)) expect(err(2)).toContain(kind)
    expect([...UI_V2_BLOCKS].sort()).toEqual(['stats', 'table'])
  })
  it('every catalogued contract reaches the prompt of a client that may use it', () => {
    const v1 = intelligentUiSection({ html: true, appCards: true }), v2 = v1 + intelligentUiV2Section(true)
    for (const e of uiCatalogFor({ version: 2, appCards: true, capabilities: [UI_DATA_CAPABILITY] })) {
      if (e.gate.capability === UI_DATA_CAPABILITY) { expect(intelligentUiDataSection(true), e.kind).toContain(e.contract); continue }
      if (e.slot === 'block' && e.kind === 'actions') continue // 动作块的 schema 由各动作种类拼成
      expect(e.gate.version === 1 ? v1 : v2, `${e.slot} ${e.kind}`).toContain(e.contract)
    }
    expect(intelligentUiSection({ html: true, appCards: false })).not.toContain(UI_CATALOG.find(e => e.kind === 'app-card')!.contract)
    // 分层结构图:只在它自己的段里(没有 HTML 卡且报了能力的那发才推),常驻段一律不列
    for (const e of UI_CATALOG.filter(x => x.gate.capability === UI_LAYERS_CAPABILITY)) {
      expect(intelligentUiLayersSection(), e.kind).toContain(e.contract)
      for (const html of [true, false]) expect(intelligentUiSection({ html, appCards: false, layers: !html }) + intelligentUiV2Section(html, true, !html), e.kind).not.toContain(e.contract)
    }
    for (const e of UI_CATALOG) {
      const extra = e.gate.capability === UI_INPUTS_CAPABILITY ? e.contract : e.extension?.contract
      if (extra) {
        expect(INTELLIGENT_UI_INPUTS_SECTION).toContain(extra)
        expect(v2).not.toContain(extra)
      }
    }
    // Capability-gated actions (#1086 03b): only the Card actions section names them, never the section every client gets.
    for (const e of UI_CATALOG.filter(x => x.gate.capability === INTELLIGENT_UI_ACTIONS_CAPABILITY)) {
      expect(INTELLIGENT_UI_ACTIONS_SECTION, `${e.slot} ${e.kind}`).toContain(e.contract)
      expect(v2, `${e.slot} ${e.kind}`).not.toContain(e.contract)
    }
  })
  it('every worked example in the intelligent-ui skill validates', () => {
    const skill = readFileSync(join(__dirname, '../../skills/intelligent-ui/SKILL.md'), 'utf8')
    const examples = [...skill.matchAll(/```json\n([\s\S]*?)\n```/g)].map(m => JSON.parse(m[1]))
    expect(examples.length).toBeGreaterThanOrEqual(2)
    const known = new Set(UI_CATALOG.map(e => `${e.slot}:${e.kind}`))
    for (const ex of examples) {
      const doc = validateUIDocument(ex, { data: true })
      for (const b of doc.blocks) {
        expect(known, b.kind).toContain(`block:${b.kind}`)
        if (b.kind === 'actions') for (const a of b.items) expect(known).toContain(`action:${a.kind}`)
      }
    }
  })
})
