/**
 * 商店里的「自动化」条目(第 3 步,12-19):详情主区的只读流程(当 / 就 / 然后,提示词全文不折叠)、侧栏三行事实、
 * 插件详情的「包含的自动化」一节,以及列表 / 详情要的本机状态(哪些条目已添加)。
 * 这里只展示服务端给的模板摘要;添加经 views/automation/marketAutomation(本机引擎只读草稿 → 构建器,保存才落盘)。
 */
import React, { useCallback, useEffect, useState } from 'react'
import { Bot, Clock, Inbox } from 'lucide-react'
import { registerMessages, useI18n } from '../i18n'
import { listMarketRules } from '../services/backendService'
import type { MarketAutomationFacts, MarketIncludedAutomation } from '../types'
import { localText, marketAutomationAvailable } from '../views/automation/marketAutomation'
import { localEngine } from '../views/automation/pluginTemplates'
import './MarketAutomation.css'

registerMessages({
  'market.kind.automation': { zh: '自动化', en: 'Automation' },
  'market.tab.automations': { zh: '自动化', en: 'Automations' },
  'market.auto.add': { zh: '添加', en: 'Add' },
  'market.auto.added': { zh: '已添加', en: 'Added' },
  'market.auto.addToAutomations': { zh: '添加到自动化', en: 'Add to Automations' },
  'market.auto.needsComputer': { zh: '需要一台装了 Forsion 的电脑', en: 'Needs a computer with Forsion installed' },
  'market.auto.needs': { zh: '需要 {name}', en: 'Needs {name}' },
  'market.auto.flow': { zh: '流程', en: 'Flow' },
  'market.auto.when': { zh: '当', en: 'When' },
  'market.auto.do': { zh: '就', en: 'Do' },
  'market.auto.then': { zh: '然后', en: 'Then' },
  'market.auto.prompt': { zh: '提示词', en: 'Prompt' },
  'market.auto.message': { zh: '正文', en: 'Message' },
  'market.auto.toInbox': { zh: '发到收件箱', en: 'Send to the inbox' },
  'market.auto.toSolo': { zh: '发到和它的单独对话', en: 'Send to its own chat' },
  'market.auto.args': { zh: '参数', en: 'Arguments' },
  'market.auto.table': { zh: '表', en: 'Table' },
  'market.auto.cells': { zh: '写入', en: 'Writes' },
  'market.auto.which': { zh: '改哪些行', en: 'Which rows' },
  'market.auto.whichMatch': { zh: '「{column}」等于 {value} 的行', en: 'Rows where “{column}” is {value}' },
  'market.auto.whichTrigger': { zh: '触发的那一行', en: 'The row that triggered it' },
  'market.auto.conditions': { zh: '条件', en: 'Conditions' },
  'market.auto.file': { zh: '文件', en: 'File' },
  'market.auto.action.send_message_to': { zh: '让「{agent}」发一条消息', en: 'Have “{agent}” send a message' },
  'market.auto.action.remind': { zh: '提醒「{title}」', en: 'Remind “{title}”' },
  'market.auto.trigger.daily_at': { zh: '每天 {time}', en: 'Every day at {time}' },
  'market.auto.trigger.every': { zh: '每隔 {interval}', en: 'Every {interval}' },
  'market.auto.trigger.at': { zh: '{datetime} 那一刻', en: 'At {datetime}' },
  'market.auto.trigger.manual': { zh: '手动运行时', en: 'When you run it' },
  'market.auto.trigger.event_seen': { zh: '看到「{match}」时', en: 'When “{match}” shows up' },
  'market.auto.trigger.file_chars_gte': { zh: '文件写到一定字数时', en: 'When a file reaches a length' },
  'market.auto.trigger.db_changed': { zh: '多维表有变化时', en: 'When a database changes' },
  'market.auto.trigger.plugin': { zh: '插件的触发条件满足时', en: 'When a plugin trigger fires' },
  'market.auto.trigger.other': { zh: '条件满足时', en: 'When the condition is met' },
  'market.auto.action.agent_run': { zh: '让「{agent}」运行', en: 'Run “{agent}”' },
  'market.auto.action.send_message': { zh: '发一条消息', en: 'Send a message' },
  'market.auto.action.notify': { zh: '发通知「{title}」', en: 'Send the notification “{title}”' },
  'market.auto.action.tool_call': { zh: '调用插件工具 {tool}', en: 'Call the plugin tool {tool}' },
  'market.auto.action.db_row_add': { zh: '往多维表加一行', en: 'Add a database row' },
  'market.auto.action.db_row_edit': { zh: '改多维表里的行', en: 'Edit database rows' },
  'market.auto.action.other': { zh: '执行「{type}」', en: 'Run “{type}”' },
  'market.auto.does': { zh: '会做', en: 'Does' },
  'market.auto.requires': { zh: '需要', en: 'Needs' },
  'market.auto.toFill': { zh: '添加时要填', en: 'You fill in' },
  'market.auto.does.agent_run': { zh: '运行 Agent', en: 'Runs an agent' },
  'market.auto.does.send_message': { zh: '发消息', en: 'Sends messages' },
  'market.auto.does.notify': { zh: '发通知', en: 'Sends notifications' },
  'market.auto.does.tool_call': { zh: '调用插件工具', en: 'Calls plugin tools' },
  'market.auto.does.db': { zh: '改多维表', en: 'Edits databases' },
  'market.auto.unattended': { zh: '无人值守', en: 'Unattended' },
  'market.auto.anAgent': { zh: '一个 Agent', en: 'An agent' },
  'market.auto.nothing': { zh: '无', en: 'Nothing' },
  'market.auto.fillN': { zh: '{n} 项 · {names}', en: '{n} · {names}' },
  'market.auto.included': { zh: '包含的自动化', en: 'Included automations' },
  'market.auto.includedN': { zh: '{n} 条自动化', en: '{n} automations' },
  'market.auto.includes': { zh: '包含', en: 'Includes' },
  'market.auto.offByDefault': { zh: '装上后默认关闭', en: 'Off after install' },
  'market.auto.missingPlugin': { zh: '商店里找不到「{name}」，先装上它再添加。', en: 'Couldn’t find “{name}” in the store. Install it first, then add this.' },
  'market.auto.opened': { zh: '已在自动化里打开，填完保存就生效。', en: 'Opened in Automations. Fill it in and save to turn it on.' },
  'market.auto.openedUncounted': { zh: '已在自动化里打开，填完保存就生效。下载数未记上。', en: 'Opened in Automations. Fill it in and save to turn it on. The download wasn’t counted.' },
  'market.auto.outdated': { zh: '请先升级 Forsion 再添加这个自动化。', en: 'Update Forsion to add this automation.' },
  'market.auto.countFailed': { zh: '商店没让添加（{code}），这次没开草稿。', en: 'The Store didn’t allow adding this ({code}). No draft was opened.' },
  'market.auto.statusUnknown': { zh: '暂时查不到状态', en: 'Can’t check status' },
  'market.auto.installFirst': { zh: '先装上并开着这些插件，再添加：', en: 'Install and turn on these plugins first:' },
  'market.auto.depOff': { zh: '已装上，但没开着或要重启', en: 'Installed, but off or needs a restart' },
  'market.auto.needsReview': { zh: '添加后要你过目：它会运行 Agent、发消息或调用插件工具', en: 'Needs your review: it runs an agent, sends messages or calls plugin tools' },
  'market.auto.serverTooOld': { zh: '服务器还不支持自动化', en: 'The server doesn’t support automations yet' },
})

type T = (key: string, vars?: Record<string, string | number>) => string
const PARAM_REF = /\{\{param\.([^{}]*)\}\}/g

/** 文本里的参数位换成「‹参数名›」(给人看,不代入)。 */
function showSlots(text: string, facts: MarketAutomationFacts): string {
  return text.replace(PARAM_REF, (m, k: string) => {
    const p = facts.params?.find((x) => x.key === k)
    return p ? `‹${localText(p.name, p.key)}›` : m
  })
}
const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '')
const ruleOf = (facts: MarketAutomationFacts): Record<string, unknown> => {
  const r = facts.template?.rule
  return r && typeof r === 'object' && !Array.isArray(r) ? r as Record<string, unknown> : {}
}
/** 每一步:服务端给了审核摘要 steps 就以它为准,老服务端才从模板 rule.actions 读。 */
const actionsOf = (facts: MarketAutomationFacts): Array<Record<string, unknown>> => {
  const a = Array.isArray(facts.steps) ? facts.steps : ruleOf(facts).actions
  return Array.isArray(a) ? a.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : []
}

/** 触发条件:服务端的 when 为准(type / time / interval / path / match / params),它不带的(一次性日期、equals / where)从模板补。 */
function condOf(facts: MarketAutomationFacts): Record<string, unknown> {
  const rule = ruleOf(facts)
  const w = facts.when
  if (!w || typeof w.type !== 'string') return rule
  return { cond_type: w.type, time: w.time, interval: w.interval, match: w.match, path: w.path, params: w.params, datetime: rule.datetime, equals: rule.equals, where: rule.where }
}

function triggerText(t: T, facts: MarketAutomationFacts): string {
  const r = condOf(facts)
  const type = str(r.cond_type) || facts.trigger
  const s = (v: unknown): string => showSlots(str(v), facts)
  if (type === 'daily_at') return t('market.auto.trigger.daily_at', { time: s(r.time) })
  if (type === 'every') return t('market.auto.trigger.every', { interval: s(r.interval) })
  if (type === 'at') return t('market.auto.trigger.at', { datetime: s(r.datetime) })
  if (type === 'event_seen') return t('market.auto.trigger.event_seen', { match: s(r.match) })
  if (type === 'manual' || type === 'file_chars_gte' || type === 'db_changed') return t(`market.auto.trigger.${type}`)
  if (type.startsWith('plugin:')) return t('market.auto.trigger.plugin')
  return t('market.auto.trigger.other')
}

function actionHead(t: T, a: Record<string, unknown>, facts: MarketAutomationFacts): string {
  const type = str(a.type)
  const s = (v: unknown): string => showSlots(str(v), facts)
  if (type === 'agent_run') return t('market.auto.action.agent_run', { agent: s(a.agentSlug) || 'Agent' })
  if (type === 'send_message') return t('market.auto.action.send_message')
  if (type === 'send_message' && str(a.agentSlug)) return t('market.auto.action.send_message_to', { agent: s(a.agentSlug) })
  if (type === 'notify') return t('market.auto.action.notify', { title: s(a.title) })
  if (type === 'remind') return t('market.auto.action.remind', { title: s(a.title) })
  if (type === 'tool_call') return t('market.auto.action.tool_call', { tool: s(a.tool) })
  if (type === 'db_row_add' || type === 'db_row_edit') return t(`market.auto.action.${type}`)
  return t('market.auto.action.other', { type })
}

/** 详情主区的只读流程:当(含表 / 文件和条件)→ 每一步照实画(提示词 / 正文全文、送达方式、工具名和参数、表和写入内容)→ 最后一步真送到收件箱才有「然后 · 发到收件箱」。 */
export function AutomationFlow({ facts }: { facts: MarketAutomationFacts }) {
  const { t } = useI18n()
  const actions = actionsOf(facts)
  const rule = condOf(facts)
  const s = (v: unknown): string => showSlots(str(v), facts)
  const shown = (v: unknown): string => (typeof v === 'string' ? s(v) : showSlots(JSON.stringify(v, null, 2) ?? '', facts))
  const node = (key: string, icon: React.ReactNode, tag: string, head: string, body?: React.ReactNode) => (
    <div className="mk-auto-node" key={key} data-market-flow-node={key}>
      <div className="mk-auto-node-head"><span className="mk-auto-ic">{icon}</span><span className="mk-auto-tag">{tag}</span><span>{head}</span></div>
      {body}
    </div>
  )
  const block = (label: string, text: string, attr: string): React.ReactNode => (text ? <React.Fragment key={attr}>
    <div className="mk-auto-label">{label}</div>
    <div className="mk-auto-prompt" data-market-flow-part={attr}>{text}</div>
  </React.Fragment> : null)
  const pairs = (o: unknown): string => (o && typeof o === 'object' && !Array.isArray(o)
    ? Object.entries(o as Record<string, unknown>).map(([k, v]) => `${k}: ${typeof v === 'string' ? s(v) : shown(v)}`).join('\n') : '')
  const whereText = (): string => {
    const lines: string[] = []
    if (rule.equals !== undefined) lines.push(`= ${shown(rule.equals)}`)
    if (Array.isArray(rule.where)) for (const w of rule.where as Array<Record<string, unknown>>) lines.push(`${str(w.column)} ${str(w.op) || '='}${w.value === undefined ? '' : ` ${shown(w.value)}`}`)
    return lines.join('\n')
  }
  const whenBody = (): React.ReactNode => {
    const type = str(rule.cond_type)
    if (type === 'db_changed') return <>{block(t('market.auto.table'), s(rule.path), 'cond-path')}{block(t('market.auto.conditions'), whereText(), 'cond-where')}</>
    if (type === 'file_chars_gte') return block(t('market.auto.file'), s(rule.path), 'cond-path')
    if (type.startsWith('plugin:') && rule.params && typeof rule.params === 'object') return block(t('market.auto.args'), pairs(rule.params), 'cond-params')
    return undefined
  }
  // 「然后 · 发到收件箱」只在最后一步真的送进收件箱时画(send_message 选了收件箱);Agent 运行的结果留在它的会话里,不画
  const last = actions[actions.length - 1]
  const toInbox = !!last && last.type === 'send_message' && str(last.delivery) === 'inbox'
  const bodyOf = (a: Record<string, unknown>, isLast: boolean): React.ReactNode => {
    const type = str(a.type)
    if (type === 'agent_run') return block(t('market.auto.prompt'), s(a.prompt), 'prompt')
    if (type === 'send_message') return <>
      {block(t(str(a.source) === 'agent' ? 'market.auto.prompt' : 'market.auto.message'), s(str(a.source) === 'agent' ? a.prompt : a.body), 'prompt')}
      {!(isLast && toInbox) && <div className="mk-auto-label" data-market-flow-delivery={str(a.delivery)}>{t(str(a.delivery) === 'solo' ? 'market.auto.toSolo' : 'market.auto.toInbox')}</div>}
    </>
    if (type === 'notify' || type === 'remind') return block(t('market.auto.message'), s(a.body), 'prompt')
    if (type === 'tool_call') return block(t('market.auto.args'), shown(a.args ?? {}), 'args')
    if (type === 'db_row_add' || type === 'db_row_edit') {
      const m = a.match as { column?: unknown; value?: unknown } | undefined
      const which = type === 'db_row_edit'
        ? (m ? t('market.auto.whichMatch', { column: str(m.column), value: s(m.value) }) : str(a.rowFrom) || str(a.rowId) || t('market.auto.whichTrigger'))
        : ''
      return <>{block(t('market.auto.table'), s(a.path), 'path')}{which && block(t('market.auto.which'), which, 'which')}{block(t('market.auto.cells'), pairs(a.cells), 'cells')}</>
    }
    return undefined
  }
  return (
    <div className="mk-auto-flow" data-market-flow>
      {facts.needsReview && <div className="mk-auto-label" data-market-needs-review>{t('market.auto.needsReview')}</div>}
      {node('when', <Clock size={15} />, t('market.auto.when'), triggerText(t, facts), whenBody())}
      {actions.map((a, i) => node(`do-${i}`, <Bot size={15} />, t(i ? 'market.auto.then' : 'market.auto.do'), actionHead(t, a, facts), bodyOf(a, i === actions.length - 1)))}
      {toInbox && node('then', <Inbox size={15} />, t('market.auto.then'), t('market.auto.toInbox'))}
    </div>
  )
}

/** 侧栏三行事实:会做 / 需要 / 添加时要填(放在事实栏最前)。 */
export function automationFactRows(t: T, facts: MarketAutomationFacts): Array<[string, string, string]> {
  const does = [...new Set((facts.does ?? []).map((d) => (d === 'db_row_add' || d === 'db_row_edit' ? 'db' : d)))]
    .map((d) => (['agent_run', 'send_message', 'notify', 'tool_call', 'db'].includes(d) ? t(`market.auto.does.${d}`) : d))
  if (facts.trigger !== 'manual' && does.length) does.push(t('market.auto.unattended'))
  const needs = (facts.requiresPlugins ?? []).map((p) => localText(p.name, p.id))
  if ((facts.params ?? []).some((p) => p.type === 'agent') || (facts.does ?? []).includes('agent_run')) needs.push(t('market.auto.anAgent'))
  const fill = (facts.params ?? []).filter((p) => p.default === undefined).map((p) => localText(p.name, p.key))
  return [
    ['does', t('market.auto.does'), does.join(' · ') || t('market.auto.nothing')],
    ['needs', t('market.auto.requires'), needs.join(t('common.listSep')) || t('market.auto.nothing')],
    ['fill', t('market.auto.toFill'), fill.length ? t('market.auto.fillN', { n: fill.length, names: fill.join(t('common.listSep')) }) : t('market.auto.nothing')],
  ]
}

/** 插件详情概览下的「包含的自动化」:名称 + 说明;节标题旁一次「装上后默认关闭」。 */
export function IncludedAutomations({ list }: { list: MarketIncludedAutomation[] }) {
  const { t } = useI18n()
  return (
    <section className="mk-auto-included" data-market-included-automations={list.length}>
      <h3 className="mk-detail-section-title">{t('market.auto.included')}<span className="mk-auto-note">{t('market.auto.offByDefault')}</span></h3>
      <ul>
        {list.map((a) => <li key={a.key} data-market-included-automation={a.key}>
          <strong>{localText(a.name, a.key)}</strong>
          {!!localText(a.description) && <span>{localText(a.description)}</span>}
        </li>)}
      </ul>
    </section>
  )
}
export const shownIncluded = (list: MarketIncludedAutomation[] | undefined): MarketIncludedAutomation[] => (list ?? []).filter((a) => a && typeof a.key === 'string' && a.valid !== false)

/** 本机已有的商店规则:条目 id → 规则 id。没有本机引擎(手机)= 空;读失败 = unknown(不当没添加,按钮显示「暂时查不到状态」、不新建)。只走严格只读列表,不调会搬走坏文件的宽松读。 */
export function useMarketAutomationRules(): { rules: Record<string, string> | null; unknown: boolean; reload: () => void } {
  const [rules, setRules] = useState<Record<string, string> | null>(null)
  const [unknown, setUnknown] = useState(false)
  const reload = useCallback(() => {
    if (!marketAutomationAvailable()) { setRules({}); setUnknown(false); return }
    void localEngine().then(listMarketRules).then((list) => {
      const map: Record<string, string> = {}
      for (const x of list) if (x && typeof x.itemId === 'string' && typeof x.id === 'string') map[x.itemId] = x.id
      setRules(map); setUnknown(false)
    }).catch((e) => { console.warn('[market] automation rules unreadable', e); setRules(null); setUnknown(true) })
  }, [])
  useEffect(() => {
    reload()
    window.addEventListener('focus', reload)
    return () => window.removeEventListener('focus', reload)
  }, [reload])
  return { rules, unknown, reload }
}
