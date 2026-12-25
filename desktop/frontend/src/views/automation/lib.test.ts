/**
 * 构建器 draft ↔ spec 往返(2026-09-02 立):draft 是白名单重建,不认的字段一进一出即蒸发。
 * 这里用**全字段夹具**钉「一个不丢」—— where / rowFrom / match / skipIfEmpty / cooldown 0。
 * 负对照口径:丢字段的失败形态是静默 undefined,正向断言容易假绿;toSpec 里删掉 rowFrom 那行本测试必须红(已实跑)。
 */
import { describe, expect, it } from 'vitest'
import type { AutomationActionCatalogItem, MuseTriggerInfo, TriggerSourceInfo } from '../../types'
import {
  actionsText, condText, initialTimerDatetime, cooldownPayload, hasUnsupportedParts, initialCooldown, nextHeartbeatAt, noticeText, onlyDraftFrom, onlyDraftValid,
  onlyText, onlyToUpsert, stepsFrom, toSpec, triggerMenu, triggerToUpsert, upsertToDraft, WEEKDAYS, watchedColumnIds, whereDraftFrom, whereText, whereToUpsert,
} from './lib'

const full: MuseTriggerInfo = {
  id: 'plugin:pc-erp:out-added',
  desc: '出库新增 → 扣库存',
  cond: {
    type: 'db_changed', path: '电脑销售ERP/出库记录.db', vault: '/v', event: 'row_added',
    where: [{ column: '配件', op: 'notempty' }, { column: '状态', op: 'eq', value: '未确认' }],
  },
  cooldownHours: 0,
  lastFiredAt: null,
  enabled: true,
  createdAt: '2026-09-02T00:00:00.000Z',
  actions: [
    { type: 'db_row_edit', path: '电脑销售ERP/库存表.db', rowFrom: '配件', cells: { 数量: '{{= {target.数量} - {row.出库数量} }}' } },
    { type: 'db_row_edit', path: '电脑销售ERP/出库记录.db', match: { column: '订单总表', value: '{{row.id}}' }, cells: { 订单状态: '{{row.订单状态}}' } },
    { type: 'db_row_edit', path: 'x.db', rowId: 'r1', cells: { a: '1' } },
    { type: 'db_row_add', path: '电脑销售ERP/出库记录.db', cells: { 配件: '{{row.CPU}}', 出库数量: '1' }, skipIfEmpty: '配件' },
    { type: 'notify', title: '派单', body: '新装机任务派给 {{row.工作人员}}' },
    { type: 'notify', title: '只有标题' },
  ],
}

describe('构建器 draft ↔ spec 往返', () => {
  it('旧 Agent 规则保留执行者和 prompt，编辑后沿用既有 agent_run 转换语义', () => {
    const legacy: MuseTriggerInfo = { ...full, cond: { type: 'daily_at', time: '09:00' }, actions: undefined,
      agentSlug: 'researcher', prompt: '整理昨日笔记，并使用原有工具。', enabled: false }
    expect(hasUnsupportedParts(legacy)).toBe(false)
    expect(toSpec(stepsFrom(legacy), [])).toEqual([
      { type: 'agent_run', agentSlug: legacy.agentSlug, prompt: legacy.prompt },
    ])
    expect(triggerToUpsert(legacy)).toMatchObject({ id: legacy.id, agent_slug: legacy.agentSlug,
      prompt: legacy.prompt, actions: null, enabled: false, cond_type: 'daily_at', time: '09:00' })
  })

  it('旧 Muse 唤醒规则仍保持零动作和原 prompt，不套用新建模板', () => {
    const legacy: MuseTriggerInfo = { ...full, cond: { type: 'event_seen', match: 'note.edit' }, actions: undefined,
      prompt: '检查今日笔记', cooldownHours: 24 }
    expect(hasUnsupportedParts(legacy)).toBe(false)
    expect(stepsFrom(legacy)).toEqual([])
    expect(triggerToUpsert(legacy)).toMatchObject({ id: legacy.id, cond_type: 'event_seen', match: 'note.edit',
      prompt: legacy.prompt, actions: null, enabled: true, cooldown_hours: 24 })
  })

  const toolCatalog: AutomationActionCatalogItem[] = [{ name: 'existing_tool', description: '', parameters: {
    required: ['enabled'], properties: { enabled: { type: 'boolean' }, limit: { type: 'number' },
      text: { type: 'string' }, config: { type: 'object' }, ids: { type: 'array' } },
  } }]

  it('存量工具与 Agent 混合动作链往返保留顺序和参数类型，包括 false、0 和嵌套 JSON', () => {
    const existing: MuseTriggerInfo = { ...full, cond: { type: 'manual' }, actions: [
      { type: 'agent_run', agentSlug: 'researcher', prompt: '整理笔记 {{row.id}}' },
      { type: 'tool_call', tool: 'existing_tool', args: { enabled: false, limit: 0, text: '  literal {{date}}  ',
        config: { nested: { enabled: false, empty: null }, labels: ['甲', '乙'] }, ids: [0, 'r1'] } },
      { type: 'notify', title: '已完成', body: '{{date}}' },
    ] }
    expect(hasUnsupportedParts(existing)).toBe(false)
    expect(toSpec(stepsFrom(existing), toolCatalog)).toStrictEqual(existing.actions)
    expect(triggerToUpsert(existing).actions).toBe(existing.actions)
  })

  it('未提供的可选工具参数不会在编辑时被补成 false 或空 JSON', () => {
    const existing: MuseTriggerInfo = { ...full, actions: [
      { type: 'tool_call', tool: 'existing_tool', args: { enabled: true } },
    ] }
    expect(toSpec(stepsFrom(existing), toolCatalog)).toStrictEqual(existing.actions)
  })

  it('全字段规则 toSpec(stepsFrom(tr)) 深等于原 actions(where/rowFrom/match/skipIfEmpty 一个不丢)', () => {
    const steps = stepsFrom(full)
    expect(steps).toHaveLength(full.actions!.length)
    expect(toSpec(steps, [])).toEqual(full.actions)
    // 更严:不带 undefined 键(与引擎存盘形状一致;toEqual 会忽略 undefined,这里逐条 JSON 比)
    expect(JSON.stringify(toSpec(steps, []))).toBe(JSON.stringify(full.actions))
  })

  it('draft 里 match 拆成 matchColumn/matchValue,值不 trim(可能是纯模板)', () => {
    const [, m] = stepsFrom(full)
    expect(m.matchColumn).toBe('订单总表')
    expect(m.matchValue).toBe('{{row.id}}')
    const spec = toSpec([{ ...m, matchValue: ' {{row.id}} ' }], [])[0]
    expect(spec).toEqual({ type: 'db_row_edit', path: '电脑销售ERP/出库记录.db', match: { column: '订单总表', value: ' {{row.id}} ' }, cells: { 订单状态: '{{row.订单状态}}' } })
  })

  it('空的可选项不带键(matchColumn 空 → 无 match;skipIfEmpty 空 → 无键)', () => {
    const [edit, , , add] = stepsFrom(full)
    const e = toSpec([{ ...edit, rowFrom: '  ' }], [])[0]
    expect('rowFrom' in e).toBe(false)
    expect('match' in e).toBe(false)
    const a = toSpec([{ ...add, skipIfEmpty: '' }], [])[0]
    expect('skipIfEmpty' in a).toBe(false)
  })

  it('where:cond → 表单行 → upsert 往返;空数组给 undefined;empty/notempty 不带 value;没选列的行丢掉', () => {
    const rows = whereDraftFrom(full.cond)
    expect(rows).toEqual([{ column: '配件', op: 'notempty', value: '' }, { column: '状态', op: 'eq', value: '未确认' }])
    expect(whereToUpsert(rows)).toEqual((full.cond as { where: unknown }).where)
    expect(whereToUpsert([])).toBeUndefined()
    expect(whereToUpsert([{ column: '', op: 'eq', value: 'x' }])).toBeUndefined()
    expect(whereToUpsert([{ column: 'c', op: 'empty', value: '残留值' }])).toEqual([{ column: 'c', op: 'empty' }])
    expect(whereDraftFrom({ type: 'manual' })).toEqual([])
  })

  it('triggerToUpsert 带 where 且 cooldown 0 保留(启停开关是整量 upsert,漏一个就抹一个)', () => {
    const u = triggerToUpsert(full)
    expect(u.where).toEqual((full.cond as { where: unknown }).where)
    expect(u.cooldown_hours).toBe(0)
    expect(u.actions).toBe(full.actions)
    // 没 where 的老规则不带键(带 [] 会让引擎认为 cond 变了)
    const noWhere = { ...full, cond: { type: 'db_changed', path: 'a.db', vault: '/v', event: 'row_added' } } as MuseTriggerInfo
    expect('where' in triggerToUpsert(noWhere) && triggerToUpsert(noWhere).where !== undefined).toBe(false)
  })

  it('F1 多列监听:triggerToUpsert 原样带回 column_ids(启停开关整量 upsert,漏发即退化成只盯首列);单列不带键', () => {
    const multi = { ...full, cond: { type: 'db_changed', path: 'a.db', vault: '/v', event: 'cell_changed', columnId: 'cust', columnIds: ['cust', 'st'], equals: '已确认' } } as MuseTriggerInfo
    const u = triggerToUpsert(multi)
    expect(u.column_id).toBe('cust')
    expect(u.column_ids).toEqual(['cust', 'st'])
    expect(u.equals).toBe('已确认')
    // 单列老规则:没有 column_ids 键(发 [] / 多余键都可能让引擎按 JSON 比对认为 cond 变了)
    const one = { ...full, cond: { type: 'db_changed', path: 'a.db', vault: '/v', event: 'cell_changed', columnId: 'c1' } } as MuseTriggerInfo
    expect(triggerToUpsert(one).column_ids).toBeUndefined()
    expect(triggerToUpsert(full).column_ids).toBeUndefined() // row_added
    // 多列规则不能被锁成只读(columnIds 在已知集里)
    expect(hasUnsupportedParts(multi)).toBe(false)
    // 负对照(实跑过):triggerToUpsert 删掉 column_ids 那行 → u.column_ids 得 undefined → 红
  })

  it('F1 watchedColumnIds:columnIds ∪ columnId 去重保序;非 db_changed 给空', () => {
    expect(watchedColumnIds({ type: 'db_changed', path: 'a.db', vault: '/v', event: 'cell_changed', columnId: 'c1' })).toEqual(['c1'])
    expect(watchedColumnIds({ type: 'db_changed', path: 'a.db', vault: '/v', event: 'cell_changed', columnId: 'cust', columnIds: ['cust', 'st'] })).toEqual(['cust', 'st'])
    expect(watchedColumnIds({ type: 'db_changed', path: 'a.db', vault: '/v', event: 'cell_changed', columnId: 'zz', columnIds: ['cust', 'st'] })).toEqual(['cust', 'st', 'zz'])
    expect(watchedColumnIds({ type: 'db_changed', path: 'a.db', vault: '/v', event: 'cell_changed', columnIds: [' st ', ''] })).toEqual(['st'])
    expect(watchedColumnIds({ type: 'db_changed', path: 'a.db', vault: '/v', event: 'row_added' })).toEqual([])
    expect(watchedColumnIds({ type: 'manual' })).toEqual([])
    expect(watchedColumnIds(undefined)).toEqual([])
  })

  it('冷却三处口径:初值 0 显示 "0";payload 0 放行;timer/manual 不送;非法不送', () => {
    expect(initialCooldown({ cooldownHours: 0 })).toBe('0')
    expect(initialCooldown(undefined)).toBe('24')
    // 新建规则按触发类型给默认:db_changed 起 0(与引擎纯动作链默认一致),别的仍 24;编辑态不看 kind
    expect(initialCooldown(undefined, 'db_changed')).toBe('0')
    expect(initialCooldown(null, 'timer')).toBe('24')
    expect(initialCooldown({ cooldownHours: 24 }, 'db_changed')).toBe('24')
    expect(cooldownPayload('db_changed', '0')).toBe(0)
    expect(cooldownPayload('db_changed', '2.5')).toBe(2.5)
    expect(cooldownPayload('timer', '3')).toBeUndefined()
    expect(cooldownPayload('manual', '0')).toBeUndefined()
    expect(cooldownPayload('event_seen', '')).toBeUndefined()
    expect(cooldownPayload('event_seen', '-1')).toBeUndefined()
  })

  it('hasUnsupportedParts:认识的字段全放行;未知动作字段 / 未知 cond 字段 / 未知 cond 类型 → 只读兜底', () => {
    expect(hasUnsupportedParts(full)).toBe(false)
    expect(hasUnsupportedParts(undefined)).toBe(false)
    expect(hasUnsupportedParts({ ...full, actions: [{ type: 'db_row_edit', path: 'a.db', cells: {}, rowId: undefined } as never] })).toBe(false) // undefined 值不算
    expect(hasUnsupportedParts({ ...full, actions: [{ type: 'db_row_edit', path: 'a.db', cells: {}, upsert: true } as never] })).toBe(true)
    expect(hasUnsupportedParts({ ...full, actions: [{ type: 'webhook', url: 'x' } as never] })).toBe(true)
    expect(hasUnsupportedParts({ ...full, cond: { ...full.cond, debounce: 3 } as never })).toBe(true)
    expect(hasUnsupportedParts({ ...full, cond: { type: 'cron', expr: '* * * * *' } as never })).toBe(true)
    // 现存老规则的 vault/columnId/equals 都在已知集里,不能被锁成只读
    expect(hasUnsupportedParts({ ...full, cond: { type: 'db_changed', path: 'a.db', vault: '/v', event: 'cell_changed', columnId: 'c1', equals: 'x' } })).toBe(false)
  })

  // 文案桩:key + 变量,便于断言具体插了什么
  const t = (k: string, v?: Record<string, string>): string => (v ? `${k}${JSON.stringify(v)}` : k)

  it('condText:db_changed 带 where 条数尾缀与 cell_changed 的等值;没 where 不带尾缀', () => {
    expect(condText(t, full.cond)).toBe('automation.cond.dbRow{"path":"电脑销售ERP/出库记录.db"} · automation.cond.dbWhereN{"n":"2"}')
    expect(condText(t, { type: 'db_changed', path: 'a.db', vault: '/v', event: 'cell_changed', columnId: 'c', equals: '已确认' }))
      .toBe('automation.cond.dbCell{"path":"a.db"} = 已确认')
    expect(condText(t, { type: 'db_changed', path: 'a.db', vault: '/v', event: 'row_added', where: [] })).toBe('automation.cond.dbRow{"path":"a.db"}')
    expect(condText(t, { type: 'cron' } as never)).toBe('cron') // 未知类型防御回落不破
  })

  it('whereText:四种 op 逐条成文,∧ 拼接;空给空串', () => {
    expect(whereText(t, [{ column: '配件', op: 'notempty' }, { column: '状态', op: 'eq', value: '未确认' }, { column: 'x', op: 'ne', value: '1' }, { column: 'y', op: 'empty' }]))
      .toBe('配件 automation.builder.dbWhereOpNotEmpty ∧ 状态 = 未确认 ∧ x ≠ 1 ∧ y automation.builder.dbWhereOpEmpty')
    expect(whereText(t, undefined)).toBe('')
    expect(whereText(t, [])).toBe('')
  })

  it('actionsText:db_row_edit 带靶行标记(→关联列 / →匹配列),db_row_add 带 skipIfEmpty 标记', () => {
    expect(actionsText(t, [], full)).toBe(
      '✎ 电脑销售ERP/库存表.db →配件 → ✎ 电脑销售ERP/出库记录.db →订单总表 → ✎ x.db → ＋ 电脑销售ERP/出库记录.db (?配件) → automation.step.notify → automation.step.notify',
    )
  })
})

describe('触发源目录与「只在」', () => {
  const t = (k: string, v?: Record<string, string>): string => (v ? `${k}:${Object.values(v).join()}` : k)
  const src = (id: string, group: TriggerSourceInfo['group']): TriggerSourceInfo =>
    ({ id, group, name: { zh: id, en: id }, params: [], eventSource: 'poll', available: true } as unknown as TriggerSourceInfo)

  it('老引擎没有目录 → 老的五项,不是空菜单', () => {
    const items = triggerMenu([]).flatMap((g) => g.items.map((i) => i.id))
    expect(items).toEqual(['timer', 'manual', 'db_changed', 'event_seen', 'file_chars_gte'])
  })

  it('at / every / daily_at 合成一个「定时」;插件并进外部;空组不出', () => {
    const menu = triggerMenu([src('at', 'time'), src('every', 'time'), src('daily_at', 'time'), src('plugin:x:y', 'plugin')])
    expect(menu.map((g) => g.group)).toEqual(['time', 'external'])
    expect(menu[0].items.map((i) => i.id)).toEqual(['timer'])
    expect(menu[1].items[0]).toMatchObject({ id: 'plugin:x:y', kind: 'param' })
  })

  it('「只在」往返;全空发 null(显式清空),小时只填一头不合法', () => {
    const d = onlyDraftFrom({ only: { hours: { start: 9, end: 18 }, weekdays: WEEKDAYS }, maxPerDay: 2 } as MuseTriggerInfo)
    expect(onlyToUpsert(d)).toEqual({ only: { hours: { start: 9, end: 18 }, weekdays: WEEKDAYS }, max_per_day: 2 })
    expect(onlyToUpsert(onlyDraftFrom(undefined))).toEqual({ only: null, max_per_day: null })
    expect(onlyDraftValid({ ...d, end: '' })).toBe(false)
    expect(onlyDraftValid({ ...d, maxPerDay: '0' })).toBe(false)
  })

  it('规则说明:工作日、时段、每天几次', () => {
    expect(onlyText(t, { only: { hours: { start: 9, end: 18 }, weekdays: WEEKDAYS }, maxPerDay: 2, cooldownHours: 0 })).toContain('automation.only.workdays')
    expect(onlyText(t, { only: { hours: { start: 9, end: 18 }, weekdays: WEEKDAYS }, maxPerDay: 2, cooldownHours: 0 })).toContain('09:00–18:00')
  })

  it('下次心跳:睡着看 sleepUntil,没跑过周期说不上来,过点了就是现在', () => {
    expect(nextHeartbeatAt({ sleepUntil: 500, lastCycleAt: 0, heartbeatMinutes: 15 }, 100)).toBe(500)
    expect(nextHeartbeatAt({ lastCycleAt: null, heartbeatMinutes: 15 }, 100)).toBeNull()
    expect(nextHeartbeatAt({ lastCycleAt: 100, heartbeatMinutes: 1 }, 1_000_000)).toBe(1_000_000)
  })

  it('暂停原因按 code 取文案,不认识的原样显示', () => {
    expect(noticeText(t, 'trigger:computer_history_off')).toBe('automation.notice.computerOff')
    expect(noticeText(t, 'trigger:source_missing')).toBe('automation.notice.sourceMissing')
    expect(noticeText(t, 'something else')).toBe('something else')
  })
})


describe('editing a finished one-time rule', () => {
  it.each([
    ['Asia/Kathmandu', '2026-12-31T18:10:00Z', '2027-01-01T00:00'],
    ['America/Los_Angeles', '2026-12-31T01:00:00Z', '2026-12-30T18:00'],
    ['Europe/London', '2026-03-29T00:30:00Z', '2026-03-29T02:00'],
    ['Europe/London', '2026-10-24T23:30:00Z', '2026-10-25T02:00'],
    ['Invalid/Zone', '2026-12-31T01:00:00Z', ''],
  ])('advances to the next unique full hour in %s at %s', (timeZone, now, expected) => {
    const cond = { type: 'at' as const, datetime: '2025-01-01 07:15', timeZone }
    expect(initialTimerDatetime(cond, true, Date.parse(now))).toBe(expected)
    expect(initialTimerDatetime(cond, false, Date.parse(now))).toBe('2025-01-01T07:15')
    expect(triggerToUpsert({ ...full, cond })).toMatchObject({ time_zone: timeZone })
  })
})

describe('upsertToDraft:插件模板的草稿(upsert 形状)进画布', () => {
  // 往返:规则 → upsert → 草稿 → upsert 一字不差(要过目的模板草稿存下时内容和模板一样,不被记成「改过」)
  const cases: MuseTriggerInfo[] = [
    full,
    { ...full, id: 'w-1', cond: { type: 'db_changed', path: 'a.db', vault: '/v', event: 'cell_changed', columnId: 'c1', columnIds: ['c1', 'c2'], equals: '已发货' } },
    { ...full, id: 'w-2', cond: { type: 'daily_at', time: '18:00', timeZone: 'Asia/Shanghai' }, cooldownHours: 24, actions: [{ type: 'agent_run', agentSlug: 'helper', prompt: 'Sum up the orders.' }] },
    { ...full, id: 'w-3', cond: { type: 'every', interval: '2h' }, only: { hours: { start: 9, end: 18 }, weekdays: [1, 2] }, maxPerDay: 3 },
    { ...full, id: 'w-4', cond: { type: 'plugin:demo-shop.order', params: { status: 'new' } } as MuseTriggerInfo['cond'] },
    { ...full, id: 'w-5', cond: { type: 'event_seen', match: 'note.edit' }, actions: undefined, agentSlug: 'researcher', prompt: 'p' },
  ]
  for (const c of cases) {
    it(`${c.id} ${c.cond.type}`, () => {
      expect(triggerToUpsert(upsertToDraft(triggerToUpsert(c)))).toEqual(triggerToUpsert(c))
    })
  }
  it('模板没写冷却:留空,构建器按触发类型取缺省', () => {
    const d = upsertToDraft({ desc: 'x', cond_type: 'daily_at', time: '08:00', actions: [{ type: 'notify', title: 't' }] })
    expect(d.cooldownHours).toBeUndefined()
    expect(initialCooldown(d, 'timer')).toBe('24')
    expect(d).toMatchObject({ id: '', enabled: false, cond: { type: 'daily_at', time: '08:00' } })
  })
})
