import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { computedUiEnabledFor, INTELLIGENT_UI_SECTION, INTELLIGENT_UI_V2_SECTION, intelligentUiEnabledFor, intelligentUiProvider, intelligentUiSection, intelligentUiV2Section, looksLikeLeakedUiDocument } from './builtin/intelligentUi.js'
import { IUI_LIBS_CAP, PRESENTATION_CHOICE, presentationChoice, SKETCH_LESS_NOTE, sketchEnabledFor, sketchProvider, sketchTurnSignalFor, visualsLessNote } from './builtin/sketch.js'
import { manageWidgetProvider } from './builtin/manageWidget.js'
describe('native renderer handshake', () => {
  const context = { client: 'desktop/2.13.1', clientCapabilities: ['intelligent-ui.v1'] }
  it('is absent on old clients and nonvisual runs', () => {
    expect(intelligentUiEnabledFor({ client: context.client })).toBe(false)
    expect(intelligentUiEnabledFor(context)).toBe(true)
    for (const extra of [{ client: undefined }, { client: 'cli/1.0.0' }, { subAgentDepth: 1 }, { planMode: true }, { channelSession: true }, { visuals: 'off' as const }]) expect(intelligentUiEnabledFor({ ...context, ...extra })).toBe(false)
  })
  it('gives actionable errors before a malformed document can succeed', async () => {
    const tool = (await intelligentUiProvider.tools({} as any))[0]
    expect(await tool.execute({ document: '{' }, {} as any)).toMatch(/^Error:/)
    expect(await tool.execute({ document: '{}' }, {} as any)).toMatch(/version/)
  })
})

describe('live app cards', () => {
  const cards = [{ id: 'native:calendar', description: 'Agenda', acceptsQuery: false }, { id: 'plugin:bluebird:library-list', description: 'Bookmarks', acceptsQuery: true }]
  const ctx = { client: 'desktop/2.13.1', clientCapabilities: ['intelligent-ui.v1'], uiCards: cards } as any
  const doc = (cardId: string, query?: string) => ({ document: JSON.stringify({ version: 1, id: 'existing', title: 'Existing data', inputs: [], resources: [], blocks: [{ id: 'card', kind: 'app-card', cardId, ...(query ? { query } : {}) }] }) })
  it('discovers only advertised cards, not records, and validates card/query availability', async () => {
    const [render, list] = intelligentUiProvider.tools()
    expect(JSON.parse(await list.execute({}, ctx) as string).cards).toEqual(cards)
    expect(await render.execute(doc('native:calendar'), ctx)).toMatch(/^Intelligent UI rendered/)
    expect(await render.execute(doc('plugin:bluebird:library-list', 'physics'), ctx)).toMatch(/^Intelligent UI rendered/)
    expect(await render.execute(doc('native:calendar', 'physics'), ctx)).toMatch(/^Error:/)
    expect(await render.execute(doc('native:unknown'), ctx)).toMatch(/^Error:/)
    expect(await render.execute(doc('native:calendar'), { ...ctx, uiCards: [] })).toMatch(/^Error:/)
    expect(list.isEnabledFor?.({} as any, { ...ctx, uiCards: [] })).toBe(false)
  })
})

describe('文档 JSON 写成了正文', () => {
  const doc = '{"version":1,"id":"a","title":"A","inputs":[],"resources":[],"blocks":[{"id":"b","kind":"prose","markdown":"x"}]}'
  it('裸写在正文里(紧凑或带缩进)认得出', () => {
    expect(looksLikeLeakedUiDocument(`先说结论。\n\n${doc}**简短结论**`)).toBe(true)
    expect(looksLikeLeakedUiDocument(JSON.stringify(JSON.parse(doc), null, 2))).toBe(true)
  })
  it('前面有一份放在代码块里的,后面裸写的那份照样认得出', () => {
    expect(looksLikeLeakedUiDocument('```json\n' + doc + '\n```\n然后:\n' + doc)).toBe(true)
  })
  it('放在代码块里的、别的 JSON、普通文字都不算', () => {
    expect(looksLikeLeakedUiDocument('文档长这样:\n```json\n' + doc + '\n```\n就这些。')).toBe(false)
    expect(looksLikeLeakedUiDocument('~~~json\n' + doc + '\n~~~')).toBe(false)
    expect(looksLikeLeakedUiDocument('{"version":1,"name":"pkg"}')).toBe(false)
    expect(looksLikeLeakedUiDocument('{"version":3,"blocks":[]}')).toBe(false)
    expect(looksLikeLeakedUiDocument('好的。{"version":2,"id":"loan","title":"x","blocks":[')).toBe(true) // v2(计算层)写成正文同样要回灌
    expect(looksLikeLeakedUiDocument('version 1 的 blocks 是个数组')).toBe(false)
    expect(looksLikeLeakedUiDocument('')).toBe(false)
  })
})

describe('computed documents (intelligent-ui.v2)', () => {
  const gallery = JSON.parse(readFileSync(new URL('../../../desktop/scripts/fixtures/intelligent-ui-gallery.json', import.meta.url), 'utf8'))
  const v1 = { client: 'desktop/2.13.5', clientCapabilities: ['intelligent-ui.v1'] } as any
  const v2 = { ...v1, clientCapabilities: ['intelligent-ui.v1', 'intelligent-ui.v2'] }
  const [render] = intelligentUiProvider.tools()
  const [sketch] = sketchProvider.tools()
  it('accepts version 2 only from clients that render it', async () => {
    expect(computedUiEnabledFor(v1)).toBe(false)
    expect(computedUiEnabledFor(v2)).toBe(true)
    expect(computedUiEnabledFor({ ...v2, clientCapabilities: ['intelligent-ui.v2'] })).toBe(false)
    expect(await render.execute({ document: JSON.stringify(gallery.loan) }, v1)).toMatch(/^Error: .*version 1 only/)
    expect(await render.execute({ document: JSON.stringify(gallery.loan) }, v2)).toBe('Intelligent UI rendered: 房贷月供估算 (6 blocks).')
  })
  it('points at the broken spot of malformed JSON, with the expression-quote hint for v2 clients', async () => {
    const broken = JSON.stringify(gallery.loan).replace(`"format(pay, 'number', 0) + ' 元'"`, `"format(pay, 'number', 0) + ' 元'`)
    expect(broken).not.toBe(JSON.stringify(gallery.loan))
    const out = await render.execute({ document: broken }, v2) as string
    // #1213:v2 客户端直接点名漏了双引号的那个表达式(通用的「Near」指在后面,模型照着改不对)
    expect(out).toMatch(/^Error: invalid Intelligent UI document\. .* The expression ending ".*元'" is missing its closing double quote/)
    expect(await render.execute({ document: broken }, v1)).not.toContain('double quote')
    // 找不到这种位置时照旧给「Near」和通用提示
    const other = JSON.stringify(gallery.loan).replace('"version":2', '"version":2,,')
    const general = await render.execute({ document: other }, v2) as string
    expect(general).toMatch(/ Near: /)
    expect(general).toContain('still ends with a double quote')
  })
  it('lists values that fail at the initial values next to a successful render', async () => {
    const doc = structuredClone(gallery.loan); doc.derived[3].expr = 'payment(r, 0, p)'
    const out = await render.execute({ document: JSON.stringify(doc) }, v2) as string
    expect(out).toMatch(/^Intelligent UI rendered/)
    expect(out).toContain('- derived pay: payment needs a positive number of periods')
  })
  it('routes calculators from sketch to intelligent_ui only for v2 clients', () => {
    const describe = (tool: typeof render, ctx: any) => (tool.definitionFor?.(ctx) ?? tool.definition).function.description
    expect(describe(render, v1)).toBe(render.definition.function.description)
    expect(describe(render, v2)).toContain('computed cards (calculators')
    expect(describe(sketch, v1)).toContain('small interactive widgets')
    expect(describe(sketch, v2)).toContain('calculators, step guides and other cards that only compute from inputs are intelligent_ui documents')
    expect(describe(sketch, v2)).not.toContain('small interactive widgets')
    expect(sketchTurnSignalFor('做一个房贷计算器，可以调利率', 'auto', true, true)?.section).toContain('computed `intelligent_ui` document')
    // 随包库:只有报了能力的客户端才把「不许用库」那句换掉;两种 v1 / v2 说明各自换,其余逐字不动
    for (const ctx of [v1, v2]) {
      const plain = describe(sketch, ctx), libs = describe(sketch, { ...ctx, clientCapabilities: [...ctx.clientCapabilities, IUI_LIBS_CAP] })
      expect(plain).toContain('no external scripts/styles/fonts or charting libraries')
      expect(libs).toContain('may import three')
      expect(libs).not.toContain('charting libraries')
      expect(libs.replace(/no external scripts\/styles\/fonts[^\n]*?for your script to replace/, '')).toBe(plain.replace(/no external scripts\/styles\/fonts or charting libraries \(draw with inline SVG or divs\)/, ''))
    }
    expect(sketchTurnSignalFor('做一个房贷计算器，可以调利率', 'auto', true, false)?.section).not.toContain('computed')
  })
})

// #1085:原生文档有自己的门。手机 App 报了 intelligent-ui.v1 就能用原生卡,HTML 卡照旧关着;
// off / 计划模式 / 通道 / 子代理对两种卡一起生效;只有原生卡的一发,提示与工具描述里都不提 intelligent_ui_html。
describe('native documents on the phone app (#1085)', () => {
  const phone = { client: 'mobile/2.14.7', clientCapabilities: ['intelligent-ui.v1', 'intelligent-ui.v2'] }
  const names = (ctx: any): string[] => [...intelligentUiProvider.tools(), ...sketchProvider.tools(), ...manageWidgetProvider.tools()]
    .filter((t) => t.isEnabledFor?.({} as any, ctx) ?? true).map((t) => t.name)
  const describeOf = (ctx: any): string => { const t = intelligentUiProvider.tools()[0]; return (t.definitionFor?.(ctx) ?? t.definition).function.description }

  it('opens the native gate for a phone that reports the renderer, and never the HTML gate', () => {
    expect(intelligentUiEnabledFor(phone)).toBe(true)
    expect(computedUiEnabledFor(phone)).toBe(true)
    expect(sketchEnabledFor(phone)).toBe(false)
    // 老手机(不报 v1)与只报 v1 的:前者什么都没有,后者没有 v2
    expect(intelligentUiEnabledFor({ client: phone.client })).toBe(false)
    expect(computedUiEnabledFor({ ...phone, clientCapabilities: ['intelligent-ui.v1'] })).toBe(false)
    // 边界照旧两种卡一起关
    for (const extra of [{ visuals: 'off' as const }, { uiSettings: { visuals: { value: 'off' } } }, { planMode: true }, { channelSession: true }, { subAgentDepth: 1 }]) {
      expect(intelligentUiEnabledFor({ ...phone, ...extra })).toBe(false)
    }
    expect(intelligentUiEnabledFor({ ...phone, visuals: 'less' })).toBe(true)
  })

  it('gives the phone intelligent_ui only: no HTML card, no app-card catalog, no widgets', () => {
    const tools = names({ ...phone, execMode: 'host', uiCards: [] })
    expect(tools).toContain('intelligent_ui')
    for (const absent of ['intelligent_ui_html', 'list_intelligent_cards', 'manage_widget']) expect(tools).not.toContain(absent)
    // 桌面照旧全有(负对照)
    expect(names({ client: 'desktop/2.14.7', clientCapabilities: [...phone.clientCapabilities, 'widget.v1'], execMode: 'host', uiCards: [{ id: 'native:calendar', description: 'Agenda', acceptsQuery: false }] }))
      .toEqual(expect.arrayContaining(['intelligent_ui', 'list_intelligent_cards', 'intelligent_ui_html', 'manage_widget']))
  })

  it('describes intelligent_ui without the HTML tool on the phone, unchanged on desktop', () => {
    for (const caps of [['intelligent-ui.v1'], ['intelligent-ui.v1', 'intelligent-ui.v2']]) {
      const text = describeOf({ ...phone, clientCapabilities: caps })
      expect(text).not.toContain('intelligent_ui_html')
      expect(text).toContain('Use Markdown for explanations')
      expect(describeOf({ ...phone, client: 'desktop/2.14.7', clientCapabilities: caps })).toContain('intelligent_ui_html')
    }
  })

  it('keeps the desktop sections as they were and drops the HTML tool and app cards from the phone ones', () => {
    expect(intelligentUiSection({ html: true, appCards: true })).toBe(INTELLIGENT_UI_SECTION)
    expect(intelligentUiV2Section(true)).toBe(INTELLIGENT_UI_V2_SECTION)
    expect(presentationChoice(true)).toBe(PRESENTATION_CHOICE)
    expect(visualsLessNote(true)).toBe(SKETCH_LESS_NOTE)
    const native = [intelligentUiSection({ html: false, appCards: false }), intelligentUiV2Section(false), visualsLessNote(false), presentationChoice(false)].join('\n')
    for (const word of ['intelligent_ui_html', 'list_intelligent_cards', 'app-card']) expect(native).not.toContain(word)
    // 去掉的只是那几句:schema 与挑图规则都在
    for (const kept of ['Pass document as a JSON string', 'PICKING AMONG PICTURES', '- checklist: items:', 'Order: {version:2,id,title,inputs,state,derived,resources,blocks}']) expect(native).toContain(kept)
    expect(native).toContain('drawn charts, diagrams and simulations are not available')
    // 有目录但没有 HTML 卡 / 有 HTML 卡但没有目录:各去各的
    expect(intelligentUiSection({ html: false, appCards: true })).toContain('list_intelligent_cards')
    expect(intelligentUiSection({ html: true, appCards: false })).not.toContain('list_intelligent_cards')
    expect(intelligentUiSection({ html: true, appCards: false })).toContain('intelligent_ui_html')
  })

  it('never points the phone at the HTML tool in this turn\'s signal, and does not demand a card for a drawn diagram', () => {
    const msgs = ['画一个流程图说明 TCP 握手', 'Draw a chart of these sales numbers', '把透镜逐渐移动到焦点以内，像会怎么变化？', '比较 React 和 Vue 的生态', '帮我做一个三天的东京行程', '今天天气怎么样呢', 'which laptop should I buy', 'compare growth 12, 15, 30 data']
    for (const m of msgs) for (const computed of [false, true]) for (const visuals of ['auto', 'less'] as const) {
      const sig = sketchTurnSignalFor(m, visuals, true, computed, false)
      expect(sig?.section ?? '').not.toContain('intelligent_ui_html')
      expect(sig?.section ?? '').not.toContain('use HTML')
    }
    const drawn = sketchTurnSignalFor('画一个流程图说明 TCP 握手', 'auto', true, true, false)!
    expect(drawn.kind).toBe('explicit') // 商店卡之后的重画守卫仍认它是「点名要图」
    expect(drawn.section).toContain('not available on this device')
    expect(drawn.section).not.toMatch(/do not substitute/i)
    expect(drawn.section).toContain('do not imitate it with native blocks') // live 12-11:不说这句时模型拿 comparison 冒充了流程图
    // 「条件变化」那条要的是图:手机上不发,落到通用判断
    expect(sketchTurnSignalFor('把透镜逐渐移动到焦点以内，像会怎么变化？', 'auto', true, false, false)?.section).not.toContain('Changing conditions')
    // 两种卡都没有:不发任何信号
    expect(sketchTurnSignalFor('画一个流程图', 'auto', false, false, false)).toBeUndefined()
  })

  it('tells the phone that app cards are unavailable instead of pointing at a missing catalog tool', async () => {
    const [render] = intelligentUiProvider.tools()
    const doc = { document: JSON.stringify({ version: 1, id: 'agenda', title: 'Agenda', inputs: [], resources: [], blocks: [{ id: 'card', kind: 'app-card', cardId: 'native:calendar' }] }) }
    const out = await render.execute(doc, { ...phone, uiCards: [] } as any)
    expect(out).toMatch(/^Error: app cards are not available/)
    expect(out).not.toContain('list_intelligent_cards')
  })
})
