/**
 * 自动化详情「更多操作 › 发布到商店」(第 3 步,12-19;返修 12-19):向本机引擎要只读导出(去掉运行态和库,
 * 私密值 —— 路径、Agent、工具参数、表数据、收件人、一次性日期 —— 默认全换成参数位),弹窗里逐项列出要打包的全部内容:
 * 名称 / 说明(中英都要)、每一步的提示词和正文、工具参数 / 写入的格 / 匹配值的每个字符串叶子(都可改,含运行时占位符的标出来)、每个参数位(保留为参数可改名,或改回固定值、看得到原值,列出用在哪几处)、
 * 最终的 automation.json 全文。「保存为文件」先过一遍和商店同一套的模板校验,再走主进程的系统保存框;
 * 取消或没存成就留在弹窗里,只有真存成了才去商店投稿页。整个过程不改这条规则、不写引擎。
 */
import React, { useEffect, useMemo, useState } from 'react'
import { useI18n } from '../../i18n'
import { useApp } from '../../stores/appStore'
import { draftMarketAutomation, exportAutomation } from '../../services/backendService'
import { DialogFrame } from '../../amadeus/components/DialogFrame'
import type { AutomationExportResult } from '../../types'
import { localEngine } from './pluginTemplates'
import './messages'

type Tpl = AutomationExportResult['template']
type Pair = { zh: string; en: string }
type ParamEdit = { mode: 'param' | 'fixed'; key: string; name: Pair; fixed: string }
type TextField = { path: string; at: Array<string | number>; step: number; what: 'prompt' | 'body' | 'arg' | 'cell' | 'match'; name?: string; long: boolean }
const FILE_MAX = 32 * 1024
const NAME_MAX = 60
const DESC_MAX = 200
const PARAM_KEY_RE = /^[a-zA-Z][a-zA-Z0-9_]{0,31}$/
const SLOT_RE = /\{\{param\.([^{}]*)\}\}/g
/** 运行时才代入的占位符({{row.x}}、{{event.x}}…),不含参数位 */
const runtimeSlots = (s: string): string[] => [...new Set([...s.matchAll(/\{\{[^{}]*\}\}/g)].map((m) => m[0]).filter((x) => !x.startsWith('{{param.')))]
const trimPair = (p: Pair): Pair => ({ zh: p.zh.trim(), en: p.en.trim() })
const bytes = (s: string): number => new TextEncoder().encode(s).length
/** 文件名里不许的字符换成「-」,太长截断。 */
const fileBase = (name: string): string => (name.replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 60) || 'automation')

/** 深拷贝时把每个字符串叶子过一遍 fn。 */
function mapStrings(v: unknown, fn: (s: string) => string): unknown {
  if (typeof v === 'string') return fn(v)
  if (Array.isArray(v)) return v.map((x) => mapStrings(x, fn))
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, mapStrings(x, fn)]))
  return v
}
/** 参数位 key 出现在模板规则的哪几处(模板 rule 里的路径,如 actions[0].prompt)。 */
function usagesOf(rule: unknown, key: string, at = '', out: string[] = []): string[] {
  if (typeof rule === 'string') { if ([...rule.matchAll(SLOT_RE)].some((m) => m[1] === key)) out.push(at) }
  else if (Array.isArray(rule)) rule.forEach((x, i) => usagesOf(x, key, `${at}[${i}]`, out))
  else if (rule && typeof rule === 'object') for (const [k, x] of Object.entries(rule)) usagesOf(x, key, at ? `${at}.${k}` : k, out)
  return out
}
/** 步骤里能改的文字:Agent 运行的提示词、发消息的正文 / 提示词、提醒 / 通知的正文,以及工具参数、写入的格、匹配值的每个字符串叶子。 */
function textFields(rule: Record<string, unknown>): TextField[] {
  const actions = Array.isArray(rule.actions) ? rule.actions as Array<Record<string, unknown>> : []
  const out: TextField[] = []
  const long = (i: number, f: string, what: 'prompt' | 'body') => out.push({ path: `actions.${i}.${f}`, at: ['actions', i, f], step: i + 1, what, long: true })
  const leaves = (node: unknown, at: Array<string | number>, step: number, what: 'arg' | 'cell' | 'match', name: string): void => {
    if (typeof node === 'string') out.push({ path: at.join('.'), at, step, what, name, long: node.includes('\n') })
    else if (Array.isArray(node)) node.forEach((x, j) => leaves(x, [...at, j], step, what, `${name}[${j}]`))
    else if (node && typeof node === 'object') for (const [k, x] of Object.entries(node)) leaves(x, [...at, k], step, what, name ? `${name}.${k}` : k)
  }
  actions.forEach((a, i) => {
    if (!a || typeof a !== 'object') return
    if (a.type === 'agent_run' && typeof a.prompt === 'string') long(i, 'prompt', 'prompt')
    if (a.type === 'send_message' && typeof a.prompt === 'string') long(i, 'prompt', 'prompt')
    if (a.type === 'send_message' && typeof a.body === 'string') long(i, 'body', 'body')
    if ((a.type === 'remind' || a.type === 'notify') && typeof a.body === 'string') long(i, 'body', 'body')
    if (a.type === 'tool_call') leaves(a.args, ['actions', i, 'args'], i + 1, 'arg', '')
    if (a.type === 'db_row_add' || a.type === 'db_row_edit') {
      leaves(a.cells, ['actions', i, 'cells'], i + 1, 'cell', '')
      const m = a.match as { value?: unknown } | undefined
      if (m && typeof m.value === 'string') leaves(m.value, ['actions', i, 'match', 'value'], i + 1, 'match', String((a.match as { column?: unknown }).column ?? ''))
    }
  })
  return out
}
const getAt = (rule: unknown, at: Array<string | number>): string => {
  const v = at.reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string | number, unknown>)[k] : undefined), rule)
  return typeof v === 'string' ? v : ''
}
const setAt = (node: unknown, at: Array<string | number>, value: string): any => {
  if (!at.length) return value
  const [k, ...rest] = at
  if (Array.isArray(node)) return node.map((x, j) => (j === k ? setAt(x, rest, value) : x))
  const o = (node && typeof node === 'object' ? node : {}) as Record<string, unknown>
  return { ...o, [k]: setAt(o[k as string], rest, value) }
}

/** 按当前编辑拼出要写进包里的 automation.json:参数位一次代换(保留的换成新键、改回的换成固定值),说明两种语言都写才带。 */
export function publishedTemplate(tpl: Tpl, name: Pair, desc: Pair, rule: Record<string, unknown>, edits: Record<string, ParamEdit>): Tpl {
  const swap = (s: string): string => s.replace(SLOT_RE, (m, k: string) => {
    const e = edits[k]
    if (!e) return m
    return e.mode === 'fixed' ? e.fixed : `{{param.${e.key.trim()}}}`
  })
  const out: Tpl = { ...tpl, name: trimPair(name), rule: mapStrings(rule, swap) as Record<string, unknown> }
  if (desc.zh.trim() || desc.en.trim()) out.description = trimPair(desc)
  else delete out.description
  const params = (tpl.params ?? []).filter((p) => edits[p.key]?.mode !== 'fixed')
    .map((p) => ({ ...p, key: edits[p.key]?.key.trim() || p.key, name: trimPair(edits[p.key]?.name ?? p.name) }))
  if (params.length) out.params = params
  else delete out.params
  return out
}

export const PublishAutomationDialog: React.FC<{ tr: { id: string }; onClose: () => void }> = ({ tr, onClose }) => {
  const { t } = useI18n()
  const [data, setData] = useState<AutomationExportResult | null>(null)
  const [error, setError] = useState<{ code: string; reason: string } | null>(null)
  const [name, setName] = useState<Pair>({ zh: '', en: '' })
  const [desc, setDesc] = useState<Pair>({ zh: '', en: '' })
  const [rule, setRule] = useState<Record<string, unknown>>({})
  const [edits, setEdits] = useState<Record<string, ParamEdit>>({})
  const [readme, setReadme] = useState('')
  const [busy, setBusy] = useState(false)
  const [saveError, setSaveError] = useState('')

  useEffect(() => {
    let live = true
    void localEngine().then((target) => exportAutomation(target, tr.id)).then((r) => {
      if (!live) return
      if (!r?.ok || !r.template) throw new Error('export: bad response')
      setData(r)
      setName({ zh: r.template.name?.zh ?? '', en: r.template.name?.en ?? '' })
      setDesc({ zh: r.template.description?.zh ?? '', en: r.template.description?.en ?? '' })
      setRule(r.template.rule ?? {})
      setEdits(Object.fromEntries((r.template.params ?? []).map((p) => [p.key, {
        mode: 'param', key: p.key, name: { zh: p.name?.zh ?? '', en: p.name?.en ?? '' },
        fixed: r.replaced.find((x) => x.key === p.key)?.value ?? '',
      } satisfies ParamEdit])))
    }).catch((e) => {
      console.warn(`[automation] export ${tr.id} failed`, e)
      const body = (e as { body?: { error?: unknown; detail?: unknown } })?.body
      const code = typeof (e as { code?: unknown })?.code === 'string' ? (e as { code: string }).code : typeof body?.error === 'string' ? body.error : ''
      if (live) setError({ code, reason: String(body?.detail || (e as { detail?: unknown })?.detail || (e as Error)?.message || e) })
    })
    return () => { live = false }
  }, [tr.id])

  const tpl = useMemo(() => (data ? publishedTemplate(data.template, name, desc, rule, edits) : null), [data, name, desc, rule, edits])
  const json = useMemo(() => (tpl ? JSON.stringify(tpl, null, 2) : ''), [tpl])
  const texts = useMemo(() => textFields(data?.template.rule ?? {}), [data])
  const params = data?.template.params ?? []

  // 逐项的输入问题,写在各自输入框旁边
  const pairProblem = (p: Pair, max: number): string => (!p.zh.trim() || !p.en.trim() ? t('automation.market.err.bothLangs')
    : p.zh.trim().length > max || p.en.trim().length > max ? t('automation.market.err.tooLong', { n: max }) : '')
  const nameProblem = pairProblem(name, NAME_MAX)
  const descProblem = pairProblem(desc, DESC_MAX) || (/[\r\n]/.test(desc.zh + desc.en) ? t('automation.market.err.oneLine') : '')
  const keptKeys = params.filter((p) => edits[p.key]?.mode !== 'fixed').map((p) => edits[p.key]?.key.trim() ?? p.key)
  const paramProblem = (k: string): string => {
    const e = edits[k]
    if (!e) return ''
    if (e.mode === 'fixed') return e.fixed.trim() ? '' : t('automation.market.err.fixedEmpty')
    const key = e.key.trim()
    if (!PARAM_KEY_RE.test(key) || keptKeys.filter((x) => x === key).length > 1) return t('automation.market.err.paramKey')
    if (!usagesOf(rule, k).length) return t('automation.market.err.paramUnused')
    return pairProblem(e.name, NAME_MAX)
  }
  const maxParams = data?.maxParams ?? 8
  const countProblem = keptKeys.length > maxParams ? t('automation.market.err.tooManyParams', { n: keptKeys.length, max: maxParams }) : ''
  const size = bytes(json)
  const sizeProblem = size > FILE_MAX ? t('automation.market.err.size', { n: size, max: FILE_MAX }) : bytes(readme) > FILE_MAX ? t('automation.market.err.size', { n: bytes(readme), max: FILE_MAX }) : ''
  const textProblem = (f: TextField): string => (f.what !== 'prompt' && f.what !== 'body') || getAt(rule, f.at).trim() ? '' : t('automation.market.err.textEmpty')
  const ok = !!tpl && !nameProblem && !descProblem && !sizeProblem && !countProblem && params.every((p) => !paramProblem(p.key)) && texts.every((f) => !textProblem(f))
  const ready = ok && !busy

  const save = async (): Promise<void> => {
    if (!ready || !tpl) return
    setBusy(true)
    setSaveError('')
    try {
      // 和商店同一套模板校验(引擎的只读草稿接口):过不了就不打包
      const target = await localEngine()
      const check = await draftMarketAutomation(target, { template: tpl as unknown as Record<string, unknown>, source: { kind: 'market', itemId: 'export-check', version: '1.0.0' }, locale: 'en' })
        .catch((e: { body?: { detail?: unknown; error?: unknown } }) => ({ ok: false as const, error: String(e?.body?.detail || e?.body?.error || (e as Error)?.message || e) }))
      if (!check?.ok) { setSaveError(t('automation.market.err.invalid', { reason: String((check as { error?: unknown }).error ?? '') })); return }
      const j: any = await import('jszip'); const JSZip = typeof j.default === 'function' ? j.default : j // 要 new:取构造函数,不取命名空间
      const zip = new JSZip()
      zip.file('automation.json', json)
      if (readme.trim()) zip.file('README.md', readme.trim() + '\n')
      const buf: Uint8Array = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
      const file = `${fileBase(name.zh.trim() || name.en.trim())}.automation.zip`
      const saveZip = window.tangu?.saveAutomationZip
      if (!saveZip) { setSaveError(t('automation.market.err.saveFailed', { reason: 'unsupported' })); return }
      const r = await saveZip(file, buf)
      if (r?.canceled) return // 取消:留在弹窗里
      if (!r?.ok) { setSaveError(t('automation.market.err.saveFailed', { reason: r?.error || 'failed' })); return }
      useApp.getState().toast(t('automation.market.saved', { file: r.path?.split(/[\\/]/).pop() || file }))
      useApp.getState().openMarket(undefined, { tab: 'submit', nonce: Date.now() }) // nonce:商店已开着也换到投稿页
      onClose()
    } catch (e) {
      console.warn('[automation] publish zip failed', e)
      setSaveError(t('automation.market.err.saveFailed', { reason: String((e as Error)?.message || e) }))
    } finally { setBusy(false) }
  }

  const problem = (text: string, field: string) => (text ? <div className="auto-publish-problem" role="alert" data-publish-problem={field}>{text}</div> : null)
  const pairInputs = (label: string, v: Pair, set: (next: Pair) => void, field: string, max: number, err: string) => (
    <div data-publish-field={field}>
      <div className="auto-publish-row">
        <span className="auto-publish-label">{label}</span>
        <input className="dialog-input" aria-label={`${label} · ${t('automation.market.zh')}`} placeholder={t('automation.market.zh')} maxLength={max + 20} value={v.zh} onChange={(e) => set({ ...v, zh: e.target.value })} />
        <input className="dialog-input" aria-label={`${label} · ${t('automation.market.en')}`} placeholder={t('automation.market.en')} maxLength={max + 20} value={v.en} onChange={(e) => set({ ...v, en: e.target.value })} />
      </div>
      {problem(err, field)}
    </div>
  )
  const setEdit = (k: string, next: Partial<ParamEdit>): void => setEdits((m) => ({ ...m, [k]: { ...m[k], ...next } }))
  const errorText = error ? (error.code === 'legacy-rule' ? t('automation.market.err.legacy') : t('automation.market.exportFailed', { reason: error.reason })) : ''

  return (
    <div className="am-app tangu-lovable" style={{ display: 'contents' }} data-publish-dialog>
      <DialogFrame title={t('automation.market.publish')} panelClass="auto-publish-dialog" onClose={onClose}
        footer={
          <div className="dialog-actions">
            {saveError && <span className="auto-publish-problem" role="alert" data-publish-save-error>{saveError}</span>}
            <button className="dialog-btn" onClick={onClose}>{t('common.cancel')}</button>
            <button className="dialog-btn" data-primary data-publish-save disabled={!ready} onClick={() => void save()}>{t('automation.market.saveFile')}</button>
          </div>
        }>
        <div className="dialog-msg">{t('automation.market.publishHint')}</div>
        {error ? <div className="auto-hint auto-fact-warn" role="alert" data-publish-error={error.code || 'failed'}>{errorText}</div>
          : !data || !tpl ? <div className="auto-hint">{t('automation.market.loading')}</div>
          : <div className="auto-publish-body">
            {pairInputs(t('automation.market.name'), name, setName, 'name', NAME_MAX, nameProblem)}
            {pairInputs(t('automation.market.description'), desc, setDesc, 'description', DESC_MAX, descProblem)}
            {texts.length > 0 && <div className="auto-publish-section">{t('automation.market.texts')}</div>}
            {texts.map((f) => <label key={f.path} className="auto-publish-text" data-publish-text={f.path}>
              <span className="auto-publish-label">{f.name ? t('automation.market.stepLeaf', { n: f.step, what: t(`automation.market.what.${f.what}`), name: f.name }) : t('automation.market.stepText', { n: f.step, what: t(`automation.market.what.${f.what}`) })}</span>
              {f.long ? <textarea className="dialog-input auto-publish-readme" value={getAt(rule, f.at)} onChange={(e) => setRule((r) => setAt(r, f.at, e.target.value))} />
                : <input className="dialog-input" value={getAt(rule, f.at)} onChange={(e) => setRule((r) => setAt(r, f.at, e.target.value))} />}
              {runtimeSlots(getAt(rule, f.at)).length > 0 && <span className="auto-publish-was" data-publish-runtime={f.path}>{t('automation.market.runtimeSlots', { names: runtimeSlots(getAt(rule, f.at)).join(t('automation.market.listSep')) })}</span>}
              {problem(textProblem(f), f.path)}
            </label>)}
            <div className="auto-publish-section">{t('automation.market.params')}</div>
            {problem(countProblem, 'params')}
            {params.length === 0 ? <div className="auto-hint">{t('automation.market.noParams')}</div>
              : params.map((p) => {
                const e = edits[p.key] ?? { mode: 'param', key: p.key, name: { zh: '', en: '' }, fixed: '' }
                const was = (data.replaced ?? []).filter((x) => x.key === p.key)
                const used = usagesOf(rule, p.key)
                return <div key={p.key} className="auto-publish-param" data-publish-param={p.key} data-publish-mode={e.mode}>
                  <div className="auto-publish-modes" role="radiogroup">
                    <label><input type="radio" name={`mode-${p.key}`} checked={e.mode === 'param'} onChange={() => setEdit(p.key, { mode: 'param' })} data-publish-keep={p.key} />{t('automation.market.keepParam')}</label>
                    <label><input type="radio" name={`mode-${p.key}`} checked={e.mode === 'fixed'} onChange={() => setEdit(p.key, { mode: 'fixed' })} data-publish-fixed={p.key} />{t('automation.market.useFixed')}</label>
                  </div>
                  {e.mode === 'param' ? <>
                    <div className="auto-publish-row">
                      <span className="auto-publish-label">{t('automation.market.paramKey')}</span>
                      <input className="dialog-input" aria-label={t('automation.market.paramKey')} value={e.key} maxLength={40} onChange={(ev) => setEdit(p.key, { key: ev.target.value })} data-publish-key={p.key} />
                      <span />
                    </div>
                    {pairInputs(t('automation.market.paramName'), e.name, (next) => setEdit(p.key, { name: next }), `param-${p.key}`, NAME_MAX, '')}
                  </> : <div className="auto-publish-row">
                    <span className="auto-publish-label">{t('automation.market.fixedValue')}</span>
                    <input className="dialog-input auto-publish-wide" aria-label={t('automation.market.fixedValue')} value={e.fixed} onChange={(ev) => setEdit(p.key, { fixed: ev.target.value })} data-publish-fixed-value={p.key} />
                  </div>}
                  {problem(paramProblem(p.key), `param-${p.key}`)}
                  {was.map((x, i) => <div key={i} className="auto-publish-was" data-publish-was={x.path}>{t('automation.market.paramWasAt', { path: x.path, value: x.value })}</div>)}
                  <div className="auto-publish-was" data-publish-used={p.key}>{t('automation.market.usedAt', { paths: used.join(t('automation.market.listSep')) || '—' })}</div>
                </div>
              })}
            <label className="auto-publish-section" htmlFor="auto-publish-readme">{t('automation.market.readme')}</label>
            <textarea id="auto-publish-readme" className="dialog-input auto-publish-readme" value={readme} onChange={(e) => setReadme(e.target.value)} />
            <div className="auto-publish-section">{t('automation.market.content', { n: size, max: FILE_MAX })}</div>
            <pre className="auto-publish-json" data-publish-json>{json}</pre>
            {problem(sizeProblem, 'size')}
          </div>}
      </DialogFrame>
    </div>
  )
}
